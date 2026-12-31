# Data Model, Storage, and Caching

Token Tally writes only to two subdirectories under `$PASEO_HOME` (default `~/.paseo`), plus standard Paseo plugin settings storage. All provider transcript directories and Git configs are opened read-only.

## On-disk layout

```
$PASEO_HOME/
├── plugin-data/token-tally/
│   ├── scan-cache-v5.json        Incremental JSONL/OpenCode parse cache + ProjectMemory
│   ├── antigravity-cache-v2.json Fingerprinted Antigravity SQLite conversation cache
│   ├── litellm-rates.json        Cached LiteLLM pricing table (24h TTL)
│   └── agent-directory.json      Snapshot (v1) of Paseo agent -> workspace bindings
└── token-tally/
    └── quota-history.sqlite      WAL SQLite database of quota snapshots & reset events
```

The plugin uses Paseo's `server.dataDir` for the scan caches, rates, and agent directory. The quota database stays at its original path so existing history remains available. Standalone readers can locate the same cache directory with `pluginDataDir` from `paseo-token-tally/core` or pass explicit paths to `createUsageService` and `createQuotaHistoryService`.

## Incremental scan cache (`scan-cache-v5.json`)

Implemented in `server/usage/scanCache.ts` and `server/usage/cacheFile.ts`.

### Structure

To keep the JSON file compact across tens of thousands of transcript turns, `scan-cache-v5.json` interns repeated strings into top-level tables (`models`, `sessions`, `paths`, `activities`) and stores compact integer-indexed records per file entry:

- **Per-file state**: `size`, `mtimeMs`, `offset` (byte offset of last committed newline), `guard` (FNV-1a hash of the 64 bytes preceding `offset`), `records` (committed turns), `tailRecords` (parsed from an unterminated trailing line and replaced once completed), and optional `activities` + `needsActivityBackfill`.
- **`projects` (`ProjectMemory`)**: Remembers resolved canonical project identities keyed by workspace path so deleted temporary worktrees keep their project attribution.

### Versioning and v4 migration

- `SCAN_CACHE_VERSION` is `5` (`scan-cache-v5.json`).
- On startup, if `scan-cache-v5.json` does not exist but `scan-cache-v4.json` does, `scanCache.ts` loads v4 entries, marks them `needsActivityBackfill: true`, and backfills tool/skill/MCP/subagent activity without discarding historical token totals.
- Do not bump `SCAN_CACHE_VERSION` casually: a version bump without a migration path forces a full re-parse of all local transcripts and loses records from transcripts that were already pruned or deleted.

### Durability and corruption safeguards

- **Atomic writes (`cacheFile.ts`)**: Writes serialize to a sibling temporary file and atomically rename into place.
- **Transient read protection**: If reading an existing cache file fails with a transient I/O error (for example `EBUSY` or `EACCES` rather than `ENOENT` or corrupt JSON), the service marks the cache non-writable for that scan so it never overwrites a valid cache on disk with partial data.

### Retention pruning (`server/usage/retention.ts`)

- Configured by the host setting `history.retentionDays` (default `90`, `null` = unlimited).
- When `retentionDays` is a positive integer, records older than `retentionDays + 2` days (a 2-day safety margin for timezone boundaries and comparison windows) are pruned during cache compaction.
- **Never prune on unread/invalid settings**: If the `history` setting cannot be read or fails validation, retention defaults to no pruning rather than falling back to a destructive cutoff.

## Antigravity conversation cache (`antigravity-cache-v2.json`)

Implemented in `server/usage/antigravityCache.ts`.

Antigravity stores conversations as protobuf-encoded blobs inside SQLite databases rather than append-only JSONL files. `antigravity-cache-v2.json` fingerprints each database file (`mtimeMs` / size) and caches decoded usage records separately from `scan-cache-v5.json` so unmodified conversation databases are skipped without reopening SQLite.

Each database is opened read-only. Apple's SQLite, which Bun uses on macOS, cannot read a WAL-mode database that way once its `-wal` file is gone, so such a database is then read with `immutable=1`. That read ignores locks: its result is kept only if the database is unchanged and still has no `-wal` file afterwards. Otherwise the scan reports the path as unreadable and the next one reads it again.

## LiteLLM rates cache (`litellm-rates.json`)

Implemented in `server/usage/rates.ts` and `server/usage/pricing.ts`.

