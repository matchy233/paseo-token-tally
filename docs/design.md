# UI Design and Views

Token Tally's client UI (`client/`) renders inside Paseo using React Native primitives (`react-native` on desktop/mobile and `react-native-web` on web) styled against Paseo's `PluginTheme`. Sizes, spacing, radii, shadows and typography are T3 Code's (`client/scale.ts`, `client/surfaces.ts`); the colors are Paseo's. The details of an account, warnings and errors, the calendar and the shadow of menus are Token Tally's own: do not port T3's look for them.

## Views

### 1. Usage screen (`client/UsageScreen.tsx`)

Opened from the sidebar footer (**Token Tally**) or Command Center (**Open usage**). It has three top-level metric tabs:

- **Cost** and **Tokens**:
  - **Header & breadcrumb**: Period selector (`Past 24h`, `7 days`, `30 days`, `90 days`, `Custom`), metric switcher (`Cost`, `Tokens`, `Limits`), refresh button, and **Custom model prices** button. Inline breadcrumb menus filter by provider, machine (when multiple hosts exist), project, and model.
  - **Custom period** (`client/UsageRangeControl.tsx`, `client/DateRangePicker.tsx`): a calendar for a first and a last day, both included, up to three years back. Its title opens the months of a year, and there the arrows turn the year. Up to two days are shown by hour, longer periods by day. The change is measured against the same number of days before. The chosen days are kept on the device as dates, so they do not move with today.
  - **History limit**: when a counted machine keeps less history than the period needs, a link to the history setting takes the place of the change. It says that older usage may be missing if the period itself starts too early, or how many days to keep if only the days it is compared with do.
  - **Hero section**: Multi-provider `UsageChart` (`Line` or `Bar` mode; `7 days` adds static hollow node dots and hover day bands) paired with `UsageOverview` (headline total, period-over-period delta vs the preceding window, cache hit rate, estimated cache savings, and `ShareBar` split across uncached input, cache read, cache write, and output).
  - **Breakdown section**: Switchable between **Model**, **Project**, **Activity** (Tools, Skills, MCP, Subagents), and **Hour** (24h dayparts with inline `DaypartEditor`) or **Day** (periods shown by day: weekday/date bars with highest/lowest badges). Model and Project tabs pair an interactive `BreakdownDonut` (hover/click bidirectional highlight, two-tap open on touch) with paginated tables (`Pager`: `5 / 10 / 20 / 50 / All`, capped on shorter ranges).
  - **Detail dialogs**: Clicking a model or project row/slice opens `ModelDialog` or `ProjectDialog` (scoped trend chart, cost/token split, per-model table, and direct **Set price** shortcut). `PriceEditorModal` (`client/PriceEditorModal.tsx`) edits the `pricing` overrides and aliases of the host the screen runs on, the only one whose settings it can reach, with Tab focus trapping and layered Escape handling (closes inner popover first, then dialog).
