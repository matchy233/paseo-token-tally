import { describe, expect, it } from "vitest";
import {
  ALL_PROVIDERS,
  breakdownPeriods,
  costTypeSegments,
  knownProvider,
  rankProviders,
  sortModels,
  speedCostSegments,
  summarizeUsage,
  tokenTypeSegments,
  usageNotices,
} from "./aggregate.js";
import { bucket, summary } from "./fixture.js";

const periods = ["2026-11-24", "2026-11-25", "2026-11-26"];

const data = summary(
  [
    bucket("2026-11-24", "claude", "claude-opus-5-5", 30, 1000),
    bucket("2026-11-26", "claude", "claude-opus-5-5", 50, 3000),
    bucket("2026-11-26", "claude", "claude-fable-5-2", 10, 500),
    bucket("2026-11-25", "codex", "gpt-6.2-sol", 10, 6000),
    bucket("2026-11-26", "antigravity", "gemini-4-neon", 0, 100, { unpricedRecords: 10 }),
  ],
  { claude: 4, codex: 3, antigravity: 1 },
);

describe("summarizeUsage", () => {
  const overview = summarizeUsage(data, periods, ALL_PROVIDERS);

  it("adds every bucket into the totals", () => {
    expect(overview.costUsd).toBe(100);
    expect(overview.totalTokens).toBe(10_600);
    expect(overview.sessions).toBe(8);
    expect(overview.outputTokens).toBe(1060);
    expect(overview.cacheSavingsUsd).toBe(200);
    expect(overview.categoryCost.cacheRead).toBeCloseTo(40);
    expect(overview.unpricedRecords).toBe(10);
  });

  it("splits tokens and cost by type", () => {
    expect({
      uncached: overview.uncachedInputTokens,
      cached: overview.cachedInputTokens,
      cacheWrite: overview.cacheCreationTokens,
      output: overview.outputTokens,
      records: overview.records,
    }).toEqual({ uncached: 2120, cached: 6360, cacheWrite: 1060, output: 1060, records: 50 });
    expect(overview.categoryCost.input).toBeCloseTo(10);
    expect(overview.categoryCost.cacheWrite).toBeCloseTo(30);
    expect(overview.categoryCost.output).toBeCloseTo(20);
  });

  it("leaves out a provider whose buckets are all empty", () => {
    const quiet = summary([...data.buckets, bucket("2026-11-26", "codex", "gpt-idle", 0, 0)]);
    const withoutCodexUsage = summary([bucket("2026-11-26", "codex", "gpt-idle", 0, 0)]);
    expect(summarizeUsage(quiet, periods, ALL_PROVIDERS).providers).toHaveLength(3);
    expect(summarizeUsage(withoutCodexUsage, periods, ALL_PROVIDERS).providers).toEqual([]);
  });

  it("keeps a provider that used tokens at no cost", () => {
    const free = summary([bucket("2026-11-26", "codex", "gpt-free", 0, 10)]);
    expect(
      summarizeUsage(free, periods, ALL_PROVIDERS).providers.map((entry) => entry.provider),
    ).toEqual(["codex"]);
  });

  it("calls a single unpriced record's model unpriced", () => {
    const one = summary([
      bucket("2026-11-26", "codex", "gpt-new", 0, 10, { records: 1, unpricedRecords: 1 }),
    ]);
    expect(summarizeUsage(one, periods, ALL_PROVIDERS).models[0]?.unpriced).toBe(true);
  });

  it("does not call a model without records unpriced", () => {
    const empty = summary([bucket("2026-11-26", "codex", "gpt-none", 1, 10, { records: 0 })]);
    expect(summarizeUsage(empty, periods, ALL_PROVIDERS).models[0]?.unpriced).toBe(false);
  });

  it("totals each provider with its shares", () => {
    const claude = overview.providers.find((entry) => entry.provider === "claude");
    expect(claude).toMatchObject({ costUsd: 90, totalTokens: 4500, sessions: 4, costShare: 0.9 });
    expect(claude?.tokenShare).toBeCloseTo(4500 / 10_600);
    expect(overview.providers.map((entry) => entry.provider)).toEqual([
      "codex",
      "claude",
      "antigravity",
    ]);
  });

  it("merges a model across periods and sorts by cost", () => {
    expect(overview.models.map((model) => [model.model, model.costUsd, model.totalTokens])).toEqual(
      [
        ["claude-opus-5-5", 80, 4000],
        ["gpt-6.2-sol", 10, 6000],
        ["claude-fable-5-2", 10, 500],
        ["gemini-4-neon", 0, 100],
      ],
    );
    expect(overview.models[0]?.costShare).toBeCloseTo(0.8);
  });

  it("marks a model unpriced when none of its records had a price", () => {
    expect(overview.models.find((model) => model.model === "gemini-4-neon")?.unpriced).toBe(true);
    expect(overview.models[0]?.unpriced).toBe(false);
  });

  it("fills every period of the window, including empty ones", () => {
    expect(overview.periods.map((period) => period.period)).toEqual(periods);
    expect(overview.periods[1]).toEqual({
      period: "2026-11-25",
      costUsd: 10,
      totalTokens: 6000,
      byProvider: { codex: { costUsd: 10, totalTokens: 6000 } },
    });
    expect(overview.periods[2]?.byProvider.claude).toEqual({ costUsd: 60, totalTokens: 3500 });
  });

  it("drops hidden providers from everything", () => {
    const onlyCodex = summarizeUsage(data, periods, new Set(["codex"] as const));
    expect(onlyCodex.costUsd).toBe(10);
    expect(onlyCodex.sessions).toBe(3);
    expect(onlyCodex.providers.map((entry) => entry.provider)).toEqual(["codex"]);
    expect(onlyCodex.models).toHaveLength(1);
    expect(onlyCodex.periods[2]?.totalTokens).toBe(0);
  });

  it("leaves shares at zero when nothing was used", () => {
    const empty = summarizeUsage(summary([]), periods, ALL_PROVIDERS);
    expect(empty.providers).toEqual([]);
    expect(empty.periods).toHaveLength(3);
  });
});