- **Source**: Fetches `model_prices_and_context_window.json` from `https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json`, falling back to the GitHub Contents API (`api.github.com/repos/BerriAI/litellm/contents/...`) with no credentials sent.
- **Refresh policy**: 24-hour TTL (`RATES_TTL_MS`), with a 60-second minimum refresh floor. If a scan encounters an unlisted model and the cache is older than the floor, an early refresh is triggered once.
- **Offline resilience**: If the network is unreachable, the cached `litellm-rates.json` continues to be used indefinitely. E2E tests pre-seed this file to run completely offline.

## Agent directory snapshot (`agent-directory.json`)

Implemented in `server/agentDirectory.ts`.

When running inside Paseo, `server/usageSummary.ts` refreshes the host's Paseo agent list at most once every 10 seconds and writes a version-1 JSON snapshot (`agent-directory.json`) mapping agent session IDs to workspace paths and parent sessions. Standalone callers of `paseo-token-tally/core` without a live Paseo client can read this snapshot for identical session-to-project attribution. An entry whose `projectRoot` is null or missing only names its session: the session keeps the project it would have without the entry (its parent's, or that of its own folder), and no other session is grouped under it, so adding such entries never moves project totals.

## SQLite quota history (`quota-history.sqlite`)

Implemented in `server/quota/historyStore.ts`, `server/quota/service.ts`, `server/quota/passiveSampler.ts`, and `server/quota/codexRolloutQuota.ts`.

### Runtime loading and pragmas

- Loads Node's built-in `node:sqlite` lazily via `process.getBuiltinModule("node:sqlite")`. If opening or schema initialization fails, any opened handle is closed cleanly, the error is logged, and `createQuotaHistoryService` fails open with a 30-second retry backoff instead of permanently disabling history.
- Opens the database with:
  ```sql
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  ```

### Schema

| Table | Primary key / unique constraint | Columns & purpose |
| --- | --- | --- |
| `quota_snapshots` | PK `(provider, account_key, window_id, captured_at_ms)` | Time-series samples: `account_label`, `plan_label`, `window_label`, `duration_seconds`, `used_pct`, `remaining_pct`, `resets_at_ms`, `source` (`"passive" \| "paseo" \| "cli" \| "oauth" \| "hub"`). Indexed by `(provider, account_key, window_id, captured_at_ms)` and `captured_at_ms`. |
| `quota_resets` | `id` AUTOINCREMENT; UNIQUE `(provider, account_key, window_id, detected_at_ms)` | Detected window resets: `before_remaining_pct`, `after_remaining_pct`, `previous_resets_at_ms`, `new_resets_at_ms`, `reason` (`"scheduled" \| "credit_redeemed" \| "rebound"`). |
| `quota_credit_redemptions` | PK `(provider, account_key, at_ms)` | Explicit or inferred credit redemption markers (`provider`, `account_key`, `at_ms`) used to attribute subsequent usage drops. |
| `quota_credit_balances` | PK `(provider, account_key)` | Last observed reset-credit count (`available_count`, `earliest_expires_at_ms`, `observed_at_ms`). When the balance drops outside `reset-credits.use` (for example redeemed in another client), a marker is inserted into `quota_credit_redemptions`. |

### Startup migrations

`QuotaHistoryStore` runs idempotent migrations on open:

1. **Claude window normalization**: Merges legacy Claude `weekly` window rows into `seven_day` across `quota_snapshots` and `quota_resets` so historical and current Claude OAuth windows form a single continuous series.
2. **Early-reset reclassification**: Reclassifies historical `scheduled` rows whose `detected_at_ms` occurred before `previous_resets_at_ms` when a matching redemption or rebound explains the drop.

### Reset transition detection (`detectQuotaResetTransition`)

When recording a new snapshot for `(provider, account_key, window_id)`, the store uses an O(1) incremental append path for chronological inserts without nearby credit markers, falling back to full reset reconstruction for out-of-order backfills or redemption-correlated windows. Credit redemption markers and all affected reset reconstructions commit inside a single SQLite transaction, and retention pruning runs periodically on write paths as well as reads:

- **`credit_redeemed`**: Usage dropped significantly and a `quota_credit_redemptions` row exists within the redemption correlation window (or `quota.record-snapshots` named the redemption in `creditRedeemed`).
- **`scheduled`**: `resets_at_ms` advanced to a later cycle boundary (or `detected_at_ms` passed `previous_resets_at_ms`) and usage dropped.
- **`rebound`**: Usage dropped before the scheduled `previous_resets_at_ms` with no credit redemption marker (for example quota adjustment or rolling-window decay).

