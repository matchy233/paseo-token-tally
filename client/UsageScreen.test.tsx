/** @vitest-environment jsdom */
import type { PluginPaseoApi, PluginScreenProps } from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary, UsageSummary, type UsageSummaryInput } from "../shared/usage.js";
import { vibeReportChangedEvent } from "../shared/mistralVibe.fixtures.js";
import { withPluginUsageBackend } from "./PluginUsageBackend.js";
import type { SettingsTransport } from "./settingsApi.js";
import { type UsageBackend, UsageBackendContext, useUsageBackend } from "./usageBackend.js";
import { UsageScreen } from "./UsageScreen.js";
import { UsageSidebarItem } from "./UsageSidebarItem.js";
import { headerIsStacked, modelFilterInBreadcrumb } from "./responsive.js";
import { usageReportToQuotaSnapshots } from "../shared/contracts/quotaSnapshots.js";

const {
  summarizeHere,
  listCredits,
  listLogins,
  listAntigravityLogins,
  readHistory,
  recordSnapshots,
  usePaseo,
} = vi.hoisted(() => ({
  summarizeHere: vi.fn(),
  listCredits: vi.fn(),
  listLogins: vi.fn(),
  listAntigravityLogins: vi.fn(),
  readHistory: vi.fn(),
  recordSnapshots: vi.fn(),
  usePaseo: vi.fn<() => Partial<PluginPaseoApi>>(),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo,
  useSettings: () => ({
    status: "ready",
    values: {},
    revision: "missing",
    save: async () => true,
  }),
  useRpc: ({ name }: { name: string }) => {
    if (name === getUsageSummary.name) return summarizeHere;
    if (name === listResetCredits.name) return listCredits;
    if (name === listClaudeLoginLimits.name) return listLogins;
    if (name === listAntigravityLoginLimits.name) return listAntigravityLogins;
    if (name === getQuotaHistory.name) return readHistory;
    if (name === recordQuotaSnapshots.name) return recordSnapshots;
    if (name.startsWith("settings."))
      return async () => ({ status: "ready", revision: "missing", values: { retentionDays: 90 } });
    if (name === redeemResetCredit.name)
      return () => Promise.reject(new Error("Unexpected redemption"));
    throw new Error(`Unexpected RPC: ${name}`);
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  SidebarRow: () => null,
  ScrollView: ({ children }: { children: ReactNode }) => children,
  TextInput: (props: Record<string, unknown>) => (
    <input
      aria-label={typeof props.accessibilityLabel === "string" ? props.accessibilityLabel : undefined}
      value={typeof props.value === "string" ? props.value : ""}
      onChange={() => {}}
    />
  ),
  useToast: () => ({}),
}));

type Paseo = Partial<PluginPaseoApi>;
type ListUsage = PluginPaseoApi["usage"]["list"];
type ReportEntry = Awaited<ReturnType<ListUsage>>["reports"][number];
type Window = Extract<ReportEntry["report"], { status: "available" }>["windows"][number];

const usageHost = (list: ListUsage): Paseo => ({ usage: { list } });

function weekly(usedPct: number): Window {
  return { id: "weekly", label: "Weekly", usedPct, durationSeconds: 7 * 24 * 3600 };
}

function session(usedPct: number): Window {
  return { id: "five_hour", label: "5-hour", usedPct, durationSeconds: 5 * 3600 };
}

function entry(
  sourceId: string,
  report: ReportEntry["report"],
  extra: Partial<ReportEntry> = {},
): ReportEntry {
  return {
    id: `${sourceId}:default`,
    sourceId,
    sourceLabel: `${sourceId[0]!.toUpperCase()}${sourceId.slice(1)}`,
    account: {},
    fetchedAt: "2026-11-28T12:00:00Z",
    report,
    ...extra,
  };
}

const available = (planLabel: string, ...windows: Window[]) =>
  ({ status: "available", planLabel, windows }) as const;

/** The plugin's backend, with what an embedding page would replace. */
function Overridden({
  override,
  ...props
}: PluginScreenProps & { readonly override: Partial<UsageBackend> }) {
  const backend = useUsageBackend();
  return (
    <UsageBackendContext.Provider value={{ ...backend, ...override }}>
      <UsageScreen {...props} />
    </UsageBackendContext.Provider>
  );
}

const Screen = withPluginUsageBackend(Overridden);

function chooseHeaderOption(control: "Usage period" | "Usage metric", option: string) {
  fireEvent.click(screen.getByRole("button", { name: control }));
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}

function renderUsage(
  paseo: Paseo = {},
  compact = true,
  buckets: UsageSummary["buckets"] = [],
  override: Partial<UsageBackend> = {},
) {
  const props: PluginScreenProps = {
    host: { id: "selected", label: "Selected host" },
    layout: { compact, platform: compact ? "ios" : "web" },
    openScreen: () => {},
    params: {},
    theme: {
      colors: {
        surface0: "#fff",
        surface1: "#fafafa",
        surface2: "#eee",
        border: "#ccc",
        foreground: "#111",
        foregroundMuted: "#555",
        accent: "#04c",
        accentForeground: "#fff",
        statusSuccess: "#080",
        statusWarning: "#a60",
        statusDanger: "#c00",
      },
    },
  };
  usePaseo.mockReturnValue(paseo);
  listCredits.mockResolvedValue({ accounts: [], errors: [] });
  listLogins.mockResolvedValue({ accounts: [] });
  listAntigravityLogins.mockResolvedValue({ accounts: [] });
  readHistory.mockResolvedValue({
    generatedAt: "2026-11-28T12:00:00Z",
    days: 30,
    bucketHours: 12,
    series: [],
  });
  recordSnapshots.mockResolvedValue({ recorded: 0, resetsDetected: 0 });
  summarizeHere.mockResolvedValue(
    UsageSummary.parse({
      readAt: "2026-11-28T12:00:00Z",
      resolution: "hour",
      timeZone: "UTC",
      buckets,
      sources: [],
      pricing: { status: "fresh", fetchedAt: null, knownModels: buckets.length },
      scanDurationMs: 0,
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Screen {...props} override={override} />
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps figures on screen across period changes, preserves Breakdown tab, and shows stale data with inline error", async () => {
  const sampleBuckets: UsageSummary["buckets"] = [
    {
      bucket: "2026-11-28T11",
      provider: "claude",
      model: "claude-sonnet-4-5",
      totals: {
        uncachedInputTokens: 1_000,
        cachedInputTokens: 500,
        cacheCreationTokens: 0,
        outputTokens: 400,
        reasoningTokens: 0,
      },
      costUsd: 12.34,
      categoryCostUsd: { input: 6.34, cacheRead: 1, cacheWrite: 0, output: 5 },
      cacheSavingsUsd: 0.5,
      records: 3,
      unpricedRecords: 0,
    },
  ];
  renderUsage({}, true, sampleBuckets);
  await screen.findAllByText("$12.34");
  const answered = await summarizeHere.mock.results[0]!.value;

  fireEvent.click(await screen.findByRole("tab", { name: "Project" }));

  let resolveNext = (_: unknown) => {};
  summarizeHere.mockReturnValue(new Promise((resolve) => (resolveNext = resolve)));
  chooseHeaderOption("Usage period", "7 days");
  expect(screen.getByText("Hourly cost")).toBeTruthy();
  expect(screen.getAllByText("$12.34").length).toBeGreaterThan(0);

  resolveNext({
    ...answered,
    resolution: "day",
    buckets: sampleBuckets.map((entry) => ({ ...entry, bucket: "2026-11-28" })),
  });
  await screen.findByText("Daily cost");
  expect(screen.getAllByText("$12.34").length).toBeGreaterThan(0);
  expect((await screen.findByRole("tab", { name: "Project" })).getAttribute("aria-selected")).toBe("true");

  summarizeHere.mockRejectedValue(Object.assign(new Error("Temporary read failure"), { name: "ZodError" }));
  chooseHeaderOption("Usage period", "30 days");
  await screen.findByText("Temporary read failure");
  expect(screen.getByText("Daily cost")).toBeTruthy();
  expect(screen.getAllByText("$12.34").length).toBeGreaterThan(0);
});

it("reads every machine an embedding page supplies and adds their costs together", async () => {
  const bucket = (costUsd: number): UsageSummary["buckets"][number] => ({
    bucket: "2026-11-28T11",
    provider: "claude",
    model: "claude-sonnet-4-5",
    totals: {
      uncachedInputTokens: 1_000,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 100,
      reasoningTokens: 0,
    },
    costUsd,
    categoryCostUsd: { input: costUsd, cacheRead: 0, cacheWrite: 0, output: 0 },
    cacheSavingsUsd: 0,
    records: 1,
    unpricedRecords: 0,
  });
  const costs: Record<string, number> = { desk: 10.5, mini: 4.25 };
  const summarize = vi.fn<UsageBackend["summarize"]>(async (serverId, input) =>
    UsageSummary.parse({
      readAt: "2026-11-28T12:00:00Z",
      resolution: input.resolution,
      timeZone: input.timeZone,
      buckets: [bucket(costs[serverId]!)],
      sources: [{ provider: "claude", status: "ok", sessions: 1, scannedFiles: 1, message: null }],
      pricing: { status: "fresh", fetchedAt: null, knownModels: 1 },
      scanDurationMs: 0,
    }),
  );
  renderUsage({}, false, [], {
    machines: [
      { serverId: "desk", label: "Desk", status: "online" },
      { serverId: "mini", label: "Mini", status: "online" },
    ],
    summarize,
  });

  await screen.findAllByText("$14.75");
  const asked = new Set(summarize.mock.calls.map(([serverId]) => serverId));
  expect(asked).toEqual(new Set(["desk", "mini"]));
  expect(summarizeHere).not.toHaveBeenCalled();
});

it("counts sessions two machines share once, in this period and the one before", async () => {
  const day = (iso: string) => iso.slice(0, 10);
  // Both machines hold s1; it ran in both periods. Only Mini has s2, from this period.
  const held = (serverId: string, input: UsageSummaryInput) => {
    const current = Date.parse(input.until) > Date.now() - 24 * 60 * 60_000;
    return [
      { sessionId: "s1", costUsd: current ? 10 : 8 },
      ...(serverId === "mini" && current ? [{ sessionId: "s2", costUsd: 5 }] : []),
    ].map((session, index) => ({ ...session, project: `p${index}`, bucket: day(input.since) }));
  };
  const summarize = vi.fn<UsageBackend["summarize"]>(async (serverId, input) =>
    UsageSummary.parse({
      readAt: "2026-11-28T12:00:00Z",
      resolution: input.resolution,
      timeZone: input.timeZone,
      buckets: held(serverId, input).map(({ costUsd, project, bucket }) => ({
        bucket,
        provider: "claude",
        model: "claude-sonnet-4-5",
        project,
        agent: null,
        totals: {
          uncachedInputTokens: costUsd * 100,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        costUsd,
        categoryCostUsd: { input: costUsd, cacheRead: 0, cacheWrite: 0, output: 0 },
        cacheSavingsUsd: 0,
        records: 1,
        unpricedRecords: 0,
      })),
      sessionPresence: input.sessionPresence
        ? held(serverId, input).map(({ sessionId, costUsd, project, bucket }) => ({
            provider: "claude",
            sessionId,
            buckets: [bucket],
            tokens: [costUsd * 100],
            firstAtMs: [Date.parse(input.since)],
            attribution: { project, agent: null, inherited: false },
          }))
        : undefined,
      toolPresence: input.sessionPresence ? [] : undefined,
      sources: [
        {
          provider: "claude",
          status: "ok",
          sessions: held(serverId, input).length,
          scannedFiles: 1,
          message: null,
          storeId: "same-oldest-files",
        },
      ],
      pricing: { status: "fresh", fetchedAt: null, knownModels: 1 },
      scanDurationMs: 0,
    }),
  );
  renderUsage({}, false, [], {
    machines: [
      { serverId: "desk", label: "Desk", status: "online" },
      { serverId: "mini", label: "Mini", status: "online" },
    ],
    summarize,
  });
  fireEvent.click(await screen.findByRole("tab", { name: "7 days" }));

  await screen.findAllByText("$15.00");
  // 15 now against 8 before.
  await screen.findByText("+87.5% vs the previous 7 days");
  expect(screen.queryByText(/skipped, same files/)).toBeNull();
});

/** A summary of one Claude record that cost `costUsd`, in the first bucket of `input`. */
function oneRecord(input: UsageSummaryInput, costUsd: number): UsageSummary {
  return UsageSummary.parse({
    readAt: new Date().toISOString(),
    resolution: input.resolution,
    timeZone: input.timeZone,
    buckets: [
      {
        bucket: input.since.slice(0, input.resolution === "hour" ? 13 : 10),
        provider: "claude",
        model: "claude-sonnet-4-5",
        totals: {
          uncachedInputTokens: 1_000,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        costUsd,
        categoryCostUsd: { input: costUsd, cacheRead: 0, cacheWrite: 0, output: 0 },
        cacheSavingsUsd: 0,
        records: 1,
        unpricedRecords: 0,
      },
    ],
    sources: [{ provider: "claude", status: "ok", sessions: 0, scannedFiles: 0, message: null }],
    pricing: { status: "fresh", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 0,
  });
}

it("reads the period before again on refresh, also within the same minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T10:05:05Z") });
  try {
    let earlierCost = 8;
    let ready = Promise.resolve();
    const earlierAnswers: string[] = [];
    renderUsage({}, false, [], {
      machines: [
        { serverId: "desk", label: "Desk", status: "online" },
        { serverId: "mini", label: "Mini", status: "online" },
      ],
      summarize: async (serverId, input) => {
        if (serverId === "mini") await ready;
        const earlier = input.since < "2026-11-27T11:00:00.000Z";
        if (earlier) earlierAnswers.push(serverId);
        return oneRecord(input, earlier ? earlierCost : 10);
      },
    });
    await screen.findByText("+25.0% vs the previous 24 hours");

    earlierCost = 5;
    let answerMini = () => {};
    ready = new Promise<void>((resolve) => (answerMini = resolve));
    vi.setSystemTime(new Date("2026-11-28T10:05:35Z"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
    await waitFor(() => expect(earlierAnswers).toEqual(["desk", "mini", "desk"]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByText("+25.0% vs the previous 24 hours")).toBeTruthy();

    answerMini();
    await screen.findByText("+100.0% vs the previous 24 hours");
  } finally {
    vi.useRealTimers();
  }
});

it("compares every machine over the period just before the one on screen, also while it refreshes", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T12:59:50Z") });
  try {
    const asked: { serverId: string; input: UsageSummaryInput }[] = [];
    let answerMini = () => {};
    let ready = new Promise<void>((resolve) => (answerMini = resolve));
    const shownSince = "2026-11-27T13:00:00.000Z";
    const summarize = vi.fn<UsageBackend["summarize"]>(async (serverId, input) => {
      asked.push({ serverId, input });
      if (serverId === "mini") await ready;
      return oneRecord(input, input.since < shownSince ? 8 : 10);
    });
    renderUsage({}, false, [], {
      machines: [
        { serverId: "desk", label: "Desk", status: "online" },
        { serverId: "mini", label: "Mini", status: "online" },
      ],
      summarize,
    });
    const earlierAsks = (serverId: string) =>
      asked.flatMap(({ serverId: id, input }) =>
        id === serverId && input.since < shownSince ? [input] : [],
      );
    vi.setSystemTime(new Date("2026-11-28T13:05:00Z"));
    await waitFor(() => expect(earlierAsks("desk")).toHaveLength(1));
    vi.setSystemTime(new Date("2026-11-28T13:10:00Z"));
    answerMini();
    await waitFor(() => expect(earlierAsks("mini")).toHaveLength(1));

    expect(earlierAsks("desk")[0]?.until).toBe(shownSince);
    expect(earlierAsks("mini")).toEqual(earlierAsks("desk"));
    await screen.findByText("+25.0% vs the previous 24 hours");

    vi.setSystemTime(new Date("2026-11-28T13:40:00Z"));
    ready = new Promise(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
    await waitFor(() => expect(earlierAsks("desk")).toHaveLength(2));
    expect(screen.getByText("+25.0% vs the previous 24 hours")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("shows the days picked in the calendar, both ends included, and opens on them again", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 28, 15, 30) });
  try {
    const localMidnight = (month: number, day: number) => new Date(2026, month, day).toISOString();
    const asked: UsageSummaryInput[] = [];
    renderUsage({}, false, [], {
      machines: [{ serverId: "desk", label: "Desk", status: "online" }],
      summarize: async (_serverId, input) => {
        asked.push(input);
        return oneRecord(input, input.until <= localMidnight(9, 20) ? 8 : 10);
      },
    });
    const pressDay = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

    fireEvent.click(await screen.findByRole("tab", { name: "Custom" }));
    const calendar = screen.getByRole("dialog", { name: "Custom period" });
    expect(within(calendar).getByText("Nov 27 – Nov 28 · 2 days")).toBeTruthy();
    const unavailable = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-disabled") === "true";
    expect(["Nov 28, 2026", "Nov 29, 2026", "Next month"].map(unavailable)).toEqual([
      false,
      true,
      true,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(within(calendar).getByRole("group", { name: "Oct 2026" })).toBeTruthy();
    expect(unavailable("Next month")).toBe(false);
    pressDay("Oct 23, 2026");
    pressDay("Oct 20, 2026");
    expect(within(calendar).getByText("Oct 20 – Oct 23 · 4 days")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("tab", { name: "Oct 20 – Oct 23" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.findByText("+25.0% vs the previous 4 days");
    expect(asked).toContainEqual(
      expect.objectContaining({
        since: localMidnight(9, 20),
        until: localMidnight(9, 24),
        resolution: "day",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
    await screen.findByText("0.0% vs the previous 7 days");
    fireEvent.click(screen.getByRole("tab", { name: "Custom" }));
    expect(screen.getByText("Oct 20 – Oct 23 · 4 days")).toBeTruthy();
    pressDay("Oct 23, 2026");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Hourly cost");
    expect(asked).toContainEqual(
      expect.objectContaining({
        since: localMidnight(9, 23),
        until: localMidnight(9, 24),
        resolution: "hour",
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("says that usage may be missing when the days picked are older than the history kept", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 28, 9, 0) });
  try {
    renderUsage({}, false, [], {
      machines: [{ serverId: "desk", label: "Desk", status: "online" }],
      summarize: async (_serverId, input) => oneRecord(input, 10),
    });
    fireEvent.click(await screen.findByRole("tab", { name: "90 days" }));
    await screen.findByText("Keep at least 180 days of history to compare with the previous 90 days");

    fireEvent.click(screen.getByRole("tab", { name: "Custom" }));
    for (let month = 0; month < 3; month += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Aug 20, 2026" }));
    fireEvent.click(screen.getByRole("button", { name: "Aug 21, 2026" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByText("Older usage may be missing: this period needs 101 days of history");
  } finally {
    vi.useRealTimers();
  }
});

it("goes by the days of history the embedding page keeps for its machines", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 28, 9, 0) });
  const unexpected = () => Promise.reject(new Error("Unexpected settings change"));
  const keeps180Days: SettingsTransport = {
    read: async () => ({ status: "ready", revision: "hub", values: { retentionDays: 180 } }),
    write: unexpected,
    reset: unexpected,
  };
  try {
    renderUsage({}, false, [], {
      machines: [
        { serverId: "alpha", label: "Alpha", status: "online" },
        { serverId: "beta", label: "Beta", status: "online" },
      ],
      summarize: async (_serverId, input) => oneRecord(input, 10),
      settings: { history: keeps180Days, limits: keeps180Days, prices: keeps180Days },
    });
    fireEvent.click(await screen.findByRole("tab", { name: "90 days" }));
    await screen.findByText("0.0% vs the previous 90 days");
    expect(screen.queryByText(/days of history/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("asks a single machine for no session detail", async () => {
  renderUsage();
  await waitFor(() => expect(summarizeHere).toHaveBeenCalled());
  expect(summarizeHere.mock.calls[0]![0]).not.toHaveProperty("sessionPresence");
});

it("loads Limits via usage.list(), merges extra Claude logins, and runs Antigravity logins only on refresh", async () => {
  renderUsage();
  chooseHeaderOption("Usage metric", "Limits");
  expect(screen.getByText("Usage limits are unavailable in this version of Paseo.")).toBeTruthy();
  cleanup();
  listAntigravityLogins.mockClear();

  const list = vi.fn<ListUsage>().mockResolvedValue({ reports: [] });
  renderUsage(usageHost(list));
  listLogins.mockResolvedValueOnce({
    accounts: [
      {
        email: "work@example.com",
        planLabel: null,
        windows: [],
        fetchedAt: null,
        error: { expiresAt: "2000-01-01T00:00:00Z", configDir: "~/.claude.work", windows: false },
      },
    ],
  });
  listAntigravityLogins.mockRejectedValueOnce(new Error("Unknown RPC: limits.antigravity-logins"));

  chooseHeaderOption("Usage metric", "Limits");
  await screen.findByText(
    /^The token saved on Selected host for ~\/\.claude\.work expired \d+d ago; .*`CLAUDE_CONFIG_DIR=~\/\.claude\.work claude`/,
  );
  // The automatic read leaves manual sources alone, and nothing runs `agy`.
  expect(list.mock.calls[0]![0]?.forceRefresh).toBeUndefined();
  expect(listAntigravityLogins).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
  await waitFor(() => {
    expect(list).toHaveBeenCalledTimes(2);
    expect(listCredits).toHaveBeenCalledTimes(2);
    expect(listLogins).toHaveBeenCalledTimes(2);
    expect(listAntigravityLogins).toHaveBeenCalledTimes(1);
  });
  expect(list.mock.calls[1]![0]).toMatchObject({ forceRefresh: true });
  expect(list.mock.calls[1]![0]?.reportIds).toBeUndefined();
  expect(screen.queryByText(/limits\.antigravity-logins/)).toBeNull();
});

it("refreshes one unchecked account, keeps the others shown, and records only what was freshly read", async () => {
  const codex = entry("codex", available("Pro", weekly(30)), {
    account: { label: "me@example.com" },
    providerInstances: [{ id: "work", label: "Work Codex" }],
  });
  const retained = entry(
    "claude",
    { status: "error", error: "Rate limited" },
    {
      account: { label: "old@example.com" },
      lastSuccessful: {
        fetchedAt: "2026-11-27T12:00:00Z",
        report: available("Max", weekly(60)),
      },
    },
  );
  const unchecked = entry("antigravity", { status: "not_fetched" });
  let finish!: () => void;
  const fresh = entry("antigravity", available("Ultra", weekly(10)), {
    fetchedAt: "2026-11-28T12:05:00Z",
    refresh: "manual",
  });
  const list = vi.fn<ListUsage>().mockImplementation(async (options) => {
    if (!options?.reportIds) return { reports: [codex, retained, unchecked] };
    options.onReport?.(fresh);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { reports: [fresh] };
  });
  renderUsage(usageHost(list), false);

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByText(
    "Not checked yet. Antigravity usage updates only when you refresh it.",
  );
  // A provider alias names the card; the stale read keeps its figures and says why.
  expect(screen.getByText("Work Codex")).toBeTruthy();
  expect(screen.getByText(/Claude \(old@example\.com\): Rate limited/)).toBeTruthy();
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));
  expect(recordSnapshots.mock.calls[0]![0].snapshots).toMatchObject([
    { provider: "codex", accountKey: "me@example.com", remainingPct: 70 },
  ]);

  fireEvent.click(screen.getByRole("button", { name: "Refresh Antigravity" }));
  await screen.findByText("90%");
  expect(list.mock.calls[1]![0]).toMatchObject({
    reportIds: ["antigravity:default"],
    forceRefresh: true,
  });
  expect(screen.getByText("Work Codex")).toBeTruthy();
  expect(listAntigravityLogins).toHaveBeenCalled();
  expect(listAntigravityLogins).toHaveBeenCalledWith({ email: null });
  expect(recordSnapshots).toHaveBeenCalledTimes(1);

  // Leaving Limits before the refresh answers still records it.
  fireEvent.click(screen.getByRole("tab", { name: "Cost" }));
  await act(async () => finish());
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(2));
  expect(recordSnapshots.mock.calls[1]![0].snapshots).toContainEqual(
    expect.objectContaining({
      provider: "antigravity",
      accountKey: "antigravity",
      remainingPct: 90,
      capturedAtMs: Date.parse("2026-11-28T12:05:00Z"),
    }),
  );
  expect(recordSnapshots.mock.calls[1]![0].snapshots).not.toContainEqual(
    expect.objectContaining({ provider: "claude" }),
  );
});

it("offers resets only on the uniquely identified Claude account", async () => {
  const reports = ["A", "B", "C"].map((name) =>
    entry("claude", available("Max", weekly(90)), {
      id: `claude:${name}`,
      providerInstances: [{ id: name, label: `Team ${name}` }],
      account: { label: name === "C" ? "other@example.com" : "shared@example.com" },
    }),
  );
  renderUsage(usageHost(vi.fn<ListUsage>().mockResolvedValue({ reports })), false);
  listCredits.mockResolvedValue({
    accounts: ["shared@example.com", "other@example.com"].map((email) => ({
      provider: "claude",
      email,
      availableCount: 1,
      options: [{ creditId: "choice", label: "Full reset", description: "Reset usage", availableCount: 1 }],
    })),
    errors: [],
  });
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByRole("button", { name: /Team C.*1 reset credit banked/ });
  expect(screen.getAllByRole("button", { name: /Team [AB].*left/ })).toHaveLength(2);
  expect(screen.queryAllByRole("button", { name: /Team [AB].*reset credit banked/ })).toHaveLength(0);
});

it("asks for just the named Antigravity login when refreshing its card", async () => {
  const report = entry("antigravity", { status: "not_fetched" }, {
    id: "antigravity:work", account: { label: "work@example.com" },
  });
  const list = vi.fn<ListUsage>().mockResolvedValue({ reports: [report] });
  renderUsage(usageHost(list), false);
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh Antigravity" }));
  await waitFor(() => expect(listAntigravityLogins).toHaveBeenCalledWith({ email: "work@example.com" }));
  expect(list.mock.calls[1]![0]?.reportIds).toEqual(["antigravity:work"]);
});

it("tells a source's unlabeled accounts apart in cards and history without showing their ids", async () => {
  const unlabeled = (key: string, usedPct: number) =>
    entry("cursor", available("Pro", weekly(usedPct)), { id: `cursor:${key}` });
  const reports = [
    unlabeled("secret-first", 10),
    unlabeled("secret-second", 20),
    entry("grok", available("Pro", weekly(30))),
  ];
  renderUsage(usageHost(vi.fn<ListUsage>().mockResolvedValue({ reports })), false);

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  const segments = await screen.findAllByRole("button", { name: /^Cursor \(#[0-9a-f]{6}\):/ });
  const names = segments.map((segment) => segment.getAttribute("aria-label")!.split(":")[0]);
  expect(new Set(names).size).toBe(2);
  expect(document.body.innerHTML).not.toContain("secret");

  await waitFor(() => expect(recordSnapshots).toHaveBeenCalled());
  const snapshots: readonly { readonly accountKey: string }[] =
    recordSnapshots.mock.calls[0]![0].snapshots;
  const keys = snapshots.map((snapshot) => snapshot.accountKey);
  expect(new Set(keys).size).toBe(3);
  expect(keys).toContain("grok");
  expect(keys.join()).not.toContain("secret");
  // The background sampler reads the same reports and must write the same series.
  expect(
    reports.flatMap((report) => usageReportToQuotaSnapshots(report).map((s) => s.accountKey)),
  ).toEqual(keys);
});

it("refetches quota history after an initial delayed history response when snapshots finish persisting mid-flight", async () => {
  const list = vi.fn<ListUsage>().mockResolvedValue({
    reports: [
      entry("claude", available("Max", { ...weekly(25), resetsAt: "2026-12-05T12:00:00Z" })),
    ],
  });

  let resolveInitialHistory!: (value: unknown) => void;
  const initialHistoryPromise = new Promise((resolve) => {
    resolveInitialHistory = resolve;
  });

  renderUsage(usageHost(list), false);
  let resolveRecord!: (value: unknown) => void;
  recordSnapshots.mockReset().mockReturnValueOnce(
    new Promise((resolve) => {
      resolveRecord = resolve;
    }),
  );
  readHistory
    .mockReset()
    .mockReturnValueOnce(initialHistoryPromise)
    .mockResolvedValueOnce({
      generatedAt: "2026-11-28T12:00:05Z",
      days: 7,
      bucketHours: 4,
      series: [
        {
          provider: "claude",
          accountKey: "claude",
          accountLabel: "Claude",
          planLabel: "Max",
          windowId: "seven_day",
          windowLabel: "Weekly",
          durationSeconds: 7 * 24 * 3600,
          currentRemainingPct: 75,
          historyThroughMs: Date.parse("2026-11-28T12:00:00Z"),
          mostRecentResetAtMs: null,
          mostRecentResetReason: null,
          mostRecentResetObserved: false,
          nextResetAtMs: Date.parse("2026-12-05T12:00:00Z"),
          bars: [
            {
              bucketStartMs: Date.parse("2026-11-28T08:00:00Z"),
              bucketEndMs: Date.parse("2026-11-28T12:00:00Z"),
              remainingPct: 75,
              minRemainingPct: 75,
              maxRemainingPct: 75,
              sampleCount: 1,
              hasReset: false,
              resetReasons: [],
            },
          ],
          resets: [],
        },
      ],
    });

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByText("75%");
  expect(readHistory).not.toHaveBeenCalled();

  const viewSwitch = screen.getByRole("tablist", { name: "Weekly view" });
  fireEvent.click(within(viewSwitch).getByRole("tab", { name: "Line" }));
  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(1));

  resolveRecord({ recorded: 1, resetsDetected: 0 });
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));

  resolveInitialHistory({
    generatedAt: "2026-11-28T12:00:00Z",
    days: 7,
    bucketHours: 4,
    series: [],
  });
  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(2));
  await screen.findByText(/Through /);
});

it("loads weekly history on demand (7d/30d), never for the 5h window, and refreshes active window history on manual refresh", async () => {
  const list = vi.fn<ListUsage>().mockResolvedValue({
    reports: [entry("codex", available("Pro", session(20), weekly(30)))],
  });
  renderUsage(usageHost(list), false);
  readHistory.mockReset().mockResolvedValue({
    generatedAt: "2026-11-28T12:00:00Z",
    days: 7,
    bucketHours: 4,
    series: [],
  });

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByText("80%");
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));
  expect(readHistory).not.toHaveBeenCalled();

  expect(screen.queryByRole("tablist", { name: "Session view" })).toBeNull();

  fireEvent.click(within(screen.getByRole("tablist", { name: "Weekly view" })).getByRole("tab", { name: "Bar" }));
  await waitFor(() => expect(readHistory).toHaveBeenCalledWith({ days: 7 }));

  fireEvent.click(within(screen.getByRole("tablist", { name: "Weekly history range" })).getByRole("tab", { name: "30d" }));
  await waitFor(() => expect(readHistory).toHaveBeenCalledWith({ days: 30 }));
  await screen.findAllByText("No history recorded yet");

  const callsBeforeRefresh = readHistory.mock.calls.length;
  list.mockResolvedValue({
    reports: [
      entry("codex", available("Pro", session(25), weekly(55)), {
        fetchedAt: "2026-11-28T12:01:00Z",
      }),
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(readHistory.mock.calls.length).toBeGreaterThan(callsBeforeRefresh));
});

it("keeps All models in the breadcrumb on compact mobile and clamps overflowing filter menus to the viewport", async () => {
  expect(headerIsStacked(390, true)).toBe(true);
  expect(headerIsStacked(800, false)).toBe(false);
  expect(modelFilterInBreadcrumb(390, true, false)).toBe(true);
  expect(modelFilterInBreadcrumb(1280, false, true)).toBe(false);

  const sampleBuckets: UsageSummary["buckets"] = [
    {
      bucket: "2026-11-28T11",
      provider: "claude",
      model: "claude-sonnet-4-5",
      totals: { uncachedInputTokens: 1_000, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 100, reasoningTokens: 0 },
      costUsd: 5,
      categoryCostUsd: { input: 3, cacheRead: 0, cacheWrite: 0, output: 2 },
      cacheSavingsUsd: 0,
      records: 1,
      unpricedRecords: 0,
    },
    {
      bucket: "2026-11-28T11",
      provider: "codex",
      model: "gpt-5.4",
      totals: { uncachedInputTokens: 1_000, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 100, reasoningTokens: 0 },
      costUsd: 3,
      categoryCostUsd: { input: 2, cacheRead: 0, cacheWrite: 0, output: 1 },
      cacheSavingsUsd: 0,
      records: 1,
      unpricedRecords: 0,
    },
  ];
  renderUsage({}, true, sampleBuckets);
  await screen.findAllByText("$8.00");

  const breadcrumb = screen.getByRole("navigation", { name: "Usage breadcrumb" });
  expect(within(breadcrumb).getByRole("button", { name: "Filter providers" })).toBeTruthy();
  expect(within(breadcrumb).getByRole("button", { name: "Filter projects" })).toBeTruthy();
  expect(within(breadcrumb).getByRole("button", { name: "Filter models" })).toBeTruthy();

  const origWidth = window.innerWidth;
  const origHeight = window.innerHeight;
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute("role") === "menu" && this.getAttribute("aria-label") === "Filter projects") {
      return { x: 200, y: 80, left: 200, top: 80, right: 440, bottom: 520, width: 240, height: 440, toJSON: () => ({}) } as DOMRect;
    }
    return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  });
  try {
    fireEvent.click(within(breadcrumb).getByRole("button", { name: "Filter projects" }));
    const popup = screen.getByRole("menu", { name: "Filter projects" });
    const searchInput = within(popup).getByRole("textbox", { name: "Search projects" });
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);

    // Simulate mobile keyboard shrinking viewport below 180px: search stays mounted and focused.
    Object.defineProperty(window, "innerHeight", { value: 160, configurable: true });
    fireEvent(window, new Event("resize"));
    expect(parseFloat(popup.style.left)).toBeLessThan(0);
    expect(parseFloat(popup.style.maxHeight)).toBeLessThanOrEqual(72);
    expect(parseFloat(popup.style.maxHeight)).toBeGreaterThan(0);
    expect(within(popup).getByRole("textbox", { name: "Search projects" })).toBe(searchInput);
    expect(document.activeElement).toBe(searchInput);
  } finally {
    rectSpy.mockRestore();
    Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
  }
});

it("polls only one active history range during passive backfill and refreshes sibling ranges when done", async () => {
  const list = vi.fn<ListUsage>().mockResolvedValue({
    reports: [entry("codex", available("Pro", session(20), weekly(30)))],
  });
  renderUsage(usageHost(list), false);

  let pending = true;
  let callsFor7d = 0;
  let callsFor30d = 0;
  readHistory.mockReset().mockImplementation(async (params) => {
    const days = params?.days ?? 7;
    if (days === 7) {
      callsFor7d += 1;
    } else if (days === 30) {
      callsFor30d += 1;
      // Third 30d call (initial + 2 polls) signals passive backfill completion.
      if (callsFor30d >= 3) pending = false;
    }
    return {
      generatedAt: "2026-11-28T12:00:00Z",
      days,
      bucketHours: 4,
      series: [],
      ...(pending ? { passiveScanPending: true } : {}),
    };
  });

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByText("80%");
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));

  // Open both 7d and 30d while passive backfill is pending.
  fireEvent.click(within(screen.getByRole("tablist", { name: "Weekly view" })).getByRole("tab", { name: "Bar" }));
  fireEvent.click(within(screen.getByRole("tablist", { name: "Weekly history range" })).getByRole("tab", { name: "30d" }));

  // Widest range (30d) polls while narrower range (7d) stays at its single initial call.
  await waitFor(() => expect(callsFor30d).toBe(2), { timeout: 2000 });
  expect(callsFor7d).toBe(1);

  // Once 30d finishes backfill on call #3, 7d refreshes once to 2 and 30d does not refetch again.
  await waitFor(() => expect(callsFor30d).toBe(3), { timeout: 2000 });
  await waitFor(() => expect(callsFor7d).toBe(2), { timeout: 2000 });
  expect(callsFor30d).toBe(3);
});

function vibePaseo(): Paseo {
  const { report } = vibeReportChangedEvent("2026-11-28T12:00:00Z").payload;
  return usageHost(vi.fn<ListUsage>().mockResolvedValue({ reports: [report] }));
}

it("offers Mistral Vibe on Limits only, records its readings, and hides it from that menu", async () => {
  renderUsage(vibePaseo(), false);
  const toggleProviderMenu = () =>
    fireEvent.click(screen.getByRole("button", { name: "Filter providers" }));
  const offered = () =>
    within(screen.getByRole("menu", { name: "Filter providers" }))
      .getAllByRole("checkbox")
      .map((item) => item.getAttribute("aria-label"));
  toggleProviderMenu();
  expect(offered()).toContain("Kilo Code");
  expect(offered()).not.toContain("Mistral Vibe");
  toggleProviderMenu();

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await screen.findByText("API · Monthly");
  expect(screen.getByText("Monthly")).toBeTruthy();
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalled());
  expect(recordSnapshots.mock.calls[0]![0].snapshots).toMatchObject([
    { provider: "mistral-vibe", windowId: "monthly", usedPct: 42 },
    { provider: "mistral-vibe", windowId: "api_monthly", usedPct: 100 },
  ]);

  toggleProviderMenu();
  fireEvent.click(screen.getByRole("checkbox", { name: "Mistral Vibe" }));
  await waitFor(() => expect(screen.queryByText("API · Monthly")).toBeNull());

  fireEvent.click(screen.getByRole("tab", { name: "Cost" }));
  expect(screen.getByRole("button", { name: "Filter providers" }).textContent).toContain(
    "All providers",
  );
});

it("shows the tighter Mistral Vibe allowance in the sidebar", async () => {
  usePaseo.mockReturnValue(vibePaseo());
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UsageSidebarItem
        currentScreen={null}
        openScreen={() => {}}
        openPopover={() => {}}
        theme={{
          colors: {
            surface0: "#fff",
            surface1: "#fafafa",
            surface2: "#eee",
            border: "#ccc",
            foreground: "#111",
            foregroundMuted: "#555",
            accent: "#04c",
            accentForeground: "#fff",
            statusSuccess: "#080",
            statusWarning: "#a60",
            statusDanger: "#c00",
          },
        }}
        layout={{ compact: false, platform: "web" }}
        host={{ id: "selected", label: "Selected host" }}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Token Tally: Mistral Vibe API 0% left" });
});
