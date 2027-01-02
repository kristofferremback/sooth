package build.seer.sooth

import android.Manifest
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import build.seer.sooth.bubble.Bubble
import build.seer.sooth.bubble.BubbleActions
import build.seer.sooth.bubble.BubbleState
import build.seer.sooth.bubble.Haptics
import build.seer.sooth.bubble.Notice
import build.seer.sooth.screen.ScreenReader
import build.seer.sooth.screen.Typed
import build.seer.sooth.screen.insert
import build.seer.sooth.take.GIVE_UP_MS
import build.seer.sooth.take.PASTE_MARK
import build.seer.sooth.take.Problem
import build.seer.sooth.take.RecentText
import build.seer.sooth.take.TakeContext
import build.seer.sooth.take.TakeFront
import build.seer.sooth.take.UNAUTHORIZED
import build.seer.sooth.take.UNREACHABLE
import build.seer.sooth.take.Words
import build.seer.sooth.take.logFailure
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** The take waits this long for what is on the screen before it goes to the server without. */
private const val CONTEXT_WITHIN_MS = 300L
private const val DONE_MS = 1_000L

/** The bubble stops waiting before the wake lock runs out. */
private const val WAKE_MARGIN_MS = 5_000L

/**
 * What the bubble does: records the take being spoken, and shows the ones that someone waits for. Goes with its
 * [Host]. What happens to a take after its recording is up to [Sooth.takes].
 */
class Dictation(val host: Host, private val sooth: Sooth) : BubbleActions, TakeFront {
    private class Recording(val id: String, val recorder: Recorder) {
        var words = Words()
        var trouble: Problem? = null
        var silenced = false
        var unprotected = false

        /** What they have closed, and don't have to see again until it is over and comes back. */
        var closed: String? = null
    }

    /** Whatever goes wrong here may not take the process down: Android would leave the person without a bubble. */
    private val scope = sooth.scope + SupervisorJob(sooth.scope.coroutineContext.job) +
        CoroutineExceptionHandler { _, error ->
            logFailure("The bubble", error)
            notice(R.string.notice_failed)
        }
    private val context = host.context
    private val screen = ScreenReader(host)
    private val learning = Learning(sooth, scope, host::input) { word, undo ->
        // Together with what is still in view, or nobody could take that back.
        val learned = notice?.learned.orEmpty() + Notice.Learned(word, undo)
        val text = context.getString(R.string.notice_learned, learned.joinToString(" and ") { "“${it.word}”" })
        notice(Notice(text, listOf(Notice.Action(text(R.string.undo)) { learned.forEach { it.undo() } }), learned = learned))
    }
    val bubble = Bubble(host, sooth.settings, this)
    private var recording: Recording? = null

    /** Told to stop, but its last frame isn't in the file yet. */
    private var ending: String? = null

    /** Waits until there is someone to see it. */
    private var notice: Notice? = null

    /** The stone's. Unlike a notice it also opens while someone talks. */
    private var menu: Notice? = null

    /** The one of both that showed last, and how long it stays. */
    private var shown: Notice? = null
    private var shownTimer: Job? = null
    private var done: Job? = null
    private var closed = false
    private var showsWords = false

    /** Nobody can see the bubble, or anybody can: the screen is off or the phone is locked. */
    private val away: Boolean
        get() = !power.isInteractive || keyguard.isKeyguardLocked

