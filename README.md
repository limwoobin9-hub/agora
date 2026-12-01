# Agora

Agora is a personal AI group messenger. Open a room, add participants with different roles, and let them respond to one another. The first run includes a scripted local demo with Atlas, Sage and Nova. Every simulated message is marked **MOCK**.

## Run locally or in Codespaces

Use a current Node.js 24 LTS release and npm. The repository includes a Node 24 dev container that runs `npm ci` and forwards port 3000. Keep the forwarded Codespaces port **Private**. Open it from the **Ports** view after starting the server.

```sh
npm ci
npm run dev
```

The same command starts React/Vite and the Node server. Locally, open `http://127.0.0.1:3000`. Development serves current sources through Vite middleware. Reload the page after frontend edits and restart the process after backend edits.

```sh
npm run lint          # TypeScript checks for the app and tests
npm test              # Unit, API, persisted-state and fake-provider tests
npm run build         # Production browser assets and Node server
npm run start         # Serve the production build
npx playwright install chromium
npm run test:browser # Run against an isolated, in-memory production server
```

With an existing Chromium installation, use `AGORA_CHROMIUM_PATH=/path/to/chromium npm run test:browser`. Set `AGORA_SCREENSHOTS` to a writable folder to retain browser captures.

### Your workspace

- Start a room with **New room**. Choose its purpose and add people from **Participants**. A participant can be reused from another room or saved as a preset.
- **Enter** sends and **Shift+Enter** adds a line. Type `@` to choose a speaker, use the recipient selector to order specific speakers, or reply to a message. **Ctrl+K** or **⌘K** searches rooms and messages. **Ctrl+/** or **⌘/** focuses the composer.
- Access edits, branching, deletion, exports and regeneration from the room or message menu. A branch copies messages through the selected point with fresh IDs.
- **Session** shows conversation controls. Pausing lets the current group finish and holds later turns. **Stop generation** cancels the room job. Sending a new prompt cancels any unfinished run in that room. Regeneration starts a new, explicitly requested run from the source prompt.
- Put limits on both the room and its participants. The initial cap is four model calls per user turn, and automatic follow-ups are off. Context compaction keeps recent messages and bounded excerpts. Usage shows real call attempts and provider-reported tokens when available. Manual regeneration has its own call budget.
- **Settings** downloads an Agora JSON backup, imports room copies, or replaces the workspace from a backup. Room menus export Markdown and JSON. SQLite lives at `.agora/agora.sqlite` by default. Provider credentials are never part of exports. Restoring a backup requires renewed consent to turn real connections back on.
- Attach up to three files of at most 1.5 MB each. Text, common source files, CSV, JSON and Markdown are sent as bounded text. For PDF extraction, install the OS package `poppler-utils` and restart Agora. PDFs use selectable text from up to 20 pages. Image attachments are retained and displayed locally. Transfer depends on the provider and selected model. External Markdown images load only when you select **Load image**.

## Providers

Real connections start disabled. Enable one in **Providers**, confirm eligibility and allowed usage, save it, then test the connection. Choose a discovered model in **Edit participant**. List non-default model tiers explicitly if you want AutoRouter to select among different performance tiers. A fixed model or reasoning level takes precedence only when supported by the configured provider. Models are discovered dynamically or configured for a custom gateway.

| Provider | Connection | Model discovery and features |
| --- | --- | --- |
| Mock | Built-in, local | Streams scripted examples. Simulates network, timeout, auth and quota errors. No real token counts. |
| OpenAI Codex | Official Codex App Server over stdio | ChatGPT sign-in, model and reasoning catalog, ephemeral read-only conversation turns, reported token usage and rate limit information when available. Text only. |
| OpenAI | Official Chat Completions API | `OPENAI_API_KEY`. Optional API charges. Images on supported models. |
| Anthropic Claude | Official Messages API | `ANTHROPIC_API_KEY`. Optional API charges. Images on supported models. |
| Google Gemini | Official Generative Language API | `GEMINI_API_KEY`. Optional API charges. Images on supported models. |
| DeepSeek | Official compatible Chat Completions API | `DEEPSEEK_API_KEY`. Optional API charges. Text. |
| Qwen | DashScope international compatible API | `DASHSCOPE_API_KEY`. Optional API charges. Text. |
| Ollama | Official local Ollama HTTP API | Loopback endpoint, default port 11434. Text. The Ollama daemon and model must already be running. |
| OpenAI-compatible / Custom | Chat Completions compatible gateway | Configure the base URL and optional gateway-specific key with `AGORA_COMPATIBLE_API_KEY` or `AGORA_CUSTOM_API_KEY`. Text. |

Claude, Gemini, DeepSeek and Qwen entries use independent API access. Agora does not automatically borrow a consumer subscription for any of these endpoints. HTTP providers use their model default reasoning parameters. For catalog model IDs that include several capabilities, choose a model documented to support chat and any image input you want to use.

### Codex subscription sign-in

Use an account and plan eligible for Codex under OpenAI’s current terms, including the applicable minimum age and any required parent or guardian permission. Leave the provider disabled if your account is ineligible or usage is unavailable.

1. Install the current official Codex CLI from the [Codex CLI documentation](https://developers.openai.com/codex/cli/). The test suite does not require this CLI.
2. From the Agora repository root, pin the CLI login to the dedicated local directory used by Agora:
   ```sh
   mkdir -p .agora/codex
   CODEX_HOME="$PWD/.agora/codex" codex login --device-auth
   CODEX_HOME="$PWD/.agora/codex" codex login status
   ```
3. Complete sign-in in the browser. Use the instructions in the official [Codex authentication documentation](https://developers.openai.com/codex/auth/) if account settings affect the supported sign-in flow.
4. Start Agora and enable **OpenAI Codex** in **Providers**. The connection check reports the official App Server result and selectable models. To use an existing dedicated CLI session, set `AGORA_CODEX_HOME` to its directory. Configure `AGORA_CODEX_BIN` for a non-default executable location.

Agora invokes the installed binary without a shell, starts each generation in an ephemeral thread and temporary empty directory, requests read-only sandboxing, disables shell, plugins, hooks, connectors, web search and browser use through the supported configuration, and declines tool approval requests. Use a dedicated standard Codex configuration with no MCP servers. An API-key-only Codex session is rejected. Agora never enables an API fallback or buys usage credits. It stops when the App Server reports the ordinary allowance is exhausted. If the official account interface does not report remaining usage, Agora displays it as unavailable.

### Deployment and secrets

Copy `.env.example` to `.env` for local overrides. For Codespaces, use repository Codespaces secrets for any API keys and keep the forwarding visibility Private. Agora binds to loopback by default. For an intentionally listening external interface outside Codespaces, set a strong `AGORA_ACCESS_TOKEN`, use username `agora`, and serve behind HTTPS. Explicitly allow any custom browser origin in `AGORA_ALLOWED_ORIGINS`. To use an approved custom gateway, set its exact origin in `AGORA_PROVIDER_ORIGINS` and its base URL in the provider editor.

## Project structure

- `src/` contains React screens, Markdown rendering and theme tokens.
- `server/` contains the Express API, SSE, SQLite migrations, call budgets, router, orchestration engine and provider adapters.
- `tests/` contains the API, unit, fake CLI and browser checks.
- [Design system](DESIGN.md) and [verification results](VERIFICATION.md) document the shipped interface and test coverage.
