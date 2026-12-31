/** @vitest-environment jsdom */
import type { PluginPaseoApi, PluginScreenProps } from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { QuotaHistoryOutput } from "../shared/contracts/quota.js";
import { usageReportToQuotaSnapshots } from "../shared/contracts/quotaSnapshots.js";
import { DEFAULT_LIMITS_SETTINGS } from "../shared/limitsSettings.js";
import { vibeReportChangedEvent } from "../shared/mistralVibe.fixtures.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary, type UsageSummary, type UsageSummaryInput } from "../shared/usage.js";
import { HistorySettingsScreen } from "./HistorySettingsScreen.js";
import { withPluginUsageBackend } from "./PluginUsageBackend.js";
import { bucket as quotaBucket, quotaSeries } from "./quotaHistory.fixtures.js";
import { dialogIsSheet, headerIsStacked, modelFilterInBreadcrumb } from "./responsive.js";
import { deferred, hides, isSelected, press, shows } from "./screen.fixtures.js";
import type { SettingsTransport, WireValues } from "./settingsApi.js";
import { theme } from "./theme.fixtures.js";
import { bucket, summary } from "./usage.fixtures.js";
import { type UsageBackend, UsageBackendContext, useUsageBackend } from "./usageBackend.js";
import { UsageScreen } from "./UsageScreen.js";
import { UsageSidebarItem } from "./UsageSidebarItem.js";

type ListUsage = PluginPaseoApi["usage"]["list"];
type ReportEntry = Awaited<ReturnType<ListUsage>>["reports"][number];
type Window = Extract<ReportEntry["report"], { status: "available" }>["windows"][number];

let listUsage: ListUsage | undefined;
const server = {
  summarize: vi.fn(),
  credits: vi.fn(),
  claude: vi.fn(),
  antigravity: vi.fn(),
  history: vi.fn(),
  record: vi.fn(),
  settings: vi.fn(),
};

vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => (listUsage ? { usage: { list: listUsage } } : {}),
  useSettings: () => ({ status: "ready", values: {}, revision: "missing", save: async () => true }),
  useRpc: ({ name }: { name: string }) =>
    ({
      [getUsageSummary.name]: server.summarize,
      [listResetCredits.name]: server.credits,
      [listClaudeLoginLimits.name]: server.claude,
      [listAntigravityLoginLimits.name]: server.antigravity,
      [getQuotaHistory.name]: server.history,
      [recordQuotaSnapshots.name]: server.record,
      [redeemResetCredit.name]: () => Promise.reject(new Error("Unexpected redemption")),
    })[name] ?? server.settings,
}));

const HOUR = 3_600_000;
const MODEL = "claude-sonnet-4-5";
const FETCHED = "2026-11-28T12:00:00Z";
const HOST = { id: "selected", label: "Selected host" };

const emptyHistory = (days: number): QuotaHistoryOutput => ({
  generatedAt: FETCHED,
  days,
  bucketHours: 4,
  series: [],
});

