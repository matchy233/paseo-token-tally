# Token Tally

Token Tally tracks token usage and estimated API-equivalent cost across coding agents from a single **Usage** screen in Paseo. It reads local session transcripts on the daemon host so sessions run inside or outside Paseo are counted together. Cost and Tokens range from the past 24 hours through 1 year and All time.

## Supported providers

- **Local transcripts and agent stores**: Claude Code, Codex, Antigravity (including Antigravity CLI), OpenCode, Pi, OMP (Oh My Pi), Kilo Code, GitHub Copilot CLI, Hermes Agent, Grok, Muse, and LM Studio (local server-log usage at $0 API cost).
- **Account dashboard**: Cursor (read from Cursor's dashboard API using your existing local Cursor login, including CodexBar's cached `cursor.com` session cookie when Cursor's own token is encrypted, because Cursor keeps no local token transcripts).

## How it works

When you open **Usage** from the sidebar footer, the global `Mod+U` / `Cmd+U` shortcut, or the Command Center (**Open usage**), the plugin first ensures usage access has been answered. It then scans each allowed provider's local session files incrementally using byte-offset and modification-time caching, stores parsed totals under `$PASEO_HOME/plugin-data/token-tally`, and aggregates them by time bucket, provider, model, and project. Denied providers are never scanned.

Project attribution inspects each session's working directory and its Git remote configuration so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project. Token counts are priced against the public LiteLLM model pricing table, with support for per-model custom price overrides, model aliases, and model include/exclude filters (applied to original model IDs before aliases) that apply retroactively to historical usage.

The **Usage** screen has two metric views:

- **Cost** and **Tokens**: Headline totals, cache hit rate and estimated cache savings, a switchable **Line / Bar** multi-provider trend chart, cost/token split by type (input, cache read, cache write, output, plus unsplit **Other** cost and **Thinking** / **Other output** tokens), provider/project/model filters, and container-responsive **Breakdown** views: interactive **Model** and **Project** donut charts beside paginated tables, a dawn-to-midnight **Hour** daypart bar chart with editable time ranges, and a **Day** weekday bar chart highlighting highest and lowest days. Clicking a model or project row or slice opens a detail dialog with its own trend chart, type breakdown, Cost by speed (Standard / Fast / Ultrafast with the **Premium** surcharge) when present, and (for projects) per-model table.

## Setup and requirements

- **Paseo**: Requires Paseo `>= 0.21.5` on daemon and app with plugins enabled (`Settings > Plugins`). Works on desktop, web, iOS, and Android across macOS, Windows, and Linux.
- **No external CLI required**: Transcript parsers run natively inside the Paseo daemon with no extra runtime packages to install.
- **Settings**:
  - **Model prices** (accessible from the Usage screen): Set custom USD per-1M-token rates (input, output, cache read, cache write) or alias one model ID to another.
  - **Usage history** (`Settings > Plugins > Token Tally > Usage history`): Configure how many days of cached transcript parses to keep (default `92` days, or unlimited).
  - **Usage access** (`Settings > Plugins > Token Tally > Usage access`): Allow or deny each agent's history; nothing is read before the first-open answer.
  - **Model filter** (`Settings > Plugins > Token Tally > Model filter`): Include/exclude original model IDs before aliases apply.

## Data access, network requests, and limitations

- **Local files read (read-only)**:
  - Provider transcript and session folders under your home directory (`$CLAUDE_CONFIG_DIR` or `~/.claude`, the `CLAUDE_CONFIG_DIR` of Paseo providers extending Claude, Claude account homes listed in `$PASEO_HOME/zerosub/state.json`, `~/.codex`, `$CODEX_HOME`, `~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`, `$PI_CODING_AGENT_SESSION_DIR`, `~/.omp/agent/sessions`, `$OMP_CODING_AGENT_DIR`, `~/.grok/sessions`, `$GROK_HOME`, `~/.local/share/muse/sessions`, `~/.local/share/opencode`, `$XDG_DATA_HOME`, `~/.local/share/kilo` (`kilo.db`), `~/.gemini/*/conversations`, `~/.config/antigravity`, `~/.copilot/session-state` (Copilot CLI events), `~/.hermes/state.db` (Hermes usage totals), `~/.lmstudio/server-logs` (`$LMSTUDIO_HOME`, LM Studio local chat-completion logs), and T3 Code Antigravity profiles when present).
  - Workspace `.git/config` and `~/.ssh/config` (only to normalize repository names for project grouping).
- **Local files written**:
  - Incremental scan cache and cached LiteLLM pricing JSON under `$PASEO_HOME/plugin-data/token-tally` (defaults to `~/.paseo/plugin-data/token-tally`).
  - Host-scoped Paseo plugin settings (`pricing`, `history`, `usage-filter`, `usage-access`).
- **Network requests**:
  - **Pricing table**: Fetches `model_prices_and_context_window.json` from `raw.githubusercontent.com/BerriAI/litellm` (falling back to the GitHub Contents API) with no credentials or user data sent, and caches it locally.
  - **Cursor usage** (optional, only if Cursor is allowed and signed in locally): Reads Cursor's local access token from `state.vscdb` or `~/.config/cursor/auth.json`, or a cached `WorkosCursorSessionToken` cookie from `CodexBar/cursor-session.json` when Cursor's own token is encrypted. It requests billed events only from `https://api2.cursor.sh/aiserver.v1.DashboardService` or `https://cursor.com/api/dashboard/get-filtered-usage-events` with HTTP redirects disabled.
- **No telemetry**: Prompt text, tool outputs, and session contents are never uploaded to any third party.
- **Limitations**:
  - Cost figures are API-equivalent estimates derived from logged token counts and pricing tables, not invoice totals from provider billing portals.
  - Native iOS/Android home-screen widgets cannot be contributed by a Paseo plugin; the Usage screen works on mobile, but T3's Subscription usage widget has no plugin equivalent.
  - Cross-machine **Cost/Tokens** aggregation still uses the Paseo fork's cross-host plugin RPC extension (`getPluginRpc`); official Paseo 0.21.5 does not expose cross-host plugin RPCs.
