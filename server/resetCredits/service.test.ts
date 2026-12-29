import { PassThrough, Writable } from "node:stream";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import type { AccountResetCredits, ResetCreditProvider } from "../../shared/resetCredits.js";
import { geminiDirFromCommand } from "../antigravityHomes.js";
import {
  antigravityUsageEnv,
  createAntigravityLimitsReader,
  formatAntigravityUsageError,
  parseAntigravityTokenEmail,
  parseAntigravityUsageJson,
} from "./antigravityLimits.js";
import {
  CLAUDE_LOGIN_CONCURRENCY,
  claudeLogins,
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemClaudeResetCredit,
  type ClaudeDeps,
} from "./claude.js";
import { createClaudeAccounts } from "./claudeAccounts.js";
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

  it("reads only non-default Claude Keychain logins on macOS and falls back to the file when unavailable", async () => {
    const home = "/home/user";
    const logins = [
      ...claudeLogins(home, [NodePath.join(home, ".claude")]),
      { configDir: "/c", accountConfigPath: "/c/.claude.json", shownDir: "/c" },
    ];
    const credentials = (accessToken: string) => JSON.stringify({ claudeAiOauth: { accessToken } });
    const services: string[] = [];
    const tokens: (string | null)[] = [];
    for (const item of [credentials("current"), null, "invalid", '{"mcpOAuth":{}}']) {
      const reader = claudeUsageReader({
        platform: "darwin",
        now: Date.now,
        version: async () => "2.1.0",
        readKeychain: async (service) => {
          services.push(service);
          return item;
        },
        readText: async (path) => path.endsWith(".credentials.json")
          ? credentials("file")
          : JSON.stringify({ oauthAccount: { emailAddress: "work@example.com" } }),
        fetch: async (_, init) => {
          tokens.push(new Headers(init?.headers).get("authorization"));
          return Response.json({});
        },
      });
      await readClaudeLimits(logins, reader);
    }
    expect(services).toEqual(Array(4).fill("Claude Code-credentials-facd442e"));
    expect(tokens).toEqual(["Bearer current", "Bearer file", "Bearer file"]);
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
      readKeychain: async () => null,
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

  it("reports an expired token with its directory and last windows, and sends nothing with it", async () => {
    const HOME = NodePath.resolve("/home/user");
    const DEFAULT = NodePath.join(HOME, ".claude");
    const WORK = NodePath.join(HOME, "work");
    const OUTSIDE = NodePath.resolve("/srv/claude");
    const expiresAt = Date.parse("2026-12-08T12:01:00.000Z");
    let clock = expiresAt - 60_000;
    let requests = 0;
    const emails = new Map([
      [NodePath.join(HOME, ".claude.json"), "main@example.com"],
      [NodePath.join(WORK, ".claude.json"), "work@example.com"],
      [NodePath.join(OUTSIDE, ".claude.json"), "outside@example.com"],
    ]);
    const deps: ClaudeDeps = {
      platform: "win32",
      now: () => clock,
      version: async () => "2.1.0",
      readText: async (path) =>
        path.endsWith(".credentials.json")
          ? JSON.stringify({ claudeAiOauth: { accessToken: "token", expiresAt } })
          : JSON.stringify({
              oauthAccount: { emailAddress: emails.get(path), organizationUuid: "org-1" },
            }),
      readKeychain: async () => null,
      fetch: async () => {
        requests += 1;
        return Response.json({
          seven_day: { utilization: 40, resets_at: "2026-12-15T00:00:00.000Z" },
        });
      },
    };
    const logins = claudeLogins(HOME, [DEFAULT, WORK, OUTSIDE]);
    const usage = claudeUsageReader(deps);
    const before = await readClaudeLimits(logins, usage);
    expect(before.map((entry) => entry.windows.length)).toEqual([1, 1, 1]);

    clock = expiresAt;
    const error = { expiresAt: "2026-12-08T12:01:00.000Z", windows: true };
    expect(await readClaudeLimits(logins, usage)).toEqual([
      { ...before[0], error: { ...error, configDir: null } },
      { ...before[1], error: { ...error, configDir: NodePath.join("~", "work") } },
      { ...before[2], error: { ...error, configDir: OUTSIDE } },
    ]);
    await expect(
      redeemClaudeResetCredit(logins[1]!, deps, { grantId: "g1", requestId: "r1" }),
    ).rejects.toThrow("Sign in to Claude again");
    expect(requests).toBe(3);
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

    clock += 5 * 60_000;
    calls.length = 0;
    expect((await reader(undefined, "b@example.com")).accounts.map((a) => a.email)).toEqual(["b@example.com"]);
    expect(calls).toEqual([dirs[1]]);
    expect((await reader(undefined, null)).accounts.map((a) => a.email)).toEqual(["a@example.com"]);
    expect(calls).toEqual([dirs[1], dirs[0]]);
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

  it("disables auto-updates, forces file token storage, and strips auth env keys for agy usage", () => {
    const env = antigravityUsageEnv({
      PATH: "/usr/bin",
      AGY_CLI_DISABLE_AUTO_UPDATE: "false",
      GEMINI_API_KEY: "secret",
      AGY_LLM_GATEWAY_URL: "https://example.invalid",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.AGY_LLM_GATEWAY_URL).toBeUndefined();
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

  it("deduplicates concurrent cold reset-credit reads, blocks stale post-redemption writes, and retries errors after 30s", async () => {
    let releaseRead!: () => void;
    let balance = 1;
    let readStarts = 0;
    let fail = false;
    const { service, advance } = setup({
      codex: {
        read: async () => {
          readStarts += 1;
          if (fail) throw new Error("network down");
          const current = balance;
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
          return [account("codex", current)];
        },
        use: async () => {
          balance = 0;
          return "reset";
        },
      },
    });

    // 1. Concurrent cold reads share one in-flight provider read.
    const batch = Promise.all([service.list(), service.list(), service.list()]);
    await Promise.resolve();
    expect(readStarts).toBe(1);
    releaseRead();
    const settled = await batch;
    expect(settled[0]?.accounts.find((a) => a.provider === "codex")?.availableCount).toBe(1);

    // 2. Slow read finishing after redemption cannot restore stale balance 1.
    advance(5 * 60_000);
    const slowList = service.list();
    await Promise.resolve();
    expect(readStarts).toBe(2);
    await service.use({
      provider: "codex",
      email: "codex@example.com",
      creditId: null,
      requestId: "req-1",
    });
    releaseRead();
    await slowList;
    const freshList = service.list();
    await Promise.resolve();
    expect(readStarts).toBe(3);
    releaseRead();
    const afterRedeem = await freshList;
    expect(afterRedeem.accounts.find((a) => a.provider === "codex")?.availableCount).toBe(0);

    // 3. Failures back off for 30s (not 5 min) and keep surfacing the error during backoff.
    advance(5 * 60_000);
    fail = true;
    const firstErr = await service.list();
    expect(firstErr.errors).toEqual(["Codex: network down"]);
    expect(readStarts).toBe(4);

    advance(29_999);
    const cachedErr = await service.list();
    expect(cachedErr.errors).toEqual(["Codex: network down"]);
    expect(readStarts).toBe(4);

    advance(1);
    fail = false;
    const recoveredPromise = service.list();
    await Promise.resolve();
    releaseRead();
    const recovered = await recoveredPromise;
    expect(recovered.errors).toEqual([]);
    expect(readStarts).toBe(5);
  });

  it("isolates failing Claude logins, bounds concurrency, and retries transient errors faster than 429s", async () => {
    const HOME = NodePath.join("/home", "user");
    const homes = Array.from({ length: 5 }, (_, i) => NodePath.join(HOME, `.claude-${i}`));
    const files: Record<string, string> = {};
    for (let i = 0; i < homes.length; i += 1) {
      files[NodePath.join(homes[i]!, ".credentials.json")] = JSON.stringify({
        claudeAiOauth: {
          accessToken: `tok-${i}`,
          expiresAt: Date.parse("2026-12-31T00:00:00Z"),
        },
      });
      files[NodePath.join(homes[i]!, ".claude.json")] = JSON.stringify({
        oauthAccount: { emailAddress: `user${i}@example.com` },
      });
    }

    let clock = Date.parse("2026-12-20T00:00:00Z");
    let active = 0;
    let peak = 0;
    let failTok0 = true;
    let failTok1 = true;
    const callsByToken = new Map<string, number>();

    const usage = claudeUsageReader({
      platform: "linux",
      now: () => clock,
      version: async () => "2.1.0",
      readText: async (p) => files[p] ?? null,
      readKeychain: async () => null,
      fetch: async (_url, init) => {
        const auth = String((init?.headers as Record<string, string>)["authorization"] ?? "");
        const token = auth.replace(/^Bearer /, "");
        callsByToken.set(token, (callsByToken.get(token) ?? 0) + 1);
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active -= 1;
        if (token === "tok-0" && failTok0) return new Response("err", { status: 503 });
        if (token === "tok-1" && failTok1) return new Response("limit", { status: 429 });
        return Response.json({
          cedar_ember: {
            eligible: true,
            grants: [{ id: "g1", resets_left: 1 }],
            next_grant_id: "g1",
          },
        });
      },
    });

    const logins = claudeLogins(HOME, homes);
    const first = await readClaudeAccountsWithErrors(logins, usage);
    expect(peak).toBeLessThanOrEqual(CLAUDE_LOGIN_CONCURRENCY);
    expect(first.accounts.map((a) => a.email)).toEqual([
      "user2@example.com",
      "user3@example.com",
      "user4@example.com",
    ]);
    expect(first.errors).toEqual(["Claude usage API returned 503", "Claude usage API returned 429"]);

    // After 30s, the 503 transient failure retries while the 429 still waits until 60s.
    failTok0 = false;
    failTok1 = false;
    clock += 30_000;
    const after30s = await readClaudeAccountsWithErrors(logins, usage);
    expect(after30s.accounts.map((a) => a.email)).toContain("user0@example.com");
    expect(callsByToken.get("tok-0")).toBe(2);
    expect(callsByToken.get("tok-1")).toBe(1);

    clock += 30_000;
    const after60s = await readClaudeAccountsWithErrors(logins, usage);
    expect(after60s.accounts).toHaveLength(5);
    expect(after60s.errors).toEqual([]);
  });

  it("serializes Antigravity probes across overlapping requests with reversed home orders and respects overall deadline", async () => {
    const dirs = ["/homes/ag-1/.gemini", "/homes/ag-2/.gemini"];
    const tokens: Record<string, string> = {
      [NodePath.join(dirs[0]!, "antigravity-cli", "antigravity-oauth-token")]: JSON.stringify({
        auth_method: "consumer",
        id_token_email: "first@example.com",
      }),
      [NodePath.join(dirs[1]!, "antigravity-cli", "antigravity-oauth-token")]: JSON.stringify({
        auth_method: "consumer",
        id_token_email: "second@example.com",
      }),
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
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "five_hour",
                  remaining_fraction: 0.9,
                  reset_time: "2026-12-21T17:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });
    let clock = Date.parse("2026-12-21T12:00:00Z");
    let active = 0;
    let peak = 0;
    let callIdx = 0;
    const reader = createAntigravityLimitsReader(
      {
        now: () => clock,
        readText: async (p) => tokens[p] ?? null,
        overallDeadlineMs: 100,
        runUsage: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 15));
          active -= 1;
          return okJson;
        },
      },
      async () => {
        callIdx += 1;
        return callIdx === 1
          ? [
              { geminiDir: dirs[0]!, isDefault: true },
              { geminiDir: dirs[1]!, isDefault: false },
            ]
          : [
              { geminiDir: dirs[1]!, isDefault: false },
              { geminiDir: dirs[0]!, isDefault: true },
            ];
      },
    );

    const [a, b] = await Promise.all([reader(), reader()]);
    expect(peak).toBe(1);
    expect(a.accounts).toHaveLength(2);
    expect(b.accounts).toHaveLength(2);

    // Overall deadline stops cold probes once elapsed while returning cached accounts.
    clock += 5 * 60_000 + 1;
    let probesAfterDeadline = 0;
    const deadlineReader = createAntigravityLimitsReader(
      {
        now: () => clock,
        readText: async (p) => tokens[p] ?? null,
        overallDeadlineMs: 50,
        runUsage: async () => {
          probesAfterDeadline += 1;
          clock += 60;
          return okJson;
        },
      },
      async () => [
        { geminiDir: dirs[0]!, isDefault: true },
        { geminiDir: dirs[1]!, isDefault: false },
      ],
    );
    const partial = await deadlineReader();
    expect(probesAfterDeadline).toBe(1);
    expect(partial.accounts[0]?.error).toBeNull();
    expect(partial.accounts[1]?.error).toContain("timed out");
  });
});

describe("Claude reset credits are bound to what was listed", () => {
  const HOME = NodePath.resolve("/home/user");
  const DEFAULT = NodePath.join(HOME, ".claude");
  const MANAGED = NodePath.join(HOME, "managed");
  const EMAIL = "me@example.com";
  const accountPath = {
    [DEFAULT]: NodePath.join(HOME, ".claude.json"),
    [MANAGED]: NodePath.join(MANAGED, ".claude.json"),
  };

  function world() {
    const files: Record<string, string> = {};
    /** Grant ids each token may spend; the same id can exist in two organizations. */
    const grants: Record<string, string[]> = {};
    const posts: string[] = [];
    let clock = 0;
    let usageStatus = 200;
    const signIn = (dir: string, organization: string, token: string) => {
      files[NodePath.join(dir, ".credentials.json")] = JSON.stringify({
        claudeAiOauth: { accessToken: token },
      });
      files[accountPath[dir]!] = JSON.stringify({
        oauthAccount: { emailAddress: EMAIL, organizationUuid: organization },
      });
    };
    const accounts = createClaudeAccounts(
      {
        platform: "linux",
        now: () => clock,
        version: async () => "2.1.0",
        readText: async (path) => files[path] ?? null,
        readKeychain: async () => null,
        fetch: async (url, init) => {
          const token = new Headers(init?.headers).get("authorization")!.slice("Bearer ".length);
          if (init?.method === "POST") {
            posts.push(`${url.split("/").at(-2)} ${token}`);
            return Response.json({ result: "reset" });
          }
          if (usageStatus !== 200) return new Response("", { status: usageStatus });
          const ids = grants[token] ?? [];
          return Response.json({
            cedar_ember: {
              eligible: true,
              grants: ids.map((id) => ({ id, resets_left: 1, usable_now: true })),
              next_grant_id: ids[0] ?? null,
            },
          });
        },
      },
      async () => claudeLogins(HOME, [DEFAULT, MANAGED]),
    ).resetCredits;
    const list = async () => {
      const result = await accounts.read();
      if (Array.isArray(result)) throw new Error("expected accounts with errors");
      return result;
    };
    /** The credit id a client's dialog holds after listing. */
    const card = async () => (await list()).accounts[0]!.options[0]!.creditId!;
    const use = (creditId: string) => accounts.use(EMAIL, creditId, "r1");
    const nextRead = (status = 200) => {
      clock += 5 * 60_000;
      usageStatus = status;
    };
    return { files, grants, posts, signIn, list, card, use, nextRead };
  }

  it("spends from the organization that was listed, not the first login with that email", async () => {
    const { grants, posts, signIn, list, card, use } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    signIn(MANAGED, "org-b", "tok-b");
    grants["tok-b"] = ["g1"];

    expect((await list()).accounts).toMatchObject([{ email: EMAIL, availableCount: 1 }]);
    expect(await use(await card())).toBe("reset");
    expect(posts).toEqual(["org-b tok-b"]);
  });

  it("lists nothing to spend when two organizations under one email both have resets", async () => {
    const { grants, posts, signIn, list, use } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    signIn(MANAGED, "org-b", "tok-b");
    grants["tok-a"] = ["g1"];
    grants["tok-b"] = ["g1"];

    expect(await list()).toMatchObject({
      accounts: [],
      notices: [expect.stringContaining("more than one Claude organization")],
    });
    await expect(use("g1")).rejects.toThrow("Nothing was spent");
    expect(posts).toEqual([]);
  });

  it("refuses after the listed login switches, and never serves the other organization's cache", async () => {
    const { grants, posts, signIn, list, card, use } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    grants["tok-a"] = ["g1"];
    await expect(use("g1")).rejects.toThrow("Nothing was spent");
    const before = await card();

    signIn(DEFAULT, "org-c", "tok-c");
    await expect(use(before)).rejects.toThrow("Nothing was spent");
    expect(posts).toEqual([]);

    expect((await list()).accounts).toMatchObject([{ availableCount: 0 }]);
    signIn(DEFAULT, "org-a", "tok-a2");
    grants["tok-a2"] = ["g1"];
    expect(await use(await card())).toBe("reset");
    expect(posts).toEqual(["org-a tok-a2"]);
  });

  it("sends the client no path or file content when a login cannot be read", async () => {
    const { files, grants, signIn, list, card, use } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    grants["tok-a"] = ["g1"];
    const creditId = await card();

    files[NodePath.join(DEFAULT, ".credentials.json")] = '{"accessToken":sk-secret';
    await expect(use(creditId)).rejects.toThrow(/^Claude could not redeem the reset\.$/);
    expect(await list()).toMatchObject({
      accounts: [],
      errors: ["Could not read the resets of a Claude login. See the daemon log."],
    });
  });

  it("never moves another client's open dialog to the organization that signed in later", async () => {
    const { grants, posts, signIn, card, use } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    grants["tok-a"] = ["g1"];
    grants["tok-b"] = ["g1"];
    const dialog = await card();
    expect(dialog).not.toBe("g1");

    signIn(DEFAULT, "org-b", "tok-b");
    const other = await card();
    expect(other).not.toBe(dialog);
    await expect(use(dialog)).rejects.toThrow("Nothing was spent");
    expect(posts).toEqual([]);
    expect(await use(other)).toBe("reset");
    expect(posts).toEqual(["org-b tok-b"]);
  });

  it("withdraws a pending confirmation once two organizations offer the same grant", async () => {
    const { grants, posts, signIn, list, card, use, nextRead } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    signIn(MANAGED, "org-b", "tok-b");
    grants["tok-b"] = ["g1"];
    const before = await card();
    grants["tok-a"] = ["g1"];
    nextRead();
    expect((await list()).accounts).toEqual([]);
    await expect(use(before)).rejects.toThrow("Nothing was spent");
    expect(posts).toEqual([]);
  });

  it("keeps a dialog valid across later reads of the same login, failed ones included", async () => {
    const { grants, posts, signIn, list, card, use, nextRead } = world();
    signIn(DEFAULT, "org-a", "tok-a");
    grants["tok-a"] = ["g1"];
    const dialog = await card();
    nextRead();
    expect(await card()).toBe(dialog);
    nextRead(503);
    expect((await list()).accounts).toEqual([]);

    expect(await use(dialog)).toBe("reset");
    expect(posts).toEqual(["org-a tok-a"]);
  });
});