    /** Or the keyboard that the stone lies in is closed. */
    private val unseen: Boolean
        get() = away || !host.floats && bubble.dock == null
    private val power = context.getSystemService(PowerManager::class.java)
    private val keyguard = context.getSystemService(KeyguardManager::class.java)
    private val settingsListener: () -> Unit = { bubble.hide(!sooth.settings.bubbleShown) }
    private val awayListener = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = refresh()
    }

    /** From the tick to the text, or until the bubble stops waiting for it. */
    private val wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sooth:text").apply {
        setReferenceCounted(false)
    }

    fun open() {
        val changes = IntentFilter(Intent.ACTION_SCREEN_OFF)
        changes.addAction(Intent.ACTION_SCREEN_ON)
        changes.addAction(Intent.ACTION_USER_PRESENT)
        context.registerReceiver(awayListener, changes)
        sooth.takes.showOn(this)
        bubble.dock = sooth.dock
        sooth.addListener(settingsListener)
        settingsListener()
        refresh()
        sooth.refreshSettings()
        scope.launch {
            sooth.showsWords.collect {
                showsWords = it
                refresh()
            }
        }
    }

    fun dockChanged() {
        val wasUnseen = unseen
        bubble.dock = sooth.dock
        if (unseen != wasUnseen) refresh()
    }

    /** The host is going away. What was said so far is still turned into text. */
    fun close() {
        recording?.let(::end)
        learning.stop()
        sooth.takes.hide()
        closed = true
        scope.cancel()
        context.unregisterReceiver(awayListener)
        sooth.removeListener(settingsListener)
        wakeLock.release()
        bubble.remove()
    }

    fun stopForSignOut() {
        learning.stop()
        recording?.let(::end)
        closeNotice()
    }

    override fun start() {
        if (away) return
        val account = sooth.credentials.signedIn ?: return openApp()
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return notice(R.string.notice_no_microphone_permission, Notice.Action(text(R.string.open_app), ::openApp))
        }
        val (file, start) = sooth.takes.begin(account)
        val id = file.id
        val recorder = Recorder(
            { openAudioInput(context) { silenced -> onMain { change(id) { this.silenced = silenced } } } },
            file, start,
            onFrame = { level ->
                onMain {
                    sooth.takes.audioAdded(id)
                    if (recording?.id == id) bubble.level(level)
                }
            },
            onEnd = { error -> onMain { recorded(id, file.length > 0, error) } },
        )
        learning.stop()
        recorder.start()
        recording = Recording(id, recorder)
        RecordingService.start(context) { change(id) { unprotected = true } }
        bubble.vibrate(Haptics.START)
        done?.cancel()
        done = null
        clearNotice()
        refresh()
        scope.launch { sooth.takes.connect(id, if (sooth.settings.readScreen) readScreen() else TakeContext()) }
    }

    private suspend fun readScreen(): TakeContext {
        val input = host.input
        // Not a child of the timeout, which would wait for a screen that doesn't answer.
        val reading = scope.async(Dispatchers.IO) {
            try {
                screen.read(input)
            } catch (error: RuntimeException) {
                logFailure("Reading the screen", error)
                TakeContext()
            }
        }
        return withTimeoutOrNull(CONTEXT_WITHIN_MS) { reading.await() } ?: TakeContext()
    }

    override fun openMenu() {
        val dock = sooth.dock
        val switch = when {
            // Its key for this is under the words of someone who talks. Without the service that would be the end of it.
            dock != null -> Notice.Action(text(R.string.key_leave), dock::leave)
                .takeIf { host.floats || recording == null }
            context.hasSoothKeyboard() -> Notice.Action(text(R.string.sooth_keyboard)) {
                sooth.bubble?.softKeyboardController?.switchToInputMethod(context.soothKeyboard())
            }
            else -> null
        }
        menu = Notice(text = null, listOfNotNull(switch, Notice.Action(text(R.string.open_app), ::openApp)))
        refresh()
    }

    override fun finish() {
        val spoken = recording ?: return
        bubble.vibrate(Haptics.FINISH)
        end(spoken)
        refresh()
    }

    private fun end(spoken: Recording) {
        recording = null
        menu = null
        ending = spoken.id
        spoken.recorder.stop()
    }

    override fun cancel() {
        val spoken = recording ?: return
        bubble.vibrate(Haptics.CANCEL)
        recording = null
        menu = null
        spoken.recorder.stop()
        sooth.takes.cancel(spoken.id)
        refresh()
    }

    /** The recorder has stopped, by itself or because it was told to. Also comes after [close]. */
    private fun recorded(id: String, hasAudio: Boolean, error: Exception?) {
        val unasked = recording?.id == id
        if (unasked) {
            recording = null
            menu = null
        }
        if (ending == id) ending = null
        if (recording == null) RecordingService.stop()
        if (error != null) logFailure("Recording", error)
        if (hasAudio) sooth.takes.finish(id) else sooth.takes.cancel(id)
        when {
            error != null && hasAudio -> notice(R.string.notice_recording_stopped)
            error != null -> notice(R.string.notice_microphone_failed)
            // Only the longest recording there can be ends like this.
            unasked -> notice(R.string.notice_limit)
        }
        refresh()
    }

    override fun live(id: String, words: Words) = change(id) { this.words = words }

    override fun trouble(id: String, problem: Problem?) = change(id) { trouble = problem }

    override suspend fun deliver(text: RecentText, replaces: String?, filledIn: Boolean) {
        // Nothing that was said can be about the selected text when nobody saw that.
        val replaced = replaces.takeIf { sooth.settings.readScreen }
        val typed = try {
            // While the phone is locked, the field with the focus may be the one for its PIN.
            val input = host.input.takeIf { !away }
            withContext(Dispatchers.IO) { insert(input, text.text, replaced) }
        } catch (error: RuntimeException) {
            logFailure("Typing", error)
            Typed.NO
        }
        if (typed == Typed.WITHOUT_PASTE) {
            notice(if (text.text == PASTE_MARK) R.string.notice_no_paste else R.string.notice_paste_missing)
        } else if (typed == Typed.YES) {
            if (!filledIn && host.floats) learning.follow(text.text)
            done?.cancel()
            done = scope.launch {
                delay(DONE_MS)
                done = null
                refresh()
            }
        } else if (recording != null || closed || unseen) {
            // Nobody would see it now, and a copy nobody hears about would only replace what they had copied.
            if (canNotifyReady(context)) {
                notifyReady(context, text)
            } else if (!closed) {
                notice(R.string.notice_not_typed, Notice.Action(text(R.string.open_app), ::openApp))
            }
        } else if (PASTE_MARK in text.text) {
            // A copy would take the place of what belongs in it.
            notice(R.string.notice_not_typed, Notice.Action(text(R.string.open_app), ::openApp))
        } else {
            copyText(context, text.text)
            notice(Notice(text(R.string.notice_copied), copied = true))
        }
    }

    override fun empty() = notice(R.string.notice_empty)

    override fun late(problem: Problem?) {
        val why = when (problem?.code) {
            null -> text(R.string.late_slow)
            UNREACHABLE -> context.getString(R.string.late_unreachable, problem.gateway ?: "the server")
            else -> context.getString(R.string.late_trouble, problem.gateway ?: "Sooth")
        }
        val then = if (canNotifyReady(context)) R.string.late_notified else R.string.late_in_app
        notice(Notice("$why ${text(then)}"))
    }

    override fun refused(id: String, problem: Problem) {
        recording?.takeIf { it.id == id }?.let(::end)
        if (problem.code == UNAUTHORIZED) {
            return notice(R.string.notice_signed_out, Notice.Action(text(R.string.sign_in), ::openApp))
        }
        val refusal = Refusal.of(problem)
        notice(
            Notice(
                refusal.text(context),
                listOfNotNull(refusal.action?.let { Notice.Action(text(it.label)) { openPage(it.path) } }),
            ),
        )
    }

    override fun changed() = refresh()

    override fun closeProblem() {
        recording?.let { it.closed = problem(it) }
        refresh()
    }

    override fun closeNotice() {
        shown?.let(::close)
    }

    private fun close(notice: Notice) {
        if (menu === notice) menu = null
        if (this.notice === notice) this.notice = null
        refresh()
    }

    private fun clearNotice() {
        notice = null
        menu = null
    }

    private fun notice(message: Int, action: Notice.Action? = null) =
        notice(Notice(text(message), listOfNotNull(action)))

    private fun notice(next: Notice) {
        if (recording == null) menu = null
        notice = next
        refresh()
    }

    private fun change(id: String, change: Recording.() -> Unit) {
        recording?.takeIf { it.id == id }?.change()
        refresh()
    }

    private fun refresh() {
        if (closed) return
        val spoken = recording
        if (spoken != null && problem(spoken) == null) spoken.closed = null
        val away = away
        val unseen = unseen
        val menu = menu.takeIf { !unseen }
        val notice = menu ?: notice.takeIf { spoken == null && !unseen }
        val waiting = ending != null || sooth.takes.waiting
        if (waiting) wakeLock.acquire(GIVE_UP_MS + WAKE_MARGIN_MS) else wakeLock.release()
        if (notice != null && notice !== shown) {
            shown = notice
            shownTimer?.cancel()
            shownTimer = scope.launch {
                delay(bubble.noticeMs(notice).toLong())
                close(notice)
            }
        }
        bubble.show(
            when {
                // Whoever has the phone can see the lock screen.
                spoken != null -> BubbleState.Recording(
                    if (away) Words() else spoken.words,
                    shownProblem(spoken),
                    showsWords,
                    menu,
                )
                notice != null -> BubbleState.Noticing(notice)
                waiting -> BubbleState.Waiting
                done != null -> BubbleState.Done
                else -> BubbleState.Rest
            },
        )
    }

    private fun shownProblem(spoken: Recording) = problem(spoken).takeIf { it != spoken.closed }

    private fun problem(spoken: Recording): String? {
        val trouble = spoken.trouble
        return when {
            spoken.silenced -> text(R.string.problem_silenced)
            trouble != null -> describe(trouble)
            spoken.unprotected -> text(R.string.problem_unprotected)
            else -> null
        }
    }

    private fun describe(problem: Problem): String {
        val isAway = problem.code == UNREACHABLE
        if (isAway && problem.gateway == null) return text(R.string.problem_offline)
        val what = if (isAway) R.string.problem_away else R.string.problem_trouble
        return context.getString(what, problem.gateway ?: "Sooth")
    }

    private fun text(id: Int) = context.getString(id)

    private fun openApp() {
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun openPage(path: String) {
        if (path != Refusal.SETTINGS) return openWeb(path)
        context.startActivity(MainActivity.settings(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun openWeb(path: String) {
        val page = Uri.parse(BuildConfig.SERVER + path)
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            notice(Notice(context.getString(R.string.notice_no_browser, page.toString())))
        }
    }

    /** On the process's scope: a recorder ends after the host has gone. */
    private fun onMain(block: () -> Unit) {
        sooth.scope.launch(Dispatchers.Main) { block() }
    }
}
