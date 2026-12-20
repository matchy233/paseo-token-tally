import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import type { AccountResetCredits, ResetCreditProvider } from "../../shared/resetCredits.js";
import { geminiDirFromCommand } from "../antigravityHomes.js";
import { parseAntigravityTokenEmail, parseAntigravityUsageJson } from "./antigravityLimits.js";
import { claudeLogins, claudeUsageReader, type ClaudeDeps } from "./claude.js";
import { readClaudeLimits } from "./claudeLimits.js";
import { codexResetCredits } from "./codex.js";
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
});
