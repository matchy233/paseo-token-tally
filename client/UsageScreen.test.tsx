/** @vitest-environment jsdom */
import type { PluginPaseoApi, PluginScreenProps } from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary, UsageSummary } from "../shared/usage.js";
import { UsageScreen } from "./UsageScreen.js";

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
    if (name.startsWith("settings.history."))
      return async () => ({ status: "ready", revision: "missing", values: { retentionDays: 90 } });
    if (name === redeemResetCredit.name)
      return () => Promise.reject(new Error("Unexpected redemption"));
    throw new Error(`Unexpected RPC: ${name}`);
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  ScrollView: ({ children }: { children: ReactNode }) => children,
  useToast: () => ({}),
}));

type Paseo = Partial<PluginPaseoApi>;

function chooseHeaderOption(
  control: "Usage period" | "Usage metric" | "Limits scope",
  option: string,
) {
  fireEvent.click(screen.getByRole("button", { name: control }));
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}

function renderUsage(
  paseo: Paseo = {},
  compact = true,
  buckets: UsageSummary["buckets"] = [],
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
      <UsageScreen {...props} />
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("reads Cost from the screen's host when the app has no cross-host plugin RPC", async () => {
  const client = renderUsage();

  await screen.findAllByText("No activity in this window.");
  expect(summarizeHere).toHaveBeenCalledWith(expect.objectContaining({ resolution: "hour" }));
  const queries = client.getQueryCache().findAll({ queryKey: ["usage-summary"] });
  expect(new Set(queries.map((query) => query.queryKey[1]))).toEqual(new Set(["selected"]));
  expect(screen.queryByRole("button", { name: "Filter machines" })).toBeNull();
});

it("shows an unavailable message on Limits when the app has no usage API", () => {
  renderUsage();

  chooseHeaderOption("Usage metric", "Limits");

  expect(screen.getByText("Usage limits are unavailable in this version of Paseo.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Refresh usage" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Usage period" })).toBeNull();
  expect(listCredits).not.toHaveBeenCalled();
});

it("loads and refreshes Limits when the app supplies providers.listUsage()", async () => {
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>();
  listUsage.mockResolvedValue({
    requestId: "limits",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [],
  });
  renderUsage({ providers: { listUsage } as unknown as PluginPaseoApi["providers"] });

  chooseHeaderOption("Usage metric", "Limits");

  await screen.findByText("No provider reports subscription limits.");
  expect(listUsage).toHaveBeenCalledOnce();
  expect(listCredits).toHaveBeenCalledExactlyOnceWith({});

  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

  await waitFor(() => {
    expect(listUsage).toHaveBeenCalledTimes(2);
    expect(listCredits).toHaveBeenCalledTimes(2);
  });
});

it("renders errors returned by providers.listUsage()", async () => {
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>();
  listUsage.mockResolvedValue({
    requestId: "legacy",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [
      {
        providerId: "codex",
        displayName: "Codex (me@example.com)",
        status: "error",
        planLabel: null,
        windows: [],
        error: "Codex exited before it answered.",
      },
    ],
  });
  renderUsage({ providers: { listUsage } as unknown as PluginPaseoApi["providers"] });

  chooseHeaderOption("Usage metric", "Limits");

  await screen.findByText("Codex exited before it answered.");
  expect(listUsage).toHaveBeenCalledOnce();
  expect(listCredits).toHaveBeenCalledExactlyOnceWith({});

  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

  await waitFor(() => {
    expect(listUsage).toHaveBeenCalledTimes(2);
    expect(listCredits).toHaveBeenCalledTimes(2);
  });
});

function showLimitsWithoutReports() {
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>();
  listUsage.mockResolvedValue({
    requestId: "limits",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [],
  });
  renderUsage({ providers: { listUsage } as unknown as PluginPaseoApi["providers"] });
  chooseHeaderOption("Usage metric", "Limits");
}

it("shows and refreshes the Claude logins only this plugin reads", async () => {
  listLogins.mockResolvedValueOnce({
    accounts: [
      {
        email: "work@example.com",
        planLabel: null,
        windows: [],
        fetchedAt: null,
        error: "Login expired. Run claude to refresh it.",
      },
    ],
  });
  showLimitsWithoutReports();

  await screen.findByText("Login expired. Run claude to refresh it.");
  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

  await waitFor(() => expect(listLogins).toHaveBeenCalledTimes(2));
});

it("shows Limits as usual on a host whose plugin cannot list Claude logins", async () => {
  listLogins.mockRejectedValueOnce(new Error("Unknown RPC: limits.claude-logins"));
  showLimitsWithoutReports();

  await screen.findByText("No provider reports subscription limits.");
  expect(screen.queryByText(/limits\.claude-logins/)).toBeNull();
  expect(listLogins).toHaveBeenCalledOnce();
});

it("shows and refreshes the Antigravity logins read from --gemini_dir accounts", async () => {
  listAntigravityLogins.mockResolvedValueOnce({
    accounts: [
      {
        email: "extra@example.com",
        isDefault: false,
        planLabel: null,
        windows: [],
        fetchedAt: null,
        error: "Antigravity quota read failed.",
      },
    ],
  });
  showLimitsWithoutReports();

  await screen.findByText("Antigravity quota read failed.");
  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

  await waitFor(() => expect(listAntigravityLogins).toHaveBeenCalledTimes(2));
});

it("shows Limits as usual on a host whose plugin cannot list Antigravity logins", async () => {
  listAntigravityLogins.mockRejectedValueOnce(new Error("Unknown RPC: limits.antigravity-logins"));
  showLimitsWithoutReports();

  await screen.findByText("No provider reports subscription limits.");
  expect(screen.queryByText(/limits\.antigravity-logins/)).toBeNull();
  expect(listAntigravityLogins).toHaveBeenCalledOnce();
});

it("keeps the chosen Breakdown tab when the period or the metric changes", async () => {
  renderUsage();
  fireEvent.click(await screen.findByRole("tab", { name: "Project" }));
  const selected = async (name: string) =>
    (await screen.findByRole("tab", { name })).getAttribute("aria-selected");

  chooseHeaderOption("Usage period", "7 days");
  expect(await selected("Project")).toBe("true");

  chooseHeaderOption("Usage metric", "Limits");
  chooseHeaderOption("Usage metric", "Tokens");
  expect(await selected("Project")).toBe("true");
});

it("keeps the figures on screen while another period loads", async () => {
  renderUsage();
  await screen.findAllByText("No activity in this window.");
  const answered = await summarizeHere.mock.results[0]!.value;
  let answer = (_: unknown) => {};
  summarizeHere.mockReturnValue(new Promise((resolve) => (answer = resolve)));

  chooseHeaderOption("Usage period", "7 days");
  expect(screen.getByText("Hourly cost")).toBeTruthy();

  chooseHeaderOption("Usage period", "30 days");
  expect(screen.getByText("Hourly cost")).toBeTruthy();

  answer({ ...answered, resolution: "day" });
  await screen.findByText("Daily cost");
});

it("renders inline segmented period and metric controls and puts All models in the breadcrumb on wide single-host layouts", async () => {
  const bucketBase = {
    project: "alpha",
    totals: {
      uncachedInputTokens: 1000,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 500,
      reasoningTokens: 0,
    },
    categoryCostUsd: {
      input: 0.05,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0.05,
    },
    cacheSavingsUsd: 0,
    records: 1,
    unpricedRecords: 0,
  };
  renderUsage({}, false, [
    { ...bucketBase, bucket: "2026-11-28T10", provider: "claude", model: "claude-sonnet-4-5", costUsd: 0.1 },
    { ...bucketBase, bucket: "2026-11-28T11", provider: "codex", model: "gpt-5", costUsd: 0.05 },
  ]);

  const breadcrumbNav = screen.getByRole("navigation", { name: "Usage breadcrumb" });
  await within(breadcrumbNav).findByRole("button", { name: "Filter models" });
  expect(screen.getByRole("tablist", { name: "Usage period" })).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Usage metric" })).toBeTruthy();

  // Limits hides the model filter from the breadcrumb.
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  expect(within(breadcrumbNav).queryByRole("button", { name: "Filter models" })).toBeNull();
});

it("refetches quota history after an initial delayed history response when snapshots finish persisting mid-flight", async () => {
  let resolveLimits!: (value: Awaited<ReturnType<PluginPaseoApi["providers"]["listUsage"]>>) => void;
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>().mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveLimits = resolve;
      }),
  );

  let resolveInitialHistory!: (value: unknown) => void;
  const initialHistoryPromise = new Promise((resolve) => {
    resolveInitialHistory = resolve;
  });

  renderUsage({ providers: { listUsage } as unknown as PluginPaseoApi["providers"] });
  readHistory
    .mockReset()
    .mockReturnValueOnce(initialHistoryPromise)
    .mockResolvedValueOnce({
      generatedAt: "2026-11-28T12:00:05Z",
      days: 30,
      bucketHours: 12,
      series: [
        {
          provider: "claude",
          accountKey: "claude",
          accountLabel: "Claude",
          planLabel: "Max",
          windowId: "weekly",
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
              bucketStartMs: Date.parse("2026-11-28T00:00:00Z"),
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

  chooseHeaderOption("Usage metric", "Limits");
  expect(screen.queryByText("Recent plan usage")).toBeNull();
  expect(readHistory).not.toHaveBeenCalled();

  // Switch to 30d while listUsage is still pending so initialHistoryPromise starts first.
  chooseHeaderOption("Limits scope", "30d");
  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Recent plan usage")).toBeTruthy();

  // Now let listUsage resolve and persist snapshots WHILE initialHistoryPromise is still in flight.
  resolveLimits({
    requestId: "limits",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [
      {
        providerId: "claude",
        displayName: "Claude",
        status: "available",
        planLabel: "Max",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 25,
            resetsAt: "2026-12-05T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
      },
    ],
  });
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));
  expect(readHistory).toHaveBeenCalledTimes(1);

  // Now resolve the stale empty initial history; the deferred refresh must fetch the new data.
  resolveInitialHistory({
    generatedAt: "2026-11-28T12:00:00Z",
    days: 30,
    bucketHours: 12,
    series: [],
  });

  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(2));
  await screen.findByText(/History through/);
  expect(screen.getByText("75%")).toBeTruthy();
});

it("keeps Limits cards and History chart mutually exclusive across Now | 7d | 30d", async () => {
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>();
  listUsage.mockResolvedValue({
    requestId: "limits",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [
      {
        providerId: "codex",
        displayName: "Codex",
        status: "available",
        planLabel: "Pro",
        windows: [{ id: "weekly", label: "Weekly", usedPct: 30 }],
      },
    ],
  });
  renderUsage({ providers: { listUsage } as unknown as PluginPaseoApi["providers"] }, false);

  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  expect(screen.getByRole("tablist", { name: "Limits scope" })).toBeTruthy();
  await screen.findByText("70%");
  expect(screen.queryByText("Recent plan usage")).toBeNull();
  expect(readHistory).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("tab", { name: "7d" }));
  await screen.findByText("Recent plan usage");
  expect(screen.queryByText("70%")).toBeNull();
  expect(readHistory).toHaveBeenCalledWith({ days: 7 });
});

