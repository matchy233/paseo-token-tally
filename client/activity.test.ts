import { describe, expect, it } from "vitest";
import type { UsageSummary } from "../shared/usage.js";
import {
  filterActivityRows,
  formatDurationMs,
  summarizeActivity,
} from "./activity.js";
import { ALL_PROVIDERS, mergeMachineSummaries } from "./aggregate.js";
import { NO_FILTER } from "./screenFilter.js";
import { readPreferences } from "./usagePreferences.js";

const emptySummary = (overrides: Partial<UsageSummary> = {}): UsageSummary => ({
  readAt: "2026-04-10T12:00:00Z",
  scanDurationMs: 12,
  resolution: "day",
  timeZone: "UTC",
  pricing: { status: "fresh", fetchedAt: "2026-04-10T00:00:00Z", knownModels: 10 },
  sources: [],
  buckets: [],
  ...overrides,
});

describe("summarizeActivity and multi-host merge", () => {
  it("merges activityBuckets across machines and aggregates by kind and row", () => {
    const hostA = emptySummary({
      activityBuckets: [
        {
          bucket: "2026-04-10",
          provider: "claude",
          project: "proj-1",
          agent: null,
          kind: "tool",
          namespace: null,
          name: "Bash",
          calls: 10,
          errors: 2,
          durationMs: 5_000,
          estInputTokens: 200,
          estOutputTokens: 800,
        },
        {
          bucket: "2026-04-10",
          provider: "claude",
          project: "proj-1",
          agent: null,
          kind: "skill",
          namespace: null,
          name: "brainstorming",
          calls: 3,
          errors: 0,
          estInputTokens: 50,
          estOutputTokens: 4_950,
        },
      ],
    });
    const hostB = emptySummary({
      activityBuckets: [
        {
          bucket: "2026-04-10",
          provider: "codex",
          project: "proj-2",
          agent: null,
          kind: "tool",
          namespace: null,
          name: "Bash",
          calls: 5,
          errors: 0,
          durationMs: 1_000,
          estInputTokens: 100,
          estOutputTokens: 900,
        },
        {
          bucket: "2026-04-10",
          provider: "antigravity",
          project: null,
          agent: null,
          kind: "mcp",
          namespace: "paseo",
          name: "list_agents",
          calls: 2,
          errors: 1,
          estInputTokens: 100,
          estOutputTokens: 2_900,
        },
      ],
    });

    const merged = mergeMachineSummaries(emptySummary(), [
      { serverId: "mac", summary: hostA },
      { serverId: "win", summary: hostB },
    ]);

    const summary = summarizeActivity(merged, ALL_PROVIDERS, NO_FILTER);
    expect(summary.available).toBe(true);
    expect(summary.totalCalls).toBe(20);
    expect(summary.totalErrors).toBe(3);
    expect(summary.totalEstInputTokens).toBe(450);
    expect(summary.totalEstOutputTokens).toBe(9_550);
    expect(summary.totalEstTokens).toBe(10_000);
    expect(summary.byKind.tool.calls).toBe(15);
    expect(summary.byKind.tool.estTokens).toBe(2_000);
    expect(summary.byKind.skill.calls).toBe(3);
    expect(summary.byKind.skill.estTokens).toBe(5_000);
    expect(summary.byKind.mcp.calls).toBe(2);
    expect(summary.byKind.mcp.estTokens).toBe(3_000);
    expect(summary.rows[0]).toMatchObject({
      name: "Bash",
      calls: 15,
      errors: 2,
      estInputTokens: 300,
      estOutputTokens: 1_700,
      estTokens: 2_000,
      tokenShare: 0.2,
      avgDurationMs: 400,
      providers: ["codex", "claude"],
      machines: ["mac", "win"],
    });

    const byTokens = filterActivityRows(summary.rows, "all", "tokens");
    expect(byTokens.map((row) => row.name)).toEqual(["brainstorming", "list_agents", "Bash"]);

    const mcpOnly = filterActivityRows(summary.rows, "mcp");
    expect(mcpOnly).toHaveLength(1);
    expect(mcpOnly[0]).toMatchObject({
      displayName: "paseo / list_agents",
      share: 1,
    });

    // Project filter hides proj-2
    const filtered = summarizeActivity(merged, ALL_PROVIDERS, {
      ...NO_FILTER,
      projects: ["proj-2"],
    });
    expect(filtered.totalCalls).toBe(15);
  });

  it("marks activity as unavailable when no host provides activityBuckets", () => {
    const merged = mergeMachineSummaries(emptySummary(), [
      { serverId: "legacy", summary: emptySummary() },
    ]);
    const summary = summarizeActivity(merged, ALL_PROVIDERS, NO_FILTER);
    expect(summary.available).toBe(false);
    expect(summary.rows).toEqual([]);
  });

  it("formats durations cleanly and parses activity breakdown preference", () => {
    expect(formatDurationMs(240)).toBe("240ms");
    expect(formatDurationMs(1_500)).toBe("1.5s");
    expect(formatDurationMs(65_000)).toBe("1m 5s");
    expect(readPreferences({ breakdown: "activity" }).breakdown).toBe("activity");
  });
});