describe("rankProviders and sortModels", () => {
  const overview = summarizeUsage(data, periods, ALL_PROVIDERS);

  it("ranks providers by the chosen metric", () => {
    expect(rankProviders(overview.providers, "cost").map((entry) => entry.provider)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(rankProviders(overview.providers, "tokens").map((entry) => entry.provider)).toEqual([
      "codex",
      "claude",
      "antigravity",
    ]);
  });

  it("breaks token ties by cost", () => {
    const tied = summarizeUsage(
      summary([
        bucket("2026-11-26", "codex", "cheap", 1, 100),
        bucket("2026-11-26", "codex", "dear", 5, 100),
      ]),
      periods,
      ALL_PROVIDERS,
    );
    expect(sortModels(tied.models, "tokens").map((model) => model.model)).toEqual([
      "dear",
      "cheap",
    ]);
  });

  it("sorts models by tokens in tokens mode", () => {
    expect(sortModels(overview.models, "tokens").map((model) => model.model)).toEqual([
      "gpt-6.2-sol",
      "claude-opus-5-5",
      "claude-fable-5-2",
      "gemini-4-neon",
    ]);
  });
});

describe("breakdownPeriods", () => {
  it("lists periods with activity, newest first", () => {
    const overview = summarizeUsage(data, [...periods, "2026-11-27"], ALL_PROVIDERS);
    expect(breakdownPeriods(overview.periods).map((period) => period.period)).toEqual([
      "2026-11-26",
      "2026-11-25",
      "2026-11-24",
    ]);
  });

  it("keeps a period with cost but no tokens", () => {
    const overview = summarizeUsage(
      summary([bucket("2026-11-25", "codex", "m", 2, 0)]),
      periods,
      ALL_PROVIDERS,
    );
    expect(breakdownPeriods(overview.periods).map((period) => period.period)).toEqual([
      "2026-11-25",
    ]);
  });
});

describe("knownProvider", () => {
  it("maps Paseo provider IDs onto usage providers", () => {
    expect(knownProvider("claude")).toBe("claude");
    expect(knownProvider("Anthropic-API")).toBe("claude");
    expect(knownProvider("codex")).toBe("codex");
    expect(knownProvider("openai")).toBe("codex");
    expect(knownProvider("antigravity")).toBe("antigravity");
    expect(knownProvider("gemini")).toBe("antigravity");
    expect(knownProvider("cursor")).toBe("cursor");
    expect(knownProvider("opencode-go")).toBe("opencode");
    expect(knownProvider("grok")).toBe("grok");
    expect(knownProvider("muse")).toBe("muse");
    expect(knownProvider("pi")).toBe("pi");
    expect(knownProvider("copilot")).toBeNull();
    expect(knownProvider("openrouter-host")).toBeNull();
  });
});

describe("usageNotices", () => {
  it("reports failed sources of visible providers and missing prices", () => {
    const failing = {
      ...data,
      sources: data.sources.map((source) =>
        source.provider === "codex"
          ? { ...source, status: "failed" as const, message: "Cannot read sessions dir" }
          : source.provider === "antigravity"
            ? { ...source, status: "failed" as const, message: null }
            : source,
      ),
      pricing: { status: "unavailable" as const, fetchedAt: null, knownModels: 0 },
    };
    expect(usageNotices(failing, ALL_PROVIDERS)).toEqual([
      "Codex: Cannot read sessions dir",
      "Antigravity: usage could not be read.",
      "Model prices are unavailable, so costs may read $0.00.",
    ]);
    expect(usageNotices(failing, new Set(["claude"] as const))).toEqual([
      "Model prices are unavailable, so costs may read $0.00.",
    ]);
  });

  it("stays quiet when everything was read", () => {
    expect(usageNotices(data, ALL_PROVIDERS)).toEqual([]);
  });
});

describe("type segments", () => {
  const overview = summarizeUsage(data, periods, ALL_PROVIDERS);

  it("splits cost into input, cache read, cache write and output", () => {
    expect(costTypeSegments(overview).map((segment) => segment.label)).toEqual([
      "Input",
      "Cache read",
      "Cache write",
      "Output",
    ]);
    expect(costTypeSegments(overview)[3]?.value).toBeCloseTo(20);
  });

  it("splits tokens the same way", () => {
    expect(tokenTypeSegments(overview).map((segment) => segment.value)).toEqual([
      overview.uncachedInputTokens,
      overview.cachedInputTokens,
      overview.cacheCreationTokens,
      overview.outputTokens,
    ]);
  });

  it("shows cost the categories do not explain as Other, from half a cent", () => {
    const unsplit = (costUsd: number) =>
      costTypeSegments(
        summarizeUsage(
          summary([
            bucket("2026-11-26", "claude", "claude-opus-5-5", costUsd, 1000, {
              categoryCostUsd: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 },
            }),
          ]),
          periods,
          ALL_PROVIDERS,
        ),
      ).map((segment) => [segment.label, segment.value]);

    expect(unsplit(5)).toContainEqual(["Other", 3]);
    expect(unsplit(2.004).map(([label]) => label)).not.toContain("Other");
    expect(unsplit(1).map(([label]) => label)).not.toContain("Other");
  });

  it("splits output into thinking and other output when the model reported reasoning", () => {
    const reasoning = (reasoningTokens: number) =>
      tokenTypeSegments(
        summarizeUsage(
          summary([
            bucket("2026-11-26", "codex", "gpt-6.2-sol", 1, 1000, {
              totals: {
                uncachedInputTokens: 600,
                cachedInputTokens: 200,
                cacheCreationTokens: 0,
                outputTokens: 200,
                reasoningTokens,
              },
            }),
          ]),
          periods,
          ALL_PROVIDERS,
        ),
      ).map((segment) => [segment.label, segment.value]);

    expect(reasoning(150)).toEqual([
      ["Input", 600],
      ["Cache read", 200],
      ["Cache write", 0],
      ["Thinking", 150],
      ["Other output", 50],
    ]);
    expect(reasoning(500).slice(3)).toEqual([
      ["Thinking", 200],
      ["Other output", 0],
    ]);
    expect(reasoning(0).slice(3)).toEqual([["Output", 200]]);
  });
});

