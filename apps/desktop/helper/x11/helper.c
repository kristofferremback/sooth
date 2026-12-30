// Notices the shortcut, pastes and names the app in front, for Linux with X11. src/main/helper.ts says what goes in and
// out: one JSON object on a line. Whatever else is typed stays in here.
#define _GNU_SOURCE
#include <X11/XKBlib.h>
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/XTest.h>
#include <X11/keysym.h>
#include <ctype.h>
#include <poll.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

enum { FN = 1, CONTROL = 2, OPTION = 4, SHIFT = 8, COMMAND = 16 };
static const char *NAMES[] = {"fn", "control", "option", "shift", "command"};

/** An app that wants the text asks for it well within this. */
#define ASKED_WITHIN_MS 700
/** And has it by now, as a rule. */
#define DONE_AFTER_MS 200
/** But a browser takes it twice, and a busy one is slow with that. */
#define GIVEN_FOR_MS 1000
#define MODIFIERS_UP_WITHIN_MS 1500
/** The bits in which the ids of one client's windows differ. */
#define OWN_IDS 0x1fffffUL

static Display *display;
static Window window;
static int xi;
static Atom CLIPBOARD, TARGETS, UTF8, INCR, KEPT, HINT, ACTIVE;

static int wanted_modifiers = CONTROL | OPTION, wanted_key = 0;
static bool capturing = false;
static bool keys[256];
static int captured_modifiers, captured_key;
static bool down = false;

static long now_ms(void) {
  struct timespec time;
  clock_gettime(CLOCK_MONOTONIC, &time);
  return time.tv_sec * 1000 + time.tv_nsec / 1000000;
}

static int ignore_error(Display *d, XErrorEvent *e) {
  (void)d, (void)e; // Windows come and go while they are asked about.
  return 0;
}

// JSON, as much of it as is needed.

static void print_string(const char *text) {
  putchar('"');
  for (const unsigned char *at = (const unsigned char *)text; *at; at++) {
    if (*at == '"' || *at == '\\') printf("\\%c", *at);
    else if (*at < 0x20) printf("\\u%04x", *at);
    else putchar(*at);
  }
  putchar('"');
}

/** The value of a name that is in the object itself or in one below it. No name here is also in a text. */
static const char *find(const char *json, const char *name) {
  char quoted[64];
  snprintf(quoted, sizeof quoted, "\"%s\":", name);
  bool inside = false;
  for (const char *at = json; *at; at++) {
    if (!inside && !strncmp(at, quoted, strlen(quoted))) return at + strlen(quoted);
    if (*at == '\\') at++;
    else if (*at == '"') inside = !inside;
  }
  return NULL;
}

static int find_number(const char *json, const char *name) {
  const char *value = find(json, name);
  return value ? atoi(value) : 0;
}

static bool is(const char *json, const char *name, const char *value) {
  const char *found = find(json, name);
  return found && !strncmp(found, value, strlen(value));
}

static char *put_utf8(char *to, unsigned code) {
  if (code < 0x80) *to++ = code;
  else if (code < 0x800) *to++ = 0xc0 | code >> 6, *to++ = 0x80 | (code & 63);
  else if (code < 0x10000) *to++ = 0xe0 | code >> 12, *to++ = 0x80 | (code >> 6 & 63), *to++ = 0x80 | (code & 63);
  else {
    *to++ = 0xf0 | code >> 18, *to++ = 0x80 | (code >> 12 & 63);
    *to++ = 0x80 | (code >> 6 & 63), *to++ = 0x80 | (code & 63);
  }
  return to;
}

static unsigned read_hex(const char *from) {
  char digits[5] = {0};
  strncpy(digits, from, 4);
  return strtoul(digits, NULL, 16);
}

