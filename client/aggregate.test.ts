import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { UsageSummary } from "../shared/usage.js";
import { UsageSummaryInput } from "../shared/usage.js";
import {
  filterActivityRows,
  formatDurationMs,
  summarizeActivity,
} from "./activity.js";
import {
  ALL_PROVIDERS,
  costTypeSegments,
  mergeMachineSummaries,
  rankProviders,
  speedCostSegments,
  sumBucketFigures,
  summarizeUsage,
  tokenTypeSegments,
} from "./aggregate.js";
import { retentionShortfall } from "./comparison.js";
import { DEFAULT_DAYPARTS, summarizeDayparts } from "./dayparts.js";
import { donutSvg, projectDonutGeometry } from "./donut.js";
import { bucket, summary } from "./fixture.js";
import { formatDayRange } from "./format.js";
import { type HostUsage, mergeHostUsage, orderHosts } from "./hosts.js";
import { NO_FILTER } from "./screenFilter.js";
import {
  migratePreferences,
  pendingSave,
  readPreferences,
  storedPreferences,
} from "./usagePreferences.js";
import { aggregateWeekdays } from "./weekday.js";
import { type UsageRange, usageWindow } from "./window.js";

const PERIODS = ["2026-11-24", "2026-11-25", "2026-11-26"];

const emptySummary = (overrides: Partial<UsageSummary> = {}): UsageSummary => ({
  readAt: "2026-11-26T12:00:00Z",
  scanDurationMs: 12,
  resolution: "day",
  timeZone: "UTC",
  pricing: { status: "fresh", fetchedAt: "2026-11-26T00:00:00Z", knownModels: 10 },
  sources: [],
  buckets: [],
  ...overrides,
});

