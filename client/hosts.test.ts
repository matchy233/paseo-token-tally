import { describe, expect, it } from "vitest";
import type { ProviderSource, UsageSummary } from "../shared/usage.js";
import { bucket, summary } from "./fixture.js";
import { type HostUsage, mergeHostUsage, orderHosts } from "./hosts.js";

const DAY = "2026-11-26";
const claude = bucket(DAY, "claude", "sonnet", 10, 100);
const codex = bucket(DAY, "codex", "gpt", 20, 200);

function host(serverId: string, usage: UsageSummary, label = serverId): HostUsage {
  return { serverId, label, state: "ok", summary: usage };
}

function source(provider: ProviderSource["provider"], fields: Partial<ProviderSource> = {}) {
  return {
    provider,
    status: "ok",
    sessions: 1,
    scannedFiles: 2,
    message: null,
    ...fields,
  } satisfies ProviderSource;
}

function merge(...hosts: HostUsage[]) {
  return mergeHostUsage(hosts, new Set(hosts.map((entry) => entry.serverId)));
}

describe("orderHosts", () => {
  it("puts the local host first, sorts the others by label, and leaves the input intact", () => {
    const hosts = [
      { serverId: "a", label: "Zephyr", state: "offline" },
      { serverId: "z", label: "Alpha", state: "loading" },
      { serverId: "local", label: "Workstation", state: "ok" },
      { serverId: "b", label: "Beta", state: "failed" },
    ] satisfies HostUsage[];

    expect(orderHosts(hosts, "local").map((entry) => entry.serverId)).toEqual([
      "local",
      "z",
      "b",
      "a",
    ]);
    expect(orderHosts(hosts, "unknown").map((entry) => entry.serverId)).toEqual([
      "z",
      "b",
      "local",
      "a",
    ]);
    expect(hosts.map((entry) => entry.serverId)).toEqual(["a", "z", "local", "b"]);
  });
});

