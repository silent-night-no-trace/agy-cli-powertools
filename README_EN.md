# Agy CLI Powertools (`agy-pt`)

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a" height="20" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933" height="20" alt="Node.js >= 22.13" />
  <img src="https://img.shields.io/badge/Dependencies-0-2563eb" height="20" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-475569" height="20" alt="Platform" />
</p>

<p><a href="README.md">简体中文</a> | <strong>English</strong> | <a href="docs/CLI_POWERTOOLS.md">Detailed Guide (ZH)</a> | <a href="docs/MAINTAINING.md">Maintaining &amp; Releasing (ZH)</a></p>

**Lightweight enhancement toolkit for Antigravity CLI (`agy`)** — zero third-party dependencies, providing usage/token/cost analytics, session context inspection, safe multi-account switching, and inline in-conversation context/cache hints.

> **Upstream Attribution**: This project is developed based on **[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)** (MIT License). While the upstream project targets the Antigravity Desktop (Electron) client, this repository strips out desktop UI, Sidecar, and multi-language frontend bundles, retaining only the core parsing, pricing, and OS credential vault modules (`lib/`) to focus purely on `agy` CLI.

---

## Features

- **Usage, Token & Cost Analytics (`agy-pt stats`)**
  - Parses local `~/.gemini/antigravity-cli/` session databases and logs in read-only mode across `today`, `24h`, `week`, `30d`, `month`, and `all`.
  - Reports requests, Input / Cache Read / Output / Thinking tokens, cache hit rate, estimated cost, cache savings, TTFT, and model/project breakdowns (`--by-project`, `--currency`, `--source cli|app|all`, `--json`).
- **Session Context Inspection (`agy-pt session`)**
  - Displays context window progress bar, usage percentage, category breakdown (Chat Messages, Tools, System Prompt, Skills, Subagents), cache-drop anomaly detection, model routing switches, and per-request telemetry (`--requests`).
- **Safe Multi-Account Switching (`agy-pt account`)**
  - Reuses the OS credential vault (macOS Keychain / Windows Credential Manager / Linux Secret Service) and shares `accounts.json` slots with desktop Powertools.
  - Safely backs up the active account, guards against active `agy server` turns, stops `agy server` before swapping keychain credentials (preventing stale language-server overwrite), restores the target slot, restarts `agy server`, and verifies login state.
- **Native In-Window `agy` Integration (`agy-pt plugin install`)**
  - Registers a native plugin under `~/.gemini/config/plugins/agy-cli-powertools/` so you never have to leave the `agy` window:
  - **Zero-Token `:pt` Shortcuts**: Type `:pt stats`, `:pt session`, `:pt account list`, or `:pt hook mode alert` directly in the `agy` input box. Intercepted on `PreInvocation` before the model is called, rendering Markdown tables inline in milliseconds with **zero model token cost**.
  - **Automatic In-Conversation Context & Cache Hints**: Uses native `hooks.json` (`systemMessage: ""` + `metadata.user_markdown`) for live per-turn context usage, cache hit rate, and turn cost with zero context overhead.
  - **Natural-Language Queries (Bundled Stdio MCP + Skill)**: Ask "how many tokens did I spend today?" inside `agy` and let the agent query local `pt_*` MCP tools directly.

---

## Quick Start

### Requirements
- `agy` CLI installed and signed in
- Node.js `>= 22.13` (no `npm install` required; zero external dependencies)

### Installation

```bash
# Option 1: Install globally from npm (recommended; macOS / Linux / Windows)
npm i -g agy-cli-powertools

# Option 2: Run without installing (great for trying stats / session)
npx agy-cli-powertools stats --today

# Option 3: Install latest main directly from GitHub
npm i -g github:silent-night-no-trace/agy-cli-powertools
```

> Note: If you plan to enable the persistent in-conversation hook (`agy-pt hook enable`), install globally (Option 1 or 3) so the hook script path remains stable across `npx` cache cleanups.

### Usage Examples

```bash
# 0. One-command integration inside the agy window (recommended)
agy-pt plugin install

# Then type directly inside agy (zero model tokens):
#   :pt stats --today --by-project
#   :pt session --requests
#   :pt account list
#   :pt hook mode alert

# Or run from any external terminal:
agy-pt stats --today --by-project
agy-pt session --requests
agy-pt account status
agy-pt account save main --note "Primary"
agy-pt account switch main
```

---

## Syncing Core Modules from Upstream

To pull updated model enums, protobuf parsers, pricing tables, or credential vault fixes from [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) and automatically run the test suite:

```bash
npm run sync:upstream
```

---

## Credits & License

- Upstream project: **[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)**
- License: [MIT License](LICENSE)