/** A new string, never longer than its JSON. */
static char *find_string(const char *json, const char *name) {
  const char *at = find(json, name);
  if (!at || *at != '"') return strdup("");
  char *text = malloc(strlen(at) + 1), *to = text;
  for (at++; *at && *at != '"'; at++) {
    if (*at != '\\') {
      *to++ = *at;
      continue;
    }
    at++;
    if (*at == 'n') *to++ = '\n';
    else if (*at == 't') *to++ = '\t';
    else if (*at == 'r') *to++ = '\r';
    else if (*at == 'b') *to++ = '\b';
    else if (*at == 'f') *to++ = '\f';
    else if (*at == 'u') {
      unsigned code = read_hex(at + 1);
      at += 4;
      if (code >= 0xd800 && code < 0xdc00 && at[1] == '\\' && at[2] == 'u') {
        code = 0x10000 + ((code - 0xd800) << 10) + (read_hex(at + 3) - 0xdc00);
        at += 6;
      }
      to = put_utf8(to, code);
    } else *to++ = *at;
  }
  *to = 0;
  return text;
}

static void tell(const char *event, Time at) {
  printf("{\"event\":\"%s\",\"at\":%lu}\n", event, at);
  fflush(stdout);
}

// Keys

static int modifier_of(int key) {
  switch (XkbKeycodeToKeysym(display, key, 0, 0)) {
  case XK_Control_L: case XK_Control_R: return CONTROL;
  case XK_Alt_L: case XK_Alt_R: case XK_Meta_L: case XK_Meta_R: return OPTION;
  case XK_Shift_L: case XK_Shift_R: return SHIFT;
  case XK_Super_L: case XK_Super_R: return COMMAND;
  default: return 0;
  }
}

static int held_modifiers(void) {
  int held = 0;
  for (int key = 8; key < 256; key++) if (keys[key]) held |= modifier_of(key);
  return held;
}

static bool is_function_key(int key) {
  KeySym symbol = XkbKeycodeToKeysym(display, key, 0, 0);
  return symbol >= XK_F1 && symbol <= XK_F35;
}

/** Keeps a key that belongs to the shortcut from doing something in the app in front as well. */
static void grab(bool on) {
  if (!wanted_key) return;
  unsigned mask = (wanted_modifiers & CONTROL ? ControlMask : 0) | (wanted_modifiers & OPTION ? Mod1Mask : 0) |
                  (wanted_modifiers & SHIFT ? ShiftMask : 0) | (wanted_modifiers & COMMAND ? Mod4Mask : 0);
  // Caps lock and num lock count as modifiers here.
  unsigned locks[] = {0, LockMask, Mod2Mask, LockMask | Mod2Mask};
  for (int i = 0; i < 4; i++) {
    if (on) XGrabKey(display, wanted_key, mask | locks[i], DefaultRootWindow(display), False, GrabModeAsync, GrabModeAsync);
    else XUngrabKey(display, wanted_key, mask | locks[i], DefaultRootWindow(display));
  }
}

static void tell_captured(void) {
  printf("{\"event\":\"captured\",\"shortcut\":{\"modifiers\":[");
  for (int i = 0, first = 1; i < 5; i++) {
    if (captured_modifiers & 1 << i) printf("%s\"%s\"", first ? "" : ",", NAMES[i]), first = 0;
  }
  printf("],\"key\":");
  if (captured_key) {
    char *name = XKeysymToString(XkbKeycodeToKeysym(display, captured_key, 0, 0));
    char shown[64];
    snprintf(shown, sizeof shown, "%s", name ? name : "?");
    shown[0] = toupper(shown[0]);
    printf("{\"code\":%d,\"name\":", captured_key);
    print_string(shown);
    printf("}");
  } else printf("null");
  printf("}}\n");
  fflush(stdout);
}

/** While someone chooses a shortcut its keys do nothing else, such as pressing the button that has the focus. */
static void keep_keyboard(bool on) {
  if (on) XGrabKeyboard(display, DefaultRootWindow(display), False, GrabModeAsync, GrabModeAsync, CurrentTime);
  else XUngrabKeyboard(display, CurrentTime);
}

