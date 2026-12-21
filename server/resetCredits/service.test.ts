import { PassThrough, Writable } from "node:stream";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import type { AccountResetCredits, ResetCreditProvider } from "../../shared/resetCredits.js";
import { geminiDirFromCommand } from "../antigravityHomes.js";
import {
  createAntigravityLimitsReader,
  formatAntigravityUsageError,
  parseAntigravityTokenEmail,
  parseAntigravityUsageJson,
} from "./antigravityLimits.js";
import { claudeLogins, claudeUsageReader, type ClaudeDeps } from "./claude.js";
import { readClaudeLimits } from "./claudeLimits.js";
import { codexResetCredits, connectCodexRpc } from "./codex.js";
import { createResetCreditService, type ResetCreditReaders } from "./service.js";

const account = (
  provider: ResetCreditProvider,
  availableCount = 1,
  name: string = provider,
): AccountResetCredits => ({
  provider,
  email: `${name}@example.com`,
  availableCount,
  options: [],
});

function setup(overrides: Partial<ResetCreditReaders> = {}) {
  let clock = 1_000_000;
  const reads: ResetCreditProvider[] = [];
  const uses: string[] = [];
  const readers: ResetCreditReaders = {
    claude: {
      read: async () => {
        reads.push("claude");
        return [account("claude")];
      },
      use: async (email, creditId, requestId) => {
        uses.push(`claude:${email}:${creditId}:${requestId}`);
        return "reset";
      },
    },
    codex: {
      read: async () => {
        reads.push("codex");
        return [];
      },
      use: async (email, creditId, requestId) => {
        uses.push(`codex:${email}:${creditId}:${requestId}`);
        return "noCredit";
      },
    },
    ...overrides,
  };
  const service = createResetCreditService({ readers, now: () => clock, log: () => {} });
  return { service, reads, uses, advance: (ms: number) => (clock += ms) };
}

