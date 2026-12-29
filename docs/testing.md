# Testing

Token Tally uses two complementary test layers: **Vitest** for fast unit, component, and architecture-boundary tests, and **Playwright** for browser end-to-end tests against a real, isolated Paseo daemon.

## Quick reference

```bash
# Typecheck all 5 tsconfigs
npm run typecheck

# Run all Vitest unit, component, and boundary tests
npm test

# Run a single Vitest file
npx vitest run server/quota/historyStore.test.ts

# Run the Playwright E2E suite (install Chromium once first)
npx playwright install chromium
npm run test:e2e

# Run a single E2E spec
npx playwright test e2e/dialogs-and-settings.spec.ts
```

## Layer 1: Vitest (`vitest.config.ts`)

`vitest.config.ts` aliases `react-native` to `react-native-web`, sets `NODE_ENV=test`, and excludes `e2e/**` and `dist/**`. Component tests opt into a DOM environment with `// @vitest-environment jsdom` and render via `@testing-library/react`.

### Server & library suites (`server/`)

| Test file | Covers |
| --- | --- |
| `server/usage/service.test.ts` | Incremental scanning, cache v5 persistence, v4 migration, attribution, and multi-provider aggregation. |
| `server/usage/codex.test.ts` | Codex JSONL rollout parser and stateful turn deltas. |
| `server/usage/pricing.test.ts` | LiteLLM rate lookup, custom overrides, model aliases, speed multipliers, and context tiers. |
| `server/usage/retention.test.ts` | Retention cutoff calculation, 2-day safety margin, and no-prune behavior on unreadable settings. |
| `server/quota/historyStore.test.ts` | SQLite schema, WAL open, startup migrations, reset transition classification, and retention pruning. |
| `server/quota/passiveSampler.test.ts` | `status.usage_report_changed` subscription, deduplication, and timestamp preservation. |
| `server/resetCredits/service.test.ts` | Per-provider serialization, 5-minute freshness cache, and idempotent redemption. |
| `server/piUsageSource.test.ts` | Pi `auth.json` parsing (skipping `!` shell commands), balance fetch formatting, and redirect rejection. |
| `server/publicUiBoundary.test.ts` | Static AST import-graph enforcement for the `paseo-token-tally/ui` boundary. |

### Client suites (`client/`)

| Test file | Covers |
| --- | --- |
| `client/aggregate.test.ts` | Bucket merging, provider ordering, and multi-host deduplication. |
| `client/limits.test.ts` | Quota normalization, remaining/used modes, and pooled multi-account calculations. |
| `client/priceTable.test.ts` | Model pricing table rows, override merging, and alias display. |
| `client/sidebarSummary.test.ts` | Sidebar footer width measurement and inline vs grid layout selection. |
| `client/ui.native.test.tsx` | Shared UI primitives (`Segmented`, `HoverRow`, `Section`, `ChangeNote`) on React Native Web. |
| `client/BreakdownDonut.test.tsx` | Donut slice geometry, hover highlighting, and unpriced-model exclusion on Cost mode. |
| `client/UsageChart.test.tsx` | Line/Bar trend rendering, 7-day node dots, and hover bands. |
| `client/PlanUsageHistoryChart.test.tsx` | Quota history Line/Bar/Cycle Pace plots and reset markers. |
| `client/LimitsView.test.tsx` | Plan limits cards, extra logins, reset credits UI, and email masking. |
| `client/UsageScreen.test.tsx` | Full Usage screen tabs, filters, breakdowns, and dialogs through a mock `UsageBackend`. |

### Public UI boundary test

`server/publicUiBoundary.test.ts` parses `client/publicUi.ts` with the TypeScript compiler API and recursively walks every local runtime import and re-export. The test fails if any reachable module imports runtime Paseo hooks (`usePaseo`, `useRpc`, `useHosts`, `getPaseoClient`) from `@getpaseo/plugin*`. Keep all Paseo wiring inside `index.client.tsx`, `client/PluginUsageBackend.tsx`, `client/UsageSidebarItem.tsx`, and `client/HistorySettings.tsx`.

## Layer 2: Playwright E2E (`e2e/`)

`playwright.config.ts` runs Chromium with `workers: 1` and a 60-second test timeout (`testDir: "./e2e"`). Each spec calls `usageSuite()` from `e2e/support/usage.ts` to start an isolated Paseo daemon in `beforeAll` and stop it in `afterAll`. Reloads share the daemon within that spec. Use `selectRange` for desktop period changes so the test waits for usage to load.

### Isolation harness (`e2e/support/`)

`e2e/support/daemon.ts` and `e2e/support/fixtures.ts` guarantee the E2E suite never touches your live Paseo daemon, transcripts, or external network:

1. **Temp home directories**: Creates fresh temporary `HOME` and `PASEO_HOME` directories on disk (`USERPROFILE` / `XDG_*` redirected on Windows and Unix).
2. **Environment scrubbing**: Strips host provider environment variables (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `ANTIGRAVITY_DATA_DIR`, `OPENCODE_DATA_DIR`, `PI_CODING_AGENT_DIR`, `GROK_HOME`, `CURSOR_ACCESS_TOKEN`, etc.) so host logins never leak into tests.
3. **Deterministic fixtures (`fixtures.ts`)**: Seeds synthetic Claude and Codex JSONL transcripts across two projects (`alpha-app`, `beta-lib`) with priced and unpriced models, plus a pre-seeded `litellm-rates.json` so pricing requires zero network access.
4. **Ephemeral daemon**: Starts the bundled `@getpaseo/cli` daemon on a free loopback port, installs the current repository as a directory plugin, and waits until `paseo plugin ls` reports `token-tally` as `running`.
5. **App helpers (`app.ts`)**: `openUsageScreen` and `waitForUsageLoaded` open the Paseo web UI, collect `pageerror` exceptions (asserted empty at the end of every test), and wait for live RPC data.

### E2E spec coverage

| Spec | Scenarios verified |
| --- | --- |
| `e2e/usage-screen.spec.ts` | Opening Usage via sidebar and Command Center; Cost/Tokens/Limits tabs; Model/Project/Hour/Day breakdowns; pagination and `pageSize` persistence across reload; provider/project/model filters; Line/Bar toggle; donut click/hover & two-tap touch; `DaypartEditor`; responsive mobile (`375px` / `320px`) and desktop (`800px`, `1080px`, `1100px`) layouts, first-frame stability and Cost → Tokens → Cost before hover; 7-day sparse node dots and hover day bands; instant-Escape dialog close. |
| `e2e/dialogs-and-settings.spec.ts` | Model detail dialog -> **Set price** -> `PriceEditorModal` persistence across reload; Escape ordering (inner popover before dialog) and Tab/Shift+Tab focus trapping; **Usage history** retention days persistence across reload in Plugin settings; Project detail dialog stats and per-model breakdown. |

## Writing reliable tests

- **Prefer real stores and fixtures**: Test `QuotaHistoryStore` against temp SQLite files and `createUsageService` against temp transcript directories rather than mocking filesystem or SQLite calls.
- **Keep E2E offline and self-contained**: Any new E2E fixture should seed its own transcripts and rates under the temp `PASEO_HOME` and assert `pageErrors` is empty.
- **Verify boundary invariants**: Whenever exporting a new component from `client/publicUi.ts`, run `npx vitest run server/publicUiBoundary.test.ts` and `npm run build:lib` to confirm both runtime decoupling and `.d.ts` emit.