describe("usage aggregation, splits, and multi-host merge", () => {
  it("asks for the same days of history all day long, also across a clock change", () => {
    // Its 90 days hold 2026-11-01, which has 25 hours in New York.
    for (const time of ["00:10", "09:00", "23:50"]) {
      const now = new Date(`2026-12-23T${time}:00-05:00`);
      const needed = (range: UsageRange) => usageWindow(range, now, "America/New_York").historyDays;
      expect(needed("24h")).toEqual({ shown: 1, compared: 2 });
      expect(needed("90d")).toEqual({ shown: 90, compared: 180 });
      expect(needed({ start: "2026-10-20", end: "2026-10-23" })).toEqual({
        shown: 65,
        compared: 69,
      });
    }
    expect(retentionShortfall([90, null], 90)).toBeNull();
    expect(retentionShortfall([90, 89], 90)).toBe(90);
  });

  it.each([
    ["2026-12-14", "2026-12-14", "Dec 14"],
    ["2026-11-28", "2026-12-14", "Nov 28 – Dec 14"],
    ["2025-12-20", "2026-01-05", "Dec 20 – Jan 5"],
    ["2025-11-02", "2025-11-14", "Nov 2 – Nov 14, 2025"],
    ["2024-12-20", "2025-01-05", "Dec 20, 2024 – Jan 5, 2025"],
    ["2025-11-02", "2026-12-14", "Nov 2, 2025 – Dec 14, 2026"],
    ["2025-12-20", "2026-12-20", "Dec 20, 2025 – Dec 20, 2026"],
  ])("names the years of %s to %s only where they are in doubt", (start, end, label) => {
    expect(formatDayRange({ start, end }, "2026-12-20")).toBe(label);
  });

  it("aggregates totals, shares, rankings, empty periods, unpriced models, and provider filters", () => {
    const data = summary(
      [
        bucket("2026-11-24", "claude", "claude-opus-5-5", 30, 1000),
        bucket("2026-11-26", "claude", "claude-opus-5-5", 50, 3000),
        bucket("2026-11-26", "claude", "claude-fable-5-2", 10, 500),
        bucket("2026-11-25", "codex", "gpt-6.2-sol", 10, 6000),
        bucket("2026-11-26", "antigravity", "gemini-4-neon", 0, 100, {
          records: 1,
          unpricedRecords: 1,
        }),
      ],
      { claude: 4, codex: 3, antigravity: 1 },
    );

    const overview = summarizeUsage(data, PERIODS, ALL_PROVIDERS);
    expect(overview.costUsd).toBe(100);
    expect(overview.totalTokens).toBe(10_600);
    expect(overview.sessions).toBe(8);
    expect(overview.unpricedRecords).toBe(1);
    expect(overview.periods.map((p) => p.period)).toEqual(PERIODS);
    expect(overview.models.find((m) => m.model === "gemini-4-neon")?.unpriced).toBe(true);
    expect(rankProviders(overview.providers, "cost").map((p) => p.provider)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(rankProviders(overview.providers, "tokens").map((p) => p.provider)).toEqual([
      "codex",
      "claude",
      "antigravity",
    ]);

    const onlyCodex = summarizeUsage(data, PERIODS, new Set(["codex"] as const));
    expect(onlyCodex.costUsd).toBe(10);
    expect(onlyCodex.sessions).toBe(3);
    expect(onlyCodex.providers.map((p) => p.provider)).toEqual(["codex"]);
  });

  it("splits Thinking vs Other output, unsplit Other cost, speed tiers, and cache savings status", () => {
    const reasoning = summarizeUsage(
      summary([
        bucket("2026-11-26", "codex", "gpt-6.2-sol", 5, 1000, {
          totals: {
            uncachedInputTokens: 600,
            cachedInputTokens: 200,
            cacheCreationTokens: 0,
            outputTokens: 200,
            reasoningTokens: 150,
          },
          categoryCostUsd: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 },
          fastCostUsd: 2,
          ultrafastCostUsd: 1,
          speedPremiumUsd: 1.5,
          pricedCachedInputTokens: 200,
        }),
        bucket("2026-11-26", "claude", "claude-custom", 2, 1000, {
          pricedCachedInputTokens: 0,
        }),
      ]),
      PERIODS,
      ALL_PROVIDERS,
    );

    expect(tokenTypeSegments(reasoning).map((s) => [s.label, s.value])).toEqual([
      ["Input", 800],
      ["Cache read", 800],
      ["Cache write", 100],
      ["Thinking", 150],
      ["Other output", 150],
    ]);
    expect(costTypeSegments(reasoning).map((s) => [s.label, s.value])).toContainEqual(["Other", 3]);
    expect(reasoning.speedCost).toEqual({ standard: 4, fast: 2, ultrafast: 1, premium: 1.5 });
    expect(speedCostSegments(reasoning.speedCost).map((s) => s.label)).toEqual([
      "Standard",
      "Fast",
      "Ultrafast",
    ]);
    expect(reasoning.cacheSavingsStatus).toBe("partial");

    const unavailable = summarizeUsage(
      summary([bucket("2026-11-26", "claude", "m1", 1, 1000, { pricedCachedInputTokens: 0 })]),
      PERIODS,
      ALL_PROVIDERS,
    );
    expect(unavailable.cacheSavingsStatus).toBe("unavailable");
  });

  it("orders hosts with local first and merges multi-host buckets including speed, priced cache, and unpricedTokens", () => {
    const hosts: HostUsage[] = [
      { serverId: "b", label: "Zephyr", state: "offline" },
      { serverId: "local", label: "Workstation", state: "ok", summary: summary([bucket("2026-11-26", "claude", "sonnet", 10, 100)]) },
      {
        serverId: "a",
        label: "Alpha",
        state: "ok",
        summary: summary([
          {
            ...bucket("2026-11-26", "claude", "sonnet", 20, 200),
            pricedCachedInputTokens: 0,
            fastCostUsd: 8,
            speedPremiumUsd: 4,
            unpricedTokens: 50,
          },
        ]),
      },
    ];
    expect(orderHosts(hosts, "local").map((h) => h.serverId)).toEqual(["local", "a", "b"]);

    const merged = mergeHostUsage(hosts, new Set(["local", "a", "b"]));
    expect(merged.counted).toEqual(["local", "a"]);
    const overview = summarizeUsage(merged.summary!, PERIODS, ALL_PROVIDERS);
    expect(overview).toMatchObject({
      costUsd: 30,
      speedCost: { standard: 22, fast: 8, premium: 4 },
      cacheSavingsStatus: "partial",
      models: [{ model: "sonnet", costUsd: 30, unpricedTokens: 50 }],
    });
    const [first, second] = merged.summary!.buckets;
    expect(sumBucketFigures(first!, second!)).toMatchObject({
      costUsd: 30,
      fastCostUsd: 8,
      speedPremiumUsd: 4,
      pricedCachedInputTokens: 60,
      unpricedTokens: 50,
    });
  });

  it("merges activityBuckets across machines (including durationCount) and respects filters and unavailability", () => {
    const hostA = emptySummary({
      activityBuckets: [
        {
          bucket: "2026-11-26",
          provider: "claude",
          project: "proj-1",
          agent: null,
          kind: "tool",
          namespace: null,
          name: "Bash",
          calls: 10,
          errors: 2,
          durationMs: 5_000,
          durationCount: 5,
          estInputTokens: 200,
          estOutputTokens: 800,
        },
        {
          bucket: "2026-11-26",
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
          bucket: "2026-11-26",
          provider: "codex",
          project: "proj-2",
          agent: null,
          kind: "tool",
          namespace: null,
          name: "Bash",
          calls: 5,
          errors: 0,
          durationMs: 1_000,
          durationCount: 5,
          estInputTokens: 100,
          estOutputTokens: 900,
        },
        {
          bucket: "2026-11-26",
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

    const activity = summarizeActivity(merged, ALL_PROVIDERS, NO_FILTER);
    expect(activity.available).toBe(true);
    expect(activity.totalCalls).toBe(20);
    expect(activity.totalErrors).toBe(3);
    expect(activity.totalEstTokens).toBe(10_000);
    expect(activity.rows[0]).toMatchObject({
      name: "Bash",
      calls: 15,
      errors: 2,
      avgDurationMs: 600,
      machines: ["mac", "win"],
    });
    expect(filterActivityRows(activity.rows, "all", "tokens").map((r) => r.name)).toEqual([
      "brainstorming",
      "list_agents",
      "Bash",
    ]);
    expect(formatDurationMs(65_000)).toBe("1m 5s");

    const filtered = summarizeActivity(merged, ALL_PROVIDERS, {
      ...NO_FILTER,
      projects: ["proj-2"],
    });
    expect(filtered.totalCalls).toBe(15);

    const legacy = summarizeActivity(
      mergeMachineSummaries(emptySummary(), [{ serverId: "old", summary: emptySummary() }]),
      ALL_PROVIDERS,
      NO_FILTER,
    );
    expect(legacy.available).toBe(false);
  });

  it("computes local time windows across DST and timezones, plus weekday/daypart/donut geometry", () => {
    const now = new Date("2026-11-26T17:41:12Z");
    const ny30d = usageWindow("30d", now, "America/New_York");
    expect(ny30d.periods).toHaveLength(30);
    expect(ny30d.input.since).toBe("2026-10-28T04:00:00.000Z");
    expect(UsageSummaryInput.safeParse(ny30d.input).success).toBe(true);

    const tokyo7d = usageWindow("7d", now, "Asia/Tokyo");
    expect(tokyo7d.periods.at(-1)).toBe("2026-11-27");

    const ny24h = usageWindow("24h", now, "America/New_York");
    expect(ny24h.input.resolution).toBe("hour");
    expect(ny24h.periods).toHaveLength(24);
    expect(ny24h.periods.at(-1)).toBe("2026-11-26T12");

    // Clocks that go forward at midnight: the day starts at 1 AM, the first instant of its own date.
    const santiago = usageWindow("7d", new Date("2026-09-12T15:00:00Z"), "America/Santiago");
    expect(santiago.input.since).toBe("2026-09-06T04:00:00.000Z");
    const cairo = usageWindow("7d", new Date("2026-04-30T15:00:00Z"), "Africa/Cairo");
    expect(cairo.input.since).toBe("2026-04-23T22:00:00.000Z");

    // Hours that start at half past in UTC.
    expect(usageWindow("7d", now, "Asia/Kolkata").input.since).toBe("2026-11-19T18:30:00.000Z");
    const kolkata24h = usageWindow("24h", now, "Asia/Kolkata");
    expect(kolkata24h.input.since).toBe("2026-11-25T18:30:00.000Z");
    expect(kolkata24h.periods.at(-1)).toBe("2026-11-26T23");

    // 2026-11-01 has 25 hours in New York, of which 1 AM is one repeated wall-clock hour.
    const twoDays = usageWindow({ start: "2026-10-31", end: "2026-11-01" }, now, "America/New_York");
    expect(twoDays.input).toMatchObject({
      since: "2026-10-31T04:00:00.000Z",
      until: "2026-11-02T05:00:00.000Z",
      resolution: "hour",
    });
    expect(twoDays.periods).toHaveLength(48);
    expect(twoDays.periods.at(-1)).toBe("2026-11-01T23");

    const longer = usageWindow({ start: "2026-10-30", end: "2026-11-01" }, now, "America/New_York");
    expect(longer.input).toMatchObject({
      since: "2026-10-30T04:00:00.000Z",
      until: "2026-11-02T05:00:00.000Z",
      resolution: "day",
    });
    expect(longer.periods).toEqual(["2026-10-30", "2026-10-31", "2026-11-01"]);

    // Days picked in a time zone that is already a day ahead stop at today here.
    const ahead = usageWindow({ start: "2026-11-26", end: "2026-11-27" }, now, "America/New_York");
    expect(ahead.input).toMatchObject({
      since: "2026-11-26T05:00:00.000Z",
      until: "2026-11-26T17:41:12.000Z",
    });
    expect(ahead.periods.at(0)).toBe("2026-11-26T00");
    expect(ahead.periods.at(-1)).toBe("2026-11-26T12");

    const weekdays = aggregateWeekdays(
      [
        { period: "2026-11-23", costUsd: 10, totalTokens: 100, byProvider: {} },
        { period: "2026-11-24", costUsd: 30, totalTokens: 300, byProvider: {} },
      ],
      "cost",
    );
    expect(weekdays.rows[0]?.id).toBe("mon");
    expect(weekdays.rows[1]?.value).toBe(30);

    const dayparts = summarizeDayparts(
      [
        { period: "2026-11-26T02", costUsd: 5, totalTokens: 50, byProvider: {} },
        { period: "2026-11-26T10", costUsd: 15, totalTokens: 150, byProvider: {} },
      ],
      DEFAULT_DAYPARTS,
      "cost",
    );
    expect(dayparts.rows.find((r) => r.id === "morning")?.value).toBe(15);
    expect(dayparts.rows.find((r) => r.id === "night")?.value).toBe(5);

    const donut = projectDonutGeometry({
      projects: [
        { key: "a", name: "A", costUsd: 60, totalTokens: 600, sessions: 1, costShare: 0.6, tokenShare: 0.6, agents: 1, machines: [] },
        { key: "b", name: "B", costUsd: 40, totalTokens: 400, sessions: 1, costShare: 0.4, tokenShare: 0.4, agents: 1, machines: [] },
      ],
      metric: "cost",
      accentColor: "#3b82f6",
      surfaceColor: "#ffffff",
      mutedColor: "#8f8f8f",
    });
    const svg = donutSvg({
      slices: donut.slices,
      size: 184,
      innerRatio: 0.66,
      separatorColor: "#ffffff",
      activeId: null,
    });
    expect(findSvgIconProblem(svg)).toBeNull();
  });

  it("recovers malformed preferences, migrates v1 kept providers to v2 hidden providers, and detects pending saves", () => {
    const recovered = readPreferences({
      metric: "bogus",
      range: "7d",
      pageSize: 7,
      breakdown: "activity",
      chartStyle: "pie",
      dayparts: { morning: 12, afternoon: 6, evening: 18, night: 0 },
      filter: { providers: ["claude"], machines: "bad", models: ["m1"], projects: [] },
    });
    expect(recovered.metric).toBe("cost");
    expect(recovered.range).toBe("7d");
    expect(recovered.breakdown).toBe("activity");
    expect(recovered.dayparts).toEqual(DEFAULT_DAYPARTS);
    expect(recovered.filter.models).toEqual(["m1"]);

    const migrated = readPreferences(
      migratePreferences({ filter: { providers: ["claude", "codex"], models: ["m1"] } }, 1),
    );
    expect(migrated.filter.providers).not.toContain("claude");
    expect(migrated.filter.providers).toContain("pi");

    const days = { start: "2026-11-02", end: "2026-11-14" };
    expect(readPreferences({ range: days, customDays: days })).toMatchObject({
      range: days,
      customDays: days,
    });
    const backwards = { start: "2026-11-14", end: "2026-11-02" };
    expect(readPreferences({ range: backwards, customDays: { start: "soon" } })).toMatchObject({
      range: "24h",
      customDays: null,
    });

    const base = readPreferences({});
    const changed = { ...base, pageSize: 5 as const };
    expect(storedPreferences({ status: "loading" })).toBeNull();
    expect(pendingSave(base, { status: "ready", values: {}, revision: "r1" })).toBeNull();
    expect(pendingSave(changed, { status: "ready", values: {}, revision: "r1" })).toEqual({
      values: changed,
      revision: "r1",
    });
  });
});
