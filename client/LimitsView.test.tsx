/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_PROVIDERS } from "./aggregate.js";
import { LimitsView } from "./LimitsView.js";
import { RedactionProvider, SensitiveText } from "./RedactedText.js";
import type { ProviderUsage } from "./usageReports.js";

vi.mock("./usageBackend.js", () => ({
  useUsageBackend: () => ({ redeemResetCredit: async () => ({ outcome: "nothingToReset" }) }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  useToast: () => ({ success: () => {}, error: () => {}, info: () => {} }),
}));

const theme: PluginTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d0d0d0",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#6b4ce6",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

const now = Date.parse("2026-12-20T12:00:00Z");

describe("LimitsView balances", () => {
  afterEach(cleanup);

  it("renders balance-only cards and co-existing windows + balances on pooled cards", () => {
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
            id: "weekly",
            label: "Weekly",
            usedPct: 40,
            remainingPct: 60,
            resetsAt: "2026-12-24T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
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

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
      const providers: ProviderUsage[] = [
        {
          providerId: "claude",
          displayName: "Claude (first@example.com)",
          status: "available",
          planLabel: "Max 5x",
          sourceLabel: "Claude",
          fetchedAt: "2026-12-20T11:55:00Z",
          windows: [
            {
              id: "weekly",
              label: "Weekly",
              usedPct: 30,
              remainingPct: 70,
              resetsAt: "2026-12-24T12:00:00Z",
              durationSeconds: 7 * 24 * 3600,
            },
          ],
          error: null,
        },
        {
          providerId: "claude",
          displayName: "Claude (second@example.com)",
          status: "available",
          planLabel: "Max 5x",
          sourceLabel: "Claude",
          fetchedAt: "2026-12-20T11:55:00Z",
          windows: [
            {
              id: "weekly",
              label: "Weekly",
              usedPct: 50,
              remainingPct: 50,
              resetsAt: "2026-12-25T12:00:00Z",
              durationSeconds: 7 * 24 * 3600,
            },
          ],
          error: null,
        },
      ];

      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <LimitsView
            theme={theme}
            compact={false}
            providers={providers}
            credits={{ accounts: [], errors: [] }}
            logins={[]}
            visible={ALL_PROVIDERS}
            now={now}
            onRedeemed={() => {}}
          />
        </QueryClientProvider>,
      );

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
            id: "weekly",
            label: "Weekly",
            // 1 day elapsed out of 7 days (14.3% elapsed), 50% already used -> runs out in 1d 0h
            usedPct: 50,
            remainingPct: 50,
            resetsAt: "2026-12-26T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
    ];

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
    const providers: ProviderUsage[] = [
      {
        providerId: "claude",
        displayName: "Claude (alpha@example.com)",
        status: "available",
        planLabel: "Max 5x",
        sourceLabel: "Claude",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 30,
            remainingPct: 70,
            resetsAt: "2026-12-24T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
      {
        providerId: "claude",
        displayName: "Claude (beta@example.com)",
        status: "available",
        planLabel: "Max 5x",
        sourceLabel: "Claude",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 55,
            remainingPct: 45,
            resetsAt: "2026-12-25T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
    ];

    const onRequestHistoryDays = vi.fn();
    const bars = [
      {
        bucketStartMs: Date.parse("2026-12-19T08:00:00Z"),
        bucketEndMs: Date.parse("2026-12-19T12:00:00Z"),
        remainingPct: 80,
        minRemainingPct: 80,
        maxRemainingPct: 80,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
      {
        bucketStartMs: Date.parse("2026-12-19T12:00:00Z"),
        bucketEndMs: Date.parse("2026-12-19T16:00:00Z"),
        remainingPct: 70,
        minRemainingPct: 70,
        maxRemainingPct: 70,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
    ];

    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <RedactionProvider masked={false}>
          <LimitsView
            theme={theme}
            compact={false}
            providers={providers}
            credits={{ accounts: [], errors: [] }}
            logins={[]}
            quotaHistoryByDays={{
              7: {
                loading: false,
                data: {
                  generatedAt: "2026-12-20T12:00:00Z",
                  days: 7,
                  bucketHours: 4,
                  series: [
                    {
                      provider: "claude",
                      accountKey: "alpha@example.com",
                      accountLabel: "alpha@example.com",
                      planLabel: "Max 5x",
                      windowId: "seven_day",
                      windowLabel: "Weekly",
                      durationSeconds: 7 * 24 * 3600,
                      currentRemainingPct: 70,
                      historyThroughMs: Date.parse("2026-12-19T16:00:00Z"),
                      mostRecentResetAtMs: null,
                      mostRecentResetReason: null,
                      mostRecentResetObserved: false,
                      nextResetAtMs: Date.parse("2026-12-24T12:00:00Z"),
                      bars,
                      resets: [],
                    },
                    {
                      provider: "claude",
                      accountKey: "beta@example.com",
                      accountLabel: "beta@example.com",
                      planLabel: "Max 5x",
                      windowId: "seven_day",
                      windowLabel: "Weekly",
                      durationSeconds: 7 * 24 * 3600,
                      currentRemainingPct: 45,
                      historyThroughMs: Date.parse("2026-12-19T16:00:00Z"),
                      mostRecentResetAtMs: null,
                      mostRecentResetReason: null,
                      mostRecentResetObserved: false,
                      nextResetAtMs: Date.parse("2026-12-25T12:00:00Z"),
                      bars: bars.map((b) => ({ ...b, remainingPct: 45 })),
                      resets: [],
                    },
                  ],
                },
              },
            }}
            onRequestHistoryDays={onRequestHistoryDays}
            visible={ALL_PROVIDERS}
            now={now}
            onRedeemed={() => {}}
          />
        </RedactionProvider>
      </QueryClientProvider>,
    );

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
    rerender(
      <QueryClientProvider client={queryClient}>
        <RedactionProvider masked={true}>
          <LimitsView
            theme={theme}
            compact={false}
            providers={providers}
            credits={{ accounts: [], errors: [] }}
            logins={[]}
            quotaHistoryByDays={{
              7: {
                loading: false,
                data: {
                  generatedAt: "2026-12-20T12:00:00Z",
                  days: 7,
                  bucketHours: 4,
                  series: [
                    {
                      provider: "claude",
                      accountKey: "alpha@example.com",
                      accountLabel: "alpha@example.com",
                      planLabel: "Max 5x",
                      windowId: "seven_day",
                      windowLabel: "Weekly",
                      durationSeconds: 7 * 24 * 3600,
                      currentRemainingPct: 70,
                      historyThroughMs: Date.parse("2026-12-19T16:00:00Z"),
                      mostRecentResetAtMs: null,
                      mostRecentResetReason: null,
                      mostRecentResetObserved: false,
                      nextResetAtMs: Date.parse("2026-12-24T12:00:00Z"),
                      bars,
                      resets: [],
                    },
                    {
                      provider: "claude",
                      accountKey: "beta@example.com",
                      accountLabel: "beta@example.com",
                      planLabel: "Max 5x",
                      windowId: "seven_day",
                      windowLabel: "Weekly",
                      durationSeconds: 7 * 24 * 3600,
                      currentRemainingPct: 45,
                      historyThroughMs: Date.parse("2026-12-19T16:00:00Z"),
                      mostRecentResetAtMs: null,
                      mostRecentResetReason: null,
                      mostRecentResetObserved: false,
                      nextResetAtMs: Date.parse("2026-12-25T12:00:00Z"),
                      bars: bars.map((b) => ({ ...b, remainingPct: 45 })),
                      resets: [],
                    },
                  ],
                },
              },
            }}
            onRequestHistoryDays={onRequestHistoryDays}
            visible={ALL_PROVIDERS}
            now={now}
            onRedeemed={() => {}}
          />
        </RedactionProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("tab", { name: "Profile 1" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Profile 2" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText(/alpha@example\.com/)).toBeNull();
    expect(screen.queryByText(/beta@example\.com/)).toBeNull();
  });

  it("renders Reset label only once in compact mode even with many resets", () => {
    const providers: ProviderUsage[] = [
      {
        providerId: "codex",
        displayName: "Codex (solo@example.com)",
        status: "available",
        planLabel: "Pro",
        sourceLabel: "Codex",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 9,
            remainingPct: 91,
            resetsAt: "2026-12-26T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
    ];
    const base = Date.parse("2026-11-21T00:00:00Z");
    const bars = Array.from({ length: 12 }, (_, idx) => ({
      bucketStartMs: base + idx * 12 * 3_600_000,
      bucketEndMs: base + (idx + 1) * 12 * 3_600_000,
      remainingPct: idx % 3 === 0 ? 100 : 60,
      minRemainingPct: idx % 3 === 0 ? 100 : 60,
      maxRemainingPct: idx % 3 === 0 ? 100 : 60,
      sampleCount: 1,
      hasReset: idx > 0 && idx % 3 === 0,
      resetReasons:
        idx > 0 && idx % 3 === 0 ? (["scheduled"] as ("scheduled" | "credit_redeemed" | "rebound")[]) : [],
    }));

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={true}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              loading: false,
              data: {
                generatedAt: "2026-12-20T12:00:00Z",
                days: 7,
                bucketHours: 12,
                series: [
                  {
                    provider: "codex",
                    accountKey: "solo@example.com",
                    accountLabel: "solo@example.com",
                    planLabel: "Pro",
                    windowId: "weekly",
                    windowLabel: "Weekly",
                    durationSeconds: 7 * 24 * 3600,
                    currentRemainingPct: 91,
                    historyThroughMs: base + 12 * 12 * 3_600_000,
                    mostRecentResetAtMs: null,
                    mostRecentResetReason: null,
                    mostRecentResetObserved: false,
                    nextResetAtMs: Date.parse("2026-12-26T12:00:00Z"),
                    bars,
                    resets: [],
                  },
                ],
              },
            },
          }}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
      const providers: ProviderUsage[] = [
        {
          providerId: "codex",
          displayName: "Codex (solo@example.com)",
          status: "available",
          planLabel: "Pro",
          sourceLabel: "Codex",
          fetchedAt: "2026-12-20T11:55:00Z",
          windows: [
            {
              id: "weekly",
              label: "Weekly",
              usedPct: 86,
              remainingPct: 14,
              resetsAt: "2026-12-26T12:00:00Z",
              durationSeconds: 7 * 24 * 3600,
            },
          ],
          error: null,
        },
      ];
      const base = Date.parse("2026-12-19T00:00:00Z");
      const pcts = [95, 62, 31, 14];
      const bars = pcts.map((pct, idx) => ({
        bucketStartMs: base + idx * 4 * 3_600_000,
        bucketEndMs: base + (idx + 1) * 4 * 3_600_000,
        remainingPct: pct,
        minRemainingPct: pct,
        maxRemainingPct: pct,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      }));

      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <LimitsView
            theme={theme}
            compact={false}
            providers={providers}
            credits={{ accounts: [], errors: [] }}
            logins={[]}
            quotaHistoryByDays={{
              7: {
                loading: false,
                data: {
                  generatedAt: "2026-12-20T12:00:00Z",
                  days: 7,
                  bucketHours: 4,
                  series: [
                    {
                      provider: "codex",
                      accountKey: "solo@example.com",
                      accountLabel: "solo@example.com",
                      planLabel: "Pro",
                      windowId: "weekly",
                      windowLabel: "Weekly",
                      durationSeconds: 7 * 24 * 3600,
                      currentRemainingPct: 14,
                      historyThroughMs: base + 16 * 3_600_000,
                      mostRecentResetAtMs: null,
                      mostRecentResetReason: null,
                      mostRecentResetObserved: false,
                      nextResetAtMs: Date.parse("2026-12-26T12:00:00Z"),
                      bars,
                      resets: [],
                    },
                  ],
                },
              },
            }}
            visible={ALL_PROVIDERS}
            now={now}
            onRedeemed={() => {}}
          />
        </QueryClientProvider>,
      );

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
            id: "weekly",
            label: "Weekly",
            usedPct: 35,
            remainingPct: 65,
            resetsAt: "2026-12-25T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
    ];

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          visible={ALL_PROVIDERS}
          now={now}
          displayMode="used"
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          onRequestHistoryDays={(key) => requested.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
    const providers: ProviderUsage[] = [
      {
        providerId: "codex",
        displayName: "Codex (dev@example.com)",
        status: "available",
        planLabel: "Pro",
        sourceLabel: "Codex",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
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

    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: { data: undefined, loading: true, error: null },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              data: {
                generatedAt: new Date(now).toISOString(),
                days: 7,
                bucketHours: 4,
                passiveScanPending: true,
                series: [],
              },
              loading: false,
              error: null,
            },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("window-history-loading-weekly")).toBeTruthy();

    // Even when a single populated current bucket exists alongside empty allocated buckets,
    // keep holding the loading frame while Codex backfill is pending (no observed fill run yet).
    const singleLiveBucketSeries = [
      {
        provider: "codex" as const,
        accountKey: "dev@example.com",
        accountLabel: "dev@example.com",
        planLabel: "Pro",
        windowId: "weekly",
        windowLabel: "Weekly",
        durationSeconds: 7 * 24 * 3600,
        currentRemainingPct: 38,
        historyThroughMs: now,
        mostRecentResetAtMs: null,
        mostRecentResetReason: null,
        mostRecentResetObserved: false,
        nextResetAtMs: Date.parse("2026-12-24T00:00:00Z"),
        bars: [
          {
            bucketStartMs: Date.parse("2026-12-17T08:00:00Z"),
            bucketEndMs: Date.parse("2026-12-17T12:00:00Z"),
            remainingPct: null,
            minRemainingPct: null,
            maxRemainingPct: null,
            sampleCount: 0,
            hasReset: false,
            resetReasons: [],
          },
          {
            bucketStartMs: now - 4 * 3_600_000,
            bucketEndMs: now,
            remainingPct: 38,
            minRemainingPct: 38,
            maxRemainingPct: 38,
            sampleCount: 1,
            hasReset: false,
            resetReasons: [],
          },
        ],
        resets: [],
      },
    ];
    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              data: {
                generatedAt: new Date(now).toISOString(),
                days: 7,
                bucketHours: 4,
                passiveScanPending: true,
                series: singleLiveBucketSeries,
              },
              loading: false,
              error: null,
            },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("window-history-loading-weekly")).toBeTruthy();

    // Once backfill settles with still only that single live bucket, allow live-only fallback.
    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              data: {
                generatedAt: new Date(now).toISOString(),
                days: 7,
                bucketHours: 4,
                series: singleLiveBucketSeries,
              },
              loading: false,
              error: null,
            },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("window-history-loading-weekly")).toBeNull();
    expect(screen.getByText(/Pace 50% \(-12%\)/)).toBeTruthy();

    // Query failure with stale passiveScanPending=true and no populated bars surfaces an error
    // instead of staying stuck in loading or flashing live-only fallback.
    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              data: {
                generatedAt: new Date(now).toISOString(),
                days: 7,
                bucketHours: 4,
                passiveScanPending: true,
                series: [],
              },
              loading: false,
              error: new Error("DB offline"),
            },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Unable to load quota history");
    expect(screen.queryByText(/Pace 50% \(-12%\)/)).toBeNull();

    // Once history arrives, the full cycle chart renders immediately.
    const cycleBars = [
      {
        bucketStartMs: Date.parse("2026-12-17T08:00:00Z"),
        bucketEndMs: Date.parse("2026-12-17T12:00:00Z"),
        remainingPct: 92,
        minRemainingPct: 92,
        maxRemainingPct: 92,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
      {
        bucketStartMs: Date.parse("2026-12-19T08:00:00Z"),
        bucketEndMs: Date.parse("2026-12-19T12:00:00Z"),
        remainingPct: 64,
        minRemainingPct: 64,
        maxRemainingPct: 64,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
    ];
    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={{
            7: {
              data: {
                generatedAt: new Date(now).toISOString(),
                days: 7,
                bucketHours: 4,
                series: [
                  {
                    provider: "codex",
                    accountKey: "dev@example.com",
                    accountLabel: "dev@example.com",
                    planLabel: "Pro",
                    windowId: "weekly",
                    windowLabel: "Weekly",
                    durationSeconds: 7 * 24 * 3600,
                    currentRemainingPct: 38,
                    historyThroughMs: Date.parse("2026-12-19T12:00:00Z"),
                    mostRecentResetAtMs: null,
                    mostRecentResetReason: null,
                    mostRecentResetObserved: false,
                    nextResetAtMs: Date.parse("2026-12-24T00:00:00Z"),
                    bars: cycleBars,
                    resets: [],
                  },
                ],
              },
              loading: false,
              error: null,
            },
          }}
          onRequestHistoryDays={(key) => requested.push(key)}
          onPrefetchHistoryDays={(key) => prefetched.push(key)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("window-history-loading-weekly")).toBeNull();
    expect(screen.getByText(/Pace 50% \(-12%\)/)).toBeTruthy();
  });

  it("color-codes scheduled, provider/early, and credit reset lines, labels, and legend in 30d history", () => {
    const providers: ProviderUsage[] = [
      {
        providerId: "codex",
        displayName: "Codex (solo@example.com)",
        status: "available",
        planLabel: "Pro",
        sourceLabel: "Codex",
        fetchedAt: "2026-12-20T11:55:00Z",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 11,
            remainingPct: 89,
            resetsAt: "2026-12-27T12:00:00Z",
            durationSeconds: 7 * 24 * 3600,
          },
        ],
        error: null,
      },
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

    const makeHistory = (mixed: boolean) => ({
      30: {
        loading: false,
        data: {
          generatedAt: "2026-12-20T12:00:00Z",
          days: 30,
          bucketHours: 12,
          series: [
            {
              provider: "codex" as const,
              accountKey: "solo@example.com",
              accountLabel: "solo@example.com",
              planLabel: "Pro",
              windowId: "weekly",
              windowLabel: "Weekly",
              durationSeconds: 7 * 24 * 3600,
              currentRemainingPct: 89,
              historyThroughMs: base + 60 * bucketMs,
              mostRecentResetAtMs: null,
              mostRecentResetReason: null,
              mostRecentResetObserved: false,
              nextResetAtMs: Date.parse("2026-12-27T12:00:00Z"),
              bars: makeBars(mixed),
              resets: [],
            },
          ],
        },
      },
    });

    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={makeHistory(false)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Line" }));
    fireEvent.click(screen.getByRole("tab", { name: "30d" }));
    // Scheduled-only charts stay uncluttered without a reset legend.
    expect(screen.getByTestId("reset-line-scheduled-8")).toBeTruthy();
    expect(screen.queryByTestId("reset-reason-legend")).toBeNull();

    rerender(
      <QueryClientProvider client={queryClient}>
        <LimitsView
          theme={theme}
          compact={false}
          providers={providers}
          credits={{ accounts: [], errors: [] }}
          logins={[]}
          quotaHistoryByDays={makeHistory(true)}
          visible={ALL_PROVIDERS}
          now={now}
          onRedeemed={() => {}}
        />
      </QueryClientProvider>,
    );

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
