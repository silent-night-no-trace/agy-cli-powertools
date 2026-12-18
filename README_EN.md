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
- **In-Conversation Context & Cache Hints (`agy-pt hook`)**
  - Integrates with native `agy` CLI `hooks.json` (`PostInvocation` + `PreInvocation`) using empty `systemMessage` + `metadata.user_markdown` — **zero model context token overhead**.
  - Supports `summary` (compact one-line status per completed request) and `alert` (notify only on context thresholds, cache drops, or routing switches), deduplicated per request and automatically skipping desktop sessions.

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
# Usage, token & cost analytics
agy-pt stats --today --by-project
agy-pt stats --week --currency USD
agy-pt stats --all --source all --by-project

# Session context & per-request details
agy-pt session --list
agy-pt session --requests

# Multi-account management & safe switching
agy-pt account status
agy-pt account save main --note "Primary"
agy-pt account add work --note "Secondary"
agy-pt account list
agy-pt account switch main

# In-conversation context & cache hint hook
agy-pt hook test
agy-pt hook enable --mode summary --warn 70 --critical 85
agy-pt hook enable --mode alert --warn 75 --critical 88
agy-pt hook disable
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