### Passive quota collection

Two background mechanisms populate `quota-history.sqlite` even when the user never opens the **Limits** tab:

1. **Live Paseo notifications** use `server.paseo` to subscribe to `status.usage_report_changed` when quota history is enabled. The sampler records only reports with a provider or host timestamp. It retries a failed subscription after 15 seconds, even when Limits is closed. Disabling history or unloading the plugin releases the subscription and cancels pending retries.
2. **Passive Codex rollout backfill (`server/quota/codexRolloutQuota.ts`)**: When `limits.passiveCodexScan` is enabled, scans `sessions` and `archived_sessions` of every Codex [account home](providers.md#account-homes) under a scan-wide concurrency limit of 8, reads a grown file on from its last whole line with the usage scan's transcript reader (whose guard makes a rewritten file read whole), extracts `token_count.rate_limits` lines, downsamples to 15-minute buckets, and stages file fingerprints that are published only after the SQLite write commits. Runs with a 5-minute cooldown (suppressed on discovery or read errors), exponential failure backoff (15s base), and non-blocking execution whenever SQLite already holds snapshots. The default home records under account key `codex-passive` (`Local history`), so its stored series continues. Every other home records under `codex-passive:<12 hex of the SHA-256 of its real path>`, labeled `Local history · <provider ID or folder>`. A session directory that homes share through a link or junction is read once, under the first home's key. Rollouts carry no email. Only the default series can fill gaps on a live card or inherit credit markers, and only when the host has evidence of a single account. `quota.history` returns `codexAccountCount` with default rollout history so the UI can detect additional homes even when their data falls outside the requested range. A disabled, pending or incomplete first scan returns `null` for this count, so anonymous history stays separate. The daemon calls `recheckCodexOwner()` before linking credit activity or returning history for a previously unique home. Changes to Paseo and ZeroSub accounts take effect during the rollout scan cooldown.

## Settings schemas

Token Tally defines three host-scoped settings (`scope: "host"`, `version: 1`) and one device-scoped setting (`scope: "device"`, `version: 2`).

| Setting ID | Scope | Schema file | Fields & defaults |
| --- | --- | --- | --- |
| `pricing` | `host` | `shared/priceSettings.ts` (`shared/contracts/settings.ts`) | `priceOverrides`: map of model ID -> `{ inputCostPerMillionTokens, outputCostPerMillionTokens, cacheReadCostPerMillionTokens?, cacheWriteCostPerMillionTokens? }`; `modelAliases`: map of model ID -> target model ID. |
| `history` | `host` | `shared/historySettings.ts` (`shared/contracts/settings.ts`) | `retentionDays`: integer `>= 1` or `null` (default `90`). Controls both `scan-cache-v5.json` pruning and `quota-history.sqlite` retention. |
| `limits` | `host` | `shared/limitsSettings.ts` (`shared/contracts/settings.ts`) | `piBalances` (`false`), `claudeExtraLogins` (`true`), `antigravityExtraLogins` (`true`), `codexResetCredits` (`true`), `quotaHistoryEnabled` (`true`), `passiveCodexScan` (`true`). |
| `usage-page` | `device` | `client/usagePreferences.ts` | `metric` (`"cost"`), `range` (`"24h"`; a preset or `{ start, end }` as `YYYY-MM-DD`), `customDays` (`null`; the days chosen last, which the calendar opens on), `limitDisplayMode` (`"remaining"`), `maskEmails` (`false`), `pageSize` (`10`), `breakdown` (`"model"`), `chartStyle` (`"line"`), `quotaChartStyle` (`"line"`), `dayparts` (`DEFAULT_DAYPARTS`), `filter` (hidden `providers`, `machines`, `models`, `projects`). |

### Preference migration and fault tolerance

- An absent `limits` file uses the schema defaults. If the host cannot read or validate it, quota history and optional account queries stay off until valid settings arrive.
- Every field in `UsagePreferencesSchema` carries its own `.catch(...)` fallback, so a single unrecognized or corrupt field never resets unrelated preferences.
- `migratePreferences` upgrades `usage-page` from version 1 (which stored *kept* filter values) to version 2 (which stores *hidden* filter values, inverting `filter.providers` against `PROVIDER_ORDER` and resetting dynamic lists to show all).
