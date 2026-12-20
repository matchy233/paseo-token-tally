import { describe, expect, it } from "vitest";
import { DEFAULT_DAYPARTS } from "./dayparts.js";
import {
  migratePreferences,
  pendingSave,
  readPreferences,
  samePreferences,
  storedPreferences,
} from "./usagePreferences.js";

describe("readPreferences", () => {
  it("parses valid preferences including pageSize 5, bar chartStyle, and custom wrap-around dayparts", () => {
    const parsed = readPreferences({
      metric: "tokens",
      range: "30d",
      pageSize: 5,
      breakdown: "project",
      chartStyle: "bar",
      dayparts: { morning: 5, afternoon: 12, evening: 18, night: 22 },
      filter: {
        providers: ["codex"],
        machines: ["host-a"],
        models: ["gpt-5"],
        projects: ["alpha"],
      },
    });

    expect(parsed).toEqual({
      metric: "tokens",
      range: "30d",
      pageSize: 5,
      breakdown: "project",
      chartStyle: "bar",
      dayparts: { morning: 5, afternoon: 12, evening: 18, night: 22 },
      filter: {
        providers: ["codex"],
        machines: ["host-a"],
        models: ["gpt-5"],
        projects: ["alpha"],
      },
    });
  });

  it("recovers invalid fields individually without discarding valid sibling settings", () => {
    const parsed = readPreferences({
      metric: "bogus",
      range: "7d",
      pageSize: 7,
      breakdown: "time",
      chartStyle: "pie",
      dayparts: { morning: 12, afternoon: 6, evening: 18, night: 0 },
      filter: { providers: ["claude"], machines: "bad", models: ["m1"], projects: [] },
    });

    expect(parsed.metric).toBe("cost");
    expect(parsed.range).toBe("7d");
    expect(parsed.pageSize).toBe(10);
    expect(parsed.breakdown).toBe("time");
    expect(parsed.chartStyle).toBe("line");
    expect(parsed.dayparts).toEqual(DEFAULT_DAYPARTS);
    expect(parsed.filter).toEqual({
      providers: ["claude"],
      machines: [],
      models: ["m1"],
      projects: [],
    });
  });

  it("canonicalizes legacy hidden model slugs from saved preferences", () => {
    const parsed = readPreferences({
      filter: {
        providers: [],
        machines: [],
        models: ["mistral-vibe/zai-glm-5-3", "cursor-grok-4.6-medium"],
        projects: [],
      },
    });
    expect(parsed.filter.models).toEqual(["glm-5.3", "grok-4.6"]);
  });

  it("falls back cleanly when the whole payload is non-object garbage", () => {
    const parsed = readPreferences(null);
    expect(parsed.metric).toBe("cost");
    expect(parsed.pageSize).toBe(10);
    expect(parsed.dayparts).toEqual(DEFAULT_DAYPARTS);
  });
});

describe("migratePreferences", () => {
  it("inverts kept providers from version 1 to hidden providers in version 2", () => {
    const migrated = migratePreferences(
      { metric: "cost", filter: { providers: ["claude", "codex"], models: ["m1"] } },
      1,
    );
    const parsed = readPreferences(migrated);
    expect(parsed.filter.providers).not.toContain("claude");
    expect(parsed.filter.providers).not.toContain("codex");
    expect(parsed.filter.providers).toContain("pi");
    expect(parsed.filter.models).toEqual([]);
  });

  it("keeps empty provider list empty and leaves version 2 untouched", () => {
    const empty = readPreferences(migratePreferences({ filter: { providers: [] } }, 1));
    expect(empty.filter.providers).toEqual([]);

    const v2 = { metric: "tokens", filter: { providers: ["codex"] } };
    expect(migratePreferences(v2, 2)).toBe(v2);
  });
});

describe("storedPreferences, samePreferences, and pendingSave", () => {
  it("computes saves only when local differs from ready stored values or stored is invalid", () => {
    const base = readPreferences({});
    const changed = { ...base, pageSize: 5 as const };

    expect(storedPreferences({ status: "loading" })).toBeNull();
    expect(storedPreferences({ status: "ready", values: { pageSize: 5 }, revision: "r1" })).toEqual(
      changed,
    );
    expect(samePreferences(base, readPreferences({}))).toBe(true);
    expect(samePreferences(base, changed)).toBe(false);

    expect(pendingSave(null, { status: "ready", values: {}, revision: "r1" })).toBeNull();
    expect(pendingSave(base, { status: "loading" })).toBeNull();
    expect(pendingSave(base, { status: "ready", values: {}, revision: "r1" })).toBeNull();
    expect(pendingSave(changed, { status: "ready", values: {}, revision: "r1" })).toEqual({
      values: changed,
      revision: "r1",
    });
    expect(pendingSave(base, { status: "invalid", revision: "r2" })).toEqual({
      values: base,
      revision: "r2",
    });
  });
});
