/** @vitest-environment jsdom */
import type { PluginPaseoApi, PluginScreenProps } from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary, UsageSummary } from "../shared/usage.js";
import type { UsageReportsApi } from "./forkSdk.js";
import { UsageScreen } from "./UsageScreen.js";

const { summarizeHere, listCredits, listLogins, usePaseo } = vi.hoisted(() => ({
  summarizeHere: vi.fn(),
  listCredits: vi.fn(),
  listLogins: vi.fn(),
  usePaseo: vi.fn<() => Partial<PluginPaseoApi> & { usage?: UsageReportsApi }>(),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  getPluginRpc: undefined,
  getPaseoClient: undefined,
  useHosts: () => [
    { serverId: "selected", label: "Selected host", status: "online" },
    { serverId: "other", label: "Other host", status: "online" },
  ],
  usePaseo,
  useSettings: (definition: { id?: string }) => ({
    status: "ready",
    values:
      definition.id === "usage-access"
        ? {
            answered: true,
            allowed: {
              codex: true,
              claude: true,
              grok: true,
              cursor: true,
              opencode: true,
              antigravity: true,
              pi: true,
              muse: true,
            },
          }
        : { cardOrder: [] },
    revision: "missing",
    save: async () => true,
  }),
  useRpc: ({ name }: { name: string }) => {
    if (name === getUsageSummary.name) return summarizeHere;
    if (name === listResetCredits.name) return listCredits;
    if (name === listClaudeLoginLimits.name) return listLogins;
    if (name.startsWith("settings.history."))
      return async () => ({ status: "ready", revision: "missing", values: { retentionDays: 90 } });
    if (name === redeemResetCredit.name)
      return () => Promise.reject(new Error("Unexpected redemption"));
    if (name === "usage.external") return async () => ({ sources: [] });
    throw new Error(`Unexpected RPC: ${name}`);
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  DraggableList: undefined,
  DraggableListHandle: undefined,
  Icon: () => null,
  Modal: () => null,
  ScrollView: ({ children }: { children: ReactNode }) => children,
  useToast: () => ({}),
}));

type Paseo = Partial<PluginPaseoApi> & { usage?: UsageReportsApi };

function chooseHeaderOption(control: "Usage period" | "Usage metric", option: string) {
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
    params: {},
    openScreen: () => {},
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

it("loads and refreshes Limits when the app supplies the usage API", async () => {
  const listReports = vi.fn<UsageReportsApi["listReports"]>();
  listReports.mockResolvedValue({ requestId: "limits", reports: [] });
  renderUsage({ usage: { listReports } });

  chooseHeaderOption("Usage metric", "Limits");

  await screen.findByText("No provider reports subscription limits.");
  expect(listReports).toHaveBeenCalledExactlyOnceWith(
    { forceRefresh: false },
    expect.any(Function),
  );
  expect(listCredits).toHaveBeenCalledExactlyOnceWith({});

  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

  await waitFor(() => {
    expect(listReports).toHaveBeenLastCalledWith({ forceRefresh: true }, expect.any(Function));
    expect(listCredits).toHaveBeenCalledTimes(2);
  });
});

it("reads Limits through the providers usage list when the app has no usage reports API", async () => {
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
  const listReports = vi.fn<UsageReportsApi["listReports"]>();
  listReports.mockResolvedValue({ requestId: "limits", reports: [] });
  renderUsage({ usage: { listReports } });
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