it("keeps stale usage data visible with an inline error instead of replacing the screen", async () => {
  renderUsage();
  await screen.findAllByText("No activity in this window.");
  const readError = Object.assign(new Error("Temporary read failure"), { name: "ZodError" });
  summarizeHere.mockRejectedValue(readError);

  chooseHeaderOption("Usage period", "7 days");
  await screen.findByText("Temporary read failure");
  expect(screen.getByText("Hourly cost")).toBeTruthy();
});

it("invalidates cached 7d quota history when snapshots are written during Now", async () => {
  const listUsage = vi.fn<PluginPaseoApi["providers"]["listUsage"]>();
  listUsage.mockResolvedValue({
    requestId: "limits-1",
    fetchedAt: "2026-11-28T12:00:00Z",
    providers: [
      {
        providerId: "codex",
        displayName: "Codex",
        status: "available",
        planLabel: "Pro",
        windows: [{ id: "weekly", label: "Weekly", usedPct: 30 }],
      },
    ],
  });
  const client = renderUsage(
    { providers: { listUsage } as unknown as PluginPaseoApi["providers"] },
    false,
  );
  readHistory.mockReset().mockResolvedValue({
    generatedAt: "2026-11-28T12:00:00Z",
    days: 7,
    bucketHours: 4,
    series: [],
  });

  // Prime the 7d cache.
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("tab", { name: "7d" }));
  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(1));
  expect(readHistory).toHaveBeenLastCalledWith({ days: 7 });

  // Switch back to Now and refresh so a new snapshot is persisted while 7d is inactive.
  fireEvent.click(screen.getByRole("tab", { name: "Now" }));
  listUsage.mockResolvedValueOnce({
    requestId: "limits-2",
    fetchedAt: "2026-11-28T12:01:00Z",
    providers: [
      {
        providerId: "codex",
        displayName: "Codex",
        status: "available",
        planLabel: "Pro",
        windows: [{ id: "weekly", label: "Weekly", usedPct: 55 }],
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
  await waitFor(() => expect(recordSnapshots).toHaveBeenCalledTimes(2));

  // No background refetch while on Now, yet the cached 7d query must be invalidated.
  expect(readHistory).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(["quota-history", 7])?.isInvalidated).toBe(true);

  // Switching back to 7d must immediately refetch fresh history instead of serving stale cache.
  fireEvent.click(screen.getByRole("tab", { name: "7d" }));
  await waitFor(() => expect(readHistory).toHaveBeenCalledTimes(2));
});
