/** @vitest-environment jsdom */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { getUsageSummary, UsageSummary } from "../shared/usage.js";
import { UsageScreen } from "./UsageScreen.js";

const { summarizeHere } = vi.hoisted(() => ({
  summarizeHere: vi.fn(),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  getPluginRpc: undefined,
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
              copilot: true,
              omp: true,
              kilo: true,
              hermes: true,
              lmstudio: true,
            },
          }
        : {},
    revision: "missing",
    save: async () => true,
  }),
  useRpc: ({ name }: { name: string }) => {
    if (name === getUsageSummary.name) return summarizeHere;
    if (name.startsWith("settings.history."))
      return async () => ({ status: "ready", revision: "missing", values: { retentionDays: 90 } });
    throw new Error(`Unexpected RPC: ${name}`);
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  ScrollView: ({ children }: { children: ReactNode }) => children,
  useToast: () => ({}),
}));

function chooseHeaderOption(control: "Usage period" | "Usage metric", option: string) {
  fireEvent.click(screen.getByRole("button", { name: control }));
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}

function renderUsage(compact = true, buckets: UsageSummary["buckets"] = []) {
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

it("keeps the chosen Breakdown tab when the period or the metric changes", async () => {
  renderUsage();
  fireEvent.click(await screen.findByRole("tab", { name: "Project" }));
  const selected = async (name: string) =>
    (await screen.findByRole("tab", { name })).getAttribute("aria-selected");

  chooseHeaderOption("Usage period", "7 days");
  expect(await selected("Project")).toBe("true");

  chooseHeaderOption("Usage metric", "Tokens");
  chooseHeaderOption("Usage metric", "Cost");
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
  renderUsage(false, [
    { ...bucketBase, bucket: "2026-11-28T10", provider: "claude", model: "claude-sonnet-4-5", costUsd: 0.1 },
    { ...bucketBase, bucket: "2026-11-28T11", provider: "codex", model: "gpt-5", costUsd: 0.05 },
  ]);

  const breadcrumbNav = screen.getByRole("navigation", { name: "Usage breadcrumb" });
  await within(breadcrumbNav).findByRole("button", { name: "Filter models" });
  expect(screen.getByRole("tablist", { name: "Usage period" })).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Usage metric" })).toBeTruthy();

  expect(within(breadcrumbNav).getByRole("button", { name: "Filter models" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Limits" })).toBeNull();
});

it("offers 1 year and All periods, with All asking from the beginning of time", async () => {
  summarizeHere.mockResolvedValue(
    UsageSummary.parse({
      readAt: "2026-11-28T12:00:00Z",
      resolution: "day",
      timeZone: "UTC",
      buckets: [],
      sources: [],
      pricing: { status: "fresh", fetchedAt: null, knownModels: 0 },
      scanDurationMs: 0,
    }),
  );
  renderUsage();
  await screen.findAllByText("No activity in this window.");

  fireEvent.click(screen.getByRole("button", { name: "Usage period" }));
  expect(screen.getByRole("menuitem", { name: "1 year" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "All" }));

  await waitFor(() =>
    expect(summarizeHere).toHaveBeenLastCalledWith(
      expect.objectContaining({
        since: "1970-01-01T00:00:00.000Z",
        resolution: "day",
      }),
    ),
  );
});
