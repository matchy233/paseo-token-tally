import { describe, expect, it } from "vitest";
import { readingToProviderUsage } from "./usageReports.js";

const WINDOW = {
  id: "weekly",
  label: "Weekly",
  usedPct: 40,
  remainingPct: 60,
  resetsAt: "2026-12-01T00:00:00Z",
};

describe("readingToProviderUsage", () => {
  it("takes the list's check time when the reading has none of its own", () => {
    const usage = readingToProviderUsage(
      {
        providerId: "claude",
        displayName: "Claude (me@example.com)",
        status: "available",
        planLabel: "Max 5x",
        windows: [WINDOW],
      },
      "2026-11-27T11:58:00Z",
    );
    expect(usage).toEqual({
      providerId: "claude",
      displayName: "Claude (me@example.com)",
      status: "available",
      planLabel: "Max 5x",
      sourceLabel: null,
      fetchedAt: "2026-11-27T11:58:00Z",
      windows: [WINDOW],
      balances: [],
      details: [],
      error: null,
    });
  });

  it("keeps the reading's own source, check time, balances, details and error", () => {
    const balance = {
      id: "credits",
      label: "Credits",
      used: 12,
      limit: 50,
      remaining: 38,
      unit: "usd" as const,
      resetsAt: "2026-12-01T00:00:00Z",
    };
    const usage = readingToProviderUsage(
      {
        providerId: "pi",
        displayName: "Pi (deepseek)",
        status: "error",
        planLabel: null,
        sourceLabel: "Pi",
        fetchedAt: "2026-11-27T11:59:30Z",
        windows: [],
        balances: [balance],
        details: [{ id: "balance", label: "Balance", value: "$4.20" }],
        error: "Key rejected.",
      },
      "2026-11-27T11:58:00Z",
    );
    expect(usage).toMatchObject({
      sourceLabel: "Pi",
      fetchedAt: "2026-11-27T11:59:30Z",
      balances: [balance],
      details: [{ id: "balance", label: "Balance", value: "$4.20" }],
      error: "Key rejected.",
    });
  });
});
