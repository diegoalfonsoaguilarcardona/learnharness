# Getting started

Download LearnHarness from [learnharness.ai](https://learnharness.ai) or [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases). For running from source, see [Development](development.md).

## Connect models

Open **Settings → Providers** and configure a connection:

- **Provider API keys:** use your own account and pay that provider's rates.
- **Subscription connections:** ChatGPT, GitHub Copilot, and Grok use their respective sign-in flows and account limits. They do not silently fall back to API-key billing.
- **[Claude Code](claude-code.md):** use a separately installed and authenticated CLI. Its own configuration controls routing and billing; this is not a subscription-only guarantee.
- **[Custom endpoint](custom-providers.md):** connect one OpenAI-compatible server, including a local model server. LearnHarness does not install or download models.

Choose **Strong**, **Cheap**, and **Vision** models in Settings. There are no factory model selections. New sessions start with Strong; background roles use their assigned slots or role overrides. A model selected inside an existing session belongs to that session and does not change background-role choices.

Optional web search supports Tavily, Brave, Exa, Firecrawl, and hosted Ollama search; configure a key for the engine you want to use. Research can still fetch known URLs without a search key. Dictation has its own service key below.

## Start a session

Choose **Teach** and describe what you want to understand. The agent probes your starting point, presents a plan, and teaches through explanations and checks. Reply naturally to accept or revise the plan.

Use the thinking fields to explain your reasoning, uncertainty, or reaction—not only your selected answer. You can type or dictate. Your confidence is self-reported, not an independent assessment.

Choose **Practice** for problems rather than a lesson. Start from selected graph material or describe material directly. Submit your thinking as you work; the model's committed solution is revealed when the problem concludes. Use **Next problem** when ready to continue.

Sessions are saved locally, including earlier messages when context is compacted. The [keyboard guide](keyboard.md) covers submission, focus, question controls, and cancellation.

## Dictation

Pick the speech-to-text engine under **Settings → Providers → Dictation → Provider**. The language row applies to both engines; **Multilingual** supports automatic recognition and mixed-language speech.

**Deepgram** (default)

1. Create a [Deepgram API key](https://console.deepgram.com/) with the **Member role or higher**, required for [short-lived token minting](https://developers.deepgram.com/reference/auth/tokens/grant).
2. Add it under **Settings → Providers → Dictation**.

Audio streams from your browser directly to Deepgram using a short-lived token. A `403 Insufficient permissions` error while obtaining that token can mean the key's role is insufficient.

**Oratio** (your own Whisper service)

Choose **Oratio**, then a mode:

- **Server**: your hosted Oratio (`POST /api/whisper`), default `https://oratio-xi.vercel.app` (editable). Add one of its API tokens (the token row appears only in this mode).
- **Local**: a whisper.cpp server, default `http://127.0.0.1:2022`. No token. Start it with `whisper-server -m ggml-small-q5_1.bin --host 127.0.0.1 --port 2022 --convert --tmp-dir /tmp -l auto`; `--convert` (needs ffmpeg) lets it read the recorded webm audio.

Oratio records opus/webm, cuts it into chunks of about 8 minutes (Vercel caps request bodies at 4.5 MB) and transcribes them in order, so a dictation can be as long as you like. Unlike Deepgram, text appears when you stop rather than while you speak. Audio goes through the LearnHarness server, so the token never reaches the browser. A missing token or an unreachable local server is reported when you start dictating.

Then, either way: use the microphone or **Mod+D** to start and stop. Review the text before sending. **Esc cancellation discards the pending transcript**; stop normally to keep it.

## Tutor voice

Switch on **Tutor mode** in the strip above the message box. After each round, a short **friendly tutor** turns what was just taught (the lesson text, the question waiting for you, anything it built) into a few spoken sentences, in the language of the lesson, and reads them aloud with your system's voices (on macOS, the installed system voices; nothing to configure).

- The strip shows the latest summary with **Play / Pause, Replay and Stop**. Only summaries that arrive while the page is open play by themselves; opening an old session never starts talking.
- **Starting to dictate silences the voice at once**, so you can answer over it.
- The summary never reveals the answer to a question that is waiting, and it is stored beside the session, not inside it: the tutor model never sees these summaries.
- It costs one extra, short model call per round, which is why it is off by default. It uses your **Cheap** model slot (there is a `friendlyAgent` role for a per-role override).
- If no Cheap model is configured, or the call fails, the round simply has no spoken summary; nothing else is affected.

### Better voices

The system voices are the default. Under **Settings → Providers → Tutor voice** you can pick a nicer one, and **Test voice** plays a sample in your language so you can hear it before relying on it:

- **Kokoro (local, free, offline):** run a [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) server, for example `docker run -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu` (check its README for the current image and for GPU/Apple-silicon options). The URL defaults to `http://127.0.0.1:8880`. Leave **Kokoro voice** empty to pick one automatically from the summary's language (English, Spanish, French, Italian, Portuguese, Hindi, Japanese and Chinese; any other language uses the system voice).
- **Gemini (cloud):** uses your **Google (Gemini) API key**, the same one you add under Providers for Google models. Pick one of the 30 voices (default *Sulafat*, "warm"); the model defaults to `gemini-3.8-flash-tts` and is editable because Google renames these often. The audio language is detected from the text. A summary costs a small fraction of a cent; check Google's current pricing (it is due to change on 1 January 2027) and free-tier limits.

Everything goes through the LearnHarness server, so the Google key never reaches the browser. If the chosen voice can't be used (server down, missing key, unsupported language, the browser blocks autoplay), that summary is read with the system voice and the strip says why, so you always hear something.

## Use local files in a session

In the desktop app, use the paperclip's **Files** or **Folder** choice, or drag files/folders into the content area, to insert their local paths. Files supports any file type and multiple selections; Folder attaches one directory path, including an empty folder, without expanding or reading its contents. Newly picked or dropped known folders get a trailing directory separator so their Folder icon survives saved messages and reloads; files stay unchanged. Older unmarked paths are not retrospectively classified. The agent can then locate/read supported content on the machine running LearnHarness under the existing file-access guards; attaching a path does not grant permissions. This is **not an upload**: originals stay where they are. Ordinary browsers cannot expose these local paths through the picker or drag-and-drop; you can paste a full path instead.

The teacher can show a local raster image or request an annotated visual based on it. It can also annotate a figure on a page of a local PDF, such as a diagram on a lecture slide: the visual maker crops the figure from that page itself, so you don't have to screenshot it. Displayed/annotated pictures are saved as session-owned snapshots, so those saved results no longer depend on the original file. This does not snapshot every file attachment. Offline regression tests cover snapshot/payload behavior, not the quality of model-generated annotations.

File tools are read-only but have broad filesystem access under the server's user; they are not confined to a selected folder. The sensitive-path guard blocks known credential/private locations, not all sensitive content. Review what you make available: file content read by an agent may be sent to its configured model provider. See [file-access boundaries](architecture.md#file-access-and-external-services).

## Extract into the graph

For lessons, attach material to a session instead. Use the graph's **Extract files… → Files** or **Folder** picker for Markdown, plain text, or PDFs. This is a separate import flow, not the session's path attachments. Extract files accepts `.txt`, `.md`, `.markdown`, `.rst`, `.org`, `.adoc`, `.tex` and `.pdf` (any letter case); other extensions are turned away with a short message. Each supported file is uploaded for processing; folders organize imported sources.

- Files are limited to **25 MiB each**. Imports queue independently, with up to three files in flight.
- Within the accepted extensions, PDFs are recognized by their `%PDF-` header and converted locally, without OCR. Image-only pages are skipped and counted; scanner text can be inaccurate. Check the import's notices.
- Other files are read as UTF-8. A zero byte in the first 8 KiB causes rejection before source registration or model calls. This catches many binary files renamed to `.txt`, but is not complete binary detection; UTF-16 text is not decoded correctly and is often rejected. Save text as UTF-8.
- Imported text then goes through model-based proposition/chain extraction. Local PDF conversion does not make the whole import offline.
- Completed chunks survive later failures. Retry is explicit and reprocesses the file; unchanged content is not automatically skipped. The file queue does not survive a page reload.

The graph stores propositions and reasoning chains with source provenance, **not mastery scores**. A proposition's presence is not proof that you understood or retained it. Automatic session extraction can be disabled independently of graph rendering.

## Data, privacy, and usage

Chats, graph records, settings, and credentials live on your machine. Packaged desktop data normally lives under:

| OS | Learning-data folder |
| --- | --- |
| macOS | `~/Library/Application Support/LearnHarness/data` |
| Windows | `%APPDATA%\LearnHarness\data` |
| Linux | `$XDG_CONFIG_HOME/LearnHarness/data`, or `~/.config/LearnHarness/data` |

API-key files sit beside `data`, not inside it. They are plaintext with restrictive file permissions, not an encrypted vault. Keep complete profiles private; do not share credential files or raw debug captures in bug reports.

**Local storage does not mean local-only processing.** Configured models, subscription/CLI services, web research, and dictation can receive content. A local custom model is a separate setup choice, not an offline guarantee for other enabled services.

Click the context/cost row beneath the composer for Session stats. Dollar figures estimate known API costs; subscription, CLI, and custom-endpoint usage are not treated as free. See [context, caching, and costs](compaction-accounting.md) for the details.

Packaged apps support updates under **Settings → General**. Development builds do not run the updater. Report problems through [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues), with reproduction steps and the app/OS version rather than private learning records or keys.
