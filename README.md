<h3 align="center">
  <img src="assets/icon.png" width="80" alt="Logo"><br><br>
  Token Tally
</h3>

<p align="center">
  Token usage, cost, and plan limits for <a href="https://paseo.sh">Paseo</a> coding agents
</p>

<p align="center">
  <a href="#providers">Providers</a>
  ·
  <a href="#screenshots">Screenshots</a>
  ·
  <a href="#install">Install</a>
  ·
  <a href="#settings">Settings</a>
  ·
  <a href="#data-access--limits">Data access</a>
  ·
  <a href="#development">Development</a>
  ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Paseo-%E2%89%A5%200.21.5-7253b9?style=flat-square" alt="Paseo 0.21.5 or later">
  <img src="https://img.shields.io/badge/providers-8-d94b2b?style=flat-square" alt="8 coding agent providers">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1b7d50?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  Reads local transcripts from <b>8 coding agents</b> on the daemon host,<br>
  so sessions run inside or outside Paseo are counted together.<br>
  Cost, tokens, project &amp; model drill-downs, custom pricing, and plan limits in one screen.
</p>

T3-parity additions in this fork:

- **Usage access prompt & settings** — chooses which agents may be read; nothing is scanned before the first answer. Per-agent toggles live in **Settings → Plugins → Token Tally → Usage access**.
- **Model filter** — include/exclude rules on original model IDs, applied before aliases (`Map to`), in **Settings → Plugins → Token Tally → Model filter**.
- **Pooled limits, deduplicated across machines** — the **Limits** tab pools accounts from every online Paseo host, merging the same account seen signed in on multiple machines.
- **CLIProxyAPI hubs & HTTP quota sources** — configure in **Settings → Plugins → Token Tally → Usage providers**; pools Codex, Claude, and Grok hub accounts (including Codex reset credits) and shows HTTP quota cards.
- **Reset credit redemption** — local Claude/Codex logins plus Codex reset credits through configured hubs.
- **In-chat limits** — run `/usage-limits` in a chat to append a live limits card without running the agent, and optionally enable **Settings → Plugins → Token Tally → Display → Usage limits in chat**.
- **Global `Mod+U`** — opens Usage from anywhere (rebindable in Settings → Shortcuts).
- **Breakdowns** — `Other` unsplit provider-reported cost, tokens split into Thinking / Other output, and model dialogs with Cost by speed (Fast/Ultrafast) and a Premium surcharge.
- **Default retention 92 days** (matching T3), with a **Show used percentages** display toggle.
- **Mobile-friendly Usage screen** using Paseo's cross-platform plugin UI (native home-screen widgets are not part of Paseo's plugin API).

<p align="center">
  <img src="assets/preview.png" alt="Token Tally Usage overview and Plan limits cards in dark theme">
</p>

## Providers

| Provider | Source | Notes |
| --- | --- | --- |
| **Claude Code** | Local JSONL transcripts (`$CLAUDE_CONFIG_DIR` or `~/.claude`, `extends: claude` provider homes, zerosub homes) | Includes limits for accounts Paseo does not report, and reset-credit lookup & redemption, on the **Limits** tab |
| **Codex** | Local rollouts (`~/.codex/sessions`, `archived_sessions`, `$CODEX_HOME`) | Includes reset-credit lookup & redemption via local `codex app-server` |
| **Antigravity** | Local SQLite conversations (`~/.gemini/*/conversations`, `~/.config/antigravity`) | Also reads T3 Code Antigravity profiles when present |
| **OpenCode** | Local SQLite DB & legacy JSON storage (`~/.local/share/opencode`) | Deduplicates across 1.x / 2.x schemas |
| **Pi** | Local JSONL sessions (`~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`) | Handles forks and nested session folders |
| **Grok** | Local sessions (`~/.grok/sessions`, `$GROK_HOME`) | Native parser, zero external dependencies |
| **Muse** | Local sessions (`~/.local/share/muse/sessions`, `$XDG_DATA_HOME`) | Native parser, zero external dependencies |
| **Cursor** | Cursor Dashboard API (`api2.cursor.sh`) | Uses existing local Cursor login; Cursor stores no local token logs |

Worktree-aware project attribution inspects workspace `.git/config` and `~/.ssh/config` so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project.

## Screenshots

**Usage overview** across Cost, Tokens, and Limits, with a switchable **Line / Bar** multi-provider trend chart, cache savings, type breakdown, inline breadcrumb filters, and container-responsive **Model / Project / Hour (Day)** breakdowns:

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/overview-dark.png">
    <img src="assets/overview-light.png" alt="Token Tally Usage overview showing 30-day cost trend chart with Line/Bar toggle, provider totals, cache savings, and breakdown donut">
  </picture>
</p>

**Project & Model donut breakdown** with bidirectional row highlighting and pagination (`5 / 10 / 20 / 50 / All`):

<p>
  <img src="assets/breakdown-project-dark.png" alt="Project breakdown showing interactive donut chart, legend, and paginated project table">
</p>

**Time-of-day & Day-of-week breakdowns** featuring a dawn-to-midnight **Hour** daypart bar chart with editable time ranges, and a **Day** weekday bar chart highlighting highest and lowest days:

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/breakdown-hour-dark.png">
    <img src="assets/breakdown-day-light.png" alt="Time breakdown showing sky-toned Hour daypart bars with editable time ranges and Day weekday bars with highest and lowest markers">
  </picture>
