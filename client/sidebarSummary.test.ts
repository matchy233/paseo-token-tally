import { describe, expect, it } from "vitest";
import { vibeListedUsage } from "../shared/mistralVibe.fixtures.js";
import { limitAccounts } from "./limitAccounts.js";
import { collectLimitPools, type LimitAccount, type LimitWindow } from "./limits.js";
import { sidebarAccessibilityLabel, sidebarSources } from "./sidebarSummary.js";

const NOW = Date.parse("2026-09-03T12:00:00.000Z");
const HOUR = 3_600_000;

function window(
  id: string,
  kind: LimitWindow["kind"],
  usedPercent: number,
  windowDurationMins?: number,
  label = id,
): LimitWindow {
  return {
    id,
    kind,
    label,
    usedPercent,
    resetsAt: new Date(NOW + 2 * HOUR).toISOString(),
    windowDurationMins,
  };
}

function account(driver: string, windows: readonly LimitWindow[]): LimitAccount {
  return {
    key: `${driver}:default`,
    driver,
    providerLabel: driver === "claude" ? "Claude" : driver === "codex" ? "Codex" : driver,
    displayName: driver,
    email: undefined,
    plan: undefined,
    planLabel: undefined,
    source: undefined,
    checkedAt: new Date(NOW).toISOString(),
    windows,
  };
}

describe("sidebarSources", () => {
  it.each([
    { monthlyUsed: 42, apiUsed: 110, expected: "API 0% left" },
    { monthlyUsed: 90, apiUsed: 20, expected: "mo 10% left" },
  ])("names which Mistral Vibe allowance is the tighter one: $expected", (reading) => {
    const [monthly, api] = vibeListedUsage.windows;
    const { accounts } = limitAccounts([
      {
        ...vibeListedUsage,
        windows: [
          { ...monthly!, usedPct: reading.monthlyUsed, remainingPct: 100 - reading.monthlyUsed },
          { ...api!, usedPct: reading.apiUsed, remainingPct: Math.max(0, 100 - reading.apiUsed) },
        ],
        sourceLabel: null,
        fetchedAt: null,
        error: null,
      },
    ]);
    const sources = sidebarSources(collectLimitPools(accounts, NOW), "remaining");
    expect(sidebarAccessibilityLabel("Token Tally", sources)).toBe(
      `Token Tally: Mistral Vibe ${reading.expected}`,
    );
  });
  it("keeps the 5h and weekly allowance together in the sidebar summary", () => {
    const pools = collectLimitPools(
      [
        account("claude", [
          window("weekly", "weekly", 20, 10_080, "Weekly"),
          window("monthly", "monthly", 5),
          window("session", "session", 38, 300, "Session"),
        ]),
        account("codex", [
          window("primary", "session", 10, 300),
          window("monthly", "monthly", 40),
        ]),
      ],
      NOW,
    );
    const sources = sidebarSources(pools, "remaining");
    expect(sidebarAccessibilityLabel("Token Tally", sources)).toBe(
      "Token Tally: Codex 5h 90% left; Claude 5h 62% left, wk 80% left",
    );
  });

  it("shows a monthly-only plan and includes an exhausted weekly allowance", () => {
    const pools = collectLimitPools(
      [
        account("claude", [
          window("session", "session", 10, 300),
          window("weekly", "weekly", 100, 10_080),
        ]),
        account("cursor", [window("monthly", "monthly", 40)]),
      ],
      NOW,
    );
    expect(sidebarAccessibilityLabel("Token Tally", sidebarSources(pools, "remaining"))).toBe(
      "Token Tally: Claude 5h 90% left, wk 0% left; cursor mo 60% left",
    );
  });

  it("switches both labels and percentages to used when the user changes the display mode", () => {
    const pools = collectLimitPools(
      [account("claude", [window("s", "session", 38, 300), window("w", "weekly", 20)])],
      NOW,
    );
    expect(sidebarAccessibilityLabel("Token Tally", sidebarSources(pools, "used"))).toBe(
      "Token Tally: Claude 5h 38% used, wk 20% used",
    );
  });
});