static void capture_key(int key, bool pressed) {
  if (pressed) {
    captured_modifiers |= modifier_of(key);
    if (!modifier_of(key)) captured_key = key;
    return;
  }
  for (int other = 0; other < 256; other++) if (keys[other]) return;
  if (!captured_modifiers && captured_key && XkbKeycodeToKeysym(display, captured_key, 0, 0) == XK_Escape) {
    capturing = false;
    printf("{\"event\":\"captured\",\"shortcut\":null}\n");
    fflush(stdout);
  }
  // A letter by itself would make it impossible to type.
  if (captured_modifiers || (captured_key && is_function_key(captured_key))) {
    capturing = false;
    tell_captured();
  }
  captured_modifiers = captured_key = 0;
}

static void on_key(int key, bool pressed, Time at) {
  if (key < 0 || key > 255 || keys[key] == pressed) return;
  keys[key] = pressed;
  if (capturing) return capture_key(key, pressed);
  bool belongs = modifier_of(key) & wanted_modifiers || key == wanted_key;
  if (down) {
    if (!pressed && belongs) {
      down = false;
      tell("up", at);
    } else if (pressed) tell("other", at);
  } else if (pressed && belongs && held_modifiers() == wanted_modifiers && (!wanted_key || keys[wanted_key])) {
    down = true;
    tell("down", at);
  }
}

// The app in front

static unsigned char *property(Window of, Atom name, Atom type, unsigned long *length) {
  Atom actual;
  int format;
  unsigned long after;
  unsigned char *value = NULL;
  *length = 0;
  XGetWindowProperty(display, of, name, 0, 0x1fffffff, False, type, &actual, &format, length, &after, &value);
  return value;
}

static void front_app(char *name, size_t size) {
  name[0] = 0;
  unsigned long length;
  Window *active = (Window *)property(DefaultRootWindow(display), ACTIVE, XA_WINDOW, &length);
  XClassHint hint;
  if (active && length && XGetClassHint(display, *active, &hint)) {
    snprintf(name, size, "%s", hint.res_class ? hint.res_class : "");
    XFree(hint.res_name);
    XFree(hint.res_class);
  }
  if (active) XFree(active);
}

// Pasting

typedef struct {
  Atom target;
  unsigned char *data;
  unsigned long length;
} Kept;
static Kept kept[8];
static int kept_count;
/** The text that is on the clipboard for now, or null. */
static char *given;
static long given_until;

static bool wait_event(int type, XEvent *event, long until) {
  for (;;) {
    if (XCheckTypedWindowEvent(display, window, type, event)) return true;
    long left = until - now_ms();
    if (left <= 0) return false;
    struct pollfd fd = {ConnectionNumber(display), POLLIN, 0};
    poll(&fd, 1, left < 10 ? left : 10);
  }
}

/** What the clipboard has as this target, or null. */
static unsigned char *fetch(Atom target, unsigned long *length) {
  XEvent event;
  XDeleteProperty(display, window, KEPT);
  XConvertSelection(display, CLIPBOARD, target, KEPT, window, CurrentTime);
  if (!wait_event(SelectionNotify, &event, now_ms() + 300) || !event.xselection.property) return NULL;
  Atom type;
  int format;
  unsigned long count, after;
  unsigned char *value = NULL;
  XGetWindowProperty(display, window, KEPT, 0, 0x1fffffff, False, AnyPropertyType, &type, &format, &count, &after, &value);
  if (type != INCR) {
    *length = count;
    return value;
  }
  // It comes in pieces, each after the one before was deleted.
  XFree(value);
  unsigned char *all = NULL;
  *length = 0;
  while (XCheckTypedWindowEvent(display, window, PropertyNotify, &event)) {}
  XDeleteProperty(display, window, KEPT);
  for (;;) {
    if (!wait_event(PropertyNotify, &event, now_ms() + 300)) break;
    if (event.xproperty.atom != KEPT || event.xproperty.state != PropertyNewValue) continue;
    XGetWindowProperty(display, window, KEPT, 0, 0x1fffffff, True, AnyPropertyType, &type, &format, &count, &after, &value);
    if (!count) {
      XFree(value);
      return all;
    }
    all = realloc(all, *length + count + 1);
    memcpy(all + *length, value, count);
    all[*length += count] = 0;
    XFree(value);
  }
  free(all);
  return NULL;
}

