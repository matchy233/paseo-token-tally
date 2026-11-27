import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lookupRate } from "./pricing.js";
import { createRatesLoader, type FetchJson } from "./rates.js";

let dir: string;
beforeEach(async () => {
  dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-rates-"));
});
afterEach(async () => {
  await NodeFS.rm(dir, { recursive: true, force: true });
});

const document = {
  "claude-opus-5-5": { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 },
};
const online: FetchJson = async () => document;
const offline: FetchJson = async () => {
  throw new Error("offline");
};

describe("createRatesLoader", () => {
  it("fetches the table, saves it and reports it fresh", async () => {
    const cachePath = NodePath.join(dir, "nested", "rates.json");
    const loader = createRatesLoader({ cachePath, fetchJson: online, now: () => 1_000 });
    await loader.ensure();

    expect(lookupRate(loader.table(), "claude-opus-5-5")?.inputCostPerToken).toBe(5e-6);
    expect(loader.info()).toEqual({
      status: "fresh",
      fetchedAt: new Date(1_000).toISOString(),
      knownModels: 1,
    });
    expect(JSON.parse(await NodeFS.readFile(cachePath, "utf8"))).toEqual({
      fetchedAtMs: 1_000,
      document,
    });
  });

  it("falls back to the saved table when offline", async () => {
    const cachePath = NodePath.join(dir, "rates.json");
    await NodeFS.writeFile(cachePath, JSON.stringify({ fetchedAtMs: 5, document }));
    const loader = createRatesLoader({ cachePath, fetchJson: offline, now: () => 1e12 });
    await loader.ensure();

    expect(loader.info()).toEqual({
      status: "cached",
      fetchedAt: new Date(5).toISOString(),
      knownModels: 1,
    });
  });

  it("uses a saved table younger than a day without fetching", async () => {
    const cachePath = NodePath.join(dir, "rates.json");
    await NodeFS.writeFile(cachePath, JSON.stringify({ fetchedAtMs: 0, document }));
    let fetched = 0;
    const loader = createRatesLoader({
      cachePath,
      fetchJson: async () => {
        fetched += 1;
        return document;
      },
      now: () => 60 * 60 * 1000,
    });
    await loader.ensure();
    expect(fetched).toBe(0);
    expect(loader.info().status).toBe("cached");
  });

  it("is unavailable with neither network nor a saved table", async () => {
    const loader = createRatesLoader({
      cachePath: NodePath.join(dir, "rates.json"),
      fetchJson: offline,
      now: () => 0,
    });
    await loader.ensure();
    expect(loader.info()).toEqual({ status: "unavailable", fetchedAt: null, knownModels: 0 });
  });

  it("refetches early once for a model the table does not list", async () => {
    const cachePath = NodePath.join(dir, "rates.json");
    let clock = 0;
    let fetched = 0;
    const loader = createRatesLoader({
      cachePath,
      fetchJson: async () => {
        fetched += 1;
        return fetched === 1
          ? document
          : {
              ...document,
              "gpt-6.2-sol": { input_cost_per_token: 1e-6, output_cost_per_token: 8e-6 },
            };
      },
      now: () => clock,
    });
    await loader.ensure();
    clock = 2 * 60 * 1000;
    await loader.refreshForUnlistedModels(new Set(["gpt-6.2-sol", "claude-opus-5-5", "opus"]));
    await loader.refreshForUnlistedModels(new Set(["gpt-6.2-sol"]));

    expect(fetched).toBe(2);
    expect(lookupRate(loader.table(), "gpt-6.2-sol")).not.toBeNull();
  });

  it("refetches a saved table exactly a day old", async () => {
    const cachePath = NodePath.join(dir, "rates.json");
    await NodeFS.writeFile(cachePath, JSON.stringify({ fetchedAtMs: 0, document }));
    let fetched = 0;
    const loader = createRatesLoader({
      cachePath,
      fetchJson: async () => {
        fetched += 1;
        return document;
      },
      now: () => 24 * 60 * 60 * 1000,
    });
    await loader.ensure();
    expect(fetched).toBe(1);
    expect(loader.info().status).toBe("fresh");
  });

  it("waits a minute after a failed fetch, then tries again", async () => {
    let clock = 0;
    let online = false;
    let attempts = 0;
    const loader = createRatesLoader({
      cachePath: NodePath.join(dir, "rates.json"),
      fetchJson: async () => {
        attempts += 1;
        if (!online) throw new Error("offline");
        return document;
      },
      now: () => clock,
    });
    await loader.ensure();
    expect(attempts).toBe(2);
    clock = 59_999;
    await loader.ensure();
    expect(attempts).toBe(2);
    online = true;
    clock = 60_000;
    await loader.ensure();
    expect(loader.info().status).toBe("fresh");
  });

  it("asks again about an unlisted model when the early refetch failed", async () => {
    let clock = 0;
    let fetches = 0;
    const loader = createRatesLoader({
      cachePath: NodePath.join(dir, "rates.json"),
      fetchJson: async () => {
        fetches += 1;
        if (fetches === 2 || fetches === 3) throw new Error("offline");
        return document;
      },
      now: () => clock,
    });
    await loader.ensure();
    clock = 2 * 60 * 1000;
    await loader.refreshForUnlistedModels(new Set(["gpt-9"]));
    const afterFailure = fetches;
    clock = 4 * 60 * 1000;
    await loader.refreshForUnlistedModels(new Set(["gpt-9"]));
    expect(fetches).toBeGreaterThan(afterFailure);
    clock = 4 * 60 * 1000 + 1;
    const settled = fetches;
    await loader.refreshForUnlistedModels(new Set(["gpt-9"]));
    expect(fetches).toBe(settled);
  });
});