beforeEach(() => {
  listUsage = undefined;
  server.summarize.mockResolvedValue(summary([]));
  server.credits.mockResolvedValue({ accounts: [], errors: [] });
  server.claude.mockResolvedValue({ accounts: [] });
  server.antigravity.mockResolvedValue({ accounts: [] });
  server.history.mockImplementation(async ({ days }) => emptyHistory(days));
  server.record.mockResolvedValue({ recorded: 0, resetsDetected: 0 });
  server.settings.mockResolvedValue({
    status: "ready",
    revision: "missing",
    values: { retentionDays: 90 },
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.resetAllMocks();
});

const setTime = (now: Date | string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });

/** The plugin's screen, with what an embedding page would replace. */
const Screen = withPluginUsageBackend(function Overridden({
  override,
  ...props
}: PluginScreenProps & { readonly override: Partial<UsageBackend> }) {
  return (
    <UsageBackendContext.Provider value={{ ...useUsageBackend(), ...override }}>
      <UsageScreen {...props} />
    </UsageBackendContext.Provider>
  );
});

/** Returns a function that shows the same screen in another layout. */
function renderScreen(override: Partial<UsageBackend> = {}, compact = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (compact: boolean) => (
    <QueryClientProvider client={client}>
      <Screen
        host={HOST}
        layout={{ compact, platform: compact ? "ios" : "web" }}
        openScreen={() => {}}
        params={{}}
        theme={theme}
        override={override}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view(compact));
  return (compact: boolean) => rerender(view(compact));
}

function renderMachines(
  names: string[],
  summarize: UsageBackend["summarize"],
  override: Partial<UsageBackend> = {},
) {
  const machines = names.map((serverId) => ({
    serverId,
    label: serverId,
    status: "online" as const,
  }));
  renderScreen({ machines, summarize, ...override });
}

/** A machine's answer to `input`: one Claude record that cost `costUsd` in its first bucket. */
const answer = (
  { since, resolution, timeZone }: UsageSummaryInput,
  costUsd: number,
  more: Partial<UsageSummary> = {},
): UsageSummary => ({
  ...summary([
    bucket(since.slice(0, resolution === "hour" ? 13 : 10), "claude", MODEL, costUsd, 100),
  ]),
  resolution,
  timeZone,
  ...more,
});

function choose(control: "Usage period" | "Usage metric", option: string) {
  press("button", control);
  press("menuitem", option);
}

it("keeps the figures and the open tab while another period loads and after it failed", async () => {
  const hour = bucket("2026-11-28T11", "claude", MODEL, 12.34, 1_900);
  server.summarize.mockResolvedValue(summary([hour]));
  renderScreen({}, true);
  await screen.findAllByText("$12.34");
  press("tab", "Project");

  const { promise, resolve } = deferred<UsageSummary>();
  server.summarize.mockReturnValue(promise);
  choose("Usage period", "7 days");
  shows("Hourly cost");
  screen.getAllByText("$12.34");
  resolve(summary([{ ...hour, bucket: "2026-11-28" }]));
  await screen.findByText("Daily cost");
  screen.getAllByText("$12.34");
  expect(isSelected("Project")).toBe(true);

  const failure = Object.assign(new Error("Temporary read failure"), { name: "ZodError" });
  server.summarize.mockRejectedValue(failure);
  choose("Usage period", "30 days");
  await screen.findByText("Temporary read failure");
  shows("Daily cost");
  screen.getAllByText("$12.34");
});

it("asks a single machine for no session detail", async () => {
  renderScreen();
  await waitFor(() => expect(server.summarize).toHaveBeenCalled());
  expect(server.summarize.mock.calls[0]![0]).not.toHaveProperty("sessionPresence");
});

it("adds up the machines an embedding page supplies and asks no other", async () => {
  const costs: Record<string, number> = { desk: 10.5, mini: 4.25 };
  const asked = new Set<string>();
  renderMachines(["desk", "mini"], async (serverId, input) => {
    asked.add(serverId);
    return answer(input, costs[serverId]!);
  });
  await screen.findAllByText("$14.75");
  expect([...asked]).toEqual(["desk", "mini"]);
  expect(server.summarize).not.toHaveBeenCalled();
});

it("counts a session two machines hold once, in this period and in the one before", async () => {
  renderMachines(["desk", "mini"], async (serverId, input) => {
    const day = input.since.slice(0, 10);
    const current = Date.parse(input.until) > Date.now() - 24 * HOUR;
    // Both hold s1, which ran in both periods. Only Mini has s2, from this period.
    const held: [string, number][] = [["s1", current ? 10 : 8]];
    if (serverId === "mini" && current) held.push(["s2", 5]);
    const presence = held.map(([sessionId, costUsd]) => ({
      provider: "claude" as const,
      sessionId,
      buckets: [day],
      tokens: [costUsd * 100],
      firstAtMs: [Date.parse(input.since)],
      attribution: { project: sessionId, agent: null, inherited: false },
    }));
    const store = { sessions: held.length, storeId: "same-oldest-files" };
    return answer(input, 0, {
      buckets: held.map(([project, costUsd]) =>
        bucket(day, "claude", MODEL, costUsd, costUsd * 100, { project, agent: null }),
      ),
      ...(input.sessionPresence && { sessionPresence: presence, toolPresence: [] }),
      sources: [{ provider: "claude", status: "ok", scannedFiles: 1, message: null, ...store }],
    });
  });
  fireEvent.click(await screen.findByRole("tab", { name: "7 days" }));
  await screen.findAllByText("$15.00");
  // 15 now against 8 before.
  await screen.findByText("+87.5% vs the previous 7 days");
  hides(/skipped, same files/);
});

it("reads the period before again on refresh, also within the same minute", async () => {
  setTime("2026-11-28T10:05:05Z");
  let earlierCost = 8;
  let ready: Promise<void> | undefined;
  const earlierAnswers: string[] = [];
  renderMachines(["desk", "mini"], async (serverId, input) => {
    if (serverId === "mini") await ready;
    const earlier = input.since < "2026-11-27T11:00:00.000Z";
    if (earlier) earlierAnswers.push(serverId);
    return answer(input, earlier ? earlierCost : 10);
  });
  await screen.findByText("+25.0% vs the previous 24 hours");

  earlierCost = 5;
  const { promise, resolve } = deferred();
  ready = promise;
  vi.setSystemTime(new Date("2026-11-28T10:05:35Z"));
  press("button", "Refresh usage");
  await waitFor(() => expect(earlierAnswers).toEqual(["desk", "mini", "desk"]));
  await act(() => new Promise((done) => setTimeout(done, 20)));
  shows("+25.0% vs the previous 24 hours");
  resolve();
  await screen.findByText("+100.0% vs the previous 24 hours");
});

it("compares every machine over the period just before the one shown, also while it refreshes", async () => {
  setTime("2026-11-28T12:59:50Z");
  const shownSince = "2026-11-27T13:00:00.000Z";
  const earlier: Record<string, UsageSummaryInput[]> = { desk: [], mini: [] };
  const { promise, resolve } = deferred();
  let ready = promise;
  renderMachines(["desk", "mini"], async (serverId, input) => {
    const isEarlier = input.since < shownSince;
    if (isEarlier) earlier[serverId]!.push(input);
    if (serverId === "mini") await ready;
    return answer(input, isEarlier ? 8 : 10);
  });
  vi.setSystemTime(new Date("2026-11-28T13:05:00Z"));
  await waitFor(() => expect(earlier.desk).toHaveLength(1));
  vi.setSystemTime(new Date("2026-11-28T13:10:00Z"));
  resolve();
  await waitFor(() => expect(earlier.mini).toHaveLength(1));
  expect(earlier.desk).toMatchObject([{ until: shownSince }]);
  expect(earlier.mini).toEqual(earlier.desk);
  await screen.findByText("+25.0% vs the previous 24 hours");

  vi.setSystemTime(new Date("2026-11-28T13:40:00Z"));
  ready = new Promise(() => {});
  press("button", "Refresh usage");
  await waitFor(() => expect(earlier.desk).toHaveLength(2));
  shows("+25.0% vs the previous 24 hours");
});

const cannotPick = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-disabled") === "true";

it("shows the days picked in the calendar, both ends included, and opens on them again", async () => {
  setTime(new Date(2026, 10, 28, 15, 30));
  const october = (day: number) => new Date(2026, 9, day).toISOString();
  const asked: UsageSummaryInput[] = [];
  renderMachines(["desk"], async (_, input) => {
    asked.push(input);
    return answer(input, input.until <= october(20) ? 8 : 10);
  });

  fireEvent.click(await screen.findByRole("tab", { name: "Custom" }));
  shows("Nov 27 – Nov 28 · 2 days");
  expect(["Nov 28, 2026", "Nov 29, 2026", "Next month"].map(cannotPick)).toEqual([
    false,
    true,
    true,
  ]);
  press("button", "Previous month");
  screen.getByRole("group", { name: "Oct 2026" });
  expect(cannotPick("Next month")).toBe(false);
  press("button", "Oct 23, 2026");
  press("button", "Oct 20, 2026");
  shows("Oct 20 – Oct 23 · 4 days");
  press("button", "Apply");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(isSelected("Oct 20 – Oct 23")).toBe(true);
  await screen.findByText("+25.0% vs the previous 4 days");
  const days = { since: october(20), until: october(24), resolution: "day" };
  expect(asked).toContainEqual(expect.objectContaining(days));

  press("tab", "7 days");
  await screen.findByText("0.0% vs the previous 7 days");
  press("tab", "Custom");
  shows("Oct 20 – Oct 23 · 4 days");
  press("button", "Oct 23, 2026");
  press("button", "Apply");
  await screen.findByText("Hourly cost");
  const oneDay = { since: october(23), until: october(24), resolution: "hour" };
  expect(asked).toContainEqual(expect.objectContaining(oneDay));
});

it("applies the days that the calendar names, and keeps the focus, for the keyboard", async () => {
  setTime(new Date(2026, 10, 28, 9, 0));
  renderMachines(["desk"], async (_, input) => answer(input, 10));
  fireEvent.click(await screen.findByRole("tab", { name: "Custom" }));
  const day = (name: string) => screen.getByRole("button", { name });
  press("button", "Previous month");
  press("button", "Next month");
  expect(document.activeElement).toBe(day("Nov 1, 2026"));

  const point = (name: string, pointerType = "mouse") =>
    fireEvent.pointerMove(day(name), { pointerType });
  // The day under the pointer ends the period as long as the pointer is what moves.
  point("Nov 5, 2026");
  press("button", "Nov 2, 2026");
  shows("Nov 2 · 1 day");
  point("Nov 5, 2026");
  shows("Nov 2 – Nov 5 · 4 days");
  fireEvent.keyDown(day("Nov 2, 2026"), { key: "Tab" });
  shows("Nov 2 · 1 day");
  point("Nov 5, 2026");
  press("button", "Previous month");
  press("button", "Next month");
  shows("Nov 2 · 1 day");
  // The calendar scrolls under the pointer, and a finger or a day not on offer names no end either.
  fireEvent.pointerEnter(day("Nov 9, 2026"), { pointerType: "mouse" });
  point("Nov 9, 2026", "touch");
  point("Nov 29, 2026");
  shows("Nov 2 · 1 day");
  point("Nov 5, 2026");
  press("button", "Apply");
  expect(isSelected("Nov 2 – Nov 5")).toBe(true);
});

it("goes to a month of any year on offer from the calendar's title", async () => {
  setTime(new Date(2026, 10, 28, 9, 0));
  renderMachines(["desk"], async (_, input) => answer(input, 10));
  fireEvent.click(await screen.findByRole("tab", { name: "Custom" }));
  press("button", "Nov 2026");
  expect(["Nov 2026", "Dec 2026", "Next year"].map(cannotPick)).toEqual([false, true, true]);
  for (const name of ["Previous year", "Previous year", "Previous year"]) press("button", name);
  expect(["Oct 2023", "Nov 2023", "Previous year"].map(cannotPick)).toEqual([true, false, true]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Nov 2023" }));
  press("button", "Nov 2023");
  const first = screen.getByRole("button", { name: "Nov 29, 2023" });
  expect(document.activeElement).toBe(first);
  fireEvent.click(first);
  shows("Nov 29, 2023 · 1 day");

  // The first day picked is kept on the way to the month of the second.
  press("button", "Nov 2023");
  press("button", "Next year");
  const march = screen.getByRole("button", { name: "Mar 2024" });
  fireEvent.pointerMove(march, { pointerType: "mouse" });
  shows("Nov 29, 2023 · 1 day");
  fireEvent.click(march);
  press("button", "Mar 4, 2024");
  shows("Nov 29, 2023 – Mar 4, 2024 · 97 days");
  press("button", "Mar 2024");
  press("button", "2024");
  screen.getByRole("group", { name: "Mar 2024" });
});

it("says that usage may be missing when the days picked are older than the history kept", async () => {
  setTime(new Date(2026, 10, 28, 9, 0));
  renderMachines(["desk"], async (_, input) => answer(input, 10));
  fireEvent.click(await screen.findByRole("tab", { name: "90 days" }));
  await screen.findByText("Keep at least 180 days of history to compare with the previous 90 days");
  press("tab", "Custom");
  for (const name of ["Previous month", "Previous month", "Previous month"]) press("button", name);
  press("button", "Aug 20, 2026");
  press("button", "Aug 21, 2026");
  press("button", "Apply");
  await screen.findByText("Older usage may be missing: this period needs 101 days of history");
});

it("goes by the days of history the embedding page keeps for its machines", async () => {
  setTime(new Date(2026, 10, 28, 9, 0));
  const refuse = () => Promise.reject(new Error("Unexpected settings change"));
  const keeps180Days: SettingsTransport = {
    read: async () => ({ status: "ready", revision: "hub", values: { retentionDays: 180 } }),
    write: refuse,
    reset: refuse,
  };
  renderMachines(["alpha", "beta"], async (_, input) => answer(input, 10), {
    settings: { history: keeps180Days, limits: keeps180Days, prices: keeps180Days },
  });
  fireEvent.click(await screen.findByRole("tab", { name: "90 days" }));
  await screen.findByText("0.0% vs the previous 90 days");
  hides(/days of history/);
});

/** A settings document of a daemon that keeps each write back until `written`. */
function settingsDocument(values: WireValues, written: Promise<void>) {
  const document = { revision: 1, values };
  const transport: SettingsTransport = {
    read: async () => ({
      status: "ready",
      revision: `r${document.revision}`,
      values: document.values,
    }),
    write: async ({ revision, values }) => {
      await written;
      if (revision !== `r${document.revision}`) return { status: "conflict", error: "stale" };
      document.revision += 1;
      document.values = values;
      return { status: "saved", revision: `r${document.revision}`, values };
    },
    reset: () => Promise.reject(new Error("Unexpected reset")),
  };
  return { document, transport };
}

it("keeps a running save of the days of history, and why it failed, when its dialog becomes a sheet", async () => {
  setTime(new Date(2026, 10, 28, 9, 0));
  const { promise, resolve } = deferred();
  const { document, transport } = settingsDocument({ retentionDays: 90 }, promise);
  server.summarize.mockImplementation(async (input) => answer(input, 10));
  const show = renderScreen({
    settings: { history: transport, limits: transport, prices: transport },
  });
  fireEvent.click(await screen.findByRole("tab", { name: "90 days" }));
  fireEvent.click(await screen.findByText(/^Keep at least 180 days of history/));
  const days = () => screen.findByLabelText<HTMLInputElement>(/^Days of history on/);
  const isSaving = () =>
    screen.getByRole("button", { name: /^Save history on/ }).getAttribute("aria-disabled");
  fireEvent.change(await days(), { target: { value: "213" } });
  press("button", /^Save history on/);
  await waitFor(() => expect(isSaving()).toBe("true"));

  show(true);
  expect((await days()).value).toBe("213");
  expect(isSaving()).toBe("true");
  document.revision += 1;
  resolve();
  await screen.findByText(/^Not saved · changed elsewhere/);
  expect((await days()).value).toBe("213");
});

it("saves every switch, also those clicked before the settings were left", async () => {
  const { promise, resolve } = deferred();
  const { document, transport } = settingsDocument(DEFAULT_LIMITS_SETTINGS, promise);
  const settings = { history: transport, limits: transport, prices: transport };
  const client = new QueryClient();
  const open = () =>
    render(
      <QueryClientProvider client={client}>
        <UsageBackendContext.Provider
          value={{ settings, machines: null } as Partial<UsageBackend> as UsageBackend}
        >
          <HistorySettingsScreen
            theme={theme}
            host={HOST}
            layout={{ compact: false, platform: "web" }}
          />
        </UsageBackendContext.Provider>
      </QueryClientProvider>,
    );
  open();
  fireEvent.click(await screen.findByRole("switch", { name: "Pi API-key balances" }));
  press("switch", "Extra Claude logins");
  cleanup();
  open();
  fireEvent.click(await screen.findByRole("switch", { name: "Quota history" }));
  resolve();
  await waitFor(() =>
    expect(document.values).toEqual({
      ...DEFAULT_LIMITS_SETTINGS,
      piBalances: !DEFAULT_LIMITS_SETTINGS.piBalances,
      claudeExtraLogins: !DEFAULT_LIMITS_SETTINGS.claudeExtraLogins,
      quotaHistoryEnabled: !DEFAULT_LIMITS_SETTINGS.quotaHistoryEnabled,
    }),
  );
});

it("keeps a price that could not be read when Save was pressed for a mapping of its model", async () => {
  const prices = {
    read: vi.fn<SettingsTransport["read"]>().mockRejectedValue(new Error("connection lost")),
    write: vi.fn<SettingsTransport["write"]>(),
    reset: vi.fn<SettingsTransport["reset"]>(),
  };
  renderScreen({ settings: { history: prices, limits: prices, prices } });
  fireEvent.click((await screen.findAllByRole("button", { name: "Custom model prices" }))[0]!);
  fireEvent.click(await screen.findByRole("button", { name: "Add model price" }));
  const type = (field: string, value: string) =>
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
  type("New model ID", MODEL);
  type(`Map ${MODEL} to model`, "other-model");
  const saved = { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 };
  prices.read.mockResolvedValue({
    status: "ready",
    revision: "r1",
    values: { priceOverrides: { [MODEL]: saved }, modelAliases: {} },
  });
  press("button", "Save changes");
  await screen.findByText("This model already has a row. Edit its prices there.");
  shows("Not saved · Prices not loaded");
  expect(prices.write).not.toHaveBeenCalled();
});

it("leaves a dialog to the host on a phone only", () => {
  const phone = dialogIsSheet(390, true);
  const wideCompactPage = dialogIsSheet(700, true);
  const narrowPane = dialogIsSheet(420, false);
  expect([phone, wideCompactPage, narrowPane]).toEqual([true, false, false]);
});

it("keeps the filters in the header of a phone and an overflowing menu on its screen", async () => {
  expect([headerIsStacked(390, true), headerIsStacked(800, false)]).toEqual([true, false]);
  expect([
    modelFilterInBreadcrumb(390, true, false),
    modelFilterInBreadcrumb(1280, false, true),
  ]).toEqual([true, false]);
  server.summarize.mockResolvedValue(
    summary([
      bucket("2026-11-28T11", "claude", MODEL, 5, 1_100),
      bucket("2026-11-28T11", "codex", "gpt-5.4", 3, 1_100),
    ]),
  );
  renderScreen({}, true);
  await screen.findAllByText("$8.00");
  const breadcrumb = within(screen.getByRole("navigation", { name: "Usage breadcrumb" }));
  for (const filter of ["providers", "projects", "models"]) {
    breadcrumb.getByRole("button", { name: `Filter ${filter}` });
  }

  onTestFinished(() => void vi.unstubAllGlobals());
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const box = this.getAttribute("role") === "menu" ? [200, 80, 240, 440] : [0, 0, 0, 0];
    const [left, top, width, height] = box as [number, number, number, number];
    const sides = { left, top, right: left + width, bottom: top + height };
    return { ...sides, x: left, y: top, width, height, toJSON: () => sides };
  });
  press("button", "Filter projects");
  const menu = screen.getByRole("menu", { name: "Filter projects" });
  const search = within(menu).getByRole("textbox", { name: "Search projects" });
  search.focus();
  // The keyboard of a phone leaves little of the screen: the search stays, with the focus.
  vi.stubGlobal("innerHeight", 160);
  fireEvent(window, new Event("resize"));
  expect(parseFloat(menu.style.left)).toBeLessThan(0);
  expect(parseFloat(menu.style.maxHeight)).toBeGreaterThan(0);
  expect(parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(72);
  expect(within(menu).getByRole("textbox", { name: "Search projects" })).toBe(search);
  expect(document.activeElement).toBe(search);
});

const weekly = (usedPct: number, more: Partial<Window> = {}): Window => ({
  id: "weekly",
  label: "Weekly",
  usedPct,
  durationSeconds: 7 * 24 * 3600,
  ...more,
});
const session = (usedPct: number): Window => ({
  id: "five_hour",
  label: "5-hour",
  usedPct,
  durationSeconds: 5 * 3600,
});
const available = (planLabel: string, ...windows: Window[]) =>
  ({ status: "available", planLabel, windows }) as const;

const entry = (
  sourceId: string,
  report: ReportEntry["report"],
  { account: label, ...more }: Partial<Omit<ReportEntry, "account">> & { account?: string } = {},
): ReportEntry => ({
  id: `${sourceId}:default`,
  sourceId,
  sourceLabel: `${sourceId[0]!.toUpperCase()}${sourceId.slice(1)}`,
  account: label === undefined ? {} : { label },
  fetchedAt: FETCHED,
  report,
  ...more,
});

/** Opens Limits on a Paseo that reports `reports`. */
function openLimits(...reports: ReportEntry[]) {
  const list = vi.fn<ListUsage>().mockResolvedValue({ reports });
  listUsage = list;
  renderScreen();
  press("tab", "Limits");
  return list;
}

const recorded = (call: number): readonly { accountKey: string }[] =>
  server.record.mock.calls[call]![0].snapshots;

it("says when Paseo cannot report limits", () => {
  renderScreen({}, true);
  choose("Usage metric", "Limits");
  shows("Usage limits are unavailable in this version of Paseo.");
});

it("reads the logins of this machine beside Paseo's reports, and runs `agy` only on refresh", async () => {
  const expired = { expiresAt: "2000-01-01T00:00:00Z", configDir: "~/.claude.work" };
  const login = { email: "work@example.com", planLabel: null, windows: [], fetchedAt: null };
  server.claude.mockResolvedValueOnce({
    accounts: [{ ...login, error: { ...expired, windows: false } }],
  });
  server.antigravity.mockRejectedValueOnce(new Error("Unknown RPC: limits.antigravity-logins"));
  const list = openLimits();
  await screen.findByText(
    /^The token saved on Selected host for ~\/\.claude\.work expired \d+d ago; .*`CLAUDE_CONFIG_DIR=~\/\.claude\.work claude`/,
  );
  expect(list.mock.calls[0]![0]?.forceRefresh).toBeUndefined();
  expect(server.antigravity).not.toHaveBeenCalled();

  press("button", "Refresh usage");
  await waitFor(() => {
    for (const read of [list, server.credits, server.claude]) expect(read).toHaveBeenCalledTimes(2);
    expect(server.antigravity).toHaveBeenCalledTimes(1);
  });
  expect(list.mock.calls[1]![0]).toMatchObject({ forceRefresh: true });
  expect(list.mock.calls[1]![0]?.reportIds).toBeUndefined();
  hides(/limits\.antigravity-logins/);
});

it("refreshes one unchecked account, keeps the others, and records only what was read now", async () => {
  const codex = entry("codex", available("Pro", weekly(30)), {
    account: "me@example.com",
    providerInstances: [{ id: "work", label: "Work Codex" }],
  });
  const stale = entry(
    "claude",
    { status: "error", error: "Rate limited" },
    {
      account: "old@example.com",
      lastSuccessful: {
        fetchedAt: "2026-11-27T12:00:00Z",
        report: available("Max", weekly(60)),
      },
    },
  );
  const fresh = entry("antigravity", available("Ultra", weekly(10)), {
    fetchedAt: "2026-11-28T12:05:00Z",
    refresh: "manual",
  });
  const list = openLimits(codex, stale, entry("antigravity", { status: "not_fetched" }));
  await screen.findByText("Not checked yet. Antigravity usage updates only when you refresh it.");
  // A provider alias names the card; the stale read keeps its figures and says why.
  shows("Work Codex", /Claude \(old@example\.com\): Rate limited/);
  await waitFor(() => expect(server.record).toHaveBeenCalledTimes(1));
  expect(recorded(0)).toMatchObject([
    { provider: "codex", accountKey: "me@example.com", remainingPct: 70 },
  ]);

  const { promise, resolve } = deferred();
  list.mockImplementation(async (options) => {
    options?.onReport?.(fresh);
    await promise;
    return { reports: [fresh] };
  });
  press("button", "Refresh Antigravity");
  await screen.findByText("90%");
  expect(list.mock.calls[1]![0]).toMatchObject({
    reportIds: ["antigravity:default"],
    forceRefresh: true,
  });
  shows("Work Codex");
  expect(server.antigravity).toHaveBeenCalledWith({ email: null });
  expect(server.record).toHaveBeenCalledTimes(1);

  // Leaving Limits before the refresh answers still records it.
  press("tab", "Cost");
  await act(async () => resolve());
  await waitFor(() => expect(server.record).toHaveBeenCalledTimes(2));
  expect(recorded(1)).toContainEqual(
    expect.objectContaining({
      provider: "antigravity",
      accountKey: "antigravity",
      remainingPct: 90,
      capturedAtMs: Date.parse("2026-11-28T12:05:00Z"),
    }),
  );
  expect(recorded(1)).not.toContainEqual(expect.objectContaining({ provider: "claude" }));
});

it("asks for just the named Antigravity login when refreshing its card", async () => {
  const list = openLimits(
    entry(
      "antigravity",
      { status: "not_fetched" },
      {
        id: "antigravity:work",
        account: "work@example.com",
      },
    ),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Refresh Antigravity" }));
  await waitFor(() =>
    expect(server.antigravity).toHaveBeenCalledWith({ email: "work@example.com" }),
  );
  expect(list.mock.calls[1]![0]?.reportIds).toEqual(["antigravity:work"]);
});

it("offers resets only on the uniquely identified Claude account", async () => {
  const [shared, other] = ["shared@example.com", "other@example.com"];
  server.credits.mockResolvedValue({
    accounts: [shared, other].map((email) => ({
      provider: "claude",
      email,
      availableCount: 1,
      options: [{ creditId: "choice", label: "Full reset", description: "", availableCount: 1 }],
    })),
    errors: [],
  });
  const team = (name: string, account: string) =>
    entry("claude", available("Max", weekly(90)), {
      id: `claude:${name}`,
      providerInstances: [{ id: name, label: `Team ${name}` }],
      account,
    });
  openLimits(team("A", shared!), team("B", shared!), team("C", other!));
  await screen.findByRole("button", { name: /Team C.*1 reset credit banked/ });
  expect(screen.getAllByRole("button", { name: /Team [AB].*left/ })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /Team [AB].*reset credit banked/ })).toBeNull();
});

