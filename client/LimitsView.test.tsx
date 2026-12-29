/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_PROVIDERS } from "./aggregate.js";
import { LimitsView, type QuotaHistoryByDays } from "./LimitsView.js";
import { RedactionProvider, SensitiveText } from "./RedactedText.js";
import type { ProviderUsage } from "./usageReports.js";
import { theme } from "./theme.fixtures.js";

vi.mock("./usageBackend.js", () => ({
  useUsageBackend: () => ({ redeemResetCredit: async () => ({ outcome: "nothingToReset" }) }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  useToast: () => ({ success: () => {}, error: () => {}, info: () => {} }),
}));

const now = Date.parse("2026-12-20T12:00:00Z");

type LimitsOptions = Partial<ComponentProps<typeof LimitsView>> & { masked?: boolean };

function renderLimits(providers: ProviderUsage[], initial: LimitsOptions = {}) {
  const client = new QueryClient();
  function view({ masked, ...props }: LimitsOptions) {
    const limits = (
      <LimitsView
        theme={theme}
        compact={false}
        providers={providers}
        credits={{ accounts: [], errors: [] }}
        logins={[]}
        visible={ALL_PROVIDERS}
        now={now}
        onRedeemed={() => {}}
        {...props}
      />
    );
    return (
      <QueryClientProvider client={client}>
        {masked === undefined ? limits : <RedactionProvider masked={masked}>{limits}</RedactionProvider>}
      </QueryClientProvider>
    );
  }
  const { rerender } = render(view(initial));
  return (next: LimitsOptions) => rerender(view({ ...initial, ...next }));
}

function weeklyAccount(
  providerId: "claude" | "codex",
  account: string,
  usedPct: number,
  resetsAt: string,
) {
  const email = `${account}@example.com`;
  const sourceLabel = providerId === "claude" ? "Claude" : "Codex";
  return {
    providerId,
    email,
    displayName: `${sourceLabel} (${email})`,
    status: "available",
    planLabel: providerId === "claude" ? "Max 5x" : "Pro",
    sourceLabel,
    fetchedAt: "2026-12-20T11:55:00Z",
    windows: [{
      id: "weekly",
      label: "Weekly",
      usedPct,
      remainingPct: 100 - usedPct,
      resetsAt,
      durationSeconds: 7 * 24 * 3600,
    }],
    error: null,
  } satisfies ProviderUsage & { email: string };
}

function bucket(start: string | number, remainingPct: number | null): QuotaBarPoint {
  const bucketStartMs = typeof start === "string" ? Date.parse(start) : start;
  return {
    bucketStartMs,
    bucketEndMs: bucketStartMs + 4 * 3_600_000,
    remainingPct,
    minRemainingPct: remainingPct,
    maxRemainingPct: remainingPct,
    sampleCount: remainingPct === null ? 0 : 1,
    hasReset: false,
    resetReasons: [],
  };
}

function weeklySeries(
  account: ReturnType<typeof weeklyAccount>,
  bars: QuotaBarPoint[],
  historyThroughMs: number,
): QuotaWindowSeries {
  const window = account.windows[0]!;
  return {
    provider: account.providerId,
    accountKey: account.email,
    accountLabel: account.email,
    planLabel: account.planLabel,
    windowId: account.providerId === "claude" ? "seven_day" : "weekly",
    windowLabel: window.label,
    durationSeconds: window.durationSeconds,
    currentRemainingPct: window.remainingPct,
    historyThroughMs,
    mostRecentResetAtMs: null,
    mostRecentResetReason: null,
    mostRecentResetObserved: false,
    nextResetAtMs: Date.parse(window.resetsAt),
    bars,
    resets: [],
  };
}

function history(
  series: QuotaWindowSeries[],
  options: { days?: 7 | 30; bucketHours?: number; passiveScanPending?: boolean; error?: Error } = {},
): QuotaHistoryByDays {
  const { days = 7, bucketHours = 4, error = null, passiveScanPending } = options;
  return {
    [days]: {
      loading: false,
      error,
      data: { generatedAt: new Date(now).toISOString(), days, bucketHours, series, passiveScanPending },
    },
  };
}

describe("LimitsView balances", () => {
  afterEach(cleanup);

  it("renders balance-only cards and co-existing windows + balances on pooled cards", () => {
    const providers: ProviderUsage[] = [
      {
        ...weeklyAccount("claude", "dev", 40, "2026-12-24T12:00:00Z"),
        balances: [
          {
            id: "extra_usage",
            label: "Extra usage",
            used: 12,
            remaining: 38,
            limit: 50,
            unit: "usd",
            resetsAt: "2026-12-24T12:00:00Z",
            tone: "ok",
          },
        ],
        error: null,
      },
      {
        providerId: "pi",
        displayName: "Pi (DeepSeek)",
        status: "available",
        planLabel: null,
        sourceLabel: "Pi",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [],
        balances: [
          {
            id: "credits",
            label: "Prepaid credits",
            remaining: 250,
            unit: "credits",
          },
        ],
        error: null,
      },
    ];

    renderLimits(providers);

    // Co-existing pool window + structured balance
    expect(screen.getByText("Weekly")).toBeTruthy();
    expect(screen.getByText("Balances")).toBeTruthy();
    expect(screen.getByText("Extra usage")).toBeTruthy();
    expect(screen.getByText("$12.00 / $50.00")).toBeTruthy();
    expect(screen.getByText(/\$38\.00 left · resets in 4d 0h/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("24");

    // Standalone balance-only card (not dropped into "No limits reported.")
    expect(screen.getByText("Pi (DeepSeek)")).toBeTruthy();
    expect(screen.getByText("Prepaid credits")).toBeTruthy();
    expect(screen.getByText("250 credits left")).toBeTruthy();
    expect(screen.queryByText("No limits reported.")).toBeNull();
  });

  it("opens segment popover on bar hover and click, while keeping legend rows static", () => {
    vi.useFakeTimers();
    try {
      const providers = [
        weeklyAccount("claude", "first", 30, "2026-12-24T12:00:00Z"),
        weeklyAccount("claude", "second", 50, "2026-12-25T12:00:00Z"),
      ];

      renderLimits(providers);

      // Only the 2 progress-bar segments are interactive triggers (never legend rows).
      const segmentButtons = screen.getAllByRole("button", { name: /left/ });
      expect(segmentButtons).toHaveLength(2);
      const firstSegment = segmentButtons[0]!;

      // Hover opens the popover on web; leaving closes it after the hover delay.
      fireEvent.pointerEnter(firstSegment, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(firstSegment.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByText("Max 5x")).toBeTruthy();
      expect(screen.getByText("70%")).toBeTruthy();

      // Moving pointer into the floating popover cancels the close timer.
      const popover = screen.getByTestId("segment-popover");
      fireEvent.pointerLeave(firstSegment, { pointerType: "mouse" });
      fireEvent.pointerEnter(popover, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(firstSegment.getAttribute("aria-expanded")).toBe("true");

      // Leaving the popover closes it after the hover delay.
      fireEvent.pointerLeave(popover, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(firstSegment.getAttribute("aria-expanded")).toBe("false");

      // Hover then click pins it open even after mouse leaves; Escape dismisses it.
      fireEvent.pointerEnter(firstSegment, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(0);
      });
      fireEvent.click(firstSegment);
      fireEvent.pointerLeave(firstSegment, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(firstSegment.getAttribute("aria-expanded")).toBe("true");

      fireEvent.keyDown(document, { key: "Escape" });
      expect(firstSegment.getAttribute("aria-expanded")).toBe("false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows projected runs-out text and reveals pace tooltip when interacting with PaceIcon", () => {
    const providers = [
      weeklyAccount("claude", "dev", 50, "2026-12-26T12:00:00Z"),
    ];

    renderLimits(providers);

    expect(screen.getByText("Runs out in 1d 0h")).toBeTruthy();

    const paceButton = screen.getByRole("button", { name: /Ahead of pace/ });
    expect(screen.queryByText("Ahead of pace")).toBeNull();

    fireEvent.click(paceButton);
    expect(screen.getByText("Ahead of pace")).toBeTruthy();
    expect(screen.getByText("At this pace, runs out in 1d 0h")).toBeTruthy();

    fireEvent.click(paceButton);
    expect(screen.queryByText("Ahead of pace")).toBeNull();
  });

  it("toggles per-window Progress | Line | Bar inline history with multi-account profile chips and zero raw email leakage", () => {
    const providers = [
      weeklyAccount("claude", "alpha", 30, "2026-12-24T12:00:00Z"),
      weeklyAccount("claude", "beta", 55, "2026-12-25T12:00:00Z"),
    ];

    const onRequestHistoryDays = vi.fn();
    const bars = [bucket("2026-12-19T08:00:00Z", 80), bucket("2026-12-19T12:00:00Z", 70)];
    const through = Date.parse("2026-12-19T16:00:00Z");
    const update = renderLimits(providers, {
      masked: false,
      quotaHistoryByDays: history([
        weeklySeries(providers[0]!, bars, through),
        weeklySeries(providers[1]!, bars.map((b) => ({ ...b, remainingPct: 45 })), through),
      ]),
      onRequestHistoryDays,
    });

    // Switch Weekly card to Line mode -> requests 7d, shows short account labels (no All overlay), and preserves selection across Line/Bar.
    fireEvent.click(screen.getByRole("tab", { name: "Line" }));
    expect(onRequestHistoryDays).toHaveBeenCalledWith(7);
    expect(screen.queryByRole("tab", { name: "All" })).toBeNull();
    expect(screen.getByRole("tab", { name: "alpha" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "beta" })).toBeTruthy();

    // Selecting the second account persists when switching from Line to Bar.
    fireEvent.click(screen.getByRole("tab", { name: "beta" }));
    expect(screen.getByRole("tab", { name: "beta" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Bar" }));
    expect(screen.queryByRole("tab", { name: "All" })).toBeNull();
    expect(screen.getByRole("tab", { name: "beta" }).getAttribute("aria-selected")).toBe("true");

    // When email masking is enabled, chips fall back to Profile 1 / Profile 2 with zero email leakage.
    update({ masked: true });
    expect(screen.getByRole("tab", { name: "Profile 1" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Profile 2" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText(/alpha@example\.com/)).toBeNull();
    expect(screen.queryByText(/beta@example\.com/)).toBeNull();
  });

  it("renders Reset label only once in compact mode even with many resets", () => {
    const providers = [
      weeklyAccount("codex", "solo", 9, "2026-12-26T12:00:00Z"),
    ];
    const base = Date.parse("2026-11-21T00:00:00Z");
    const bars = Array.from({ length: 12 }, (_, idx): QuotaBarPoint => ({
      bucketStartMs: base + idx * 12 * 3_600_000,
      bucketEndMs: base + (idx + 1) * 12 * 3_600_000,
      remainingPct: idx % 3 === 0 ? 100 : 60,
      minRemainingPct: idx % 3 === 0 ? 100 : 60,
      maxRemainingPct: idx % 3 === 0 ? 100 : 60,
      sampleCount: 1,
      hasReset: idx > 0 && idx % 3 === 0,
      resetReasons: idx > 0 && idx % 3 === 0 ? ["scheduled"] : [],
    }));

    renderLimits(providers, {
      compact: true,
      quotaHistoryByDays: history([weeklySeries(providers[0]!, bars, base + 12 * 12 * 3_600_000)], {
        bucketHours: 12,
      }),
    });

    fireEvent.click(screen.getByRole("tab", { name: "Line" }));
    fireEvent.click(screen.getByRole("tab", { name: "7d" }));
    expect(screen.getAllByText("Reset")).toHaveLength(1);
  });

  it("tracks individual bars and line points on hover across the full plot width", async () => {
    const originalRO = globalThis.ResizeObserver;
    const observers: Array<{ cb: ResizeObserverCallback; targets: Element[] }> = [];
    class MockResizeObserver implements ResizeObserver {
      private readonly entry: { cb: ResizeObserverCallback; targets: Element[] };
      constructor(cb: ResizeObserverCallback) {
        this.entry = { cb, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver;
    const widthSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
    const heightSpy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(150);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 100,
        y: 50,
        left: 100,
        top: 50,
        right: 500,
        bottom: 200,
        width: 400,
        height: 150,
        toJSON: () => ({}),
      });
    try {
      const providers = [
        weeklyAccount("codex", "solo", 86, "2026-12-26T12:00:00Z"),
      ];
      const base = Date.parse("2026-12-19T00:00:00Z");
      const pcts = [95, 62, 31, 14];
      const bars = pcts.map((pct, idx) => bucket(base + idx * 4 * 3_600_000, pct));
      renderLimits(providers, {
        quotaHistoryByDays: history([weeklySeries(providers[0]!, bars, base + 16 * 3_600_000)]),
      });

      const triggerResize = async () => {
        await act(async () => {
          for (const obs of observers) {
            if (obs.targets.length === 0) continue;
            obs.cb(
              obs.targets.map((target) => ({ target }) as ResizeObserverEntry),
              {} as ResizeObserver,
            );
          }
          await new Promise((r) => setTimeout(r, 0));
        });
      };

      // Switch to Bar mode -> defaults to This week; verify cycle Pace hover first, then switch to 7d.
      fireEvent.click(screen.getByRole("tab", { name: "Bar" }));
      expect(screen.getByRole("tab", { name: "This week" }).getAttribute("aria-selected")).toBe(
        "true",
      );
      await triggerResize();

      const cycleTarget = screen.getByRole("img", { name: "Weekly current cycle pace chart" });
      fireEvent.pointerMove(cycleTarget, { pointerType: "mouse", clientX: 460, clientY: 100 });
      expect(await screen.findByText("Projected left")).toBeTruthy();
      expect(await screen.findByText("Projected at current pace")).toBeTruthy();

      // Switch to Line mode on This week and hover on Now -> hover crosshair aligns with Now X - 0.5.
      fireEvent.click(screen.getByRole("tab", { name: "Line" }));
      await triggerResize();
      const lineCycleTarget = screen.getByRole("img", { name: "Weekly current cycle pace chart" });
      // Cycle is 7d ending 2026-12-26T12:00Z; now is 2026-12-20T12:00Z -> frac = 1/7.
      // With width=400 and insetX=4, nowX = 4 + (1/7) * 392 = 60.0 -> clientX = 100 + 60 = 160.
      fireEvent.pointerMove(lineCycleTarget, { pointerType: "mouse", clientX: 160, clientY: 100 });
      const guide = await screen.findByTestId("cycle-hover-guide-weekly");
      expect(guide.style.left).toBe("59.5px");

      fireEvent.click(screen.getByRole("tab", { name: "Bar" }));
      fireEvent.click(screen.getByRole("tab", { name: "7d" }));
      await triggerResize();

      const target = screen.getByRole("img", { name: "Weekly quota history chart" });
      fireEvent.pointerMove(target, { pointerType: "mouse", clientX: 150, clientY: 100 });
      expect(await screen.findByText("95%")).toBeTruthy();

      fireEvent.pointerMove(target, { pointerType: "mouse", clientX: 250, clientY: 100 });
      expect(await screen.findByText("62%")).toBeTruthy();

      fireEvent.pointerMove(target, { pointerType: "mouse", clientX: 350, clientY: 100 });
      expect(await screen.findByText("31%")).toBeTruthy();

      // Switch to Line mode -> previous hover clears, and hovering each point tracks accurately.
      fireEvent.click(screen.getByRole("tab", { name: "Line" }));
      expect(screen.queryByText("31%")).toBeNull();

      const lineTarget = screen.getByRole("img", { name: "Weekly quota history chart" });
      fireEvent.pointerMove(lineTarget, { pointerType: "mouse", clientX: 233, clientY: 100 });
      expect(await screen.findByText("62%")).toBeTruthy();

      fireEvent.pointerMove(lineTarget, { pointerType: "mouse", clientX: 367, clientY: 100 });
      expect(await screen.findByText("31%")).toBeTruthy();
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
      rectSpy.mockRestore();
      globalThis.ResizeObserver = originalRO;
    }
  });

  it("shows emails unmasked by default and redacts them only when RedactionProvider enables masking", () => {
    const { rerender } = render(<SensitiveText text="Claude (alice@example.com)" />);
    expect(screen.getByText("Claude (alice@example.com)")).toBeTruthy();

    rerender(
      <RedactionProvider masked={true}>
        <SensitiveText text="Claude (alice@example.com)" />
      </RedactionProvider>,
    );
    expect(screen.queryByText(/alice@example\.com/)).toBeNull();
  });

  it("renders used percentages and elapsed pace when displayMode is used", () => {
    const providers = [
      weeklyAccount("claude", "dev", 35, "2026-12-25T12:00:00Z"),
    ];

    renderLimits(providers, { displayMode: "used" });

    expect(screen.getByText("35%")).toBeTruthy();
    expect(screen.getByText("used")).toBeTruthy();
    expect(screen.queryByText("left")).toBeNull();
  });

  it("keeps a 5h window to its progress bar while a weekly window can switch to its history", () => {
    const requested: number[] = [];
    const providers: ProviderUsage[] = [
      {
        providerId: "claude",
        displayName: "Claude (dev@example.com)",
        status: "available",
        planLabel: "Max 5x",
        sourceLabel: "Claude",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
          {
            id: "session",
            label: "Session",
            usedPct: 20,
            remainingPct: 80,
            resetsAt: "2026-12-20T14:30:00Z",
            durationSeconds: 5 * 3600,
          },
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 62,
            remainingPct: 38,
            resetsAt: "2026-12-24T00:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
    ];

    renderLimits(providers, { onRequestHistoryDays: (key) => requested.push(key) });

    expect(screen.getByText("80%")).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Session view" })).toBeNull();
    const weekly = within(screen.getByRole("tablist", { name: "Weekly view" }));
    expect(weekly.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Progress",
      "Line",
      "Bar",
    ]);

    fireEvent.click(weekly.getByRole("tab", { name: "Line" }));
    expect(requested).toEqual([7]);
    expect(screen.getByRole("tab", { name: "This week" }).getAttribute("aria-selected")).toBe("true");
    // 3.5d elapsed of 7d -> pace is 50% remaining, actual is 38% -> Pace 50% (-12%) & Runs out projection.
    expect(screen.getByText(/Pace 50% \(-12%\)/)).toBeTruthy();
    expect(screen.getByText(/Runs out in 2d 3h/)).toBeTruthy();
  });

  it("holds a loading frame instead of flashing an unfilled cycle chart while history is loading, prefetches on hover without subscribing, and surfaces cycle errors", () => {
    const requested: number[] = [];
    const prefetched: number[] = [];
    const providers = [
      weeklyAccount("codex", "dev", 62, "2026-12-24T00:00:00Z"),
    ];

    const update = renderLimits(providers, {
      quotaHistoryByDays: { 7: { loading: true, error: null } },
      onRequestHistoryDays: (key) => requested.push(key),
      onPrefetchHistoryDays: (key) => prefetched.push(key),
    });

    const lineTab = screen.getByRole("tab", { name: "Line" });
    // Hovering Line prefetches cache without subscribing to active invalidations.
    fireEvent.pointerEnter(lineTab, { pointerType: "mouse" });
    expect(prefetched).toEqual([7]);
    expect(requested).toEqual([]);

    // Clicking Line subscribes and shows the fixed-height loading state instead of flashing
    // a partial cycle chart without the observed area fill.
    fireEvent.click(lineTab);
    expect(requested).toEqual([7]);
    expect(screen.getByTestId("window-history-loading-weekly")).toBeTruthy();
    expect(screen.queryByText(/Pace 50% \(-12%\)/)).toBeNull();

    // While Codex passive backfill is pending with no Codex bars yet, hold the loading frame.
    update({ quotaHistoryByDays: history([], { passiveScanPending: true }) });
    expect(screen.getByTestId("window-history-loading-weekly")).toBeTruthy();

    // Even when a single populated current bucket exists alongside empty allocated buckets,
    // keep holding the loading frame while Codex backfill is pending (no observed fill run yet).
    const live = weeklySeries(providers[0]!, [
      bucket("2026-12-17T08:00:00Z", null),
      bucket(now - 4 * 3_600_000, 38),
    ], now);
    update({ quotaHistoryByDays: history([live], { passiveScanPending: true }) });
    expect(screen.getByTestId("window-history-loading-weekly")).toBeTruthy();

    // Once backfill settles with still only that single live bucket, allow live-only fallback.
    update({ quotaHistoryByDays: history([live]) });
    expect(screen.queryByTestId("window-history-loading-weekly")).toBeNull();
    expect(screen.getByText(/Pace 50% \(-12%\)/)).toBeTruthy();

    // Query failure with stale passiveScanPending=true and no populated bars surfaces an error
    // instead of staying stuck in loading or flashing live-only fallback.
    update({
      quotaHistoryByDays: history([], { passiveScanPending: true, error: new Error("DB offline") }),
    });
    expect(screen.getByRole("alert").textContent).toContain("Unable to load quota history");
    expect(screen.queryByText(/Pace 50% \(-12%\)/)).toBeNull();

    // Once history arrives, the full cycle chart renders immediately.
    const cycleBars = [bucket("2026-12-17T08:00:00Z", 92), bucket("2026-12-19T08:00:00Z", 64)];
    const cycle = weeklySeries(providers[0]!, cycleBars, Date.parse("2026-12-19T12:00:00Z"));
    update({ quotaHistoryByDays: history([cycle]) });
    expect(screen.queryByTestId("window-history-loading-weekly")).toBeNull();
    expect(screen.getByText(/Pace 50% \(-12%\)/)).toBeTruthy();
  });

  it("color-codes scheduled, provider/early, and credit reset lines, labels, and legend in 30d history", () => {
    const providers = [
      weeklyAccount("codex", "solo", 11, "2026-12-27T12:00:00Z"),
    ];
    const base = Date.parse("2026-11-20T00:00:00Z");
    const bucketMs = 12 * 3_600_000;
    const makeBars = (mixed: boolean) =>
      Array.from({ length: 60 }, (_, idx) => {
        const isScheduled = idx === 8;
        const isRebound = mixed && idx === 28;
        const isCredit = mixed && idx === 48;
        const resetReasons: ("scheduled" | "rebound" | "credit_redeemed")[] = isScheduled
          ? ["scheduled"]
          : isRebound
            ? ["rebound"]
            : isCredit
              ? ["credit_redeemed"]
              : [];
        return {
          bucketStartMs: base + idx * bucketMs,
          bucketEndMs: base + (idx + 1) * bucketMs,
          remainingPct: resetReasons.length > 0 ? 100 : 60,
          minRemainingPct: resetReasons.length > 0 ? 100 : 60,
          maxRemainingPct: resetReasons.length > 0 ? 100 : 60,
          sampleCount: 1,
          hasReset: resetReasons.length > 0,
          resetReasons,
        };
      });

    const makeHistory = (mixed: boolean) =>
      history([weeklySeries(providers[0]!, makeBars(mixed), base + 60 * bucketMs)], {
        days: 30,
        bucketHours: 12,
      });

    const update = renderLimits(providers, { quotaHistoryByDays: makeHistory(false) });

    fireEvent.click(screen.getByRole("tab", { name: "Line" }));
    fireEvent.click(screen.getByRole("tab", { name: "30d" }));
    // Scheduled-only charts stay uncluttered without a reset legend.
    expect(screen.getByTestId("reset-line-scheduled-8")).toBeTruthy();
    expect(screen.queryByTestId("reset-reason-legend")).toBeNull();

    update({ quotaHistoryByDays: makeHistory(true) });

    const scheduledLine = screen.getByTestId("reset-line-scheduled-8");
    const reboundLine = screen.getByTestId("reset-line-rebound-28");
    const creditLine = screen.getByTestId("reset-line-credit_redeemed-48");
    expect(getComputedStyle(scheduledLine).borderLeftColor).toBe("rgb(102, 102, 102)");
    expect(getComputedStyle(reboundLine).borderLeftColor).toBe("rgb(21, 128, 61)");
    expect(getComputedStyle(creditLine).borderLeftColor).toBe("rgb(107, 76, 230)");

    expect(screen.getByText("Reset")).toBeTruthy();
    expect(screen.getByText("Bonus")).toBeTruthy();
    expect(screen.getByText("Credit")).toBeTruthy();

    const legend = screen.getByTestId("reset-reason-legend");
    expect(legend.textContent).toContain("Scheduled reset");
    expect(legend.textContent).toContain("Provider / early reset");
    expect(legend.textContent).toContain("Reset credit");
  });
});
