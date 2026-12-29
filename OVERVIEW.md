# Token Tally

Token Tally tracks token usage, estimated API-equivalent cost, and plan limits across coding agents from a single **Usage** screen in Paseo. It reads local session transcripts on the daemon host so sessions run inside or outside Paseo are counted together.

## Supported providers

- **Local transcripts and agent stores**: Claude Code, Codex, Antigravity, OpenCode, Pi, OMP (Oh My Pi), Kilo Code, GitHub Copilot CLI, Grok, and Muse.
- **Account dashboard**: Cursor (read from Cursor's dashboard API using your existing local Cursor login, because Cursor keeps no local token transcripts).
- **Mistral Vibe** shows monthly plan and API allowances in **Limits** and the sidebar. It contributes no token or cost data.

## How it works

With an agent tab focused, run **Open agent usage** in the Command Center to see the current context window, latest reported tokens and session metrics. The agent supplies these values directly. They do not add to transcript totals.

The **Limits** toolbar refreshes all accounts. Use the refresh button on an account card or segment to update just that report. Antigravity waits for a manual refresh. With quota history enabled, the plugin also records reports the host pushes while the page is closed.

When you open **Usage** from the sidebar footer or the Command Center (**Open usage**), the plugin scans each provider's local session files incrementally using byte-offset and modification-time caching, stores parsed totals under `$PASEO_HOME/plugin-data/token-tally`, and aggregates them by time bucket, provider, model, and project.

Project attribution inspects each session's working directory and its Git remote configuration so multiple Git worktrees (and WSL `/mnt/<drive>` paths on Windows) roll up under one project. Token counts are priced against the public LiteLLM model pricing table, with support for per-model custom price overrides and model aliases that apply retroactively to historical usage.

The **Usage** screen has three views:

- **Cost** and **Tokens**: Headline totals, cache hit rate and estimated cache savings, a switchable **Line / Bar** multi-provider trend chart, cost/token split by type (input, cache read, cache write, output), provider/project/model filters, and container-responsive **Breakdown** views: interactive **Model** and **Project** donut charts beside paginated tables, a dawn-to-midnight **Hour** daypart bar chart with editable time ranges, and a **Day** weekday bar chart highlighting highest and lowest days. Clicking a model or project row or slice opens a detail dialog with its own trend chart, type breakdown, and (for projects) per-model table.
- **Limits**: Displays plan quota windows reported by connected Paseo usage sources, adds cards for extra Claude and Antigravity profiles signed in on the host that Paseo does not report, records local quota history charts (Line, Bar, and Cycle views), optionally queries Pi API-key balances, and shows available reset credits for Claude and Codex with an explicit **Redeem** action when eligible.

## Setup and requirements

- **Paseo**: Requires Paseo `>= 0.23.0` with plugins enabled (`Settings > Plugins`). Works on desktop and web across Windows, macOS, and Linux.
- **No external CLI required for transcript tracking**: Transcript parsers run natively inside the Paseo daemon with no extra runtime packages to install. Optional **Limits** extras invoke local `codex` (`codex app-server`) or `agy` (`agy usage --json`) CLIs when installed and enabled.
- **Settings**:
  - **Model prices** (accessible from the Usage screen): Set custom USD per-1M-token rates (input, output, cache read, cache write) or alias one model ID to another.
  - **Usage history** (`Settings > Plugins > Token Tally > Usage history`): Configure how many days of cached transcript parses and local SQLite quota history to keep (default `90` days, or unlimited).
  - **Limits & quota sources** (`Settings > Plugins > Token Tally > Usage history`, **Limits & quota sources** section): Host-scoped toggles for `piBalances` (off by default), `claudeExtraLogins`, `antigravityExtraLogins`, `codexResetCredits`, `quotaHistoryEnabled`, and `passiveCodexScan` (all on by default).

## Data access, network requests, and limitations

- **Local files read (read-only)**:
  - Provider transcript and session folders under your home directory (`$CLAUDE_CONFIG_DIR` or `~/.claude`, `$CODEX_HOME` or `~/.codex`, Claude and Codex Managed and Custom folders, provider environment overrides, account homes listed in `$PASEO_HOME/zerosub/state.json`, `~/.pi/agent/sessions`, `$PI_CODING_AGENT_DIR`, `$PI_CODING_AGENT_SESSION_DIR`, `~/.omp/agent/sessions`, `$OMP_CODING_AGENT_DIR`, `~/.grok/sessions`, `$GROK_HOME`, `~/.local/share/muse/sessions`, `~/.local/share/opencode`, `$XDG_DATA_HOME`, `~/.local/share/kilo` (`kilo.db`), `~/.gemini/*/conversations`, `~/.config/antigravity`, `~/.copilot/session-state` (Copilot CLI events), and T3 Code Antigravity profiles when present).
  - When `passiveCodexScan` is enabled (default on), the plugin scans `sessions` and `archived_sessions` in each Codex home. Each home has its own history.
  - When `antigravityExtraLogins` is enabled (default on), `antigravity-cli/settings.json` and `antigravity-cli/antigravity-oauth-token` inside discovered Antigravity profiles are read to identify personal OAuth profiles and attribute emails.
  - When `piBalances` is enabled (opt-in, off by default), `~/.pi/agent/auth.json` (or `$PI_CODING_AGENT_DIR/auth.json`) is read for literal DeepSeek and Moonshot API keys.
  - Workspace `.git/config` and `~/.ssh/config` (only to normalize repository names for project grouping).
- **Local files written**:
  - Incremental scan cache and cached LiteLLM pricing JSON under `$PASEO_HOME/plugin-data/token-tally` (defaults to `~/.paseo/plugin-data/token-tally`).
  - Local SQLite quota history database at `$PASEO_HOME/token-tally/quota-history.sqlite` (defaults to `~/.paseo/token-tally/quota-history.sqlite`) when `quotaHistoryEnabled` is enabled (default on).
  - Host-scoped Paseo plugin settings (`pricing`, `history`, and `limits`).
- **Network requests & local CLI invocations**:
  - **Pricing table**: Fetches `model_prices_and_context_window.json` from `raw.githubusercontent.com/BerriAI/litellm` (falling back to the GitHub Contents API) with no credentials or user data sent, and caches it locally.
  - **Cursor usage** (optional, only if Cursor is signed in locally): Reads Cursor's local access token from `state.vscdb` or `~/.config/cursor/auth.json` and requests billed events only from `https://api2.cursor.sh/aiserver.v1.DashboardService` with HTTP redirects disabled.
  - **Claude limits and reset credits** — On the **Limits** tab, the daemon calls `https://api.anthropic.com` for readable logins. It checks extra account windows when `claudeExtraLogins` is enabled (the default), always checks available reset credits, and redeems only on request. On macOS it skips `~/.claude`. For other Claude homes it reads Claude Code’s Keychain item with `/usr/bin/security` and falls back to `.credentials.json` if the item is missing or unreadable.
  - **Antigravity extra profiles** (on by default via `antigravityExtraLogins`, only when you press refresh on the **Limits** tab and personal `--gemini_dir` profiles are present): Runs `agy --gemini_dir=<dir> usage --json` per profile to fetch Antigravity quota windows.
  - **Codex reset credits** (on by default via `codexResetCredits`, only on the **Limits** tab when the `codex` CLI is installed): Runs `codex app-server` over stdio for each CLI login. Only an explicit confirmation can spend a credit. The plugin checks the email, home and workspace ID again and refuses ambiguous matches, missing workspace IDs or incomplete discovery. It never reads Codex tokens directly.
  - **Pi API-key balances** (opt-in via `piBalances`, off by default): Sends the literal API key from `~/.pi/agent/auth.json` to `https://api.deepseek.com/user/balance`, `https://api.moonshot.cn/v1/users/me/balance`, or `https://api.moonshot.ai/v1/users/me/balance` (with HTTP redirects disabled) via Paseo's usage-source interface.
  - **Sidebar footer polling**: Calls Paseo's host API `usage.list()` every 60 seconds, without forcing a refresh, to keep the sidebar footer limit meters current; it does not call external provider APIs directly (extra Claude and Antigravity cards reuse the last fetch from the Usage screen).
- **No telemetry**: Prompt text, tool outputs, and session contents are never uploaded to any third party.
- **Limitations**:
  - Cost figures are API-equivalent estimates derived from logged token counts and pricing tables, not invoice totals from provider billing portals.
  - Plan quota windows on the **Limits** tab depend on Paseo usage sources installed and configured on the host, plus the extra Claude and Antigravity profiles (and opt-in Pi balances) that the plugin reads itself.
  - The default macOS Claude login is excluded from reset-credit lookup.
