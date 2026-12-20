<h3 align="center">
  <img src="assets/icon.png" width="80" alt="Logo"><br><br>
  Token Tally
</h3>

<p align="center">
  Token usage and cost for <a href="https://paseo.sh">Paseo</a> coding agents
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
  <img src="https://img.shields.io/badge/providers-13-d94b2b?style=flat-square" alt="13 coding agent providers">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1b7d50?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  Reads local transcripts from <b>13 coding agents</b> on the daemon host,<br>
  so sessions run inside or outside Paseo are counted together.<br>
  Cost, tokens, project &amp; model drill-downs, custom pricing, and flexible 24-hour to all-time ranges in one screen.
</p>

T3-parity additions in this fork:

- **Usage access prompt & settings** — chooses which agents may be read; nothing is scanned before the first answer. Per-agent toggles live in **Settings → Plugins → Token Tally → Usage access**.
- **Model filter** — include/exclude rules on original model IDs, applied before aliases (`Map to`), in **Settings → Plugins → Token Tally → Model filter**.
- **Global `Mod+U`** — opens Usage from anywhere (rebindable in Settings → Shortcuts).
- **Breakdowns** — `Other` unsplit provider-reported cost, tokens split into Thinking / Other output, and model dialogs with Cost by speed (Fast/Ultrafast) and a Premium surcharge.
- **Extended ranges** — Cost and Tokens cover Past 24h, 7 days, 30 days, 90 days, 1 year, and All time.
- **Default retention 92 days** (matching T3).
- **Mobile-friendly Usage screen** using Paseo's cross-platform plugin UI (native home-screen widgets are not part of Paseo's plugin API).

<p align="center">
  <img src="assets/preview.png" alt="Token Tally Usage overview in dark theme">
</p>

## Providers

| Provider | Source | Notes |
| --- | --- | --- |
| **Claude Code** | Local JSONL transcripts (`$CLAUDE_CONFIG_DIR` or `~/.claude`, `extends: claude` provider homes, zerosub homes) | Includes every Claude home Paseo knows about |
| **Codex** | Local rollouts (`~/.codex/sessions`, `archived_sessions`, `$CODEX_HOME`) | Reads sessions and archived sessions; recovers missing parent history once from fork copies |
| **Antigravity** | Local SQLite conversations (`~/.gemini/*/conversations`, `~/.config/antigravity`) | Also reads T3 Code Antigravity profiles when present |
| **OpenCode** | Local SQLite DB & legacy JSON storage (`~/.local/share/opencode`) | Deduplicates across 1.x / 2.x schemas |
| **Pi** | Local JSONL sessions (`~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`) | Handles forks and nested session folders |
| **OMP** | Local JSONL sessions (`~/.omp/agent/sessions`, `$OMP_CODING_AGENT_DIR`) | Pi-compatible format with OMP reasoning counters |
| **Kilo Code** | Local SQLite DB (`~/.local/share/kilo/kilo.db`, `$KILO_DATA_DIR`) | Reads OpenCode-schema assistant usage |
| **GitHub Copilot** | Copilot CLI event logs (`~/.copilot/session-state`, `$COPILOT_HOME`) | Reads per-call token usage including cache reads/writes |
| **Hermes** | Hermes Agent usage DB (`~/.hermes/state.db`, `$HERMES_HOME`) | Reads per-session/model totals |
| **LM Studio** | Local server logs (`~/.lmstudio/server-logs`, `$LMSTUDIO_HOME`) | Reads local chat-completion usage at $0 API cost |
| **Grok** | Local sessions (`~/.grok/sessions`, `$GROK_HOME`) | Native parser, zero external dependencies |
| **Muse** | Local sessions (`~/.local/share/muse/sessions`, `$XDG_DATA_HOME`) | Native parser, zero external dependencies |
| **Cursor** | Cursor Dashboard API (`api2.cursor.sh` / `cursor.com`) | Uses the existing local Cursor login, falling back to CodexBar's cached cursor.com session cookie when Cursor's own token is encrypted; Cursor stores no local token logs |

Worktree-aware project attribution inspects workspace `.git/config` and `~/.ssh/config` so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project.

## Screenshots

**Usage overview** across Cost and Tokens, with a switchable **Line / Bar** multi-provider trend chart, cache savings, type breakdown, inline breadcrumb filters, and container-responsive **Model / Project / Hour (Day)** breakdowns:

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

Open **Usage** from the sidebar footer, press `Cmd/Ctrl+U` (`Mod+U`), or press `Cmd/Ctrl+K` and run **Open usage**. While the Usage screen is open, `C` / `T` switch Cost / Tokens, `Mod+Shift+1–6` switch 24h / 7d / 30d / 90d / 1 year / All, and `Esc` closes dialogs.

## Settings

- **Model prices** (opened from the Usage screen): Set per-model custom USD per-1M-token rates (input, output, cache read, cache write) or map model aliases. Overrides apply retroactively to historical usage. Model rows automatically combine provider-prefixed and effort/variant slugs under one canonical name, across providers.
- **Usage history** (**Settings → Plugins → Token Tally → Usage history**): Choose how many days of cached transcript parses to retain under `$PASEO_HOME/plugin-data/token-tally` (default `92` days, or unlimited).
- **Usage access** (**Settings → Plugins → Token Tally → Usage access**): Toggle which agents' local history Token Tally may read. The first time Usage opens, it asks which agents to allow; answering **Don't allow** reads nothing until you allow agents in settings.
- **Model filter** (**Settings → Plugins → Token Tally → Model filter**): Include/exclude rules matched against original model IDs before aliases apply. No include rules keeps every model; exclude rules win over include rules.

## Data access & limits

- **Local only by default**: Reads local transcript directories, supported agent databases (`kilo.db`, Hermes `state.db`, Copilot CLI events, LM Studio server logs) and Git remote configs (read-only), and writes incremental scan & rate caches under `$PASEO_HOME/plugin-data/token-tally`. Prompt text and session contents are never uploaded. Nothing is read until usage access is answered; denied providers are never scanned.
- **Optional network requests**: Fetches the public LiteLLM pricing table (`raw.githubusercontent.com/BerriAI/litellm`, no credentials); queries Cursor's dashboard (`api2.cursor.sh` or `cursor.com`) only when Cursor is signed in locally (redirects disabled). Cursor login data may be read from Cursor's local state files or CodexBar's cached `cursor-session.json` cookie.
- **Host settings**: Host-scoped Paseo plugin settings (`pricing`, `history`, `usage-filter`, `usage-access`).
- **Estimates, not invoices**: Dollar amounts are API-equivalent estimates computed from logged tokens and pricing tables.
- **Known limits**: Native home-screen widgets cannot be contributed by a Paseo plugin, so T3's iOS/Android Subscription usage widget has no in-plugin equivalent (the Usage screen itself is cross-platform, including mobile). Cost/Tokens aggregation across machines still requires a Paseo build that exposes cross-host plugin RPC (`getPluginRpc`).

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

MIT, see [LICENSE](LICENSE). Parts of `client/` and `server/usage/` are ported from [T3 Code](https://github.com/pingdotgg/t3code) (MIT License, copyright T3 Tools Inc.), and provider marks in `client/glyphs.ts` are copied from [Paseo](https://github.com/getpaseo/paseo) (Apache-2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
