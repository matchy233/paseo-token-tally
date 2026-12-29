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
  <a href="#documentation">Documentation</a>
  ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Paseo-%E2%89%A5%200.23.0-7253b9?style=flat-square" alt="Paseo 0.23.0 or later">
  <img src="https://img.shields.io/badge/providers-11-d94b2b?style=flat-square" alt="11 coding agent providers">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1b7d50?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  Reads local transcripts from <b>11 coding agents</b> on the daemon host,<br>
  so sessions run inside or outside Paseo are counted together.<br>
  Cost, tokens, project &amp; model drill-downs, custom pricing, and plan limits in one screen.
</p>

<p align="center">
  <img src="assets/preview.png" alt="Token Tally Usage overview and Plan limits cards in dark theme">
</p>

## Providers

| Provider | Source | Notes |
| --- | --- | --- |
| **Claude Code** | JSONL transcripts in each [account home](docs/providers.md#account-homes) | Extra CLI logins and reset credits on **Limits** |
| **Codex** | Rollouts in `sessions` and `archived_sessions` in each [account home](docs/providers.md#account-homes) | Separate local quota history per home and reset credits via `codex app-server` |
| **Antigravity** | Local SQLite conversations (`~/.gemini/*/conversations`, `~/.config/antigravity`) | Also reads T3 Code Antigravity profiles when present |
| **OpenCode** | Local SQLite DB & legacy JSON storage (`~/.local/share/opencode`) | Deduplicates across 1.x / 2.x schemas |
| **Pi** | Local JSONL sessions (`~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`) | Handles forks and nested session folders |
| **OMP** | Local JSONL sessions (`~/.omp/agent/sessions`, `$OMP_CODING_AGENT_DIR`) | Pi-compatible format with OMP reasoning counters |
| **Kilo Code** | Local SQLite DB (`~/.local/share/kilo/kilo.db`, `$KILO_DATA_DIR`) | Reads OpenCode-schema assistant usage |
| **GitHub Copilot** | Copilot CLI event logs (`~/.copilot/session-state`, `$COPILOT_HOME`) | Reads per-call token usage including cache reads/writes |
| **Grok** | Local sessions (`~/.grok/sessions`, `$GROK_HOME`) | Native parser, zero external dependencies |
| **Muse** | Local sessions (`~/.local/share/muse/sessions`, `$XDG_DATA_HOME`) | Native parser, zero external dependencies |
| **Cursor** | Cursor Dashboard API (`api2.cursor.sh`) | Uses existing local Cursor login; Cursor stores no local token logs |

Claude and Codex include the default directory, Paseo Managed and Custom folders, provider environment overrides and ZeroSub accounts. Linked directories count once. **Mistral Vibe** appears on **Limits** and in the sidebar for monthly plan and API allowances only.

Worktree-aware project attribution inspects workspace `.git/config` and `~/.ssh/config` so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project.

## Screenshots

**Usage overview** across Cost, Tokens, and Limits, with a switchable **Line / Bar** multi-provider trend chart (with 7-day node markers), cache savings, type breakdown, inline breadcrumb filters, and container-responsive **Model / Project / Activity / Hour (Day)** breakdowns:

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/overview-dark.png">
    <img src="assets/overview-light.png" alt="Token Tally Usage overview showing multi-provider cost trend chart with Line/Bar toggle, provider totals, cache savings, and breakdown donut">
  </picture>
</p>

**Plan limits** across Antigravity, Claude, Codex, and optional Pi API balances, featuring pooled multi-account capacity bars and a switchable **Progress / Line / Bar** Cycle Pace burndown chart for weekly and longer windows with ideal-pace and reset projections:

<p>
  <img src="assets/limits-dark.png" alt="Plan limits view showing 5-hour windows as pooled progress bars and the Claude weekly limit as a Cycle Pace burndown chart with ideal pace and reset projection">
</p>

**Activity breakdown** categorizing **Tools**, **Skills**, **MCP** servers, and **Subagents** with category totals and a ranked invocation table:

<p>
  <img src="assets/breakdown-activity-dark.png" alt="Activity breakdown showing category totals for Tools, Skills, MCP, and Subagents with a ranked invocation table">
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

Requires Paseo **0.23.0** or later on the daemon and app, with plugins enabled on the daemon (**Settings → Plugins**). No external CLI or build step is required.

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

Open **Token Tally** from the sidebar footer, or press `Cmd/Ctrl+K` and run **Open usage**.

With an agent tab focused, run **Open agent usage** to see its context window, latest token report and session metrics. These figures come directly from the agent and do not add to transcript totals.

On **Limits**, refresh one account from its card or segment, or refresh all sources from the toolbar. Antigravity updates only on manual refresh. Codex checks the chosen login again before redeeming a reset credit.

## Settings

- **Model prices** (opened from the Usage screen): Set per-model custom USD per-1M-token rates (input, output, cache read, cache write) or map model aliases. Overrides apply retroactively to historical usage.
- **Usage history** (**Settings → Plugins → Token Tally → Usage history**): Choose how many days of cached transcript parses and local SQLite quota history to retain (default `90` days, or unlimited).
- **Limits & quota sources** (**Settings → Plugins → Token Tally → Usage history**, **Limits & quota sources** section): Toggle optional Pi API-key balances (off by default), extra Claude/Antigravity profile probes, Codex reset credits, local SQLite quota history recording, and passive Codex rollout backfill (on by default).

## Data access & limits

- **Local files & caches**: Reads local transcript directories, Git remote configs, and (when enabled) Codex rollout logs and Antigravity profile OAuth metadata (`antigravity-cli/antigravity-oauth-token`) read-only; writes incremental scan & rate caches under `$PASEO_HOME/plugin-data/token-tally` and local SQLite quota history at `$PASEO_HOME/token-tally/quota-history.sqlite`. Prompt text and session contents are never uploaded.
- **Network requests & local CLIs**: Fetches the public LiteLLM pricing table (`raw.githubusercontent.com/BerriAI/litellm`, no credentials); queries `api2.cursor.sh` only when Cursor is signed in locally (redirects disabled); on the **Limits** tab, queries `api.anthropic.com` for Claude reset credits and (when enabled) extra Claude limit windows, local `codex app-server`, and local `agy usage --json` (only when you press refresh); when opt-in Pi balances are enabled, sends keys from `~/.pi/agent/auth.json` to `api.deepseek.com`, `api.moonshot.cn`, or `api.moonshot.ai` (redirects disabled); the sidebar footer polls Paseo's host `usage.list()` every 60 s without forcing a refresh.
- **Estimates, not invoices**: Dollar amounts are API-equivalent estimates computed from logged tokens and pricing tables.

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

## Documentation

Technical documentation for contributors lives in `docs/` (indexed in [AGENTS.md](AGENTS.md)):

- [Architecture](docs/architecture.md) — Plugin server/client layout, RPCs, multi-host aggregation, and exported `./contracts`, `./core`, `./quota`, `./ui` subpaths
- [Providers & limits](docs/providers.md) — Transcript parsers, model aliases, worktree attribution, limits sources, and reset credits
- [Data model & caching](docs/data-model.md) — Incremental scan cache v5, LiteLLM rates, SQLite quota history schema, and settings
- [UI design & views](docs/design.md) — Screens, responsive breakpoints, keyboard shortcuts, design tokens, and `UsageBackendContext`
- [Development workflow](docs/development.md) — Scripts, TypeScript configs, local daemon workflow, and debugging caches
- [Testing](docs/testing.md) — Vitest unit/component/boundary suites and Playwright isolated daemon E2E harness

## License

MIT, see [LICENSE](LICENSE). Parts of `client/`, `server/usage/`, and `server/resetCredits/` are ported from [T3 Code](https://github.com/pingdotgg/t3code) (MIT License, copyright T3 Tools Inc.), and provider marks in `client/glyphs.ts` are copied from [Paseo](https://github.com/getpaseo/paseo) (Apache-2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
