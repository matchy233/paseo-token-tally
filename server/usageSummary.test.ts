import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { pluginDataDir } from "./usageSummary.js";

describe("pluginDataDir", () => {
  it("lives under PASEO_HOME, else ~/.paseo", () => {
    expect(pluginDataDir({ PASEO_HOME: "/p" }, "/h")).toBe(
      NodePath.join("/p", "plugin-data", "cost-usage"),
    );
    expect(pluginDataDir({}, "/h")).toBe(
      NodePath.join("/h", ".paseo", "plugin-data", "cost-usage"),
    );
    expect(pluginDataDir({ PASEO_HOME: " " }, "/h")).toBe(
      NodePath.join("/h", ".paseo", "plugin-data", "cost-usage"),
    );
  });
});