- **Limits** (`client/LimitsView.tsx`):
  - Displays plan quota cards from Paseo's `usage.list()`, merged with extra Claude and Antigravity profile cards (`limits.claude-logins`, `limits.antigravity-logins`). Extra Antigravity cards load only on a manual refresh.
  - Each reported account has a **Refresh account** action (card header, or the capacity bar segment popover). An account not fetched yet shows **Not checked** with that action. See [providers.md](providers.md#limits-and-reset-credit-sources).
  - Pools multi-account capacity bars per provider and toggles between **Remaining** and **Used** display modes (`limitDisplayMode`).
  - Short windows (12 hours or less, such as Claude Session or Codex 5-hour) show only their progress bar. Longer windows switch between **Progress**, **Line**, and **Bar**, with **This week / 7d / 30d** history ranges. Snapshots are recorded for every window either way.
  - `WindowHistoryChart` renders quota history with reset markers and uses `CycleHistoryPlot` for the current cycle's pace and forecast. Embedded clients can also import `PlanUsageHistoryChart` from `./ui`.
  - Shows Claude and Codex reset credits (`reset-credits.list`) with an explicit **Redeem** confirmation (`reset-credits.use`). When several reports for one provider share an email, none offers that email's credits, even if only one has quota windows.

### 2. Sidebar footer item (`client/UsageSidebarItem.tsx`)

- Polls Paseo's `usage.list()` every 60 seconds (never forcing a refresh) and reads cached `["claude-logins"]` and `["antigravity-logins"]` query data from TanStack Query without initiating external provider network calls on its own.
- Keeps a copy of the one-row summary out of sight to measure what it needs. It shows quota bars when they fit, then tries a text-only row with regular spacing, a tighter row with the same labels, and the multi-column quota grid.
- Shows its name in a tooltip once the pointer has rested on it for 500ms.

### 3. Settings screen (`client/HistorySettingsScreen.tsx`)

Mounted at **Settings → Plugins → Token Tally → Usage history** (`id: "history"`). Groups three sections:

1. **Display** (device-scoped `usage-page`): email redaction toggle (`maskEmails`) and limit display mode (`remaining` / `used`).
2. **Usage history** (host-scoped `history`): retention period in days or unlimited (`retentionDays`) per host.
3. **Limits & quota sources** (host-scoped `limits`): toggles for `piBalances`, `claudeExtraLogins`, `antigravityExtraLogins`, `codexResetCredits`, `quotaHistoryEnabled`, and `passiveCodexScan`, which is disabled while quota history is off.

The card of the retention period is in `client/HistorySettings.tsx`, because the Usage screen shows it in a dialog too.

### 4. Agent usage panel (`client/AgentUsagePanel.tsx`)

Opened with Command Center **Open agent usage** while an agent tab is focused. Paseo does not list agent panels in the **+** tab menu, so the command is the entry point. The panel renders only while its tab is open and updates from the agent snapshot (`useAgent`): `lastUsage` and `sessionMetrics`. It reads no local session files, so its figures can differ from the Usage screen.

| Section | Source | Meaning |
| --- | --- | --- |
| **Context window** | `contextWindowUsedTokens`, `contextWindowMaxTokens` | Progress bar when both are known (warning from 70%, danger above 90%); otherwise the one known figure. |
| **Latest report** | `inputTokens`, `cachedInputTokens`, `outputTokens` | The newest snapshot, never added up. Its scope is the provider's: one turn, one request, or the whole session. |
| **Session** | `totalCostUsd`, `sessionMetrics` | Reported cost and the provider's own rows, shown as sent. |

Rules that keep the figures honest:

- A missing field has no row. A section with no rows is hidden, and an agent with nothing reported says so.
- Token counts that are all zero are hidden, and so is a zero cost, because some providers send `0` for figures they do not have.
- A `sessionMetrics` row labeled `cost` (any case) replaces **Reported cost**, matching Paseo's context meter.
- A new report replaces the old one. A provider that sends only context figures during a turn leaves the tokens and cost hidden until it reports them again.
- Input and cached input stay separate: whether input already includes the cached part depends on the provider.

## Responsive layout (`client/responsive.ts`)

Paseo's sidebar and split panes change the available width independently of the viewport. `pageLayout` uses the screen width for controls and page padding. `overviewLayout` uses the inner width for columns and `overviewDimensions` supplies the matching gaps and chart widths. Measure both before the first web paint and keep `onLayout` for subsequent resizes. A cached width can belong to a different pane.

| Constant | Width (px) | Behavior at or above threshold |
| --- | --- | --- |
| `PAGE_MAX_WIDTH` | `1360` | Maximum centered content width on wide monitors. |
| `PAGE_SPACIOUS_MIN_WIDTH` | `1200` | Spacious page insets unless the host requests compact density. |
| `OVERVIEW_SPACIOUS_MIN_WIDTH` | `1120` | More room between panels, a 320px summary column and a 276px donut column. |
| `HEADER_WIDE_MIN_WIDTH` | `960` | Full segmented header controls on one row. |
| `HEADER_INLINE_MIN_WIDTH` | `680` | Breadcrumbs share the header row. Period and metric stay in menus until the wide breakpoint. |
| `HERO_SIDE_BY_SIDE_MIN_WIDTH` | `720` | Summary and trend chart sit side by side. A non-compact breakdown can also show both columns. |
| `TOTALS_FIVE_COL_MIN_WIDTH` | `640` | Totals grid renders 5 columns. Smaller panes use 2 columns. |
| `DIALOG_OVERLAY_MIN_WIDTH` | `640` | A compact layout also draws its dialogs over the page. Below this width the host shows them as its sheet. |
| `TABLE_WIDE_MIN_WIDTH` | `600` | Full multi-column breakdown tables. |
| `PERIOD_TABLE_WIDE_MIN_WIDTH` | `560` | Wider columns for hourly and daily rows. |
| `TABLE_MEDIUM_MIN_WIDTH` | `440` | Compact multi-column tables. Below this width, figures stack in one column. |
| `DONUT_HORIZONTAL_MIN_WIDTH` | `400` | Donut ring and legend sit side-by-side when stacked above the table. |

Remeasure the table and donut when the parent switches columns. Keep the same space for both Cost and Tokens legends using their actual wrapped heights at the current width. Empty data has no share bar. `useBreakdownHeights` retains the largest measured body per layout, width bucket and page size, including when returning from Limits.

### Progressive disclosure

Keep the model filter in the breadcrumb when there is a choice and only one installed machine. With several machines, the second row groups the machine and model filters. Preserve that row's space on Limits. A compact host offers Table and Chart tabs when both are available. Narrow desktop panes can stack both views without hiding either. On touch, the first tap highlights a slice and the second opens details.

## Design tokens

Use the [Material 3 token model](https://m3.material.io/foundations/design-tokens/overview) with Paseo's theme. Choose a [color role](https://m3.material.io/styles/color/roles) by what the element does. Two roles may resolve to the same color in today's theme.

### Color

Read `roles(theme)` from [scale.ts](../client/scale.ts) during render. The host supplies the theme on web and native. Keep the mapping from host color names here so a theme change reaches every consumer.

Paseo's `border` is see-through and already as faint as T3 Code's borders at half strength. Use it as it is where T3 has `border-border/50` to `/70`. `withAlpha` multiplies the opacity a color already has.

| Role | Use |
| --- | --- |
| `background`, `container`, `popover` | Page or dialog, grouped content, floating menus |
| `foreground`, `muted`, `border` | Primary text, supporting text and icons, separators |
| `hover`, `highlight`, `track` | Hovered row, active menu item, segmented or progress control |
| `accent`, `onAccent` | Primary action and its foreground |
| `success`, `warning`, `destructive` | Positive status, caution, errors or destructive actions |

[palette.ts](../client/palette.ts) owns categorical colors. `providerColors(theme)` preserves theme ink for Codex and Grok. `chartPalette(theme)` chooses activity and peak/low colors by background luminance. Keep project and account swatches in order. The donut separates projects from the accent, and quota plots check contrast against the current surface. Provider glyphs keep their original SVG artwork in `glyphs.ts`.

The `./ui` entry point exposes `roles`, `providerColors`, `DAYPART_COLORS` and the scale without a host runtime dependency. `MONO` is the font of prices.

### Type

T3 Code's text styles. Draw every text with `font` or `figures` from [style.ts](../client/style.ts) and name the style by what the text is for; `figures` gives digits equal width. Pass another `WEIGHT` only to set one text apart from its neighbours, such as the active cycle. [designTokens.test.ts](../server/designTokens.test.ts) keeps the tables of this section equal to the code. It also fails on a text style, corner, shadow or blur that a component writes out, and on a size from 16px on that is neither a token nor a step of `space`.

| `TYPE` | Size / line | Weight | Use |
| --- | --- | --- | --- |
| `pageFigure` | 36 / 40 | 600 | Cost or tokens of the whole period |
| `cardFigure` | 30 / 36 | 600 | Percent on a limit card, balance in its details |
| `dialogFigure` | 24 / 32 | 600 | Figures at the top of a dialog and in the agent panel |
| `dialogTitle` | 20 / 27.5 | 600 | Title of a dialog |
| `ringFigure` | 18 / 28 | 600 | Figure inside the donut |
| `ringFigureLong` | 15 / 20 | 600 | The same with 10 or 11 characters |
| `ringFigureLongest` | 13 / 18 | 600 | The same with 12 characters or more |
| `total` | 16 / 24 | 500 | Figures of the totals row |
| `bodyStrong` | 14 / 20 | 500 | Titles of sections and cards, names in rows, breadcrumbs, buttons |
| `body` | 14 / 20 | 400 | Sentences, menu items, fields |
| `labelStrong` | 12 / 16 | 500 | Segments, column headings of dialogs, chips, small buttons |
| `label` | 12 / 16 | 400 | Labels, hints, legends, tooltips, days of the calendar |
| `detail` | 12 / 18 | 400 | Rows in the details of an account |
| `caption` | 11 / 16 | 400 | Second line of a row, dates below quota plots |
| `axis` | 10 / 14 | 400 | Chart axes |

The sidebar item takes its size from Paseo's `theme.fontSize`, so it matches the rows around it.

### Controls, corners and icons

Heights and paddings are in px. A padding leaves room for the 1px border.

| `CONTROL` | Height | Padding | Gap | Corner | Text | Use |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `default` | 32 | 11 | 8 | `lg` | `bodyStrong` | Buttons |
| `sm` | 28 | 9 | 6 | `lg` | `bodyStrong` | Menus in the header and the filter row |
| `compact` | 28 | 7 | 6 | `md` | `labelStrong` | Pager, menus inside a table |
| `xs` | 24 | 7 | 6 | `lg` | `labelStrong` | Buttons inside a row |
| `detail` | 26 | 8 | 6 | `md` | `labelStrong` | Buttons in the details of an account |

| `ICON_BUTTON` | Size | Icon | Corner | Use |
| --- | ---: | ---: | --- | --- |
| `close` | 32 | 16 | `lg` | Close a dialog |
| `header` | 28 | 14 | `lg` | Prices and refresh in the header |
| `row` | 24 | 14 | `lg` | Actions of a table row |
| `inline` | 20 | 14 | `sm` | Beside a text: refresh an account, pace of a limit |
| `month` | 28 | 16 | `md` | Previous and next month or year |

[`Field`](../client/Field.tsx) is the one text field: 32px in settings, 30px in the price table, without a box in the search of a menu. Rows that react to a press are at least 28px high, in the legend of the donut 26px, and 36px in a compact layout. For a finger a menu item and a day of the calendar are 40px high and the sidebar item 44px. A control that is off keeps 64% of its opacity (`DISABLED_OPACITY`), a day or month that the calendar does not offer 40% (`NOT_OFFERED_OPACITY`).

| Token | px | Use |
| --- | ---: | --- |
| `RADIUS.xs` | 2 | Parts of a bar, color squares |
| `RADIUS.bar` | 3 | Top of a bar in the history of limits |
| `RADIUS.sm` | 4 | Menu items, table rows, chart bars |
| `RADIUS.md` | 6 | Tooltips, small controls, rows of a list |
| `RADIUS.lg` | 8 | Buttons, fields, menus, popovers, inner cards |
| `RADIUS.xl` | 12 | Outer cards, chart tooltips |
| `RADIUS.2xl` | 16 | Dialogs |
| `RADIUS.full` | 9999 | Dots and round ends |
| `ICON.3` | 12 | Icons in small controls |
| `ICON.3.5` | 14 | Icons in buttons and rows |
| `ICON.4` | 16 | Icons beside a title |
| `ICON.4.5` | 18 | For pages that embed `./ui` |
| `ICON.5` | 20 | Provider in the title of a model |

### Surfaces

[surfaces.ts](../client/surfaces.ts) sets background, corner, border, padding and shadow together. T3 Code's menus and dialogs let the page shine through; here they are solid, because text below made them hard to read. A floating surface has the color of the page, so that a button on it, which is `popover`, keeps its box.

| Surface | Corner | Shadow | Use |
| --- | --- | --- | --- |
| `cardSurface(role, "outer")` | `xl` | none | Panel of a view |
| `cardSurface(role, "inner")` | `lg` | none | Card inside a panel |
| `menuSurface(role)` | `lg` | `popup` | Menu, calendar |
| `floatingSurface(role, "tooltip")` | `md` | `md` | Tooltip of a button or label |
| `floatingSurface(role, "chart")` | `xl` | `lg` | Tooltip of a chart |
| `floatingSurface(role, "popover")` | `xl` | `details` | Details of an account, in an outline of its text color at 50% |
| `floatingSurface(role, "dialog")` | `2xl` | `dialog` | Dialog |
| `backdropSurface(role)` | none | none | The page behind a dialog: blurred by 4px under 60% of its own background, 64% in a dark theme |

### Spacing and timing

T3 Code's value wins, also off the 4px grid: `space(1.5)` is its `gap-1.5` and `space(2.5)` its `py-2.5`. For what T3 does not have, stay on the 4px grid and choose a `GAP` by the relationship between siblings. Use the same value when computing whether a row fits. Text metrics, border widths, touch targets and plot coordinates have independent scales.

| Token | px | Example |
| --- | ---: | --- |
| `GAP.inline` | 4 | Icon and label |
| `GAP.related` | 8 | Controls for one task |
| `GAP.group` | 12 | Filter groups |
| `GAP.section` | 16 | Cards in a list |
| `GAP.panel` | 24 | Summary and breakdown |
| `GAP.spacious` | 32 | Panels with extra room |

`DELAY_MS` controls the grace period for leaving a quota popover (150ms), the pending indicator for stale data (300ms) and the sidebar tooltip (500ms). Cancel pending work when its trigger disappears. Keep layout changes synchronous. Reserve space for feedback so a spinner or wrapped legend cannot move adjacent controls.

### Shared components

| Task | Reuse | Keep stable |
| --- | --- | --- |
| Group a heading and controls | [`Section`](../client/ui.tsx) | Put actions in `aside` so they wrap with the heading. |
| Show a card, menu or tooltip | [`cardSurface`, `menuSurface`, `floatingSurface`](../client/surfaces.ts) | Choose the surface by purpose. See [Surfaces](#surfaces). |
| Open a dialog | [`Dialog`](../client/Dialog.tsx) | Every dialog of the screen. It is drawn over the page, or on a phone as Paseo's sheet, which has its own black backdrop. Hold what the user types, and what became of saving it, in the component that renders `Dialog`, because a change of layout draws the content anew. |
| Report a warning or an error | [`Alert`](../client/ui.tsx) | An outline and text in the color of the tone, without a fill. One alert per tone holds all its messages. It masks emails when that setting is on. |
| Set equal columns | [`grid`](../client/style.ts) | The frame's negative margin takes back the outer half gaps, so the columns end where the page does. |
| Offer an icon action | [`IconButton`](../client/IconButton.tsx) | Name the action. A spinner keeps the icon slot and an omitted action leaves an inert spacer. |
| Filter or edit a setting | [`ChoiceFilter`](../client/FilterBar.tsx), [`HostSettings`](../client/HistorySettings.tsx) | Filters share selection rules. A setting that is on or off is Paseo's `SettingsSwitch`; that row keeps the label, hint and error together. |
| Show temporary feedback | [`useTooltipTrigger`, `useDelayedFlag`, `LoadingState`](../client/ui.tsx) | Keep a pinned tooltip open on pointer exit. Cancel delayed feedback on exit or unmount. Reserve the plot height while loading. |
| Display a breakdown | [`Table`, `TableRow`](../client/table.tsx) | One list of `FigureColumn`s gives a heading and the figures under it the same width. Keep numeric columns right-aligned. Period tables scroll horizontally. |
| Draw a chart | [`useChartPointer`, `PlotArea`, `ChartTooltip`](../client/plot.tsx) | The pointer hook owns the active index. Keep static marks in `memo` components so a moving pointer renders only the guide, the active marks and the tooltip. |
| Plot quota history | [`PlotFrame`, `QuotaPlot`, `historyPlotHeight`](../client/HistoryPlot.tsx) | Use the same plot dimensions for the reset strip, axes and loading state. Build the legend from visible reset reasons. |

### Checking layout changes

Open Usage with the sidebar visible. From the first measurable frame, track Refresh, the chart, the donut and its legend, and the model name itself. A badge can change the row's contents. Compare the same text node across frames. At the top of the page switch Cost → Tokens → Cost before hovering rows that may scroll into view. Allow 0px movement of the Breakdown heading across both switches. Check its width and height too. See the [browser scenarios](testing.md#e2e-spec-coverage).

## Keyboard shortcuts and privacy

### Shortcuts (`client/shortcuts.ts`)

Active on `UsageScreen` when no text input, popover, or dialog has focus:

| Shortcut | Action |
| --- | --- |
| `C` / `T` / `L` | Switch metric tab to **Cost**, **Tokens**, or **Limits**. |
| `Cmd/Ctrl + Shift + 1..4` | Switch time range (`24h`, `7d`, `30d`, `90d`). Suppressed on the **Limits** tab. |
| `Escape` | Closes the topmost popover first, then the active dialog. |

### Email redaction (`client/RedactedText.tsx`)

When **Mask emails** (`usage-page.maskEmails`) is enabled, account emails rendered on the **Limits** tab, in quota history cards and in warnings and errors pass through `RedactedText` so screenshots and screen-shares can hide account identifiers without changing underlying account keys. The agent usage panel applies the same setting to the agent title and session metrics, and masks while the setting is still loading.

## The `UsageBackendContext` boundary

All components exported from `paseo-token-tally/ui` (`client/publicUi.ts`) read host data exclusively through `useUsageBackend()` (`client/usageBackend.ts`):

- `UsageBackend` holds `machines`, `summarize(serverId, input)`, `readLimits`, one function per other RPC (`listResetCredits`, `readQuotaHistory`, …), and the `settings` transports (`history`, `limits`, `prices`).
- `PluginUsageBackend` (`client/PluginUsageBackend.tsx`) bridges Paseo's `usePaseo`, `useRpc`, `useHosts`, and settings hooks into `UsageBackendContext`.
- Components under `client/publicUi.ts` must never import Paseo runtime hooks directly; `server/publicUiBoundary.test.ts` walks the TypeScript import graph to enforce this rule.
- `UsageRangeControl` is the period selector with its calendar popup; `DateRangePicker` is the calendar alone. The caller holds the `UsageRange` and passes it to `usageWindow()`.
- `SeriesChart` is `UsageChart` for figures that are not split by provider: pass the periods and one entry (`key`, `label`, `color`, `values`) per line.