describe("mergeHostUsage", () => {
  it("passes through a single selected summary with its metadata and source messages intact", () => {
    const usage: UsageSummary = {
      ...summary([claude]),
      sources: [source("claude", { storeId: "shared", message: "Some files could not be read" })],
    };

    expect(merge(host("desktop", usage))).toEqual({
      summary: usage,
      counted: ["desktop"],
      skipped: [],
    });
  });

  it("counts a successful scan that found no usage or sources", () => {
    const usage = { ...summary([]), sources: [] };

    expect(merge(host("empty", usage))).toEqual({
      summary: usage,
      counted: ["empty"],
      skipped: [],
    });
  });

  it("ignores unselected and non-ok hosts, including an offline summary, and counts stale ok data", () => {
    const usage = summary([claude]);
    const included = { ...host("cached", usage), stale: true };
    const other = summary([codex]);
    const hosts: HostUsage[] = [
      host("unselected", other),
      { ...host("booting", other), state: "loading" },
      { ...host("offline", other), state: "offline", stale: true },
      { ...host("missing", other), state: "not-installed" },
      { ...host("old", other), state: "incompatible" },
      { ...host("error", other), state: "failed" },
      { serverId: "no-summary", label: "No summary", state: "ok" },
      included,
    ];
    const selected = new Set(["booting", "offline", "missing", "old", "error", "no-summary"]);

    expect(mergeHostUsage(hosts, selected)).toEqual({ summary: null, counted: [], skipped: [] });
    expect(mergeHostUsage(hosts, new Set([...selected, "cached"]))).toEqual({
      summary: usage,
      counted: ["cached"],
      skipped: [],
    });
  });

  it("adds every numeric field only when bucket, provider, and model all match", () => {
    const first = {
      ...claude,
      totals: { ...claude.totals, reasoningTokens: 2 },
      unpricedRecords: 3,
    };
    const peerBucket = bucket(DAY, "claude", "sonnet", 20, 200);
    const second = {
      ...peerBucket,
      totals: { ...peerBucket.totals, reasoningTokens: 7 },
      records: 15,
      unpricedRecords: 4,
    };
    const separate = [
      { ...claude, bucket: "2026-11-27" },
      { ...claude, model: "opus" },
      { ...claude, provider: "codex" as const },
    ];
    const result = merge(
      host("one", summary([first])),
      host("two", summary([second, ...separate])),
    );

    expect(result.counted).toEqual(["one", "two"]);
    expect(result.summary?.buckets).toHaveLength(4);
    expect(result.summary?.buckets).toEqual(
      expect.arrayContaining([
        ...separate,
        {
          bucket: DAY,
          provider: "claude",
          model: "sonnet",
          totals: {
            uncachedInputTokens: 60,
            cachedInputTokens: 180,
            cacheCreationTokens: 30,
            outputTokens: 30,
            reasoningTokens: 9,
          },
          costUsd: 30,
          categoryCostUsd: { input: 3, cacheRead: 12, cacheWrite: 9, output: 6 },
          cacheSavingsUsd: 60,
          records: 25,
          unpricedRecords: 7,
        },
      ]),
    );
    expect(first.costUsd).toBe(10);
    expect(first.totals.reasoningTokens).toBe(2);
    expect(first.categoryCostUsd.input).toBe(1);
  });

  it("adds speed costs and priced cache tokens from a newer host to an older one's bucket", () => {
    const older = bucket(DAY, "claude", "sonnet", 10, 100);
    const newer = {
      ...bucket(DAY, "claude", "sonnet", 20, 200),
      pricedCachedInputTokens: 0,
      fastCostUsd: 8,
      speedPremiumUsd: 4,
      unpricedTokens: 50,
    };

    const [merged] = merge(host("one", summary([older])), host("two", summary([newer])))
      .summary!.buckets;

    expect(merged).toMatchObject({
      costUsd: 30,
      // The older host's savings covered all of its cached tokens.
      pricedCachedInputTokens: older.totals.cachedInputTokens,
      fastCostUsd: 8,
      speedPremiumUsd: 4,
      unpricedTokens: 50,
    });
    expect(merged).not.toHaveProperty("ultrafastCostUsd");
  });

  it("sums sources per provider, keeps the worst status, and labels messages in host order", () => {
    const one = host(
      "one",
      {
        ...summary([]),
        sources: [
          source("claude", {
            status: "failed",
            sessions: 0,
            scannedFiles: 0,
            message: "Access denied",
          }),
          source("codex", { status: "missing", sessions: 0, scannedFiles: 0 }),
          source("pi", { storeId: "pi-store" }),
        ],
      },
      "Desktop",
    );
    const two = host(
      "two",
      {
        ...summary([]),
        sources: [
          source("claude", { sessions: 4, scannedFiles: 7, message: "One unread file" }),
          source("codex", { sessions: 3, scannedFiles: 4 }),
        ],
      },
      "Laptop",
    );
    const result = merge(one, two);

    expect(result.summary?.sources).toHaveLength(3);
    expect(result.summary?.sources).toEqual(
      expect.arrayContaining([
        source("claude", {
          status: "failed",
          sessions: 4,
          scannedFiles: 7,
          message: "Desktop: Access denied\nLaptop: One unread file",
        }),
        source("codex", { status: "missing", sessions: 3, scannedFiles: 4 }),
        source("pi", { storeId: "pi-store" }),
      ]),
    );
    expect(merge(two, one).summary?.sources).toEqual(
      expect.arrayContaining([
        source("claude", {
          status: "failed",
          sessions: 4,
          scannedFiles: 7,
          message: "Laptop: One unread file\nDesktop: Access denied",
        }),
        source("codex", { status: "missing", sessions: 3, scannedFiles: 4 }),
      ]),
    );
  });

  it("uses the worst pricing status and longest scan, even when they come from different hosts", () => {
    const fresh = host("fresh", { ...summary([]), scanDurationMs: 900 });
    const pricing = {
      status: "cached",
      fetchedAt: "2026-11-26T16:00:00Z",
      knownModels: 3,
    } as const;
    const cached = host("cached", { ...summary([]), pricing, scanDurationMs: 200 });
    const unavailable = { status: "unavailable", fetchedAt: null, knownModels: 0 } as const;
    const newer = "2026-11-27T17:00:00.000Z";
    const failedPricing = host("no-prices", {
      ...summary([]),
      pricing: unavailable,
      scanDurationMs: 300,
      readAt: newer,
    });

    expect(merge(fresh, cached).summary).toMatchObject({ pricing, scanDurationMs: 900 });
    expect(merge(fresh, failedPricing, cached).summary).toMatchObject({
      pricing: unavailable,
      scanDurationMs: 900,
      readAt: newer,
    });
    expect(merge(cached, fresh).summary).toMatchObject({ pricing, scanDurationMs: 900 });
    const anotherCache = host("other-cache", {
      ...summary([]),
      pricing: { ...pricing, knownModels: 5 },
    });
    expect(merge(cached, anotherCache).summary?.pricing).toEqual(pricing);
  });

  it("drops only the later provider with the same store ID and supports a manual host selection", () => {
    const local = host(
      "desktop",
      {
        ...summary([claude]),
        sources: [source("claude", { storeId: "shared" })],
      },
      "Windows",
    );
    const peerSummary = {
      ...summary([{ ...claude, costUsd: 99 }, codex]),
      sources: [
        source("claude", { storeId: "shared", sessions: 10, message: "Skipped warning" }),
        source("codex", { storeId: "shared", sessions: 2 }),
      ],
    };
    const peer = host("wsl", peerSummary, "Linux");
    const hosts = orderHosts([peer, local], "desktop");
    const result = merge(...hosts);

    expect(result.counted).toEqual(["desktop", "wsl"]);
    expect(result.skipped).toEqual([
      { serverId: "wsl", provider: "claude", duplicateOf: "desktop" },
    ]);
    expect(result.summary?.buckets).toEqual(expect.arrayContaining([claude, codex]));
    expect(result.summary?.buckets).toHaveLength(2);
    expect(result.summary?.sources).toEqual(
      expect.arrayContaining([
        source("claude", { storeId: "shared" }),
        source("codex", { storeId: "shared", sessions: 2 }),
      ]),
    );
    expect(result.summary?.sources).toHaveLength(2);
    expect(mergeHostUsage(hosts, new Set(["wsl"]))).toEqual({
      summary: peerSummary,
      counted: ["wsl"],
      skipped: [],
    });
  });

  it("reports a fully duplicate host against the original owner without counting it", () => {
    const usage = { ...summary([claude]), sources: [source("claude", { storeId: "same" })] };
    const result = merge(host("first", usage), host("second", usage), host("third", usage));

    expect(result).toEqual({
      summary: usage,
      counted: ["first"],
      skipped: [
        { serverId: "second", provider: "claude", duplicateOf: "first" },
        { serverId: "third", provider: "claude", duplicateOf: "first" },
      ],
    });
  });

  it("counts a host that retains only a source or only a bucket after deduplication", () => {
    const shared = source("claude", { storeId: "same" });
    const desktop = host("desktop", { ...summary([claude]), sources: [shared] });
    const noActivity = host("no-activity", {
      ...summary([claude]),
      sources: [shared, source("pi", { sessions: 0 })],
    });
    const bucketOnly = host("bucket-only", { ...summary([claude, codex]), sources: [shared] });

    expect(merge(desktop, noActivity).counted).toEqual(["desktop", "no-activity"]);
    expect(merge(desktop, bucketOnly).counted).toEqual(["desktop", "bucket-only"]);
  });

  it("counts every legacy source without a store ID and every distinct store", () => {
    const hosts = [
      host("legacy-a", { ...summary([claude]), sources: [source("claude")] }),
      host("current-a", { ...summary([claude]), sources: [source("claude", { storeId: "one" })] }),
      host("legacy-b", { ...summary([claude]), sources: [source("claude")] }),
      host("current-b", { ...summary([claude]), sources: [source("claude", { storeId: "two" })] }),
    ];

    const result = merge(...hosts);

    expect(result.counted).toEqual(["legacy-a", "current-a", "legacy-b", "current-b"]);
    expect(result.skipped).toEqual([]);
    expect(result.summary?.buckets).toHaveLength(1);
    expect(result.summary?.buckets[0]).toMatchObject({ costUsd: 40, records: 40 });
    expect(result.summary?.sources).toEqual([source("claude", { sessions: 4, scannedFiles: 8 })]);
  });
});
