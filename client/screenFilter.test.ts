import { describe, expect, it } from "vitest";
import { bucket } from "./fixture.js";
import { filterBuckets, filterOptions, NO_FILTER } from "./screenFilter.js";

describe("model filter canonical names", () => {
  const raw = [
    { ...bucket("2026-11-26", "omp", "mistral-vibe/zai-glm-5-3", 1, 10), serverId: "host-a" },
    { ...bucket("2026-11-26", "omp", "mistral-studio/zai-glm-5-3", 1, 10), serverId: "host-a" },
    { ...bucket("2026-11-26", "opencode", "deepseek-v4.1-flash", 1, 10), serverId: "host-a" },
  ];

  it("lists one option per canonical model and filters buckets by it", () => {
    expect(
      filterOptions({ buckets: raw, projects: {} }, "models", NO_FILTER).map((option) => option.value),
    ).toEqual(["deepseek-v4.1-flash", "glm-5.3"]);
    expect(
      filterBuckets(raw, { ...NO_FILTER, models: ["glm-5.3"] }).map((entry) => entry.model),
    ).toEqual(["deepseek-v4.1-flash"]);
  });
});