static void forget_kept(void) {
  while (kept_count) free(kept[--kept_count].data);
}

static void forget_given(void) {
  free(given);
  given = NULL;
}

/** Someone copied something. */
static void lost_clipboard(void) {
  forget_kept();
  forget_given();
}

/** From here on whoever asks gets what was there before the text. */
static void take_back(void) {
  if (XGetSelectionOwner(display, CLIPBOARD) != window) return lost_clipboard();
  forget_given();
  XSetSelectionOwner(display, CLIPBOARD, kept_count ? window : None, CurrentTime);
}

/** Remembers what someone had copied. */
static void keep_clipboard(void) {
  // Then it is what was kept before the last text.
  if (XGetSelectionOwner(display, CLIPBOARD) == window) return;
  forget_kept();
  const char *names[] = {"UTF8_STRING", "text/plain;charset=utf-8", "text/html", "text/uri-list", "image/png",
                         "x-special/gnome-copied-files"};
  unsigned long count;
  Atom *offered = (Atom *)fetch(TARGETS, &count);
  if (!offered) return;
  for (size_t i = 0; i < sizeof names / sizeof *names; i++) {
    Atom target = XInternAtom(display, names[i], False);
    for (unsigned long j = 0; j < count; j++) {
      if (offered[j] != target) continue;
      unsigned long length;
      unsigned char *data = fetch(target, &length);
      if (!data) break;
      kept[kept_count++] = (Kept){target, memcpy(malloc(length + 1), data, length), length};
      break;
    }
  }
  XFree(offered);
}

/** Gives a client what it asked for. True when that was the text. */
static bool serve(XSelectionRequestEvent *request) {
  const char *text = given;
  XEvent answer = {.xselection = {.type = SelectionNotify, .display = display, .requestor = request->requestor,
                                  .selection = request->selection, .target = request->target, .time = request->time}};
  Atom to = request->property ? request->property : request->target;
  bool gave = false;
  if (request->target == TARGETS) {
    Atom offered[16] = {TARGETS};
    int count = 1;
    if (text) offered[count++] = UTF8, offered[count++] = XA_STRING, offered[count++] = HINT;
    else for (int i = 0; i < kept_count; i++) offered[count++] = kept[i].target;
    XChangeProperty(display, request->requestor, to, XA_ATOM, 32, PropModeReplace, (unsigned char *)offered, count);
    answer.xselection.property = to;
  } else if (text && request->target == HINT) {
    // Keeps it out of the history of clipboard managers.
    XChangeProperty(display, request->requestor, to, HINT, 8, PropModeReplace, (unsigned char *)"secret", 6);
    answer.xselection.property = to;
  } else if (text && (request->target == UTF8 || request->target == XA_STRING)) {
    XChangeProperty(display, request->requestor, to, request->target, 8, PropModeReplace, (unsigned char *)text, strlen(text));
    answer.xselection.property = to;
    gave = true;
  } else if (!text) {
    for (int i = 0; i < kept_count; i++) {
      // More than this needs to go in pieces, which nobody had to do yet.
      if (kept[i].target != request->target || kept[i].length > 4 * (unsigned long)XExtendedMaxRequestSize(display) - 100) continue;
      XChangeProperty(display, request->requestor, to, kept[i].target, 8, PropModeReplace, kept[i].data, kept[i].length);
      answer.xselection.property = to;
    }
  }
  XSendEvent(display, request->requestor, False, 0, &answer);
  XFlush(display);
  return gave;
}

static bool modifiers_are_up(void) {
  char map[32];
  XQueryKeymap(display, map);
  for (int key = 8; key < 256; key++) if (map[key / 8] & 1 << key % 8 && modifier_of(key)) return false;
  return true;
}

static void press_key(KeySym symbol, bool pressed) {
  XTestFakeKeyEvent(display, XKeysymToKeycode(display, symbol), pressed, CurrentTime);
}

