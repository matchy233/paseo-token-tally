# Providers and Limits Sources

Token Tally combines two kinds of provider integrations on the daemon host:

1. **Usage and activity sources** (`server/usage/`) — 11 coding agent providers parsed into normalized token, cost, and tool/skill/MCP/subagent activity records.
2. **Limits and reset-credit sources** (`server/resetCredits/`, `server/piUsageSource.ts`, `client/limitsReader.ts`) — live quota windows, multi-account profile probes, credit redemption, and opt-in API-key balances.

## Usage and activity providers

All providers emit `UsageRecord` entries (timestamp, provider, model, input/output/cache-read/cache-write tokens, optional `reportedCostUsd`, optional `speed`, optional `project`, `sessionId`) and optional `ActivityRecord` entries (tool, MCP server, skill, or subagent invocations).

| Provider | Parser (`server/usage/`) | Default discovery paths | Env overrides | Format & key quirks |
| --- | --- | --- | --- | --- |
| **Claude Code** (`claude`) | `claude.ts` + `server/claudeHomes.ts` | `projects` under every Claude [account home](#account-homes) | `CLAUDE_CONFIG_DIR` | JSONL. Deduplicates across files via `messageId:requestId` (takes max per token channel). Tracks 1-hour cache-creation tokens (`cacheCreation1hTokens`), ignores `<synthetic>` models, extracts tool/MCP/skill/subagent activity. |
| **Codex** (`codex`) | `codex.ts` | `sessions` and `archived_sessions` under every Codex [account home](#account-homes) | `CODEX_HOME` | JSONL rollouts. Stateful per-file parser tracks turn deltas and session metadata. Extracts activity and also supplies passive `rate_limits` events for SQLite quota history (`server/quota/codexRolloutQuota.ts`). |
| **Antigravity** (`antigravity.ts`, `antigravityActivity.ts`) | `antigravity.ts` + `server/antigravityHomes.ts` | `~/.gemini/{antigravity,antigravity-cli,antigravity-ide,antigravity-backup}`, `~/.config/antigravity`, `--gemini_dir` homes from Paseo provider commands / zerosub, `~/.t3/userdata/providers/antigravity/*/antigravity-acp` | `ANTIGRAVITY_DATA_DIR` (comma-separated) | Conversation SQLite DBs with protobuf metadata cached separately in `antigravity-cache-v2.json`. Activity is scanned incrementally from `brain/<id>/.system_generated/logs/transcript.jsonl`. |
| **OpenCode** (`opencode`) | `opencode.ts` | `~/.local/share/opencode` | `OPENCODE_DATA_DIR`, `XDG_DATA_HOME` | Reads `opencode*.db` SQLite databases and legacy JSON message files. Deduplicates across 1.x/2.x storage formats via `opencode:<id>`. |
| **Pi** (`pi`) | `pi.ts` | `~/.pi/agent/sessions` | `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR` | JSONL. Stateful parser tracks session header `id`/`cwd`, `pendingTools`, nested/forked sessions, and auxiliary `Tools/summaries` records. |
| **OMP** (`omp`) | `pi.ts` | `~/.omp/agent/sessions` | `OMP_CODING_AGENT_SESSION_DIR`, `OMP_CODING_AGENT_DIR` | Uses the Pi parser with separate provider attribution. Reads `model_usage` entries and reasoning tokens. |
| **Kilo Code** (`kilo`) | `opencode.ts` | `~/.local/share/kilo/kilo.db` | `KILO_DATA_DIR`, `XDG_DATA_HOME` | Reads usage and tool activity from the OpenCode-compatible SQLite schema. |
| **GitHub Copilot** (`copilot`) | `copilot.ts` | `~/.copilot/session-state` | `COPILOT_HOME` | Reads `session.start` and `session.usage_record` from CLI `events.jsonl` files. Separates cache reads and writes from the input total. |
| **Grok** (`grok`) | `grok.ts` | `~/.grok/sessions` | `GROK_HOME` | JSONL. Reports `costUsdTicks` (`1e10` ticks per USD) and inclusive `inputTokens`. Native parser with no external CLI. |
| **Muse** (`muse`) | `muse.ts` | `~/.local/share/muse/sessions` | `XDG_DATA_HOME` | JSONL. Parses `model_completed` and `automated_review_completed` events and deduplicates across copied envelopes. |
| **Cursor** (`cursor`) | `cursor.ts` | Local Cursor `state.vscdb` (Windows, macOS, Linux) or `~/.config/cursor/auth.json` | `CURSOR_ACCESS_TOKEN`, `CURSOR_TOKEN` | Fetches billed usage from `https://api2.cursor.sh/aiserver.v1.DashboardService` (`redirect: "error"`, 10s timeout, bounded scope concurrency of 3, sibling-scope abort on failure). Cached by covered interval (5-minute success TTL, 30-second error TTL) and deduplicated across paginated overlaps with KMP `boundaryOverlap`. |

### Account homes

Claude and Codex accounts each have their own config directory. `server/instanceHomes.ts` collects them, default first, one entry per real directory:

1. **Default**: `CLAUDE_CONFIG_DIR` / `CODEX_HOME` of the daemon, else `~/.claude` / `~/.codex`.
2. **Paseo providers**: every provider whose `extends` chain reaches `claude` / `codex`, resolved as Paseo 0.23 launches it: the provider's own `env` variable, else its folder setting (`configDir` / `codexHome`: `managed` takes `managedDirPath` from `providers.snapshot()`, `custom` expands `~`), else the `env` it inherits. Folder settings are not inherited, and `managedDirPath` alone does not mean Managed is selected.
3. **ZeroSub**: `home` of each account of the family in `$PASEO_HOME/zerosub/state.json`.

Usage, activity and history cover all of them (`claudeHistoryHomes`, `codexAccountHomes`). Account operations take only homes whose CLI sign-in is in use (`claudeHomes`, `codexHomes`): a directory selected only by `api_key` / `oauth_token` instances or ZeroSub `api` accounts is left out.

History reads are best effort. `codexRedemptionHomes`, for reset-credit redemption, instead throws when a Codex CLI sign-in may be missing from the list: the daemon's provider config cannot be read, a CLI-login Codex instance has unreadable launch fields or no managed path, or ZeroSub's state exists but it or one of its Codex accounts cannot be read. A redemption requires that exactly one sign-in matches the email, so a partial list could let an ambiguous one through.

A provider that is removed or moved to another folder takes its old directory out of discovery, so its history leaves the totals.

### Transcript scanning pipeline

File-based providers (`claude`, `codex`, `pi`, `omp`, `copilot`, `grok`, `muse`, and Antigravity activity logs) flow through `server/usage/transcriptScan.ts` and `server/usage/scanCache.ts`:

- Every JSONL file stores its byte offset, file size, mtime, and a 64-byte FNV-1a guard hash of the bytes just before the offset.
- When a file grows in place and the guard hash matches, only appended bytes are read.
- Unterminated trailing lines are parsed into `tailRecords` and re-read on the next scan once a newline arrives, preventing torn JSON lines from losing usage or duplicating records.
- If a file shrinks, rotates, or its guard hash changes, the file is rescanned from byte 0.

See [data-model.md](data-model.md#incremental-scan-cache-scan-cache-v5json) for the cache layout and migration rules.

### Model aliases and rate-model normalization

Model IDs from transcripts are mapped before pricing lookup (`server/usage/modelAliases.ts`, `server/usage/pricing.ts`):

1. **User aliases** (`pricing.modelAliases` in host settings): `resolveModelAliases` follows chains (`a -> b -> c` resolves to `c`) and leaves cyclic chains unmapped instead of looping.
2. **Provider rate-model mapping** (`providerRateModel`): strips or translates provider-specific prefixes/names for `pi` and `omp` (drops everything up to the first `/`), `cursor` (`cursorRateModel`), and `antigravity` (`antigravityRateModel`) so they match LiteLLM keys.
3. **Pricing resolution order** (`server/usage/pricing.ts`):
   - Custom per-model override in `pricing.priceOverrides` (always wins, applies retroactively).
   - Provider-reported `reportedCostUsd` (split across input/output/cache buckets using LiteLLM list-price ratios when available).
   - LiteLLM rate table (`litellm-rates.json`), honoring context-window tiers and speed multipliers (for example fast-mode pricing).
   - Otherwise left unpriced (`unpricedTokens`), surfaced with an **Unpriced** badge in the UI.

### Worktree-aware project attribution

The home directory itself stays under **No project**. Git discovery stops before reaching home, and the resolver ignores worktrees and cached projects rooted there. For sessions without a matching agent, only valid agent roots can group child directories. This lets a nested project resolve independently even when an agent started in the home directory.

Sessions are mapped to a canonical project identity (`server/usage/projectResolver.ts`, `server/usage/attribution.ts`, `server/usage/projectRoots.ts`) using this precedence:

1. **Paseo agent directory** (`server/agentDirectory.ts`): matches `sessionId` to a Paseo agent's workspace, following `parentSessionId` links up to 32 hops so subagents roll up to their parent workspace.
2. **Git repository / worktree inspection**: walks up from the session `cwd` to locate `.git` (following worktree `gitdir` -> `commondir` files) and reads `.git/config` remote URLs. SSH aliases in `~/.ssh/config` are normalized so `git@my-alias:org/repo` and `https://github.com/org/repo` resolve to the same project.
3. **Cached `ProjectMemory`**: reuses previously resolved path-to-project mappings stored in `scan-cache-v5.json` for directories that have since been removed (such as deleted worktrees).
4. **Worktree path conventions**: recognizes Paseo worktree directory layouts (SHA-256 base36 IDs) and T3 worktree paths.
5. **Existing directory fallback**: uses the resolved directory name (excluding the bare `$HOME` directory). On Windows, WSL `/mnt/<drive>/...` paths are normalized to `<DRIVE>:\...` before resolution.

## Limits and reset-credit sources

The **Limits** tab and sidebar footer aggregate five quota/balance channels:

```
Paseo host usage.list() ──────────────────────────────────► LimitsView + Sidebar Footer
  (includes opt-in token-tally-pi usage source)                     │
                                                                    ▼ (client records via
limits.claude-logins (Anthropic OAuth API) ───────────────►  quota.record-snapshots)
limits.antigravity-logins (agy --gemini_dir usage --json) ─►        │
reset-credits.list / .use (Claude API + codex app-server) ─►  SQLite quota-history.sqlite
Paseo usage notifications + Codex rollout backfill       ─►        │
                                                                    ▼
                                                            quota.history (charts & cycles)
```

### 1. Paseo built-in usage reports (`client/limitsReader.ts`)

`limitsReader` calls the official SDK's `paseo.usage.list()` and normalizes each report with `reportToProviderUsage` (`client/usageReports.ts`). This covers every usage source on the host, native or plugin-registered (such as `token-tally-pi`). It requires Paseo 0.23; there is no `providers.listUsage()` fallback.

- **Automatic reads** (opening **Limits**, the 60-second sidebar poll) pass no `forceRefresh`. The host answers from its cache and does not fetch a manual source such as Antigravity. A manual source that was never fetched is `not_fetched` and its card says it updates only on refresh.
- **Manual refresh**: the header button passes `forceRefresh: true`. A card's **Refresh account** button adds `reportIds: [id]`; other accounts stay as shown, and a named id missing from the answer is removed.
- **Progressive display**: `onReport` upserts each account into the shared `["usage-reports"]` query cache. A response with an older `fetchedAt` never replaces a newer copy.
- **Names and identity**: a card is titled with its `providerInstances` labels (or `sourceLabel`) plus the account label. History, reset credits, and extra-login matching key on `accountName` (the account label, or a source name as below when there is none), so renaming a provider instance does not split a series.
- **Unlabeled accounts**: one source can report several accounts with no label (Cursor, or API-key logins). `usageAccount` (`shared/contracts/quotaSnapshots.ts`) keys each on `<sourceLabel> #<tag>`, a 6-hex digest of the report id, for both the screen and the background sampler; `<source>:default` keeps the plain source name. The raw id is never shown, and cards add the tag only when two names would match.
- **Old figures**: a failed read shows `lastSuccessful` figures marked stale, with the failure text. A deferred refresh is dated by `successfulAt`, not by the attempt.
- **History**: the Usage screen records through `quota.record-snapshots` after reads settle, because a manual refresh publishes no `usage_report_changed`. Stale, `not_fetched`, and undated readings are skipped, and a reading is never dated with the current time.

#### Mistral Vibe (limits only)

Paseo's built-in `mistral-vibe` usage source (`mistral-vibe-provider`) reports up to two monthly allowances, `monthly` (Vibe) and `api_monthly` (API). Token Tally shows them on **Limits** and in the sidebar and records their history. It does not read Vibe logs, so Vibe has no tokens, cost, sessions or activity: it is a `QuotaProvider`, not a `UsageProvider`, and the provider menu lists it only on **Limits**.

- **No duration**: the windows carry no `durationSeconds`. Token Tally treats them as monthly and stores a null duration, so they get no pace projection.
- **Sidebar label**: it shows the allowance with the least left, named by the source's `shortLabel` (`mo` or `API`), because both windows have the same kind.
- **Over the allowance**: `usedPct` can exceed 100 and is clamped.
- An OIDC login uses its email. Each unlabeled API-key login gets a history series keyed by a short digest of its `usage.list()` report ID. Identically named cards show that tag.
- **Text details** (extra usage enabled, invalid allowance data) are not shown on cards that have windows.

### 2. Extra Claude logins (`server/resetCredits/claudeLimits.ts`)

- Gated by host setting `limits.claudeExtraLogins` (default `true`).
- Reads the Claude [account homes](#account-homes) that use a CLI sign-in (`server/claudeHomes.ts`).
- Reads account metadata from `.claude.json` and credentials from `.credentials.json`. On macOS it skips `~/.claude` and checks each other home’s Claude Code Keychain item first via `/usr/bin/security`. A missing or unreadable item allows file fallback. A signed-out item does not.
- An expired token returns `error` as `{ expiresAt, configDir, windows }` instead of text, and no request is sent. The client turns it into a message naming the host, the config directory, and the command that refreshes the token (`expiredTokenText` in `client/limitsCopy.ts`).
- Calls `https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1` through `claudeUsageReader` (`server/resetCredits/claudeAccounts.ts`) with bounded concurrency (3 logins at a time) and per-account error isolation so one failing account never discards healthy accounts. Shares a 5-minute success cache (30-second transient / 60-second HTTP 429 retry backoff) between `limits.claude-logins` and `reset-credits.list`, retaining the last successful response on transient errors.
- Records normalized snapshots (`claudeLimitsToSnapshots`) into SQLite with `source: "oauth"`.

### 3. Extra Antigravity profiles (`server/resetCredits/antigravityLimits.ts`)

- Gated by host setting `limits.antigravityExtraLogins` (default `true`).
- Discovers `--gemini_dir` homes (`server/antigravityHomes.ts`) and keeps only personal consumer OAuth profiles (verified via `antigravity-cli/settings.json` and `antigravity-cli/antigravity-oauth-token` with `auth_method: "consumer"`).
- Only the header refresh asks for all profiles. **Refresh account** asks `limits.antigravity-logins` for the matching email, or the default profile for a single unnamed report. With several unnamed reports the card refreshes just the selected Paseo report. Other profiles keep their cached readings. Opening the tab and polling never run `agy`.
- Probes profiles through a reader-wide single-worker queue via `agy --gemini_dir=<dir> usage --json` with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` and auth/gateway environment variables stripped.
- Enforces a 30-second per-profile timeout, a 60-second overall deadline returning cached partial results, a 5-minute fresh cache, a 30-second error backoff, and email deduplication.
- Records normalized snapshots (`antigravityLimitsToSnapshots`) into SQLite with `source: "cli"`.
- The client merges a single unnamed Antigravity report into the default login, retaining balances. A sole login can stand in for the default if its default status is unknown. Multiple unnamed reports stay separate.

### 4. Claude and Codex reset credits (`server/resetCredits/`)

- Exposed via `reset-credits.list` and `reset-credits.use`.
- **Claude** (`claude.ts`): reuses `claudeUsageReader` for discovered logins; redeems via `POST https://api.anthropic.com/api/organizations/{org}/reset_rate_limits` with `program: "cedar_ember"`.
  - One entry per email. Two directories on the same email and organization count once. When resets sit in several organizations under one email, none is listed and a notice says why, because the client can only name the email.
  - The `creditId` a client receives is an HMAC of the directory, organization, access token, email and grant id under a random per-daemon key. The grant id stays in daemon memory, so a client holding an older list cannot spend for a login listed later.
  - Each new list replaces earlier choices. The same login and grant get the same id. A failed request without an updated list leaves the previous choices intact. If the login becomes ambiguous its old confirmation stops working. After a login switch, token refresh or plugin reload, the client has to list again.
  - The usage cache reuses an answer only for the same directory, email, organization and token. A failed read can fall back to the last answer of the same email and organization.
  - Errors sent to the client carry no paths or file contents; the daemon log names the directory.
- **Codex** (`codexAccounts.ts`, `codex.ts`): gated by `limits.codexResetCredits` (default `true`). Runs one windowless `codex app-server` per existing `codexHomes` directory over stdio JSON-RPC (`account/read`, `account/rateLimits/read`, `account/rateLimitResetCredit/consume`). The plugin never reads Codex OAuth tokens directly. Live rate limits returned during `list` are normalized with `parseCodexRateLimitsPayload` and written to SQLite (`source: "rpc"`), one home per email.
  - Each app-server gets its home as `CODEX_HOME` and none of `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_API_KEY` or `CODEX_ACCESS_TOKEN`, so an inherited variable cannot replace the home's login.
  - Accounts are matched by email. An email used by several homes, or a login without one, is not listed; a notice says why. Two directories signed in to the same account count as several.
  - The client passes the listed `creditId` back unchanged. It binds the choice to this plugin session, home, email and the workspace `accountId`. A missing workspace ID prevents redemption without interrupting quota history. A card from before a plugin reload needs a refresh.
  - `use` checks the setting again and requires exactly one matching email across all logins. The consuming connection rechecks the email and workspace before asking Codex to spend its next credit. The local choice ID stays inside the plugin.
  - Errors sent to the client carry no paths; the daemon log does.
- **Double-spend protection** (`service.ts`): requests are serialized per provider, cached for 5 minutes (`RESET_CREDITS_FRESH_MS`), and keyed by a caller-supplied `requestId`. The client keeps the `requestId` of a redemption that got no answer, by account and, for Claude, kind of reset. A retry sends it again, also after the page was left or the credits were listed anew. Neither the `creditId` nor Codex's title may name it: the title is that of the next credit, so it changes once a credit is spent. Successful redemptions write a marker row to `quota_credit_redemptions` so quota history classifies the drop as `credit_redeemed` rather than `scheduled`.

### 5. Pi API-key balances (`server/piUsageSource.ts`)

- Registered as Paseo usage source `token-tally-pi` and **off by default** (`limits.piBalances: false`).
- Reads literal keys (ignoring `!`-prefixed shell-command entries) from `~/.pi/agent/auth.json` (or `$PI_CODING_AGENT_DIR/auth.json`).
- Queries balance endpoints for `deepseek` (`https://api.deepseek.com/user/balance`), `moonshotai-cn` (`https://api.moonshot.cn/v1/users/me/balance`), and `moonshotai` (`https://api.moonshot.ai/v1/users/me/balance`) with `redirect: "error"` and a 15-second timeout.

## Adding a new usage provider

When adding a provider to `server/usage/`, touch every layer below:

A source with plan limits and no transcripts skips steps 1 to 3: add it to `QuotaProvider` (`shared/contracts/provider.ts`), the markers in `shared/contracts/quotaSnapshots.ts`, and `QUOTA_PROVIDER_ORDER` in `client/aggregate.ts`.

1. **Contract**: Add the provider ID to `UsageProvider` in `shared/contracts/provider.ts` (re-exported by `shared/usage.ts` and `lib/contracts.ts`).
2. **Parser & discovery**: Add `server/usage/<provider>.ts` implementing directory discovery and incremental parsing (use `transcriptScan.ts` for JSONL files) and wire it into `server/usage/sources.ts`.
3. **Model mapping (if needed)**: Register a `providerRateModel` translator in `server/usage/modelAliases.ts` if the provider emits non-LiteLLM model names.
4. **Client presentation**: Add display label, color, and glyph entries in `client/providers.tsx`, `client/glyphs.ts`, and `PROVIDER_ORDER` in `client/aggregate.ts`.
5. **Tests & docs**: Add parser tests under `server/usage/`, update `client/aggregate.test.ts` if ordering changes, and update the provider table above and in `README.md` / `OVERVIEW.md`.
