/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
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
});