</p>

**Project drill-down dialog** (click any Model or Project row or donut slice to open its trend chart, token/cost split by type, and per-model breakdown):

<p>
  <img src="assets/project-dialog-dark.png" alt="Project breakdown dialog showing headline metrics, trend chart, Cost and Tokens by type, and per-model table">
</p>

## Install

Requires Paseo **0.21.5** or later on the daemon and app, with plugins enabled on the daemon (**Settings → Plugins**). No external CLI or build step is required.

```bash
paseo plugin add matchy233/token-tally
```

Or install directly from GitHub:

```bash
paseo plugin install github:matchy233/paseo-token-tally --ref main
```

Update or remove the plugin with:

```bash
paseo plugin update token-tally
paseo plugin remove token-tally
```

Open **Usage** from the sidebar footer, press `Cmd/Ctrl+U` (`Mod+U`), or press `Cmd/Ctrl+K` and run **Open usage**. In a chat, `/usage-limits` appends that model's live limits card without running the agent. While the Usage screen is open, `C` / `T` / `L` switch Cost / Tokens / Limits, `Mod+Shift+1–4` switch 24h / 7d / 30d / 90d, and `Esc` closes dialogs.

## Settings

- **Model prices** (opened from the Usage screen): Set per-model custom USD per-1M-token rates (input, output, cache read, cache write) or map model aliases. Overrides apply retroactively to historical usage.
- **Usage history** (**Settings → Plugins → Token Tally → Usage history**): Choose how many days of cached transcript parses to retain under `$PASEO_HOME/plugin-data/token-tally` (default `92` days, or unlimited).
- **Usage access** (**Settings → Plugins → Token Tally → Usage access**): Toggle which agents' local history Token Tally may read. The first time Usage opens, it asks which agents to allow; answering **Don't allow** reads nothing until you allow agents in settings.
- **Model filter** (**Settings → Plugins → Token Tally → Model filter**): Include/exclude rules matched against original model IDs before aliases apply. No include rules keeps every model; exclude rules win over include rules.
- **Usage providers** (**Settings → Plugins → Token Tally → Usage providers**): Add a CLIProxyAPI hub (URL + management key) or an HTTP quota source (GET URL returning `{ "version": 1, "accounts": [...] }` + optional bearer token). Hub accounts pool into Codex / Claude / Grok limits and offer Codex reset-credit redemption; HTTP quota sources render their own cards.
- **Display** (**Settings → Plugins → Token Tally → Display**): Turn on **Usage limits in chat** (a compact card at the bottom of each chat, matching T3's Thread details → Usage limits) and **Show used percentages**.

## Data access & limits

- **Local only by default**: Reads local transcript directories and Git remote configs (read-only), and writes incremental scan & rate caches under `$PASEO_HOME/plugin-data/token-tally`. Prompt text and session contents are never uploaded. Nothing is read until usage access is answered; denied providers are never scanned. Configured hubs and HTTP quota sources are not contacted before an answer, and denied hub providers are never queried (including reset-credit redemption).
- **Optional network requests**: Fetches the public LiteLLM pricing table (`raw.githubusercontent.com/BerriAI/litellm`, no credentials); queries `api2.cursor.sh` only when Cursor is signed in locally (redirects disabled); queries `api.anthropic.com` / local `codex app-server` on the **Limits** tab for reset credits and Claude limit windows only when allowed; reads configured CLIProxyAPI hubs (`/v0/management/auth-files`, `/v0/management/api-call`, `/v0/management/reset-quota`) and HTTP quota source URLs only after usage access is answered, filtering hub accounts to allowed providers; reads other online Paseo hosts' provider usage through the Paseo SDK for pooled limits.
- **Host settings**: Host-scoped Paseo plugin settings (`pricing`, `history`, `usage-filter`, `usage-access`, `usage-sources`); management keys / bearer tokens for usage providers are stored in this host's plugin settings JSON.
- **Estimates, not invoices**: Dollar amounts are API-equivalent estimates computed from logged tokens and pricing tables.
- **Known limits**: Native home-screen widgets cannot be contributed by a Paseo plugin, so T3's iOS/Android Subscription usage widget has no in-plugin equivalent (the Usage screen itself is cross-platform, including mobile). Cost/Tokens aggregation across machines still requires a Paseo build that exposes cross-host plugin RPC (`getPluginRpc`); limits pooling works through the official Paseo SDK. Remote hosts expose Token Tally hub accounts through registered Paseo usage sources; HTTP quota cards are read from the selected host's plugin settings.

See [OVERVIEW.md](OVERVIEW.md) ([中文说明](OVERVIEW.zh-CN.md)) for the full data-access and capability disclosure.

## Development

```bash
npm ci
npm run typecheck
npm test
```

Run the Playwright end-to-end suite against an isolated Paseo daemon (does not touch your live daemon or transcripts):

```bash
npx playwright install chromium
npm run test:e2e
```

To develop against a local daemon:

```bash
paseo plugin install /absolute/path/to/paseo-token-tally
paseo plugin reload token-tally
```

## License

MIT, see [LICENSE](LICENSE). Parts of `client/`, `server/usage/`, and `server/resetCredits/` are ported from [T3 Code](https://github.com/pingdotgg/t3code) (MIT License, copyright T3 Tools Inc.), and provider marks in `client/glyphs.ts` are copied from [Paseo](https://github.com/getpaseo/paseo) (Apache-2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
