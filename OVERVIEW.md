# Token Tally

Token Tally tracks token usage, estimated API-equivalent cost, and plan limits across coding agents from a single **Usage** screen in Paseo. It reads local session transcripts on the daemon host so sessions run inside or outside Paseo are counted together.

## Supported providers

- **Local transcripts**: Claude Code, Codex, Antigravity, OpenCode, Pi, Grok, and Muse.
- **Account dashboard**: Cursor (read from Cursor's dashboard API using your existing local Cursor login, because Cursor keeps no local token transcripts).

## How it works

When you open **Usage** from the sidebar footer, the global `Mod+U` / `Cmd+U` shortcut, or the Command Center (**Open usage**), the plugin first ensures usage access has been answered. It then scans each allowed provider's local session files incrementally using byte-offset and modification-time caching, stores parsed totals under `$PASEO_HOME/plugin-data/token-tally`, and aggregates them by time bucket, provider, model, and project. Denied providers are never scanned.

Project attribution inspects each session's working directory and its Git remote configuration so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project. Token counts are priced against the public LiteLLM model pricing table, with support for per-model custom price overrides, model aliases, and model include/exclude filters (applied to original model IDs before aliases) that apply retroactively to historical usage.

The **Usage** screen has three views:

- **Cost** and **Tokens**: Headline totals, cache hit rate and estimated cache savings, a switchable **Line / Bar** multi-provider trend chart, cost/token split by type (input, cache read, cache write, output, plus unsplit **Other** cost and **Thinking** / **Other output** tokens), provider/project/model filters, and container-responsive **Breakdown** views: interactive **Model** and **Project** donut charts beside paginated tables, a dawn-to-midnight **Hour** daypart bar chart with editable time ranges, and a **Day** weekday bar chart highlighting highest and lowest days. Clicking a model or project row or slice opens a detail dialog with its own trend chart, type breakdown, Cost by speed (Standard / Fast / Ultrafast with the **Premium** surcharge) when present, and (for projects) per-model table.
- **Limits**: Displays plan quota windows reported by connected Paseo usage sources on every online host, deduplicating the same provider account seen signed in on multiple machines. It adds a card for each Claude account signed in on the selected host that Paseo does not report, pools configured CLIProxyAPI hub accounts (Codex, Claude, Grok), shows HTTP quota source cards, and shows available reset credits for Claude and Codex — including Codex hub resets — with an explicit **Redeem** action when eligible. A **Show used percentages** display toggle switches remaining/used display.
- **In chat**: Run `/usage-limits` in a chat to append a live compact limits card for the current model without running the agent. Optionally enable **Usage limits in chat** in Display settings to show the card at the bottom of each chat. Usage access status and a setup action also appear there when permission is missing.

## Setup and requirements

- **Paseo**: Requires Paseo `>= 0.21.5` on daemon and app with plugins enabled (`Settings > Plugins`). Works on desktop, web, iOS, and Android across macOS, Windows, and Linux.
- **No external CLI required**: Transcript parsers run natively inside the Paseo daemon with no extra runtime packages to install.
- **Settings**:
  - **Model prices** (accessible from the Usage screen): Set custom USD per-1M-token rates (input, output, cache read, cache write) or alias one model ID to another.
  - **Usage history** (`Settings > Plugins > Token Tally > Usage history`): Configure how many days of cached transcript parses to keep (default `92` days, or unlimited).
  - **Usage access** (`Settings > Plugins > Token Tally > Usage access`): Allow or deny each agent's history; nothing is read before the first-open answer.
  - **Model filter** (`Settings > Plugins > Token Tally > Model filter`): Include/exclude original model IDs before aliases apply.
  - **Display** (`Settings > Plugins > Token Tally > Display`): Toggle the in-chat usage limits card and whether limit bars show used instead of remaining percentages.
  - **Usage providers** (`Settings > Plugins > Token Tally > Usage providers`): Add CLIProxyAPI hubs or HTTP quota sources; credentials stay in host plugin settings.

## Data access, network requests, and limitations

- **Local files read (read-only)**:
  - Provider transcript and session folders under your home directory (`$CLAUDE_CONFIG_DIR` or `~/.claude`, the `CLAUDE_CONFIG_DIR` of Paseo providers extending Claude, Claude account homes listed in `$PASEO_HOME/zerosub/state.json`, `~/.codex`, `$CODEX_HOME`, `~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`, `$PI_CODING_AGENT_SESSION_DIR`, `~/.grok/sessions`, `$GROK_HOME`, `~/.local/share/muse/sessions`, `~/.local/share/opencode`, `$XDG_DATA_HOME`, `~/.gemini/*/conversations`, `~/.config/antigravity`, and T3 Code Antigravity profiles when present).
  - Workspace `.git/config` and `~/.ssh/config` (only to normalize repository names for project grouping).
- **Local files written**:
  - Incremental scan cache and cached LiteLLM pricing JSON under `$PASEO_HOME/plugin-data/token-tally` (defaults to `~/.paseo/plugin-data/token-tally`).
  - Host-scoped Paseo plugin settings (`pricing`, `history`, `usage-filter`, `usage-access`, `usage-sources`). Usage provider management keys / bearer tokens are stored in `usage-sources` in this host's plugin settings directory.
- **Network requests**:
  - **Pricing table**: Fetches `model_prices_and_context_window.json` from `raw.githubusercontent.com/BerriAI/litellm` (falling back to the GitHub Contents API) with no credentials or user data sent, and caches it locally.
  - **Cursor usage** (optional, only if Cursor is allowed and signed in locally): Reads Cursor's local access token from `state.vscdb` or `~/.config/cursor/auth.json` and requests billed events only from `https://api2.cursor.sh/aiserver.v1.DashboardService` with HTTP redirects disabled.
  - **Claude limits and reset credits** (optional, only on the **Limits** tab when Claude is allowed and one of those Claude homes has a `.credentials.json`): Calls `https://api.anthropic.com` to read limit windows and available reset credits, and redeems a credit only when you explicitly trigger it. macOS Keychain is not accessed, so on macOS `~/.claude` itself is skipped.
  - **Codex reset credits** (optional, only on the **Limits** tab when Codex is allowed and the `codex` CLI is installed): Runs `codex app-server` over stdio to read and (when triggered) redeem Codex reset credits; the plugin does not read Codex tokens directly.
  - **Configured CLIProxyAPI hubs** (optional, only when you add one and usage access has allowed at least one agent): Requests the hub management API at the configured URL (`/v0/management/auth-files`, `/v0/management/auth-files/models`, `/v0/management/api-call`, and `/v0/management/reset-quota` after a reset) with the stored management key; the hub in turn calls provider usage endpoints for its accounts. Only hub accounts for allowed providers are queried; denied providers and hub reset-credit redemption are never requested. Nothing is sent before usage access is answered. Hub accounts are also registered as Paseo usage sources so connected hosts can pool them, with discovery and fetch gated the same way.
  - **Configured HTTP quota sources** (optional, only when you add one and usage access has allowed at least one agent): Sends a GET request to the configured URL with an optional bearer token and parses `{ "version": 1, "accounts": [...] }`.
  - **Connected Paseo hosts**: On the **Limits** tab, reads provider usage for other online hosts through the Paseo SDK (`providers.listUsage`) to pool and deduplicate accounts across machines.
- **No telemetry**: Prompt text, tool outputs, and session contents are never uploaded to any third party.
- **Limitations**:
  - Cost figures are API-equivalent estimates derived from logged token counts and pricing tables, not invoice totals from provider billing portals.
  - Plan quota windows on the **Limits** tab depend on Paseo usage sources installed and configured on each host and on configured external usage providers.
  - On macOS, Claude reset-credit lookup works only for homes with a `.credentials.json` file; the default `~/.claude` keeps its login in the Keychain, which the daemon does not read.
  - Native iOS/Android home-screen widgets cannot be contributed by a Paseo plugin; the Usage screen works on mobile, but T3's Subscription usage widget has no plugin equivalent.
  - Cross-machine **Cost/Tokens** aggregation still uses the Paseo fork's cross-host plugin RPC extension (`getPluginRpc`); official Paseo 0.21.5 does not expose cross-host plugin RPCs. Pooled **Limits** works on official Paseo through its SDK.
  - In-chat `/usage-limits` appends a persistent timeline card instead of T3's dismissable composer banner, and the in-chat limits card is a chat footer item rather than an item in Paseo's Thread details card (Paseo has no plugin contribution for that card or for its drag order).