describe("reset credits & extra login limits", () => {
  it("caches reads for 5 minutes, keeps last good answer on error, and serializes per-provider redemptions", async () => {
    let fail = false;
    const { service, reads, uses, advance } = setup({
      claude: {
        read: async () => {
          reads.push("claude");
          if (fail) throw new Error("429");
          return [account("claude", 2)];
        },
        use: async (email, creditId, requestId) => {
          uses.push(`${email}:${creditId}:${requestId}`);
          return "reset";
        },
      },
    });

    await service.list();
    advance(5 * 60_000 - 1);
    await service.list();
    expect(reads).toEqual(["claude", "codex"]);

    fail = true;
    advance(1);
    expect(await service.list()).toEqual({
      accounts: [account("claude", 2)],
      errors: ["Claude: 429"],
    });

    fail = false;
    expect(
      await service.use({
        provider: "claude",
        email: "claude@example.com",
        creditId: "g1",
        requestId: "r1",
      }),
    ).toEqual({ outcome: "reset" });
    await service.list();
    expect(uses).toEqual(["claude@example.com:g1:r1"]);
    expect(reads.filter((r) => r === "claude")).toHaveLength(3);
  });

  it("prefers fresh .claude.json plan tier over stale .credentials.json when reading Claude limits", async () => {
    const HOME = NodePath.join("/home", "user");
    const WORK = NodePath.join(HOME, ".claude-work");
    const contents: Record<string, string> = {
      [NodePath.join(WORK, ".credentials.json")]: JSON.stringify({
        claudeAiOauth: {
          accessToken: "work-token",
          expiresAt: Date.parse("2026-12-09T00:00:00Z"),
          subscriptionType: "pro",
          rateLimitTier: "default_claude_ai",
        },
      }),
      [NodePath.join(WORK, ".claude.json")]: JSON.stringify({
        oauthAccount: {
          emailAddress: "upgraded@example.com",
          organizationUuid: "org-1",
          organizationType: "claude_max",
          organizationRateLimitTier: "default_claude_max_5x",
        },
      }),
    };
    const deps: ClaudeDeps = {
      platform: "linux",
      now: () => Date.parse("2026-12-08T12:00:00Z"),
      version: async () => "2.1.0",
      readText: async (path) => contents[path] ?? null,
      fetch: async () =>
        Response.json({
          five_hour: { utilization: 12, resets_at: "2026-12-08T17:00:00.000Z" },
          seven_day: { utilization: 40, resets_at: "2026-12-15T00:00:00.000Z" },
        }),
    };
    const usage = claudeUsageReader(deps);
    const [entry] = await readClaudeLimits(claudeLogins(HOME, [WORK]), usage);
    expect(entry).toMatchObject({
      email: "upgraded@example.com",
      planLabel: "Max 5x",
      error: null,
    });
    expect(entry?.windows.map((w) => w.id)).toEqual(["five_hour", "weekly"]);
  });

  it("parses Codex reset credits and Antigravity consumer OAuth, JSON/TSV limits, and --gemini_dir flags", () => {
    const parsedCodex = codexResetCredits(
      {
        availableCount: 2,
        credits: [
          {
            status: "available",
            expiresAt: Math.floor(Date.parse("2026-12-25T00:00:00Z") / 1000),
            title: "Reset",
          },
          {
            status: "available",
            expiresAt: Math.floor(Date.parse("2026-12-18T00:00:00Z") / 1000),
            title: "Soonest",
          },
        ],
      },
      "codex@example.com",
    );
    expect(parsedCodex).toMatchObject({
      provider: "codex",
      email: "codex@example.com",
      availableCount: 2,
      options: [{ expiresAt: "2026-12-18T00:00:00.000Z" }],
    });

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

    const jsonWindows = parseAntigravityUsageJson(
      JSON.stringify({
        status: "success",
        command: {
          data: {
            groups: [
              {
                id: "gemini",
                name: "Gemini",
                buckets: [
                  {
                    id: "gemini-weekly",
                    name: "Weekly",
                    window: "weekly",
                    remaining_fraction: 0.459,
                    reset_time: "2026-12-26T16:40:10Z",
                  },
                ],
              },
            ],
          },
        },
      }),
    );
    expect(jsonWindows).toEqual([
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        usedPct: 54.1,
        resetsAt: "2026-12-26T16:40:10.000Z",
        durationSeconds: 7 * 24 * 3600,
      },
    ]);

    expect(geminiDirFromCommand(["agy", "--gemini_dir=~/agy-a"], "/home/u")).toBe(
      NodePath.join("/home/u", "agy-a"),
    );
    expect(geminiDirFromCommand(["agy", "--gemini-dir", "/b"], "/home/u")).toBe("/b");
  });

  it("probes Antigravity homes sequentially, retries errors after 30s, and keeps last good windows", async () => {
    let clock = 1_000_000;
    const dirs = [NodePath.join("/home", "u", ".gemini"), NodePath.join("/home", "u", "agy-b")];
    const emails: Record<string, string> = {
      [dirs[0]!]: "a@example.com",
      [dirs[1]!]: "b@example.com",
    };
    const okJson = JSON.stringify({
      status: "SUCCESS",
      command: {
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.8,
                  reset_time: "2026-12-26T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });

    let active = 0;
    let peakActive = 0;
    let failSecond = false;
    const calls: string[] = [];
    const reader = createAntigravityLimitsReader(
      {
        now: () => clock,
        readText: async (path) => {
          if (path.endsWith("settings.json")) return null;
          const owner = dirs.find((dir) => path.startsWith(dir));
          return owner
            ? JSON.stringify({ auth_method: "consumer", id_token_email: emails[owner] })
            : null;
        },
        runUsage: async (geminiDir) => {
          calls.push(geminiDir);
          active += 1;
          peakActive = Math.max(peakActive, active);
          await new Promise((resolve) => setTimeout(resolve, 10));
          active -= 1;
          if (geminiDir === dirs[1] && failSecond) {
            throw Object.assign(new Error(`Command failed: agy.exe --gemini_dir=${geminiDir} usage --json`), {
              killed: true,
              signal: "SIGTERM",
              stderr: "",
            });
          }
          return okJson;
        },
      },
      async () => [
        { geminiDir: dirs[0]!, isDefault: true },
        { geminiDir: dirs[1]!, isDefault: false },
      ],
    );

    const initial = await reader();
    expect(peakActive).toBe(1);
    expect(initial.accounts.map((a) => a.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(initial.accounts[1]?.windows[0]?.usedPct).toBe(20);

    // Within 5 minutes, successful reads stay cached.
    clock += 5 * 60_000 - 1;
    await reader();
    expect(calls).toHaveLength(2);

    // After 5 minutes, second home times out -> clean error message while keeping last good windows.
    failSecond = true;
    clock += 1;
    const failed = await reader();
    expect(failed.accounts[1]?.error).toBe("Antigravity usage command timed out after 30s.");
    expect(failed.accounts[1]?.windows[0]?.usedPct).toBe(20);
    expect(calls).toHaveLength(4);

    // Errors back off for 30s, not 5 minutes.
    failSecond = false;
    clock += 29_999;
    await reader();
    expect(calls).toHaveLength(4);

    clock += 1;
    const recovered = await reader();
    expect(calls).toHaveLength(5);
    expect(recovered.accounts[1]?.error).toBeNull();
  });

  it("formats Antigravity CLI errors clearly for timeouts, missing binary, and stderr", () => {
    expect(
      formatAntigravityUsageError(
        Object.assign(new Error("Command failed: agy.exe --gemini_dir=/x usage --json"), {
          killed: true,
          signal: "SIGTERM",
        }),
        30_000,
      ),
    ).toBe("Antigravity usage command timed out after 30s.");
    expect(
      formatAntigravityUsageError(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })),
    ).toBe("Antigravity usage command timed out after 30s.");
    expect(
      formatAntigravityUsageError(Object.assign(new Error("spawn agy.exe ENOENT"), { code: "ENOENT" })),
    ).toBe("Antigravity CLI (agy) was not found in PATH.");
    expect(
      formatAntigravityUsageError(
        Object.assign(new Error("Command failed: agy.exe usage --json"), {
          stderr: "\n  not signed in  \nstack line\n",
        }),
      ),
    ).toBe("not signed in");
    expect(formatAntigravityUsageError(new Error("Command failed: agy.exe usage --json"))).toBe(
      "Antigravity usage command failed.",
    );
    expect(formatAntigravityUsageError(new Error("Antigravity returned no quota windows."))).toBe(
      "Antigravity returned no quota windows.",
    );
    expect(formatAntigravityUsageError("  quota api unavailable  ")).toBe("quota api unavailable");
    expect(formatAntigravityUsageError(null)).toBe("Antigravity usage command failed.");
  });

  it("rejects pending Codex RPC calls and closes cleanly on malformed stdout or stdin errors", async () => {
    // 1. Malformed JSON on stdout rejects the in-flight request instead of throwing uncaught.
    const stdout1 = new PassThrough();
    const stdin1 = new PassThrough();
    let closed1 = 0;
    stdin1.on("data", (chunk) => {
      const line = chunk.toString().trim();
      if (line.includes('"initialize"')) {
        stdout1.write('{"id":1,"result":{}}\n');
      } else if (line.includes('"account/read"')) {
        stdout1.write("not-json\n");
      }
    });
    const rpc1 = await connectCodexRpc({
      stdin: stdin1,
      stdout: stdout1,
      close: async () => {
        closed1 += 1;
      },
    });
    await expect(rpc1.request("account/read", {})).rejects.toThrow("Codex sent malformed JSON");
    expect(closed1).toBe(1);
    await expect(rpc1.request("account/read", {})).rejects.toThrow("Codex sent malformed JSON");

    // 2. Broken stdin stream rejects cleanly and closes the child once.
    const stdout2 = new PassThrough();
    let writeCount = 0;
    let closed2 = 0;
    const stdin2 = new Writable({
      write(_chunk, _enc, cb) {
        writeCount += 1;
        if (writeCount === 1) {
          stdout2.write('{"id":1,"result":{}}\n');
          cb();
          return;
        }
        if (writeCount === 2) {
          cb();
          return;
        }
        cb(new Error("write EOF"));
      },
    });
    const rpc2 = await connectCodexRpc({
      stdin: stdin2,
      stdout: stdout2,
      close: async () => {
        closed2 += 1;
      },
    });
    await expect(rpc2.request("account/read", {})).rejects.toThrow("write EOF");
    expect(closed2).toBe(1);
  });
});
