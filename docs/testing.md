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

`vitest.config.ts` sets `NODE_ENV=test`, excludes `e2e/**` and `dist/**`, and replaces two modules that only an app provides: `react-native` with `react-native-web`, and Paseo's UI parts (`@getpaseo/plugin/client/ui`) with `client/paseoUi.fixtures.tsx`. Component tests opt into a DOM environment with `// @vitest-environment jsdom` and render via `@testing-library/react`.

A test stands beside the module it is named after. Data and helpers that several tests share are in `*.fixtures.ts(x)` files, which the npm package leaves out like the tests; `client/screen.fixtures.ts` has the queries and gestures for component tests.

### Server suites (`server/`)

| Test files | Cover |
| --- | --- |
| `server/usage/service.test.ts` | The whole scan: account homes, incremental reads, copies of a turn or session, names of Paseo agents, projects, and sessions counted on several machines. |
| `server/usage/{antigravity,codex,copilot,cursor,muse,opencode,pi}.test.ts` | The format of one provider: input, output and cache, copies, tool calls, and how its files or database are read. |
| `server/usage/{activity,directories,pricing,projects,scanCache}.test.ts` | Figures of tool calls; the folders of every provider; rates, overrides, aliases and tiers; project names and keys; cache v5, its v4 migration and atomic writes. |
| `server/usage/retention.test.ts` | The plugin's entry with history settings that are loading, unreadable or changed. Nothing is dropped unless a readable setting says so. |
| `server/quota/historyStore.test.ts` | SQLite schema and migrations, the reason of each reset, redeemed credits, and bars. |
| `server/quota/service.test.ts` | Databases that cannot be opened or written, days to keep, and Codex rollouts read in the background. |
| `server/quota/{codexRolloutQuota,mistralVibe,normalize,passiveSampler}.test.ts` | Readings from rollouts, Mistral Vibe logins, provider answers and Paseo's events. |
| `server/resetCredits/*.test.ts` | Limits of each login, and redemptions, with every case that must be refused. |
| `server/{antigravityHomes,codexHomes,piUsageSource}.test.ts` | Homes that Paseo and ZeroSub select, and Pi balances. |
| `server/publicUiBoundary.test.ts` | The [boundary of `./ui`](#public-ui-boundary-test). |
| `server/designTokens.test.ts` | The token tables of [design.md](design.md#design-tokens) against `client/scale.ts`, and components without sizes, corners or shadows of their own. |

They work on real folders and databases from `tempFolder()` (`server/files.fixtures.ts`). A Paseo with several accounts comes from `server/instanceHomes.fixtures.ts`, and transcripts from the `*.fixtures.ts` of a provider.

### Client suites (`client/`)

| Test file | Covers |
| --- | --- |
| `client/aggregate.test.ts` | Bucket merging, provider ordering, and multi-host deduplication. |
| `client/hosts.test.ts` | Which machines are asked, and how their answers are joined. |
| `client/limits.test.ts` | Quota normalization, remaining/used modes, and pooled multi-account calculations. |
| `client/priceTable.test.ts` | Model pricing table rows, override merging, and alias display. |
| `client/sidebarSummary.test.ts` | Sidebar footer width measurement and inline vs grid layout selection. |
| `client/ui.native.test.tsx` | Menus as Paseo's sheets, and the text field, as iOS and Android draw them. |
| `client/UsageOverview.test.tsx` | The breakdown beside its table: donut slices, bars, hover highlighting, and unpriced models left out of costs. |
| `client/UsageChart.test.tsx` | Line/Bar trend rendering, 7-day node dots, and hover bands. |
| `client/PlanUsageHistoryChart.test.tsx` | Quota history Line/Bar/Cycle Pace plots and reset markers. |
| `client/AgentUsagePanel.test.tsx` | The usage of one agent in its panel. |
| `client/LimitsView.test.tsx` | Plan limits cards, extra logins, reset credits, redemptions that are sent once and retried as the same one, and email masking. |
| `client/UsageScreen.test.tsx` | Full Usage screen tabs, filters, breakdowns, and dialogs through a mock `UsageBackend`; saves of settings that outlive a change of layout or leaving the settings. |

### Public UI boundary test

`server/publicUiBoundary.test.ts` parses `client/publicUi.ts` with the TypeScript compiler API and recursively walks every local runtime import and re-export. The test fails if any reachable module imports a name from `@getpaseo/plugin*` that is not in its list, by module, of what a page outside Paseo brings. Runtime hooks (`usePaseo`, `useRpc`, `useHosts`, `getPaseoClient`) are never on it; add another name only once such pages have it. Keep all Paseo wiring inside `index.client.tsx`, `client/PluginUsageBackend.tsx`, `client/UsageSidebarItem.tsx`, `client/AgentUsagePanel.tsx`, and `client/HistorySettingsScreen.tsx`.

## Layer 2: Playwright E2E (`e2e/`)

`playwright.config.ts` runs Chromium with `workers: 1` and a 60-second test timeout (`testDir: "./e2e"`). Each spec gets its `test` from `usageTest()` in `e2e/support/usage.ts`, which runs one isolated Paseo daemon for the file. Its `usage` fixture opens the Usage screen (`usage.open()`, also to reload), finds its parts, waits for usage after a change of period (`usage.selectRange`), and fails the test if the page threw an error.

### Isolation harness (`e2e/support/`)

`e2e/support/daemon.ts` and `e2e/support/fixtures.ts` guarantee the E2E suite never touches your live Paseo daemon, transcripts, or external network:

1. **Temp home directories**: Creates fresh temporary `HOME` and `PASEO_HOME` directories on disk (`USERPROFILE` / `XDG_*` redirected on Windows and Unix).
2. **Environment scrubbing**: Strips every variable of an agent or of Paseo by its prefix (`CLAUDE_`, `CODEX_`, `CURSOR_`, `PASEO_`, …) so host logins never leak into tests.
3. **Deterministic fixtures (`fixtures.ts`)**: Seeds synthetic Claude and Codex JSONL transcripts across two projects (`alpha-app`, `beta-lib`) with priced and unpriced models, plus a pre-seeded `litellm-rates.json` so pricing requires zero network access.
4. **Ephemeral daemon**: Starts the bundled `@getpaseo/cli` daemon on a free loopback port, installs the current repository as a directory plugin, and checks that `paseo plugin ls` reports `token-tally` as `running`.

### E2E spec coverage

| Spec | Scenarios verified |
| --- | --- |
| `e2e/usage-screen.spec.ts` | Opening Usage via sidebar and Command Center; Cost/Tokens/Limits tabs; Model/Project/Hour/Day breakdowns; pagination and `pageSize` persistence across reload; provider/project/model filters; Line/Bar toggle; donut click/hover & two-tap touch; `DaypartEditor`; responsive mobile (`375px` / `320px`) and desktop (`800px`, `1080px`, `1100px`) layouts, first-frame stability and Cost → Tokens → Cost before hover; 7-day sparse node dots and hover day bands; days picked in the calendar with mouse and keyboard, also through its months, and kept across reload; instant-Escape dialog close. |
| `e2e/dialogs-and-settings.spec.ts` | Model detail dialog -> **Set price** -> `PriceEditorModal` persistence across reload; Escape ordering (inner popover before dialog, also in Paseo's sheet), Escape from a text field, but not while an input method composes, and Tab/Shift+Tab focus trapping; behind another page, a menu that closes and a dialog that stays as it was without taking keys; retention days, kept while typed when the dialog turns into a sheet, and limits switches, two clicked at once and neither clickable again before it is saved, kept across reload in Plugin settings; Project detail dialog stats and per-model breakdown. |

## Writing reliable tests

- **Prefer real stores and fixtures**: Test `QuotaHistoryStore` against temp SQLite files and `createUsageService` against temp transcript directories rather than mocking filesystem or SQLite calls.
- **Keep E2E offline and self-contained**: Seed any new transcripts and rates in `e2e/support/fixtures.ts`, under the temporary home.
- **Verify boundary invariants**: Whenever exporting a new component from `client/publicUi.ts`, run `npx vitest run server/publicUiBoundary.test.ts` and `npm run build:lib` to confirm both runtime decoupling and `.d.ts` emit.
