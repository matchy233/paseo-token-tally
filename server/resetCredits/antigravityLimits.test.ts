import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  antigravityUsageEnv,
  createAntigravityLimitsReader,
  parseAntigravityTokenEmail,
  parseAntigravityUsageJson,
} from "./antigravityLimits.js";

const SAMPLE_JSON_USAGE = JSON.stringify({
  status: "success",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly",
              window: "weekly",
              remaining_fraction: 0.459,
              reset_time: "2026-12-26T16:40:10Z",
            },
            {
              id: "gemini-5h",
              name: "5-hour",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-20T09:57:50Z",
            },
          ],
        },
        {
          name: "Claude and GPT Models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "2026-12-26T18:54:51Z",
            },
          ],
        },
      ],
    },
  },
});

const SAMPLE_TSV_USAGE = JSON.stringify({
  status: "success",
  response: [
    "Gemini Models\tWeekly Limit Remaining\t97.2%\t2026-12-26T16:40:10Z",
    "Gemini Models\tFive Hour Limit Remaining\t97.7%\t2026-12-20T09:57:50Z",
    "Claude and GPT Models\tWeekly Limit Remaining\t100.0%\t-",
    "Claude and GPT Models\tFive Hour Limit Remaining\t100.0%\t-",
  ].join("\n"),
});

describe("parseAntigravityTokenEmail", () => {
  it("extracts lowercased email for consumer OAuth tokens only", () => {
    expect(
      parseAntigravityTokenEmail(
        JSON.stringify({ auth_method: "consumer", id_token_email: "User@Example.COM" }),
      ),
    ).toBe("user@example.com");
    expect(
      parseAntigravityTokenEmail(
        JSON.stringify({ auth_method: "api_key", id_token_email: "user@example.com" }),
      ),
    ).toBeNull();
    expect(parseAntigravityTokenEmail("not-json")).toBeNull();
  });
});

describe("parseAntigravityUsageJson", () => {
  it("parses command.data.groups buckets with Paseo window IDs and durations", () => {
    const windows = parseAntigravityUsageJson(SAMPLE_JSON_USAGE);
    expect(windows).toEqual([
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        usedPct: 54.1,
        resetsAt: "2026-12-26T16:40:10.000Z",
        durationSeconds: 7 * 24 * 3600,
      },
      {
        id: "gemini-5h",
        label: "Gemini · 5h",
        usedPct: 100,
        resetsAt: "2026-12-20T09:57:50.000Z",
        durationSeconds: 5 * 3600,
      },
      {
        id: "3p-weekly",
        label: "Claude and GPT · Weekly",
        usedPct: 0,
        resetsAt: "2026-12-26T18:54:51.000Z",
        durationSeconds: 7 * 24 * 3600,
      },
    ]);
  });

  it("falls back to TSV response text when structured groups are absent", () => {
    const windows = parseAntigravityUsageJson(SAMPLE_TSV_USAGE);
    expect(windows.map((w) => ({ id: w.id, usedPct: w.usedPct, resetsAt: w.resetsAt }))).toEqual([
      { id: "gemini-weekly", usedPct: 2.8, resetsAt: "2026-12-26T16:40:10.000Z" },
      { id: "gemini-5h", usedPct: 2.3, resetsAt: "2026-12-20T09:57:50.000Z" },
      { id: "3p-weekly", usedPct: 0, resetsAt: null },
      { id: "3p-5h", usedPct: 0, resetsAt: null },
    ]);
  });
});

describe("antigravityUsageEnv", () => {
  it("forces file token storage and strips conflicting auth env vars", () => {
    const env = antigravityUsageEnv({
      PATH: "/usr/bin",
      GEMINI_API_KEY: "secret",
      AGY_LLM_GATEWAY_URL: "https://gw.example",
    });
    expect(env["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]).toBe("1");
    expect(env["GEMINI_API_KEY"]).toBeUndefined();
    expect(env["AGY_LLM_GATEWAY_URL"]).toBeUndefined();
    expect(env["PATH"]).toBe("/usr/bin");
  });
});

describe("createAntigravityLimitsReader", () => {
  it("skips directories without consumer OAuth tokens or with non-personal settings, caches for 5 minutes, and retains last-good windows on error", async () => {
    let clock = Date.parse("2026-12-20T06:00:00Z");
    const files = new Map<string, string>([
      [
        NodePath.join("/dir-default", "antigravity-cli", "antigravity-oauth-token"),
        JSON.stringify({ auth_method: "consumer", id_token_email: "main@example.com" }),
      ],
      [
        NodePath.join("/dir-extra", "antigravity-cli", "antigravity-oauth-token"),
        JSON.stringify({ auth_method: "consumer", id_token_email: "alt@example.com" }),
      ],
      [
        NodePath.join("/dir-dup", "antigravity-cli", "antigravity-oauth-token"),
        JSON.stringify({ auth_method: "consumer", id_token_email: "main@example.com" }),
      ],
      [
        NodePath.join("/dir-gateway", "antigravity-cli", "settings.json"),
        JSON.stringify({ auth: { type: "api_key" } }),
      ],
      [
        NodePath.join("/dir-gateway", "antigravity-cli", "antigravity-oauth-token"),
        JSON.stringify({ auth_method: "consumer", id_token_email: "gw@example.com" }),
      ],
    ]);

    const runUsage = vi.fn(async (dir: string) => {
      if (dir === "/dir-extra" && clock > Date.parse("2026-12-20T06:05:00Z")) {
        throw new Error("network timeout");
      }
      return SAMPLE_JSON_USAGE;
    });

    const reader = createAntigravityLimitsReader(
      {
        now: () => clock,
        readText: async (p) => files.get(p) ?? null,
        runUsage,
      },
      async () => [
        { geminiDir: "/dir-default", isDefault: true },
        { geminiDir: "/dir-extra", isDefault: false },
        { geminiDir: "/dir-dup", isDefault: false },
        { geminiDir: "/dir-unsigned", isDefault: false },
        { geminiDir: "/dir-gateway", isDefault: false },
      ],
    );

    const first = await reader();
    expect(first.accounts.map((a) => ({ email: a.email, isDefault: a.isDefault, count: a.windows.length }))).toEqual([
      { email: "main@example.com", isDefault: true, count: 3 },
      { email: "alt@example.com", isDefault: false, count: 3 },
    ]);
    // /dir-unsigned and /dir-gateway never invoke agy.
    expect(runUsage).toHaveBeenCalledTimes(3);

    // Within 5 minutes: served from cache.
    clock += 60_000;
    await reader();
    expect(runUsage).toHaveBeenCalledTimes(3);

    // After 5 minutes: /dir-extra fails, retaining previous windows alongside the error.
    clock += 5 * 60_000;
    const second = await reader();
    const extra = second.accounts.find((a) => a.email === "alt@example.com");
    expect(extra?.windows).toHaveLength(3);
    expect(extra?.error).toBe("network timeout");
  });
});
