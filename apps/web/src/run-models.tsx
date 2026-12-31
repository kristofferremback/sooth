import type { ReactNode } from "react"
import { Command, CopyButton, Screen, Section } from "./ui"

const PROMPT = "Read https://sooth.seer.build/own-models.md and help me run my own models for Sooth on this computer."
const INSTALL = "curl -fsSL https://sooth.seer.build/gateway.sh | sh"

const Out = ({ to, children }: { to: string; children: string }) => <a href={to}>{children}</a>

/** One program that can run a model. Names no model: which one is up to whoever has the computer. */
function Way({ name, href, children }: { name: string; href: string; children: ReactNode }) {
  return (
    <>
      <h3>
        <Out to={href}>{name}</Out>
      </h3>
      {children}
    </>
  )
}

/** For people and for agents, who get the same as Markdown. So it has to be enough to do it with. */
export function RunModels() {
  return (
    <Screen title="Run your own models">
      <div className="inset prose">
        <p>
          Sooth can use a speech model and a text model on a computer of yours. What you say then goes there, and not to
          Sooth’s server or the companies behind its models. You choose the models, so how good and how fast it gets is
          up to them and that computer.
        </p>
      </div>
      <Section title="Let an agent do it">
        <p>Give this to an agent that can use the terminal of that computer, such as Claude Code or Codex:</p>
        <p>
          <code className="key">{PROMPT}</code>
        </p>
        <CopyButton text={PROMPT} label="Copy for your agent" look="primary" />
        <p>Or do the same yourself. It’s all below.</p>
      </Section>
      <Section title="What you need">
        <ul className="points">
          <li>
            A computer with Linux or macOS that is on when you dictate, and that your devices can reach. With{" "}
            <Out to="https://tailscale.com/download">Tailscale</Out> on all of them they can from anywhere.
          </li>
          <li>
            ffmpeg and openssl on that computer: <code>sudo apt install curl zstd ffmpeg openssl</code> on Debian and
            Ubuntu, <code>brew install ffmpeg openssl</code> on a Mac.
          </li>
          <li>Sooth 0.11 or later on your phone and computers. A browser can’t dictate with your own models.</li>
          <li>
            A speech model that answers <code>POST /v1/audio/transcriptions</code> and a text model that answers{" "}
            <code>POST /v1/chat/completions</code>, the way OpenAI’s API does. Steps 1 and 2 are ways to run them.
          </li>
        </ul>
      </Section>
      <Section title="1. Run a speech model">
        <p>Pick one of these, and any model that it can run. Put the model where it says MODEL.</p>
        <Way name="whisper.cpp" href="https://github.com/ggml-org/whisper.cpp">
          <p>
            For Linux and Macs, with or without a graphics card. Runs Whisper models, which can be told your words.
            There are <Out to="https://huggingface.co/ggerganov/whisper.cpp/tree/main">models to download</Out>. With
            Homebrew:
          </p>
          <Command>{`brew install whisper.cpp
whisper-server -m MODEL.bin --host 127.0.0.1 --port 8080 -l auto --inference-path /v1/audio/transcriptions`}</Command>
          <p>Or with Docker on Linux, in the folder with the model. This one also starts again by itself:</p>
          <Command>{`docker run -d --name sooth-speech --restart unless-stopped -p 127.0.0.1:8080:8080 -v "$PWD:/models" \\
  --entrypoint /app/build/bin/whisper-server ghcr.io/ggml-org/whisper.cpp:main \\
  --host 0.0.0.0 --port 8080 -m /models/MODEL.bin -l auto --inference-path /v1/audio/transcriptions`}</Command>
          <p>
            For an NVIDIA card, use <code>whisper.cpp:main-cuda</code> and add <code>--gpus all</code>.
          </p>
        </Way>
        <Way name="parakeet.cpp" href="https://github.com/mudler/parakeet.cpp">
          <p>
            For Linux and Macs, with or without a graphics card. Runs Parakeet models, which are quick but can’t be told
            your words. From its <Out to="https://github.com/mudler/parakeet.cpp/releases">releases</Out>, get the file
            with <code>bin</code> and your computer in its name, such as <code>bin-linux-cpu-x64</code> or{" "}
            <code>bin-macos-metal-arm64</code>. Then get a{" "}
            <Out to="https://huggingface.co/mudler/parakeet-cpp-gguf">model</Out>. Those with <code>q4</code> or{" "}
            <code>q8</code> in the name are smaller and quicker. In the unpacked folder:
          </p>
          <Command>./parakeet-server --model MODEL.gguf --host 127.0.0.1 --port 8080</Command>
        </Way>
        <Way name="mlx-audio" href="https://github.com/Neywa-Labs/mlx-audio">
          <p>For Macs with an Apple chip. It gets the model by its Hugging Face name when it’s first used:</p>
          <Command>{`pip install "mlx-audio[server,stt]"
mlx_audio.server --host 127.0.0.1 --port 8080`}</Command>
        </Way>
        <Way name="LocalAI" href="https://localai.io">
          <p>
            For Linux and Macs, with many kinds of graphics cards. Can run both the speech and the text model, so both
            have the same address then:
          </p>
          <Command>{`local-ai models list
local-ai run SPEECH_MODEL TEXT_MODEL --address 127.0.0.1:8080`}</Command>
        </Way>
        <p>Does it work? With any recording as a WAV file, this has to answer with what you said:</p>
        <Command>
          curl http://127.0.0.1:8080/v1/audio/transcriptions -F file=@said.wav -F model=MODEL -F response_format=json
        </Command>
      </Section>
      <Section title="2. Run a text model">
        <p>
          It turns what you said into proper writing, a few sentences at a time. It has to follow instructions well and
          answer quickly, more than it has to know things. The very smallest, with less than a billion parameters, run
          on nearly anything but mostly leave the text as you said it. Give it at least 8,000 tokens of context. Sooth
          turns thinking off where the model lets it.
        </p>
        <Way name="Ollama" href="https://ollama.com">
          <p>
            For Linux and Macs, and the least to set up: it runs in the background by itself. There is a{" "}
            <Out to="https://ollama.com/library">list of models</Out>.
          </p>
          <Command>{`curl -fsSL https://ollama.com/install.sh | sh
ollama pull MODEL`}</Command>
          <p>
            It’s at <code>http://localhost:11434/v1</code>. It forgets a model after five minutes, and then you wait for
            it to load. Set <code>OLLAMA_KEEP_ALIVE=-1</code> and <code>OLLAMA_CONTEXT_LENGTH=8192</code> for it, on
            Linux with <code>sudo systemctl edit ollama</code>.
          </p>
        </Way>
        <Way name="LM Studio" href="https://lmstudio.ai">
          <p>
            For Linux and Macs with an Apple chip. An app where you find, try and load models. To serve the one you
            loaded:
          </p>
          <Command>lms server start --port 1234 --bind 127.0.0.1</Command>
        </Way>
        <Way name="llama.cpp" href="https://github.com/ggml-org/llama.cpp">
          <p>
            For Linux and Macs, with or without a graphics card. Runs{" "}
            <Out to="https://huggingface.co/models?library=gguf">GGUF models</Out>, and gets them by name. What comes
            after the colon is how much they’re shrunk:
          </p>
          <Command>{`curl -fsSL https://llama.app/install.sh | sh
~/.local/bin/llama serve -hf USER/MODEL:Q4_K_M --host 127.0.0.1 --port 8081 -c 8192 \\
  --spec-type ngram-simple --spec-ngram-simple-size-n 3 --spec-ngram-simple-size-m 12`}</Command>
          <p>
            The second line of that lets it copy what you said instead of thinking of every word. It halved the time for
            longer texts on an old computer without a graphics card.
          </p>
          <p>
            Without a graphics card, add <code>-b 128</code>. The program can then drop what it was doing as soon as you
            start to talk.
          </p>
        </Way>
        <Way name="vLLM" href="https://docs.vllm.ai">
          <p>For Linux with a recent NVIDIA or AMD card. It can run speech models the same way.</p>
          <Command>vllm serve USER/MODEL --host 127.0.0.1 --port 8000</Command>
        </Way>
        <p>
          Does it work? Once the model has loaded, this has to answer with a greeting. Put the port of your program in
          it: 11434 for Ollama, 1234 for LM Studio, 8081 for llama.cpp, 8000 for vLLM.
        </p>
        <Command>{`curl http://127.0.0.1:11434/v1/chat/completions -H "content-type: application/json" \\
  -d '{"model": "MODEL", "messages": [{"role": "user", "content": "Say hello."}]}'`}</Command>
      </Section>
      <Section title="3. Connect Sooth">
        <p>The gateway stands between your devices and the models. Install it on the same computer:</p>
        <Command>{INSTALL}</Command>
        <p>
          It’s one file, <code>~/.local/bin/sooth-gateway</code>. <a href="/gateway.sh">Read what the command does</a>{" "}
          first if you like. Then set it up with the addresses of your models, each with the port that its program has:
        </p>
        <Command>{`~/.local/bin/sooth-gateway setup \\
  --speech-url http://127.0.0.1:8080/v1 --text-url http://127.0.0.1:11434/v1`}</Command>
        <p>
          It asks for the rest, tries both models, and goes on running in the background, also after a restart. At the
          end it shows a link. Open that on one device where you’re signed in to Sooth, and all your devices have it.
          Whoever has the link can use your models, so keep it to yourself.
        </p>
        <p>
          It may say that your text model gets short instructions. That works, but a better model follows Sooth’s full
          ones and writes better.
        </p>
        <p>
          To try other models, run <b>setup</b> again. Your devices stay connected. To update the gateway, run the
          install command again.
        </p>
      </Section>
      <Section title="4. Keep the models running">
        <p>
          The models have to be there after a restart too. Ollama and the Docker command above see to that themselves.
          For anything else on Linux, save this as <code>~/.config/systemd/user/sooth-speech.service</code>, with the
          whole path of the program and the model:
        </p>
        <Command>{`[Service]
ExecStart=/path/to/whisper-server -m /path/to/MODEL.bin --host 127.0.0.1 --port 8080 -l auto --inference-path /v1/audio/transcriptions
Restart=always

[Install]
WantedBy=default.target`}</Command>
        <Command>{`systemctl --user enable --now sooth-speech
sudo loginctl enable-linger $USER`}</Command>
        <p>On a Mac, a launch agent in ~/Library/LaunchAgents does the same.</p>
      </Section>
      <Section title="When something is wrong">
        <ul className="points">
          <li>
            <b>Is it the models?</b> <code>~/.local/bin/sooth-gateway check</code> tries both, and says how long they
            take and what the text model wrote.
          </li>
          <li>
            <b>Too slow?</b> Try a smaller model, see that the program uses your graphics card, and keep the model
            loaded. Tidying up can also be turned off in Sooth’s settings. Then only the speech model is used.
          </li>
          <li>
            <b>Can’t a device reach it?</b> Both need to be on the same network or Tailscale. A firewall has to let the
            gateway’s port through, which is 7717 unless you chose another. Until it works, what you said waits on your
            device.
          </li>
          <li>
            <b>What happened?</b> The log is in <code>journalctl --user -u sooth-gateway</code> on Linux and in{" "}
            <code>~/Library/Logs/sooth-gateway.log</code> on a Mac. It has times and errors, never what you said.
          </li>
          <li>
            <b>Want Sooth’s models back?</b> Turn yours off under “Your own models” in Sooth’s settings. To stop the
            gateway, run <code>~/.local/bin/sooth-gateway stop</code>.
          </li>
        </ul>
      </Section>
      <Section title="If you’re the agent">
        <ol className="steps">
          <li>
            Look at the computer first: <code>uname -sm</code>, <code>free -h</code>, <code>nvidia-smi</code> or{" "}
            <code>lspci</code>, and on a Mac <code>sysctl -n machdep.cpu.brand_string hw.memsize</code>. See whether
            models are running already, for example at ports 11434, 1234 and 8080.
          </li>
          <li>
            Say what you found and which programs suit it. Let the person choose the models, and which languages they
            need to understand. Ask before you install programs or download models.
          </li>
          <li>
            Keep the models on 127.0.0.1. Only the gateway has to be reached from elsewhere, and it lets nobody in
            without the link.
          </li>
          <li>
            Without a terminal to type in, <b>setup</b> asks nothing and takes what it finds. So say everything. What
            the models are called is in <code>curl http://127.0.0.1:PORT/v1/models</code>. The speech programs that load
            one file take any name.
            <Command>{`~/.local/bin/sooth-gateway setup --name "Desk" --address desk.example.com:7717 \\
  --speech-url http://127.0.0.1:8080/v1 --speech-model MODEL \\
  --text-url http://127.0.0.1:11434/v1 --text-model MODEL`}</Command>
            The address is where the person’s devices find this computer. Leave it out to use its Tailscale name. Keys
            for the models, if they need any, go in <code>SOOTH_SPEECH_KEY</code> and <code>SOOTH_TEXT_KEY</code>.
          </li>
          <li>
            <b>setup</b> shows the link the first time. It’s a secret: give it to the person and nobody else, and don’t
            open or save it. Only they can connect it, where they’re signed in. If you shouldn’t see it, have them run{" "}
            <code>~/.local/bin/sooth-gateway link</code> themselves. That makes a new one and ends the old one.
          </li>
          <li>
            On Linux without systemd, such as in a container, <b>setup</b> says that it can’t keep the gateway running.
            Then run <code>~/.local/bin/sooth-gateway serve</code> in the background with whatever starts programs
            there, the same way as the models. Its log is what it prints.
          </li>
          <li>
            Run <code>~/.local/bin/sooth-gateway check</code> three times. Each has to end without a complaint, with a
            text that says Friday and not Thursday. If it doesn’t, the text model isn’t good enough: say so, and let the
            person choose another.
          </li>
          <li>
            You’re done when the models and the gateway come back after a restart, and the person has opened the link
            and dictated something. The log says <code>take_result</code> then.
          </li>
        </ol>
      </Section>
    </Screen>
  )
}
