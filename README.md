<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lh_banner_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/lh_banner_light.png">
    <img src="docs/assets/lh_banner_light.png" alt="LearnHarness" width="640">
  </picture>
</p>

<p align="center"><strong>An agent harness for learning.</strong></p>

<p align="center">
  <a href="https://learnharness.ai">Download</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/amosblomqvist/learnharness/issues">Issues</a> ·
  <a href="https://discord.gg/5tCHHQEB2e">Discord</a>
</p>

> **This is a modified version of LearnHarness by Diego Aguilar, with some custom features of his own** (for example, [Oratio](https://oratio-xi.vercel.app) or a local whisper.cpp server as a dictation provider). It is a fork of the original project by [Amos Blomqvist](https://github.com/amosblomqvist/learnharness) and stays under the same [AGPL-3.0](LICENSE) license. Everything below describes the original project unless noted.

LearnHarness uses AI agents to plan and teach lessons from your current understanding to your goal. It builds a detailed picture of what you understand and how you reason. That picture is updated as you learn.

Instead of just giving you an explanation, it uses your answers and thinking to decide what you need next. Teaching builds understanding one reasoning step at a time. Practice makes it usable. A persistent knowledge graph carries it across sessions.

![LearnHarness teaching session](docs/assets/teaching-session.png)

## How it works

1. **Measure.** Before teaching, the agent finds where your understanding ends on each part the lesson depends on. Your answers, confidence, and thinking show it where to start.
2. **Plan.** It works out a dependency map from that starting point to your goal. You can see the plan, and the lesson adapts when your understanding turns out different.
3. **Teach.** Each step builds on something you already understand. You predict, get an explanation, and check your understanding. Confusions are repaired before anything is built on them. The aim is for the goal to feel obviously true, not merely familiar.
4. **Practice.** Separate sessions pose varied problems that require the right knowledge to come to mind without being named first. Problems and hints adapt to your reasoning.

**Think out loud.** The thinking fields let you explain your reasoning, uncertainties, and reactions in your own words. This is how the agent gets a detailed picture rather than just a record of right and wrong answers. You can type or use dictation.

**Bring your files.** In the desktop app, attach PDFs, photos, or any other file with the paperclip, or drag them in. The file stays where it is: the message carries its path, and the agent reads it from there.

The agent can also research questions in the background, create visual explanations, show your own images in the lesson and mark them up with arrows and labels (including figures it crops straight out of your PDFs, such as lecture slides), and build interactive demonstrations.

## Knowledge that carries forward

What you are taught accumulates as propositions and reasoning chains: individual claims and the premises that lead to them. The graph shows this structure, with links back to the source sessions. You can also import notes.

Future teaching sessions can read the graph instead of starting from scratch. Practice sessions can draw their material from it. It stores the ideas and their connections, not ratings of your ability.

![LearnHarness knowledge graph](docs/assets/knowledge-graph.png)

## Download and get started

**[Download from learnharness.ai](https://learnharness.ai)** · [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases)

- **macOS (Apple Silicon):** signed and notarized DMG. Drag the app to Applications.
- **Windows (x64):** run the installer. It is currently unsigned; Windows may show an “unknown publisher” or SmartScreen warning.
- **Linux (x64):** make the AppImage executable and open it, or install the Debian/Ubuntu `.deb`.

Choose your models, then start a session with what you want to understand. You can use provider API keys, supported subscription connections in the desktop app, an installed [Claude Code CLI](docs/claude-code.md), or a [custom OpenAI-compatible endpoint](docs/custom-providers.md), including a local model server. Optional dictation and web search use separate service keys. Web research can use a Tavily, Brave, Exa, Firecrawl, or Ollama key in Settings → Providers → Search. Ollama search uses its hosted service, not a local model server.

See [Getting started](docs/getting-started.md) for model setup, dictation, files, and notes imports, and [context, caching, and costs](docs/compaction-accounting.md) for advanced cache preferences.

All three platforms support in-app updates.

## Your keys, your data

- **Your keys and models.** No LearnHarness subscription or markup. Billing depends on your provider, CLI configuration, subscription, or local setup. The live cost meter estimates known API costs, not subscription, CLI, or custom-endpoint charges.
- **Local storage.** Your chats, graph, settings, and API keys live on your machine. Learning records are plain files you can inspect.
- **External services.** Models run through your configured providers. Model requests send the context needed for the task; web research and dictation also contact external services. Local storage does not mean offline processing.
- **Inspectable behavior.** System prompts are visible and editable. The app is open source under the AGPL-3.0 license.

## Development and support

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm test           # fixtures and fake providers
```

See the [documentation index](docs/README.md) for all guides, [development](docs/development.md) for setup and checks, [architecture](docs/architecture.md) for the runtime, [keyboard shortcuts](docs/keyboard.md), [themes](docs/themes.md) for the theme file format, and [desktop builds and releases](docs/desktop-release.md).

For trusted local plugins, start with the [authoring guide and capability map](docs/plugin-authoring.md). It links the question, practice-problem, submission, view-context and UI contracts. Use [`examples/plugins/`](examples/plugins/) for small runnable templates, [`plugins/`](plugins/) for feature source projects, and the [host architecture](docs/plugin-architecture.md) for internals.

Questions, bug reports, and feature requests: [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues).

Security vulnerabilities: report privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## Launch with your own data

`lanzar.sh` starts the web version against your own data and credentials, running it like an application, so you don't have to set environment variables by hand:

```bash
./lanzar.sh        # then open http://localhost:3000
```

It runs the **production build**: the first time (and again only after the code changes) it compiles the app, which can take a couple of minutes; every other launch is up in about a second and screens open instantly. It reads your sessions, settings and keys from `DATA_ROOT`, which must contain a `data/` folder and an `auth.json` file. The default is `~/pruebas/learnharness-datos-copia`, a copy kept outside the repository. The script holds only paths, never keys, and your data is never committed.

| Option | Example |
| --- | --- |
| Force a rebuild | `./lanzar.sh --rebuild` |
| Development mode (compiles each screen on first visit; for hacking on the code) | `./lanzar.sh --dev` |
| See what it would do, without doing it | `./lanzar.sh --simular` |
| Use the data of the installed desktop app (quit the app first) | `DATA_ROOT="$HOME/Library/Application Support/LearnHarness" ./lanzar.sh` |
| Use another port | `PORT=3001 ./lanzar.sh` |

**Disk space.** In production mode the launcher keeps the folder small: whatever is only needed to *build* (the build cache, the desktop "standalone" copy, the development cache and the plugins' own dependencies) is generated when a build is needed and deleted before the app starts, and again when you stop it. If nothing has to be rebuilt, those folders simply stay empty. The trade-off is that a rebuild is slower and re-downloads the plugin dependencies (it needs internet). `--dev` keeps what development mode needs.

On a fresh checkout it installs the dependencies first. It refuses to start if the port is already in use. Stop it with `Ctrl+C`.

Under the hood it sets `LH_DATA_DIR` and `LH_AUTH_FILE` and runs `npm run build` (only when needed) and `npm start`; see [development](docs/development.md) for what those variables do. The build runs without your data variables, so compiling never touches your data. Prefer working on a **copy** of your data folder: the app writes to it, and the installed app and the web version should not use the same folder at the same time.

### Dictation with Oratio

In **Settings → Providers → Dictation**, choose **Oratio** as the provider. In *Server* mode it uses your hosted Oratio (default `https://oratio-xi.vercel.app`) with an API token; in *Local* mode it uses a whisper.cpp server, for example:

```bash
whisper-server -m ggml-small-q5_1.bin --host 127.0.0.1 --port 2022 --convert --tmp-dir /tmp -l auto
```

See [getting started](docs/getting-started.md#dictation) for details.

## License

[AGPL-3.0](LICENSE)

The app is free and open forever. If we ever charge for anything, it will be for convenience — managed keys, hosting — never for features you can run locally.
