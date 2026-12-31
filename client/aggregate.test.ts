import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { UsageSummaryInput } from "../shared/usage.js";
import { filterActivityRows, formatDurationMs, summarizeActivity } from "./activity.js";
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
import { formatDayRange } from "./format.js";
import { type HostUsage, mergeHostUsage, orderHosts } from "./hosts.js";
import { NO_FILTER } from "./screenFilter.js";
import { activityBucket, bucket, summary } from "./usage.fixtures.js";
import {
  migratePreferences,
  pendingSave,
  readPreferences,
  storedPreferences,
} from "./usagePreferences.js";
import { aggregateWeekdays } from "./weekday.js";
import { type UsageRange, usageWindow } from "./window.js";

const NEW_YORK = "America/New_York";
const PERIODS = ["2026-11-24", "2026-11-25", "2026-11-26"];
const TODAY = "2026-11-26";

describe("the period on screen", () => {
  const read = (range: UsageRange, timeZone: string, now = "2026-11-26T17:41:12Z") => {
    const { input, periods } = usageWindow(range, new Date(now), timeZone);
    expect(UsageSummaryInput.safeParse(input).success).toBe(true);
    const instants = [input.since, input.until].map((at) => at.replace(/(:00)?\.000Z$/, "Z"));
    return [`${periods.length}: ${periods[0]} – ${periods.at(-1)}`, instants.join(" – ")];
  };

  it.each<[UsageRange, string, string, string]>([
    ["30d", NEW_YORK, "30: 2026-10-28 – 2026-11-26", "2026-10-28T04:00Z – 2026-11-26T17:41:12Z"],
    [
      "24h",
      NEW_YORK,
      "24: 2026-11-25T13 – 2026-11-26T12",
      "2026-11-25T18:00Z – 2026-11-26T17:41:12Z",
    ],
    ["7d", "Asia/Tokyo", "7: 2026-11-21 – 2026-11-27", "2026-11-20T15:00Z – 2026-11-26T17:41:12Z"],
    // Its hours start at half past in UTC.
    [
      "7d",
      "Asia/Kolkata",
      "7: 2026-11-20 – 2026-11-26",
      "2026-11-19T18:30Z – 2026-11-26T17:41:12Z",
    ],
    [
      "24h",
      "Asia/Kolkata",
      "24: 2026-11-26T00 – 2026-11-26T23",
      "2026-11-25T18:30Z – 2026-11-26T17:41:12Z",
    ],
    // 2026-11-01 has 25 hours in New York, of which 1 AM is one repeated wall-clock hour.
    [
      { start: "2026-10-31", end: "2026-11-01" },
      NEW_YORK,
      "48: 2026-10-31T00 – 2026-11-01T23",
      "2026-10-31T04:00Z – 2026-11-02T05:00Z",
    ],
    [
      { start: "2026-10-30", end: "2026-11-01" },
      NEW_YORK,
      "3: 2026-10-30 – 2026-11-01",
      "2026-10-30T04:00Z – 2026-11-02T05:00Z",
    ],
    // Picked in a time zone that is already a day ahead, so it stops at the present here.
    [
      { start: TODAY, end: "2026-11-27" },
      NEW_YORK,
      "13: 2026-11-26T00 – 2026-11-26T12",
      "2026-11-26T05:00Z – 2026-11-26T17:41:12Z",
    ],
  ])("of %j in %s holds %s", (range, timeZone, periods, instants) => {
    expect(read(range, timeZone)).toEqual([periods, instants]);
  });

  it("starts on the first instant of a day whose midnight the clocks skip", () => {
    const [, santiago] = read("7d", "America/Santiago", "2026-09-12T15:00:00Z");
    expect(santiago).toMatch(/^2026-09-06T04:00Z/);
    const [, cairo] = read("7d", "Africa/Cairo", "2026-04-30T15:00:00Z");
    expect(cairo).toMatch(/^2026-04-23T22:00Z/);
  });

  it("needs the same days of history all day long, also across a clock change", () => {
    // Its 90 days hold 2026-11-01, which has 25 hours in New York.
    for (const time of ["00:10", "09:00", "23:50"]) {
      const now = new Date(`2026-12-23T${time}:00-05:00`);
      const needed = (range: UsageRange) => usageWindow(range, now, NEW_YORK).historyDays;
      expect(needed("24h")).toEqual({ shown: 1, compared: 2 });
      expect(needed("90d")).toEqual({ shown: 90, compared: 180 });
      const picked = { start: "2026-10-20", end: "2026-10-23" };
      expect(needed(picked)).toEqual({ shown: 65, compared: 69 });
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
  ])("from %s to %s is called %s", (start, end, label) => {
    expect(formatDayRange({ start, end }, "2026-12-20")).toBe(label);
  });
});

describe("figures", () => {
  it("add up by provider, model and period, with periods without usage", () => {
    const usage = summary(
      [
        bucket("2026-11-24", "claude", "claude-opus-5-5", 30, 1_000),
        bucket(TODAY, "claude", "claude-opus-5-5", 50, 3_000),
        bucket(TODAY, "claude", "claude-fable-5-2", 10, 500),
        bucket(TODAY, "codex", "gpt-6.2-sol", 10, 6_000),
        bucket(TODAY, "antigravity", "gemini-4-neon", 0, 100, { records: 1, unpricedRecords: 1 }),
      ],
      { claude: 4, codex: 3, antigravity: 1 },
    );
    const overview = summarizeUsage(usage, PERIODS, ALL_PROVIDERS);
    expect(overview).toMatchObject({
      costUsd: 100,
      totalTokens: 10_600,
      sessions: 8,
      unpricedRecords: 1,
      periods: [
        { period: "2026-11-24", costUsd: 30 },
        { period: "2026-11-25", costUsd: 0 },
        { period: TODAY, costUsd: 70 },
      ],
    });
    expect(overview.models.filter(({ unpriced }) => unpriced)).toMatchObject([
      { model: "gemini-4-neon" },
    ]);
    const ranked = (metric: "cost" | "tokens") =>
      rankProviders(overview.providers, metric).map(({ provider }) => provider);
    expect(ranked("cost")).toEqual(["claude", "codex", "antigravity"]);
    expect(ranked("tokens")).toEqual(["codex", "claude", "antigravity"]);
    expect(summarizeUsage(usage, PERIODS, new Set(["codex"] as const))).toMatchObject({
      costUsd: 10,
      sessions: 3,
      providers: [{ provider: "codex" }],
    });
  });

  it("split by type and speed, with what no category explains as Other", () => {
    const overview = summarizeUsage(
      summary([
        bucket(TODAY, "codex", "gpt-6.2-sol", 5, 1_000, {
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
        bucket(TODAY, "claude", "claude-custom", 2, 1_000, { pricedCachedInputTokens: 0 }),
      ]),
      PERIODS,
      ALL_PROVIDERS,
    );
    expect(tokenTypeSegments(overview).map(({ label, value }) => [label, value])).toEqual([
      ["Input", 800],
      ["Cache read", 800],
      ["Cache write", 100],
      ["Thinking", 150],
      ["Other output", 150],
    ]);
    expect(costTypeSegments(overview)).toContainEqual(
      expect.objectContaining({ label: "Other", value: 3 }),
    );
    expect(overview.speedCost).toEqual({ standard: 4, fast: 2, ultrafast: 1, premium: 1.5 });
    expect(speedCostSegments(overview.speedCost).map(({ label }) => label)).toEqual([
      "Standard",
      "Fast",
      "Ultrafast",
    ]);
    expect(overview.cacheSavingsStatus).toBe("partial");
  });

  it("say when no price for cached input is known", () => {
    const unpriced = bucket(TODAY, "claude", "m1", 1, 1_000, { pricedCachedInputTokens: 0 });
    const overview = summarizeUsage(summary([unpriced]), PERIODS, ALL_PROVIDERS);
    expect(overview.cacheSavingsStatus).toBe("unavailable");
  });

  it("of several machines add up, this machine first and an offline one left out", () => {
    const fast = { pricedCachedInputTokens: 0, fastCostUsd: 8, speedPremiumUsd: 4 };
    const hosts: HostUsage[] = [
      { serverId: "b", label: "Zephyr", state: "offline" },
      {
        serverId: "local",
        label: "Workstation",
        state: "ok",
        summary: summary([bucket(TODAY, "claude", "sonnet", 10, 100)]),
      },
      {
        serverId: "a",
        label: "Alpha",
        state: "ok",
        summary: summary([
          bucket(TODAY, "claude", "sonnet", 20, 200, { ...fast, unpricedTokens: 50 }),
        ]),
      },
    ];
    const ids = (machines: readonly HostUsage[]) => machines.map(({ serverId }) => serverId);
    expect(ids(orderHosts(hosts, "local"))).toEqual(["local", "a", "b"]);

    const { counted, summary: merged } = mergeHostUsage(hosts, new Set(ids(hosts)));
    expect(counted).toEqual(["local", "a"]);
    expect(summarizeUsage(merged!, PERIODS, ALL_PROVIDERS)).toMatchObject({
      costUsd: 30,
      speedCost: { standard: 22, fast: 8, premium: 4 },
      cacheSavingsStatus: "partial",
      models: [{ model: "sonnet", costUsd: 30, unpricedTokens: 50 }],
    });
    const [first, second] = merged!.buckets;
    expect(sumBucketFigures(first!, second!)).toMatchObject({
      costUsd: 30,
      fastCostUsd: 8,
      speedPremiumUsd: 4,
      pricedCachedInputTokens: 60,
      unpricedTokens: 50,
    });
  });

  it("by weekday and by part of the day", () => {
    const at = (period: string, costUsd: number) => ({
      period,
      costUsd,
      totalTokens: costUsd * 10,
      byProvider: {},
    });
    const weekdays = aggregateWeekdays([at("2026-11-23", 10), at("2026-11-24", 30)], "cost");
    expect(weekdays.rows.slice(0, 2)).toMatchObject([
      { id: "mon", value: 10 },
      { id: "tue", value: 30 },
    ]);
    const hours = [at("2026-11-26T02", 5), at("2026-11-26T10", 15)];
    const { rows } = summarizeDayparts(hours, DEFAULT_DAYPARTS, "cost");
    expect(rows.filter(({ value }) => value > 0).map(({ id, value }) => [id, value])).toEqual(
      expect.arrayContaining([
        ["morning", 15],
        ["night", 5],
      ]),
    );
  });

  it("of projects make a donut Paseo accepts", () => {
    const { slices } = projectDonutGeometry({
      projects: [60, 40].map((costUsd) => ({
        key: `${costUsd}`,
        name: `${costUsd}`,
        costUsd,
        totalTokens: costUsd * 10,
        sessions: 1,
        costShare: costUsd / 100,
        tokenShare: costUsd / 100,
        agents: 1,
        machines: [],
      })),
      metric: "cost",
      accentColor: "#3b82f6",
      surfaceColor: "#ffffff",
      mutedColor: "#8f8f8f",
    });
    const look = { size: 184, innerRatio: 0.66, separatorColor: "#ffffff", activeId: null };
    expect(slices).toHaveLength(2);
    expect(findSvgIconProblem(donutSvg({ slices, ...look }))).toBeNull();
  });
});

it("adds up activity of several machines and says when an old one reports none", () => {
  const usage = summary([]);
  const activity = (summaries: Record<string, (typeof usage)["activityBuckets"]>, filter = {}) => {
    const machines = Object.entries(summaries).map(([serverId, activityBuckets]) => ({
      serverId,
      summary: { ...usage, ...(activityBuckets && { activityBuckets }) },
    }));
    return summarizeActivity(mergeMachineSummaries(usage, machines), ALL_PROVIDERS, {
      ...NO_FILTER,
      ...filter,
    });
  };
  const machines = {
    mac: [
      activityBucket("tool", "Bash", 10, {
        project: "proj-1",
        errors: 2,
        durationMs: 5_000,
        durationCount: 5,
        estOutputTokens: 1_000,
      }),
      activityBucket("skill", "brainstorming", 3, { project: "proj-1", estInputTokens: 5_000 }),
    ],
    win: [
      activityBucket("tool", "Bash", 5, {
        provider: "codex",
        project: "proj-2",
        durationMs: 1_000,
        durationCount: 5,
        estInputTokens: 1_000,
      }),
      activityBucket("mcp", "list_agents", 2, {
        provider: "antigravity",
        namespace: "paseo",
        errors: 1,
        estOutputTokens: 3_000,
      }),
    ],
  };
  const all = activity(machines);
  expect(all).toMatchObject({
    available: true,
    totalCalls: 20,
    totalErrors: 3,
    totalEstTokens: 10_000,
  });
  expect(all.rows[0]).toMatchObject({
    name: "Bash",
    calls: 15,
    errors: 2,
    avgDurationMs: 600,
    machines: ["mac", "win"],
  });
  expect(filterActivityRows(all.rows, "all", "tokens").map(({ name }) => name)).toEqual([
    "brainstorming",
    "list_agents",
    "Bash",
  ]);
  expect(activity(machines, { projects: ["proj-2"] }).totalCalls).toBe(15);
  expect(activity({ old: undefined }).available).toBe(false);
  expect(formatDurationMs(65_000)).toBe("1m 5s");
});

describe("saved preferences", () => {
  it("are kept where they can be read and fall back to the defaults elsewhere", () => {
    const filter = { providers: ["claude"], machines: "bad", models: ["m1"], projects: [] };
    const dayparts = { morning: 12, afternoon: 6, evening: 18, night: 0 };
    const chosen = { range: "7d", breakdown: "activity" };
    expect(
      readPreferences({ ...chosen, metric: "bogus", chartStyle: "pie", dayparts, filter }),
    ).toMatchObject({
      ...chosen,
      metric: "cost",
      dayparts: DEFAULT_DAYPARTS,
      filter: { models: ["m1"] },
    });

    const days = { start: "2026-11-02", end: "2026-11-14" };
    const picked = { range: days, customDays: days };
    expect(readPreferences(picked)).toMatchObject(picked);
    const backwards = { start: days.end, end: days.start };
    expect(readPreferences({ range: backwards, customDays: { start: "soon" } })).toMatchObject({
      range: "24h",
      customDays: null,
    });
  });

  it("of the first version named the providers to keep, not those to hide", () => {
    const first = { filter: { providers: ["claude", "codex"], models: ["m1"] } };
    const { providers } = readPreferences(migratePreferences(first, 1)).filter;
    expect(providers).not.toContain("claude");
    expect(providers).toContain("pi");
  });

  it("are saved only once they were read and differ", () => {
    const saved = readPreferences({});
    const changed = { ...saved, pageSize: 5 as const };
    const settings = { status: "ready" as const, values: {}, revision: "r1" };
    expect(storedPreferences({ status: "loading" })).toBeNull();
    expect(pendingSave(saved, settings)).toBeNull();
    expect(pendingSave(changed, settings)).toEqual({ values: changed, revision: "r1" });
  });
});