describe("cache savings status", () => {
  const status = (...priced: (number | undefined)[]) =>
    summarizeUsage(
      summary(
        priced.map((pricedCachedInputTokens, index) =>
          bucket("2026-11-26", "claude", `model-${index}`, 1, 1000, {
            ...(pricedCachedInputTokens === undefined ? {} : { pricedCachedInputTokens }),
          }),
        ),
      ),
      periods,
      ALL_PROVIDERS,
    ).cacheSavingsStatus;

  it("is available when every cached token had a cache-read price or a server predates the count", () => {
    expect(status(600, 600)).toBe("available");
    expect(status(undefined, 600)).toBe("available");
  });

  it("is partial when only some cached tokens had a cache-read price", () => {
    expect(status(600, 0)).toBe("partial");
  });

  it("is unavailable when no cached token had a cache-read price", () => {
    expect(status(0, 0)).toBe("unavailable");
  });

  it("is available when nothing was read from cache", () => {
    const overview = summarizeUsage(
      summary([
        bucket("2026-11-26", "claude", "model", 1, 0, { pricedCachedInputTokens: 0 }),
      ]),
      periods,
      ALL_PROVIDERS,
    );
    expect(overview.cacheSavingsStatus).toBe("available");
  });
});

describe("speed cost", () => {
  it("splits cost into standard, fast and ultrafast and sums the premium", () => {
    const overview = summarizeUsage(
      summary([
        bucket("2026-11-26", "claude", "claude-opus-5-5", 10, 1000, {
          fastCostUsd: 4,
          speedPremiumUsd: 2,
        }),
        bucket("2026-11-26", "codex", "gpt-6.2-sol", 5, 1000, {
          ultrafastCostUsd: 3,
          speedPremiumUsd: 1.5,
        }),
        bucket("2026-11-25", "codex", "gpt-6.2-sol", 1, 1000),
      ]),
      periods,
      ALL_PROVIDERS,
    );

    expect(overview.speedCost).toEqual({ standard: 9, fast: 4, ultrafast: 3, premium: 3.5 });
    expect(speedCostSegments(overview.speedCost).map((segment) => segment.label)).toEqual([
      "Standard",
      "Fast",
      "Ultrafast",
    ]);
  });
});