/** Terminals keep Ctrl+V for something else. */
static bool is_terminal(void) {
  char app[128];
  front_app(app, sizeof app);
  const char *names[] = {"term", "konsole", "kitty", "alacritty", "ghostty", "tilix"};
  for (size_t i = 0; i < sizeof names / sizeof *names; i++) if (strcasestr(app, names[i])) return true;
  return false;
}

/** Gives an app the text until then, or until someone copies something. True when it was the one with the focus. */
static bool give(Window focus, long until) {
  XEvent event;
  while (given && now_ms() < until) {
    if (XCheckTypedWindowEvent(display, window, SelectionClear, &event)) lost_clipboard();
    else if (wait_event(SelectionRequest, &event, now_ms() + 20)) {
      XSelectionRequestEvent *request = &event.xselectionrequest;
      // A clipboard manager asks too, but only the app with the focus types it.
      if (serve(request) && !((request->requestor ^ focus) & ~OWN_IDS)) return true;
    }
  }
  return false;
}

static void handle(XEvent *event) {
  if (event->type == SelectionRequest) {
    serve(&event->xselectionrequest);
  } else if (event->type == SelectionClear) {
    lost_clipboard();
  } else if (event->type == MappingNotify) {
    XRefreshKeyboardMapping(&event->xmapping);
  } else if (event->type == KeyPress || event->type == KeyRelease) {
    // Instead of the raw ones while the key or the keyboard is ours.
    on_key(event->xkey.keycode, event->type == KeyPress, event->xkey.time);
  } else if (event->type == GenericEvent && event->xcookie.extension == xi && XGetEventData(display, &event->xcookie)) {
    XIRawEvent *raw = event->xcookie.data;
    on_key(raw->detail, raw->evtype == XI_RawKeyPress, raw->time);
    XFreeEventData(display, &event->xcookie);
  }
}

static void handle_all(void) {
  XEvent event;
  while (XPending(display)) XNextEvent(display, &event), handle(&event);
}

/** The app that got the last text may still want it. The shortcut works in the meantime. */
static void wait_for_clipboard(void) {
  for (long left; given && (left = given_until - now_ms()) > 0; handle_all()) {
    struct pollfd fd = {ConnectionNumber(display), POLLIN, 0};
    if (!XPending(display)) poll(&fd, 1, (int)left);
  }
  if (given) take_back();
}

static bool paste(const char *text) {
  wait_for_clipboard();
  for (long until = now_ms() + MODIFIERS_UP_WITHIN_MS; !modifiers_are_up();) {
    if (now_ms() > until) return false;
    usleep(10000);
  }
  Window focus;
  int revert;
  XGetInputFocus(display, &focus, &revert);
  // Without a window that has it, as when all of them are minimized.
  if (focus == None || focus == PointerRoot) return false;
  keep_clipboard();
  XSetSelectionOwner(display, CLIPBOARD, window, CurrentTime);
  if (XGetSelectionOwner(display, CLIPBOARD) != window) return false;
  // Those are from before, and would look like someone copied something now.
  XEvent old;
  while (XCheckTypedWindowEvent(display, window, SelectionClear, &old)) {}
  given = strdup(text);

  bool with_shift = is_terminal();
  press_key(XK_Control_L, true);
  if (with_shift) press_key(XK_Shift_L, true);
  press_key(XK_v, true);
  press_key(XK_v, false);
  if (with_shift) press_key(XK_Shift_L, false);
  press_key(XK_Control_L, false);
  XFlush(display);

  if (!give(focus, now_ms() + ASKED_WITHIN_MS)) {
    if (given) take_back();
    return false;
  }
  given_until = now_ms() + GIVEN_FOR_MS;
  while (give(focus, now_ms() + DONE_AFTER_MS)) {}
  return true;
}

