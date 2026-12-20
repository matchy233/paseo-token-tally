import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { claudeLogins, type ClaudeDeps } from "./claude.js";
import { createClaudeAccounts } from "./claudeAccounts.js";

const MINUTE = 60_000;
const HOME = NodePath.resolve("/home/me");
const DEFAULT = NodePath.join(HOME, ".claude");
const WORK = NodePath.join(HOME, "work");
const RESET = "2026-12-09T00:00:00Z";

function files(
  dir: string,
  token: string,
  email: string,
  oauth: object = {},
  oauthAccount: object = {},
) {
  const account = dir === DEFAULT ? HOME : dir;
  return {
    [NodePath.join(dir, ".credentials.json")]: JSON.stringify({
      claudeAiOauth: { accessToken: token, ...oauth },
    }),
    [NodePath.join(account, ".claude.json")]: JSON.stringify({
      oauthAccount: { emailAddress: email, organizationUuid: "org", ...oauthAccount },
    }),
  };
}

const USAGE = {
  five_hour: { utilization: 12, resets_at: RESET },
  seven_day: { utilization: 40, resets_at: RESET },
  seven_day_opus: { utilization: 5, resets_at: RESET },
  limits: [
    { kind: "session", percent: 12 },
    { kind: "weekly_scoped", percent: null, scope: { model: { display_name: "Opus" } } },
    { kind: "weekly_scoped", percent: 70, scope: { model: { display_name: "Fable" } } },
  ],
  cedar_ember: {
    eligible: true,
    next_grant_id: "grant_a",
    grants: [{ id: "grant_a", resets_left: 1, usable_now: true }],
  },
};

function machine(
  contents: Record<string, string>,
  overrides: Partial<ClaudeDeps> = {},
  dirs: readonly string[] = [DEFAULT, WORK],
) {
  const state = { now: Date.parse("2026-12-08T12:00:00Z"), status: 200, tokens: [] as string[] };
  const deps: ClaudeDeps = {
    platform: "linux",
    now: () => state.now,
    version: async () => "2.1.0",
    readText: async (path) => contents[path] ?? null,
    fetch: async (url, init) => {
      if (url.includes("reset_rate_limits")) return Response.json({ result: "reset" });
      state.tokens.push((init?.headers as Record<string, string>)["authorization"]!);
      return Response.json(USAGE, { status: state.status });
    },
    ...overrides,
  };
  return { state, accounts: createClaudeAccounts(deps, async () => claudeLogins(HOME, dirs)) };
}

const BOTH = {
  ...files(DEFAULT, "main-token", "main@example.com"),
  ...files(WORK, "work-token", "work@example.com", {
    subscriptionType: "max",
    rateLimitTier: "default_claude_max_20x",
  }),
};

const window = (id: string, label: string, usedPct: number, durationSeconds = 604_800) => ({
  id,
  label,
  usedPct,
  resetsAt: RESET,
  durationSeconds,
});

