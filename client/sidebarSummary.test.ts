import { describe, expect, it } from "vitest";
import { collectLimitPools, type LimitAccount, type LimitWindow } from "./limits.js";
import {
  chooseSidebarLayout,
  sidebarAccessibilityLabel,
  sidebarSources,
} from "./sidebarSummary.js";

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
  it("shows each provider's tightest window in the screen's provider order", () => {
    const pools = collectLimitPools(
      [
        account("claude", [
          window("weekly", "weekly", 20, 10_080, "Weekly"),
          window("monthly", "monthly", 5),
          window("session", "session", 38, 300, "Session"),
        ]),
        account("codex", [window("primary", "session", 10, 300)]),
      ],
      NOW,
    );
    const sources = sidebarSources(pools, "remaining");
    expect(sources.map((source) => source.key)).toEqual(["codex", "claude"]);
    expect(
      sources[1]!.values.map(({ valueText, shortLabel, percent }) => [
        valueText,
        shortLabel,
        percent,
      ]),
    ).toEqual([["62%", "5h", 62]]);
    expect(sidebarAccessibilityLabel("Token Tally", sources)).toBe(
      "Token Tally: Codex 5h 90% left; Claude 5h 62% left",
    );
  });

  it("picks a weekly or monthly window when it has less left than the session", () => {
    const pools = collectLimitPools(
      [
        account("claude", [
          window("session", "session", 10, 300),
          window("weekly", "weekly", 70, 10_080),
        ]),
        account("cursor", [window("monthly", "monthly", 40), window("session", "session", 5, 300)]),
      ],
      NOW,
    );
    const labels = sidebarSources(pools, "used").map((source) =>
      source.values.map((value) => `${value.valueText} ${value.shortLabel}`),
    );
    expect(labels).toEqual([["70% wk"], ["40% mo"]]);
  });

  it("follows the used display mode", () => {
    const pools = collectLimitPools([account("claude", [window("s", "session", 38, 300)])], NOW);
    const [source] = sidebarSources(pools, "used");
    expect(source!.values[0]).toMatchObject({ valueText: "38%", percent: 38 });
    expect(source!.values[0]!.label).toBe("5h 38% used");
  });

});

describe("chooseSidebarLayout", () => {
  const measured = { labelsWidth: 150, meterCount: 3 };

  it("waits for every width", () => {
    expect(chooseSidebarLayout({ ...measured, available: null })).toBeNull();
    expect(chooseSidebarLayout({ ...measured, available: 300, labelsWidth: null })).toBeNull();
  });

  it("drops meters, then wraps with the window names kept, as the sidebar narrows", () => {
    expect(chooseSidebarLayout({ ...measured, available: 210 })).toBe("meters");
    expect(chooseSidebarLayout({ ...measured, available: 209 })).toBe("labels");
    expect(chooseSidebarLayout({ ...measured, available: 149 })).toBe("wrapped");
    expect(chooseSidebarLayout({ ...measured, available: 300, meterCount: 0 })).toBe("labels");
  });
});
