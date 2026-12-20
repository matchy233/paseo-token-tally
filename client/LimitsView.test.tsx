/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_PROVIDERS } from "./aggregate.js";
import { LimitsView } from "./LimitsView.js";
import type { ProviderUsage } from "./usageReports.js";

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => async () => ({ outcome: "nothingToReset" }),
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
});
