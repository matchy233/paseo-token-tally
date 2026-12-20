import { describe, expect, it } from "vitest";

import { UsageAggregator } from "./aggregate.js";
import { createOverrideRateTable, parseRateTable } from "./pricing.js";
import type { UsageRecord } from "./records.js";

const rates = parseRateTable({
  "claude-opus-5-5": {
    input_cost_per_token: 5e-6,
    output_cost_per_token: 25e-6,
    cache_read_input_token_cost: 5e-7,
    cache_creation_input_token_cost: 6.25e-6,
  },
});

const record = (overrides: Partial<UsageRecord> & { at: string }): UsageRecord => {
  const { at, ...rest } = overrides;
  return {
    provider: "claude",
    timestampMs: Date.parse(at),
    model: "claude-opus-5-5",
    sessionId: "s1",
    totals: {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...rest,
  };
};

const aggregator = (resolution: "day" | "hour", timeZone = "Asia/Shanghai") =>
  new UsageAggregator({
    timeZone,
    resolution,
    sinceMs: Date.parse("2026-11-19T16:00:00Z"),
    untilMs: Date.parse("2026-11-21T16:00:00Z"),
    rates,
  });

describe("UsageAggregator", () => {
  it("cuts days in the requested time zone and prices each bucket", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-20T15:59:59Z" }));
    usage.add(record({ at: "2026-11-20T16:00:00Z" }));

    expect(usage.finish()).toEqual([
      {
        bucket: "2026-11-20",
        project: null,
        agent: null,
        provider: "claude",
        model: "claude-opus-5-5",
        totals: {
          uncachedInputTokens: 1_000_000,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        costUsd: 5,
        categoryCostUsd: { input: 5, cacheRead: 0, cacheWrite: 0, output: 0 },
        cacheSavingsUsd: 0,
        records: 1,
        unpricedRecords: 0,
        unpricedTokens: 0,
      },
      expect.objectContaining({ bucket: "2026-11-21", costUsd: 5 }),
    ]);
  });

  it("cuts local hours and drops records outside the window", () => {
    const usage = aggregator("hour");
    expect(usage.add(record({ at: "2026-11-19T15:59:59Z" }))).toBe(false);
    expect(usage.add(record({ at: "2026-11-20T01:30:00Z" }))).toBe(true);
    expect(usage.add(record({ at: "2026-11-21T16:00:00Z" }))).toBe(false);

    expect(usage.finish().map((bucket) => bucket.bucket)).toEqual(["2026-11-20T09"]);
  });

  it("counts a keyed message once with each token channel's maximum, in its first copy's bucket", () => {
    const usage = aggregator("day");
    const totals = (input: number, output: number) => ({
      uncachedInputTokens: input,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: output,
      reasoningTokens: 0,
    });
    usage.add(
      record({ at: "2026-11-20T15:59:00Z", dedupeKey: "m:r", totals: totals(1_000_000, 0) }),
    );
    usage.add(
      record({ at: "2026-11-20T16:01:00Z", dedupeKey: "m:r", totals: totals(0, 1_000_000) }),
    );

    const buckets = usage.finish();
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ bucket: "2026-11-20", records: 1, costUsd: 30 });
  });

  it("lets an out-of-window first copy claim its key", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-18T00:00:00Z", dedupeKey: "k" }));
    expect(usage.add(record({ at: "2026-11-20T00:00:00Z", dedupeKey: "k" }))).toBe(false);
    expect(usage.finish()).toEqual([]);
  });

  it("counts unknown models as unpriced records with zero cost", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-20T00:00:00Z", model: "mystery-model" }));
    expect(usage.finish()[0]).toMatchObject({
      model: "mystery-model",
      costUsd: 0,
      categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      unpricedRecords: 1,
      unpricedTokens: 1_000_000,
      records: 1,
    });
  });

  it("counts only the unpriced records' tokens of a model billed both ways", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-20T00:00:00Z", model: "acme-coder-1", reportedCostUsd: 1 }));
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        model: "acme-coder-1",
        totals: {
          uncachedInputTokens: 9_000,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 900,
          reasoningTokens: 0,
        },
      }),
    );

    expect(usage.finish()[0]).toMatchObject({
      model: "acme-coder-1",
      costUsd: 1,
      records: 2,
      unpricedRecords: 1,
      unpricedTokens: 9_900,
    });
  });

  it("reports cache savings against the uncached input price", () => {
    const usage = aggregator("day");
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        totals: {
          uncachedInputTokens: 0,
          cachedInputTokens: 1_000_000,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
      }),
    );
    expect(usage.finish()[0]).toMatchObject({ costUsd: 0.5, cacheSavingsUsd: 4.5 });
  });

  it("merges copies to the larger reported cost and 1-hour cache writes", () => {
    const usage = aggregator("day");
    const write = (tokens: number) => ({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: tokens,
      outputTokens: 0,
      reasoningTokens: 0,
    });
    usage.add(
      record({ at: "2026-11-20T00:00:00Z", dedupeKey: "k", reportedCostUsd: 1, totals: write(10) }),
    );
    usage.add(
      record({ at: "2026-11-20T00:00:00Z", dedupeKey: "k", reportedCostUsd: 3, totals: write(10) }),
    );
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        dedupeKey: "k",
        reportedCostUsd: null,
        totals: write(10),
      }),
    );
    usage.add(record({ at: "2026-11-20T00:00:00Z", dedupeKey: "j", totals: write(1_000_000) }));
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        dedupeKey: "j",
        totals: write(1_000_000),
        cacheCreation1hTokens: 1_000_000,
      }),
    );

    const [bucket] = usage.finish();
    // k: the larger reported cost, 3. j: one million 1-hour writes at the 5-minute rate (no 1-hour price listed).
    expect(bucket).toMatchObject({ records: 2, costUsd: 3 + 6.25 });
  });

  it("merges a later copy that adds a channel the first lacked", () => {
    const usage = aggregator("day");
    const totals = (field: keyof UsageRecord["totals"]) => ({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      [field]: 1_000_000,
    });
    for (const field of [
      "uncachedInputTokens",
      "cachedInputTokens",
      "cacheCreationTokens",
      "outputTokens",
    ] as const) {
      usage.add(record({ at: "2026-11-20T00:00:00Z", dedupeKey: "k", totals: totals(field) }));
    }
    expect(usage.finish()[0]).toMatchObject({
      records: 1,
      totals: {
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        cacheCreationTokens: 1_000_000,
        outputTokens: 1_000_000,
      },
    });
  });

  it("labels hours in zones with a quarter-hour offset", () => {
    const usage = new UsageAggregator({
      timeZone: "Asia/Kathmandu",
      resolution: "hour",
      sinceMs: Date.parse("2026-11-20T00:00:00Z"),
      untilMs: Date.parse("2026-11-21T00:00:00Z"),
      rates,
    });
    usage.add(record({ at: "2026-11-20T00:14:59Z" }));
    usage.add(record({ at: "2026-11-20T00:15:00Z" }));
    expect(usage.finish().map((bucket) => bucket.bucket)).toEqual([
      "2026-11-20T05",
      "2026-11-20T06",
    ]);
  });

  it("includes a record at the window start and sorts buckets by provider and model", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-20T00:00:00Z", provider: "codex", model: "b" }));
    usage.add(record({ at: "2026-11-20T00:00:00Z", provider: "codex", model: "a" }));
    usage.add(record({ at: "2026-11-19T16:00:00Z" }));
    expect(usage.finish().map((bucket) => [bucket.bucket, bucket.provider, bucket.model])).toEqual([
      ["2026-11-20", "claude", "claude-opus-5-5"],
      ["2026-11-20", "codex", "a"],
      ["2026-11-20", "codex", "b"],
    ]);
  });

  it("applies model include and exclude rules to original IDs before aliases", () => {
    const filtered = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates,
      modelAliases: new Map([["preview-model", "claude-opus-5-5"]]),
      modelFilter: { exclude: [{ model: "preview-model" }] },
    });
    expect(filtered.add(record({ at: "2026-11-20T00:00:00Z", model: "preview-model" }))).toBe(
      false,
    );
    expect(filtered.finish()).toEqual([]);

    const included = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates,
      modelFilter: { include: [{ provider: "claude", model: "claude-opus-5-5" }] },
    });
    expect(
      included.add(record({ at: "2026-11-20T00:00:00Z", provider: "codex", model: "gpt-6.2-sol" })),
    ).toBe(false);
    expect(included.add(record({ at: "2026-11-20T00:00:00Z" }))).toBe(true);
    expect(included.finish()[0]).toMatchObject({ model: "claude-opus-5-5", records: 1 });

    const excludedWins = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates,
      modelFilter: {
        include: [{ model: "claude-opus-5-5" }],
        exclude: [{ provider: "claude", model: "claude-opus-5-5" }],
      },
    });
    expect(excludedWins.add(record({ at: "2026-11-20T00:00:00Z" }))).toBe(false);
  });

  it("canonicalizes provider-prefixed and variant slugs while explicit aliases still win", () => {
    const usage = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates,
      modelAliases: new Map([["mistral-vibe/claude-v4", "claude-opus-5-5"]]),
    });
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        provider: "antigravity",
        model: "claude-opus-4-6-thinking",
      }),
    );
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        provider: "omp",
        model: "mistral-vibe/claude-v4",
      }),
    );
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        provider: "omp",
        model: "mistral-vibe/deepseek-v4-1-flash-1017",
      }),
    );
    expect(usage.finish().map((bucket) => bucket.model).sort()).toEqual([
      "claude-opus-4-6",
      "claude-opus-5-5",
      "deepseek-v4.1-flash",
    ]);
  });

  it("keeps the raw slug as the rate fallback when its canonical family name is unlisted", () => {
    const usage = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates: parseRateTable({
        "gemini-3.1-pro-preview": {
          input_cost_per_token: 2e-6,
          output_cost_per_token: 12e-6,
        },
      }),
    });
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        provider: "opencode",
        model: "gemini-3.1-pro-preview",
      }),
    );
    expect(usage.finish()[0]).toMatchObject({
      model: "gemini-3.1-pro",
      costUsd: 2,
      unpricedRecords: 0,
    });
  });

  it("applies a custom price saved under a pre-canonical raw model slug", () => {
    const usage = new UsageAggregator({
      timeZone: "Asia/Shanghai",
      resolution: "day",
      sinceMs: Date.parse("2026-11-19T16:00:00Z"),
      untilMs: Date.parse("2026-11-21T16:00:00Z"),
      rates,
      priceOverrides: createOverrideRateTable({
        "mistral-vibe/zai-glm-5-3": {
          inputCostPerMillionTokens: 3,
          outputCostPerMillionTokens: 0,
        },
      }),
    });
    usage.add(
      record({
        at: "2026-11-20T00:00:00Z",
        provider: "omp",
        model: "mistral-vibe/zai-glm-5-3",
      }),
    );
    expect(usage.finish()[0]).toMatchObject({
      model: "glm-5.3",
      costUsd: 3,
      unpricedRecords: 0,
    });
  });

  it("records fast, ultrafast and Premium cost fields on buckets", () => {
    const usage = aggregator("day");
    usage.add(record({ at: "2026-11-20T00:00:00Z", speed: "fast" }));
    const [bucket] = usage.finish();
    expect(bucket).toMatchObject({ costUsd: 5, fastCostUsd: 5 });
    expect(bucket?.speedPremiumUsd).toBeUndefined();
    expect(bucket?.ultrafastCostUsd).toBeUndefined();
  });
});
