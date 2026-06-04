# 🐕 Dog LLM

A **self-hosted, local-first AI workspace** desktop app — inspired by
[Odysseus](https://github.com/pewdiepie-archdaemon/odysseus), packaged with
Electron so it builds to a **`.exe` on Windows** and a **`.app` on macOS**.
Everything stays on your machine; the app only talks to your own local
[Ollama](https://ollama.com) server (plus the web, when you use agent tools).

## Features

- **💬 Chat** — multi-conversation chat with streaming responses, model switching,
  markdown + code rendering, persistent history, system prompt.
- **🛠 Agent mode** — flip the toggle in the chat bar and the model can use tools
  in an autonomous loop: **web search, web fetch (read pages), memory search/save,
  date/time, and a calculator**. Each tool call is shown as an expandable step.
  Works with native tool-calling models *and* falls back to parsing inline JSON
  tool calls for models that don't support native function calling.
- **🔬 Deep Research** — plans sub-questions, searches the web, reads the top
  sources, and synthesizes a **cited Markdown report** — with live progress.
- **⚖️ Model comparison + 🙈 blind testing** — send one prompt to two models and
  stream both answers side by side. Blind mode hides which model is which until you
  vote, then reveals the winner and keeps a local **win-rate leaderboard**.
- **🧠 Memory / RAG** — long-term memory embedded locally with Ollama
  (`nomic-embed-text` by default) and recalled by *meaning* (cosine similarity).
  Relevant memories are auto-injected into chats; agents can read & write memory.
- **📄 Document RAG** — index your Notes/Documents ("Index for AI") into a local
  vector store; relevant excerpts are auto-added to chats and the agent gets a
  `document_search` tool.
- **🔌 MCP servers** — connect [Model Context Protocol](https://modelcontextprotocol.io)
  servers (stdio) to give Agent mode extra tools; their tools are merged into the
  agent's toolset automatically.
- **📆 CalDAV sync** — two-way sync the Calendar with Radicale / Nextcloud / iCloud /
  Fastmail.
- **🖼️ Image editor** — open/drop an image, adjust brightness/contrast/saturation/
  blur/grayscale, rotate/flip, export PNG, and **describe it with a local vision
  model** (llava / minicpm-v / gemma3).
- **✉️ Email** — read your inbox over **IMAP**, AI-summarize messages, and compose
  & send over **SMTP** (with AI drafting). Credentials stored locally.
- **📅 Calendar** — local month-view calendar; add events manually or by **natural
  language** ("dentist next Tuesday 3pm") parsed by a local model.
- **📦 Cookbook** — browse installed models, one-click pull any Ollama model with
  live progress, delete models, hardware overview, and **hardware-aware model
  recommendations**: detects your CPU/RAM/GPU (VRAM) and ranks popular models from
  most to least compatible — *runs fast on your GPU → runs great → runs OK → tight
  fit → won't fit* — with a ★ best pick. You can also just ask in Agent mode
  ("which models can I run?") and the `recommend_models` tool answers from your specs.
- **📒 Notes** — a plain, distraction-free notepad (Apple-Notes style): a list of
  notes that auto-title from the first line, single writing surface, autosave.
- **📝 Documents** — markdown editor with live split-pane preview, AI assist, export.
- **✅ To-do lists** — built into Calendar: checkable tasks with optional due dates
  that also show on the month grid; overdue tasks are flagged.
- **⚙️ Settings + persistence** — Ollama URL, default + embedding model, system
  prompt, memory toggle, agent step limit, email credentials. All data stored locally.

## Prerequisites

1. **[Ollama](https://ollama.com/download)** installed and running.
2. A chat model and an embedding model. From inside the app's **Cookbook** tab, or:
   ```
   ollama pull llama3.2          # or qwen3, qwen2.5-coder, etc.
   ollama pull nomic-embed-text  # required for Memory/RAG
   ```
   > Agent mode works best with tool-calling models (qwen3, qwen2.5-coder, llama3.1+).

## Run from source

```powershell
npm install
npm start
```

## Build the desktop apps

The app is configured for cross-platform packaging via **electron-builder**. After
each build, a postbuild step copies the launchable artifacts up to the **project
root** (so the latest build is always sitting right there, not buried in `dist/`).

```powershell
npm run dist:win    # Windows — produces all three of:
                    #   DogLLM-Portable-<version>.exe  ← single self-contained .exe, just double-click & run
                    #   Dog-LLM-Setup-<version>.exe    ← NSIS installer (Start Menu + desktop shortcut)
                    #   Dog-LLM-<version>.zip          ← zipped app folder (unzip → run "Dog LLM.exe")
npm run dist:mac    # macOS .app/.dmg (run ON macOS)
npm run dist:all    # both
```

**Hand this to a user:** `DogLLM-Portable-<version>.exe` is fully self-contained
(Electron + Node + all app code & dependencies bundled inside). They just double-
click it — no install. The only things it does *not* include are **Ollama** and the
**LLM models**, which the user installs separately (see Prerequisites).

> **Why `.app` builds need macOS:** Apple's app format and code-signing tooling
> only run on macOS. To produce *both* artifacts automatically on every change,
> this repo ships a **GitHub Actions workflow** (`.github/workflows/build.yml`)
> that builds the Windows `.exe` on `windows-latest` and the macOS `.app`/`.dmg`
> on `macos-latest` for every push and tag — see below.

### Auto-build on every feature change

Push to GitHub and the workflow builds both installers and uploads them as
artifacts (and to a Release when you push a `v*` tag):

```powershell
git tag v0.2.0
git push origin v0.2.0
```

### Windows build troubleshooting

If `npm run dist:win` fails with *"Cannot create symbolic link … libcrypto.dylib"*,
it's electron-builder trying to extract macOS code-signing symlinks without
privilege. Either enable **Windows Developer Mode** / run the terminal as admin,
or pre-extract the cache once (the 2 symlink errors are harmless for Windows):

```powershell
$c="$env:LOCALAPPDATA\electron-builder\Cache\winCodeSign"
& "node_modules\7zip-bin\win\x64\7za.exe" x -y "$c\*.7z" "-o$c\winCodeSign-2.6.0"
```

## Where is my data?

- Windows: `%APPDATA%\Dog LLM\data\`
- macOS: `~/Library/Application Support/Dog LLM/data/`

Contains `settings.json`, `conversations/`, `notes/`, and `memory.json`.

## Architecture

```
main.js      Electron main — window, Ollama HTTP/streaming, embeddings, IPC
preload.js   contextBridge — the only API the UI can reach
store.js     JSON persistence (settings / conversations / notes / events)
rag.js       local vector stores: MemoryStore + DocStore (cosine similarity)
web.js       web search (DuckDuckGo) + page fetch/read
tools.js     agent tool definitions + executors (incl. document_search)
agent.js     agentic tool-use loop over Ollama function calling (+ MCP tools)
research.js  deep-research orchestrator (plan → search → read → synthesize)
mail.js      IMAP read + SMTP send (imapflow / nodemailer / mailparser)
mcp.js       Model Context Protocol manager (stdio servers → agent tools)
caldav.js    CalDAV sync (tsdav) with inline ICS parse/build
renderer/    index.html · styles.css · markdown.js · app.js
```

## Roadmap

Blind document collections, MCP over HTTP/SSE, recurring-event support in CalDAV,
agent skills, mobile companion.

MIT licensed.
# DogLLM
