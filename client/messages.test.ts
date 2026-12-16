import { describe, expect, it } from "vitest";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import zhCN from "./locales/zh-CN.json";
import { messages } from "./messages.js";
import { english } from "./translations.js";

function flatten(resource: Record<string, unknown>, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(resource)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") result[path] = value;
    else Object.assign(result, flatten(value as Record<string, unknown>, path));
  }
  return result;
}

const pluralBase = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, "");
const placeholders = (value: string) =>
  [...value.matchAll(/{{-?\s*([^},\s]+)(?:[^}]*)}}/g)].map((match) => match[1]).sort().join(",");

describe("translations", () => {
  it("keeps the Chinese resource on the English keys, with the same placeholders", () => {
    const en = flatten(messages.resources.en);
    const zh = flatten(zhCN);
    for (const [key, value] of Object.entries(zh)) {
      const source = en[key] ?? en[`${pluralBase(key)}_other`];
      expect(source, key).toBeDefined();
      expect(placeholders(value), key).toBe(placeholders(source ?? ""));
    }
  });

  it("translates every Chinese key of the English resource", () => {
    const zh = new Set(Object.keys(flatten(zhCN)).map(pluralBase));
    const missing = Object.keys(flatten(messages.resources.en))
      .filter((key) => !key.endsWith("_one"))
      .filter((key) => !zh.has(pluralBase(key)));
    expect(missing).toEqual([]);
  });

  it("reads a count as singular or plural outside React", () => {
    expect(english("format.tokenCount", { value: "1", count: 1 })).toBe("1 token");
    expect(english("format.tokenCount", { value: "2", count: 2 })).toBe("2 tokens");
    expect(english("limits.segmentCredits", { count: 2 })).toBe("2 reset credits banked");
    expect(english("limits.segmentCredits", { count: 1 })).toBe("1 reset credit banked");
    expect(english("dialog.unpricedTokens", { tokens: "2 tokens", count: 2 })).toBe(
      "2 tokens have no known price",
    );
  });

  it("keeps a label resolvable by the host before any surface renders", () => {
    expect(messages.message("app.title")).toBeDefined();
  });

  it("resolves the Chinese resource through the app's runtime, plurals and all", () => {
    const runtime = new PluginTranslationRuntime({
      getLocale: () => "zh-CN",
      subscribe: () => () => {},
    });
    expect(
      runtime.t(messages, "common.showing", { start: "1", end: "5", total: "12" }),
    ).toBe("显示第 1–5 行，共 12 行");
    expect(runtime.t(messages, "format.tokenCount", { value: "2", count: 2 })).toBe(
      "2 个 token",
    );
    expect(runtime.t(messages, "common.cost")).toBe("成本");
    runtime.dispose();
  });
});