static void obey(const char *command) {
  int id = find_number(command, "id");
  if (is(command, "do", "\"watch\"")) {
    grab(false);
    wanted_modifiers = 0;
    const char *modifiers = find(command, "modifiers");
    const char *end = modifiers ? strchr(modifiers, ']') : NULL;
    for (int i = 0; modifiers && i < 5; i++) {
      char quoted[16];
      snprintf(quoted, sizeof quoted, "\"%s\"", NAMES[i]);
      const char *found = strstr(modifiers, quoted);
      if (found && found < end) wanted_modifiers |= 1 << i;
    }
    wanted_key = find_number(command, "code");
    down = false;
    grab(true);
  } else if (is(command, "do", "\"capture\"")) {
    capturing = is(command, "on", "true");
    keep_keyboard(capturing);
    captured_modifiers = held_modifiers();
    captured_key = 0;
  } else if (is(command, "do", "\"read\"")) {
    char app[128];
    front_app(app, sizeof app);
    printf("{\"id\":%d,\"app\":", id);
    print_string(app);
    printf("}\n");
  } else if (is(command, "do", "\"paste\"")) {
    char *text = find_string(command, "text");
    printf("{\"id\":%d,\"pasted\":%s}\n", id, paste(text) ? "true" : "false");
    free(text);
  } else if (is(command, "do", "\"wait\"")) {
    wait_for_clipboard();
    printf("{\"id\":%d}\n", id);
  }
  fflush(stdout);
  XFlush(display);
}

int main(void) {
  display = XOpenDisplay(NULL);
  if (!display) return 1;
  XSetErrorHandler(ignore_error);
  // A key that is held isn't let go in between.
  XkbSetDetectableAutoRepeat(display, True, NULL);
  int event, error, major = 2, minor = 2;
  if (!XQueryExtension(display, "XInputExtension", &xi, &event, &error)) return 1;
  XIQueryVersion(display, &major, &minor);
  Window root = DefaultRootWindow(display);
  window = XCreateSimpleWindow(display, root, -1, -1, 1, 1, 0, 0, 0);
  XSelectInput(display, window, PropertyChangeMask);
  CLIPBOARD = XInternAtom(display, "CLIPBOARD", False);
  TARGETS = XInternAtom(display, "TARGETS", False);
  UTF8 = XInternAtom(display, "UTF8_STRING", False);
  INCR = XInternAtom(display, "INCR", False);
  KEPT = XInternAtom(display, "SOOTH_KEPT", False);
  HINT = XInternAtom(display, "x-kde-passwordManagerHint", False);
  ACTIVE = XInternAtom(display, "_NET_ACTIVE_WINDOW", False);

  unsigned char bits[XIMaskLen(XI_LASTEVENT)] = {0};
  XISetMask(bits, XI_RawKeyPress);
  XISetMask(bits, XI_RawKeyRelease);
  XIEventMask mask = {XIAllMasterDevices, sizeof bits, bits};
  XISelectEvents(display, root, &mask, 1);
  XFlush(display);
  // Wayland has an X display too, but one that only hears the keys for some of the apps.
  const char *session = getenv("XDG_SESSION_TYPE");
  bool is_x11 = !session || strcmp(session, "wayland");
  printf("{\"event\":\"allowed\",\"allowed\":%s}\n", is_x11 ? "true" : "false");
  fflush(stdout);

  char *line = NULL;
  size_t room = 0, filled = 0;
  for (;;) {
    if (given && now_ms() >= given_until) take_back();
    handle_all();
    struct pollfd fds[] = {{ConnectionNumber(display), POLLIN, 0}, {STDIN_FILENO, POLLIN, 0}};
    long left = given_until - now_ms();
    poll(fds, 2, !given ? -1 : left > 0 ? (int)left : 0);
    if (!fds[1].revents) continue;
    if (room - filled < 4096) line = realloc(line, room += 65536);
    ssize_t got = read(STDIN_FILENO, line + filled, room - filled - 1);
    // The app has gone.
    if (got <= 0) return 0;
    line[filled += got] = 0;
    char *from = line, *end;
    while ((end = strchr(from, '\n'))) {
      *end = 0;
      obey(from);
      from = end + 1;
    }
    memmove(line, from, filled -= from - line);
  }
}