it("tells a source's unlabeled accounts apart in cards and history without showing their ids", async () => {
  const unlabeled = (key: string, usedPct: number) =>
    entry("cursor", available("Pro", weekly(usedPct)), { id: `cursor:${key}` });
  const reports = [
    unlabeled("secret-first", 10),
    unlabeled("secret-second", 20),
    entry("grok", available("Pro", weekly(30))),
  ];
  openLimits(...reports);
  const segments = await screen.findAllByRole("button", { name: /^Cursor \(#[0-9a-f]{6}\):/ });
  const names = segments.map((segment) => segment.getAttribute("aria-label")!.split(":")[0]);
  expect(new Set(names).size).toBe(2);
  expect(document.body.innerHTML).not.toContain("secret");

  await waitFor(() => expect(server.record).toHaveBeenCalled());
  const keys = recorded(0).map(({ accountKey }) => accountKey);
  expect(new Set(keys).size).toBe(3);
  expect(keys).toContain("grok");
  expect(keys.join()).not.toContain("secret");
  // The background sampler reads the same reports and must write the same series.
  const sampled = reports.flatMap((report) => usageReportToQuotaSnapshots(report));
  expect(sampled.map(({ accountKey }) => accountKey)).toEqual(keys);
});

const openView = (window: string, tab: string) =>
  fireEvent.click(
    within(screen.getByRole("tablist", { name: window })).getByRole("tab", { name: tab }),
  );

it.each(["while", "after"])(
  "reads an open history again when a reading is stored %s it is read",
  async (stored) => {
    const store = deferred<unknown>();
    const firstRead = deferred<unknown>();
    server.record.mockReturnValueOnce(store.promise);
    server.history.mockReturnValueOnce(firstRead.promise).mockResolvedValueOnce({
      ...emptyHistory(7),
      series: [
        quotaSeries({
          provider: "claude",
          accountKey: "claude",
          windowId: "seven_day",
          historyThroughMs: Date.parse(FETCHED),
          nextResetAtMs: Date.parse("2026-12-05T12:00:00Z"),
          bars: [quotaBucket("2026-11-28T08:00:00Z", 75, 4 * HOUR)],
        }),
      ],
    });
    openLimits(entry("claude", available("Max", weekly(25, { resetsAt: "2026-12-05T12:00:00Z" }))));
    await screen.findByText("75%");
    expect(server.history).not.toHaveBeenCalled();
    openView("Weekly view", "Line");
    await waitFor(() => expect(server.history).toHaveBeenCalledTimes(1));

    expect(server.record).toHaveBeenCalledTimes(1);
    const isStored = { recorded: 1, resetsDetected: 0 };
    if (stored === "while") store.resolve(isStored);
    await act(async () => firstRead.resolve(emptyHistory(7)));
    if (stored === "after") {
      await screen.findByText("No history recorded yet");
      store.resolve(isStored);
    }
    await waitFor(() => expect(server.history).toHaveBeenCalledTimes(2));
    await screen.findByText(/Through /);
  },
);

async function openCodexLimits() {
  const list = openLimits(entry("codex", available("Pro", session(20), weekly(30))));
  await screen.findByText("80%");
  await waitFor(() => expect(server.record).toHaveBeenCalledTimes(1));
  return list;
}

it("reads a history once it is opened, for a week and not for 5h, and again on refresh", async () => {
  const list = await openCodexLimits();
  expect(server.history).not.toHaveBeenCalled();
  expect(screen.queryByRole("tablist", { name: "Session view" })).toBeNull();
  openView("Weekly view", "Bar");
  await waitFor(() => expect(server.history).toHaveBeenCalledWith({ days: 7 }));
  openView("Weekly history range", "30d");
  await waitFor(() => expect(server.history).toHaveBeenCalledWith({ days: 30 }));
  await screen.findAllByText("No history recorded yet");

  const reads = server.history.mock.calls.length;
  const fetchedAt = "2026-11-28T12:01:00Z";
  list.mockResolvedValue({
    reports: [entry("codex", available("Pro", session(25), weekly(55)), { fetchedAt })],
  });
  press("button", "Refresh usage");
  await waitFor(() => expect(server.record).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(server.history.mock.calls.length).toBeGreaterThan(reads));
  expect(list).toHaveBeenCalledTimes(2);
});

it("stores a reading again when a history is opened after the first try failed", async () => {
  server.record.mockRejectedValueOnce(new Error("Connection lost"));
  await openCodexLimits();
  openView("Weekly view", "Bar");
  await waitFor(() => expect(server.record).toHaveBeenCalledTimes(2));
  expect(recorded(1)).toEqual(recorded(0));
});

it("polls one open range while old logs are read, and reads the others once that is done", async () => {
  const reads: Record<number, number> = { 7: 0, 30: 0 };
  server.history.mockImplementation(async ({ days }: { days: number }) => {
    reads[days]! += 1;
    // The second poll of the wider range finds the logs read.
    return { ...emptyHistory(days), ...(reads[30]! < 3 && { passiveScanPending: true }) };
  });
  await openCodexLimits();
  openView("Weekly view", "Bar");
  openView("Weekly history range", "30d");
  await waitFor(() => expect(reads).toEqual({ 7: 1, 30: 2 }), { timeout: 2000 });
  await waitFor(() => expect(reads).toEqual({ 7: 2, 30: 3 }), { timeout: 2000 });
});

const { report: vibeReport } = vibeReportChangedEvent(FETCHED).payload;

it("offers Mistral Vibe on Limits only, records its readings, and hides it from that menu", async () => {
  listUsage = async () => ({ reports: [vibeReport] });
  renderScreen();
  press("button", "Filter providers");
  const offered = within(screen.getByRole("menu", { name: "Filter providers" }))
    .getAllByRole("checkbox")
    .map((item) => item.getAttribute("aria-label"));
  expect(offered).toContain("Kilo Code");
  expect(offered).not.toContain("Mistral Vibe");
  press("button", "Filter providers");

  press("tab", "Limits");
  await screen.findByText("API · Monthly");
  shows("Monthly");
  await waitFor(() => expect(server.record).toHaveBeenCalled());
  expect(recorded(0)).toMatchObject([
    { provider: "mistral-vibe", windowId: "monthly", usedPct: 42 },
    { provider: "mistral-vibe", windowId: "api_monthly", usedPct: 100 },
  ]);

  press("button", "Filter providers");
  press("checkbox", "Mistral Vibe");
  await waitFor(() => hides("API · Monthly"));
  press("tab", "Cost");
  expect(screen.getByRole("button", { name: "Filter providers" }).textContent).toContain(
    "All providers",
  );
});

it("shows the tighter Mistral Vibe allowance in the sidebar", async () => {
  listUsage = async () => ({ reports: [vibeReport] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UsageSidebarItem
        currentScreen={null}
        openScreen={() => {}}
        openPopover={() => {}}
        theme={theme}
        layout={{ compact: false, platform: "web" }}
        host={HOST}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Token Tally: Mistral Vibe API 0% left" });
});
