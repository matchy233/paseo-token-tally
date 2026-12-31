import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  CLAUDE_LOGIN_CONCURRENCY,
  claudeLogins,
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemClaudeResetCredit,
} from "./claude.js";
import { claudeComputer, DEFAULT, HOME, resets, WORK } from "./claude.fixtures.js";
import { readClaudeLimits } from "./claudeLimits.js";

it("takes a login on macOS from its keychain item or else its file, but no default one", async () => {
  const services: string[] = [];
  const tokens: string[][] = [];
  const item = '{"claudeAiOauth":{"accessToken":"item"}}';
  for (const stored of [item, null, "invalid", '{"mcpOAuth":{}}']) {
    const { deps, signIn, asked } = claudeComputer("darwin");
    signIn(DEFAULT, "default");
    signIn("/c", "file");
    const readKeychain = async (service: string) => {
      services.push(service);
      return stored;
    };
    const usage = claudeUsageReader({ ...deps, readKeychain });
    await readClaudeLimits(claudeLogins(HOME, [DEFAULT, "/c"]), usage);
    tokens.push(asked);
  }
  expect(services).toEqual(Array(4).fill("Claude Code-credentials-facd442e"));
  expect(tokens).toEqual([["item"], ["file"], ["file"], []]);
});

it("names the plan of the account file, as the credentials keep an old one", async () => {
  const { answers, deps, signIn } = claudeComputer();
  signIn(WORK, "t", {
    credentials: { subscriptionType: "pro", rateLimitTier: "default_claude_ai" },
    account: {
      organizationType: "claude_max",
      organizationRateLimitTier: "default_claude_max_5x",
    },
  });
  answers["t"] = {
    five_hour: { utilization: 12, resets_at: "2026-12-08T17:00:00.000Z" },
    seven_day: { utilization: 40, resets_at: "2026-12-15T00:00:00.000Z" },
  };
  const logins = claudeLogins(HOME, [WORK]);
  expect(await readClaudeLimits(logins, claudeUsageReader(deps))).toMatchObject([
    {
      email: "me@example.com",
      planLabel: "Max 5x",
      error: null,
      windows: [{ id: "five_hour" }, { id: "weekly" }],
    },
  ]);
});

it("names the folder of an expired login, keeps its limits and sends nothing for it", async () => {
  const { answers, asked, clock, deps, redeemed, signIn } = claudeComputer("win32");
  const expiresAt = Date.parse("2026-12-08T12:01:00.000Z");
  const outside = resolve("/srv/claude");
  const folders = [DEFAULT, WORK, outside];
  for (const [index, folder] of folders.entries()) {
    const email = `user${index}@example.com`;
    signIn(folder, email, { email, organization: "org-1", credentials: { expiresAt } });
    answers[email] = {
      seven_day: { utilization: 40, resets_at: "2026-12-15T00:00:00.000Z" },
    };
  }
  const logins = claudeLogins(HOME, folders);
  const usage = claudeUsageReader(deps);
  clock.now = expiresAt - 60_000;
  const before = await readClaudeLimits(logins, usage);
  expect(before.map(({ windows }) => windows.length)).toEqual([1, 1, 1]);

  clock.now = expiresAt;
  const shown = [null, join("~", "work"), outside];
  expect(await readClaudeLimits(logins, usage)).toEqual(
    before.map((entry, index) => ({
      ...entry,
      error: { expiresAt: "2026-12-08T12:01:00.000Z", windows: true, configDir: shown[index] },
    })),
  );
  await expect(
    redeemClaudeResetCredit(logins[1]!, deps, { grantId: "g1", requestId: "r1" }),
  ).rejects.toThrow("Sign in to Claude again");
  expect([asked.length, redeemed.length]).toEqual([3, 0]);
});

it("asks for a few logins at once, and later again after a rate limit than an error", async () => {
  const { answers, asked, clock, deps, signIn } = claudeComputer();
  const folders = [0, 1, 2, 3, 4].map((index) => join(HOME, `.claude-${index}`));
  for (const [index, folder] of folders.entries()) {
    signIn(folder, `${index}`, { email: `user${index}@example.com` });
  }
  let active = 0;
  let peak = 0;
  const usage = claudeUsageReader({
    ...deps,
    async fetch(url, init) {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((settle) => setTimeout(settle, 5));
      active -= 1;
      return deps.fetch(url, init);
    },
  });
  const read = async () => {
    const found = await readClaudeAccountsWithErrors(claudeLogins(HOME, folders), usage);
    return [found.accounts.map(({ email }) => email?.[4]).join(""), found.errors];
  };
  Object.assign(answers, { 0: 503, 1: 429 });
  const [failed, limited] = [503, 429].map((status) => `Claude usage API returned ${status}`);
  expect(await read()).toEqual(["234", [failed, limited]]);
  expect(peak).toBe(CLAUDE_LOGIN_CONCURRENCY);

  Object.assign(answers, { 0: resets("g1"), 1: resets("g1") });
  clock.now += 30_000;
  expect(await read()).toEqual(["0234", [limited]]);
  clock.now += 30_000;
  expect(await read()).toEqual(["01234", []]);
  expect(asked.toSorted().join("")).toBe("0011234");
});