describe("Claude login limits", () => {
  it("gives each account Paseo's window ids and labels, and its plan", async () => {
    const { accounts } = machine(BOTH);
    const [main, work] = (await accounts.limits()).accounts;
    expect(main).toMatchObject({ email: "main@example.com", planLabel: null, error: null });
    expect(work).toEqual({
      email: "work@example.com",
      planLabel: "Max 20x",
      fetchedAt: "2026-12-08T12:00:00.000Z",
      error: null,
      windows: [
        window("five_hour", "Session", 12, 18_000),
        window("weekly", "Weekly", 40),
        window("weekly_model_opus", "Weekly · Opus", 5),
        { ...window("weekly_model_fable", "Weekly · Fable", 70), resetsAt: null },
      ],
    });
  });

  it("prefers fresh oauthAccount organizationType and rateLimitTier from .claude.json over stale .credentials.json", async () => {
    const upgraded = files(
      WORK,
      "work-token",
      "upgraded@example.com",
      { subscriptionType: "pro", rateLimitTier: "default_claude_ai" },
      { organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_5x" },
    );
    const { accounts } = machine(upgraded, {}, [WORK]);
    const [entry] = (await accounts.limits()).accounts;
    expect(entry).toMatchObject({ email: "upgraded@example.com", planLabel: "Max 5x" });
  });

  it("names scoped limits as Paseo does while the API migrates to limits[]", async () => {
    const scoped = (scope: object, percent: number) => ({ kind: "weekly_scoped", percent, scope });
    const { accounts } = machine(BOTH, {
      fetch: async () =>
        Response.json({
          five_hour: null,
          seven_day: { utilization: "40" },
          seven_day_opus: { utilization: 5, resets_at: RESET },
          seven_day_omelette: { utilization: 9 },
          limits: [
            scoped({ model: { id: "claude-opus", display_name: "Opus" } }, 6),
            scoped({ surface: { display_name: "Omelette" } }, 1),
            scoped({ surface: { id: " claude_design " } }, 2),
            scoped({ model: { id: "a", display_name: "Mythos 5" } }, 3),
            scoped({ model: { id: "a", display_name: "Mythos" } }, 4),
            scoped({ model: { id: "b", display_name: "Mythos" } }, 7),
            scoped({ model: null, surface: null }, 8),
          ],
        }),
    });
    const [main] = (await accounts.limits()).accounts;
    expect(main!.windows.map((entry) => [entry.id, entry.label, entry.usedPct])).toEqual([
      ["weekly", "Weekly", 40],
      ["weekly_model_claude-opus", "Weekly · Opus", 6],
      ["weekly_model_omelette", "Weekly · Omelette", 9],
      ["weekly_surface_omelette", "Weekly · Omelette", 1],
      ["weekly_surface_claude_design", "Weekly · claude_design", 2],
      ["weekly_model_a", "Weekly · Mythos", 4],
      ["weekly_model_b", "Weekly · Mythos", 7],
    ]);
    expect(main!.windows[1]!.resetsAt).toBe(RESET);
  });

  it("labels a plan without a multiplier by its type alone", async () => {
    const { accounts } = machine(
      files(WORK, "work-token", "work@example.com", {
        subscriptionType: "pro",
        rateLimitTier: "default_claude_ai",
      }),
    );
    expect((await accounts.limits()).accounts[0]!.planLabel).toBe("Pro");
  });

  it("answers both limits and reset credits from one request per login", async () => {
    const { state, accounts } = machine(BOTH);
    const [limits, credits] = await Promise.all([
      accounts.limits(),
      accounts.resetCredits.read(),
    ]);
    expect(limits.accounts).toHaveLength(2);
    expect(credits).toHaveLength(2);
    state.now += 4 * MINUTE;
    await accounts.limits();
    expect(state.tokens).toEqual(["Bearer main-token", "Bearer work-token"]);
    state.now += 2 * MINUTE;
    await accounts.limits();
    expect(state.tokens).toHaveLength(4);
  });

  it("keeps the last good windows with a notice while Claude rate limits", async () => {
    const { state, accounts } = machine(BOTH);
    const [before] = (await accounts.limits()).accounts;
    state.status = 429;
    state.now += 6 * MINUTE;
    const [after] = (await accounts.limits()).accounts;
    expect(after).toEqual({ ...before, error: "Claude usage API returned 429" });
    state.now += MINUTE;
    await accounts.limits();
    expect(state.tokens).toHaveLength(4);
  });

  it("reports a first read that fails without windows", async () => {
    const { state, accounts } = machine(BOTH);
    state.status = 500;
    expect((await accounts.limits()).accounts[0]).toMatchObject({
      windows: [],
      fetchedAt: null,
      error: "Claude usage API returned 500",
    });
  });

  it("asks again after a reset is redeemed", async () => {
    const { state, accounts } = machine(BOTH);
    await accounts.limits();
    await accounts.resetCredits.use("work@example.com", "grant_a", "request-1");
    await accounts.limits();
    expect(state.tokens).toHaveLength(4);
  });

  it("shows an expired login with the windows it had, without asking Claude", async () => {
    const expiresAt = Date.parse("2026-12-08T12:01:00Z");
    const { state, accounts } = machine(
      files(WORK, "work-token", "work@example.com", { expiresAt }),
    );
    const [before] = (await accounts.limits()).accounts;
    state.now = expiresAt;
    expect((await accounts.limits()).accounts).toEqual([
      { ...before, error: "Login expired. Run claude to refresh it." },
    ]);
    expect(state.tokens).toHaveLength(1);
  });

  it("does not hand one account's windows to another signed in to the same home", async () => {
    const contents = { ...files(WORK, "work-token", "work@example.com") };
    const { state, accounts } = machine(contents);
    await accounts.limits();
    Object.assign(contents, files(WORK, "next-token", "next@example.com"));
    state.status = 429;
    expect((await accounts.limits()).accounts).toEqual([
      expect.objectContaining({ email: "next@example.com", windows: [] }),
    ]);
  });

  it("lists an account once, from the home with the newest answer", async () => {
    const { accounts } = machine({
      ...files(DEFAULT, "old-token", "same@example.com", { expiresAt: 1 }),
      ...files(WORK, "work-token", "Same@example.com"),
    });
    expect((await accounts.limits()).accounts).toEqual([
      expect.objectContaining({ email: "Same@example.com", error: null }),
    ]);
  });

  it("keeps the first home's answer when two homes answered at the same moment", async () => {
    const { accounts } = machine({
      ...files(DEFAULT, "main-token", "same@example.com", { subscriptionType: "pro" }),
      ...files(WORK, "work-token", "same@example.com", { subscriptionType: "max" }),
    });
    expect((await accounts.limits()).accounts.map((entry) => entry.planLabel)).toEqual(["Pro"]);
  });

  it("reads a managed macOS home but not the keychain's default one", async () => {
    const { state, accounts } = machine(BOTH, { platform: "darwin" });
    expect((await accounts.limits()).accounts.map((entry) => entry.email)).toEqual([
      "work@example.com",
    ]);
    expect(state.tokens).toEqual(["Bearer work-token"]);
  });

  it("skips homes it cannot name an account for, and an unreadable one", async () => {
    const broken = NodePath.join(HOME, "broken");
    const anonymous = NodePath.join(HOME, "anonymous");
    const { accounts } = machine(
      {
        ...files(WORK, "work-token", "work@example.com"),
        [NodePath.join(broken, ".credentials.json")]: "{",
        [NodePath.join(anonymous, ".credentials.json")]: '{"claudeAiOauth":{"accessToken":"t"}}',
      },
      {},
      [broken, anonymous, WORK],
    );
    expect((await accounts.limits()).accounts.map((entry) => entry.email)).toEqual([
      "work@example.com",
    ]);
  });
});
