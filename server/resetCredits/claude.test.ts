import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import {
  claudeLogin,
  claudeResetCredits,
  readClaudeResetCredits,
  redeemClaudeResetCredit,
  type ClaudeDeps,
} from "./claude.js";

const NOW = Date.parse("2026-09-22T12:00:00.000Z");
const grant = (overrides: Record<string, unknown>) => ({
  id: "grant_a",
  resets_left: 1,
  usable_now: true,
  ...overrides,
});

describe("claudeResetCredits", () => {
  it("counts live grants and offers the next usable one", () => {
    expect(
      claudeResetCredits(
        {
          eligible: true,
          next_grant_id: "grant_a",
          grants: [
            grant({ resets_left: 2, ends_at: "2026-10-01T00:00:00Z" }),
            grant({ id: "paused", paused: true }),
            grant({ id: "expired", ends_at: "2026-09-01T00:00:00Z" }),
            grant({ id: "garbled", ends_at: "not a date" }),
            grant({ id: "date_only", ends_at: "2026-10-01" }),
            grant({ id: "impossible", ends_at: "2027-02-30T00:00:00Z" }),
            grant({ id: "day_31", ends_at: "2026-11-31T00:00:00Z" }),
            grant({ id: "empty", ends_at: "" }),
            grant({ id: "Not Valid" }),
            grant({ id: "grant_b", resets_left: 3, usable_now: false }),
          ],
        },
        NOW,
      ),
    ).toEqual({
      availableCount: 2,
      options: [
        {
          creditId: "grant_a",
          label: "Full reset",
          description: "Refills your 5-hour and weekly limits.",
          availableCount: 2,
          expiresAt: "2026-10-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("offers each kind of reset by its own grant", () => {
    const credits = claudeResetCredits(
      {
        eligible: true,
        next_grant_id: "weekly_a",
        grants: [
          grant({ id: "weekly_a", clears: ["seven_day"], ends_at: "2026-12-10T22:00:00Z" }),
          grant({ id: "fable_a", clears: ["seven_day_overage_included"], gives_back_weekly: true }),
          grant({ id: "fable_b", gives_back_weekly: true, type: "weekly" }),
          grant({ id: "session_a", type: "session" }),
          grant({ id: "session_b", clears: ["five_hour"] }),
          grant({ id: "spent", clears: ["seven_day"], resets_left: 0 }),
        ],
      },
      NOW,
    );
    expect(
      credits?.options.map(({ creditId, label, availableCount }) => [
        creditId,
        label,
        availableCount,
      ]),
    ).toEqual([
      ["session_a", "5-hour reset", 2],
      ["weekly_a", "Weekly reset", 1],
      ["fable_a", "Fable reset", 2],
    ]);
    expect(credits?.availableCount).toBe(5);
    expect(credits?.options[1]?.expiresAt).toBe("2026-12-10T22:00:00.000Z");
    expect(credits?.options[0]).not.toHaveProperty("expiresAt");
  });

  it("keeps a grant that ends on a month's last day and drops one ending now", () => {
    const credits = claudeResetCredits(
      {
        eligible: true,
        next_grant_id: "grant_a",
        grants: [
          grant({ ends_at: "2026-10-31T00:00:00Z" }),
          grant({ id: "ends_now", type: "session", ends_at: new Date(NOW).toISOString() }),
        ],
      },
      NOW,
    );
    expect(credits).toMatchObject({ availableCount: 1, options: [{ creditId: "grant_a" }] });
  });

  it("offers no kind whose grants are all spent", () => {
    const credits = claudeResetCredits(
      {
        eligible: true,
        next_grant_id: "grant_a",
        grants: [grant({}), grant({ id: "spent", type: "session", resets_left: 0 })],
      },
      NOW,
    );
    expect(credits?.options.map((option) => option.label)).toEqual(["Full reset"]);
  });

  it("offers nothing to redeem without a usable next grant or an eligible account", () => {
    expect(
      claudeResetCredits(
        { eligible: true, next_grant_id: "grant_a", grants: [grant({ usable_now: false })] },
        NOW,
      ),
    ).toEqual({ availableCount: 0, options: [] });
    expect(claudeResetCredits({ eligible: true, grants: [grant({})] }, NOW)).toEqual({
      availableCount: 0,
      options: [],
    });
    expect(claudeResetCredits({ eligible: false, grants: [grant({})] }, NOW)).toBeUndefined();
    expect(claudeResetCredits(undefined, NOW)).toBeUndefined();
    expect(
      claudeResetCredits(
        { eligible: true, next_grant_id: "grant_a", grants: ["junk", grant({})] },
        NOW,
      ),
    ).toEqual(expect.objectContaining({ availableCount: 1 }));
  });
});

const LOGIN = { configDir: "/c", accountConfigPath: "/c/.claude.json" };
const CREDENTIALS = NodePath.join("/c", ".credentials.json");
const FILES: Record<string, string> = {
  [CREDENTIALS]: '{"claudeAiOauth":{"accessToken":"oauth-token","expiresAt":9999999999999}}',
  "/c/.claude.json":
    '{"oauthAccount":{"organizationUuid":"org-1","emailAddress":"me@example.com"}}',
};

function deps(
  respond: (url: string, init: RequestInit) => Response,
  files = FILES,
): ClaudeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    platform: "linux",
    now: () => NOW,
    version: async () => "2.1.0",
    readText: async (path) => files[path] ?? null,
    fetch: async (url, init) => {
      calls.push(String(url));
      return respond(String(url), init ?? {});
    },
  };
}

describe("readClaudeResetCredits", () => {
  it("reads the grants with the CLI's request and names the account", async () => {
    const seen: RequestInit[] = [];
    const credits = await readClaudeResetCredits(
      LOGIN,
      deps((_url, init) => {
        seen.push(init);
        return Response.json({
          cedar_ember: { eligible: true, next_grant_id: "grant_a", grants: [grant({})] },
        });
      }),
    );
    expect(credits).toMatchObject({
      provider: "claude",
      email: "me@example.com",
      availableCount: 1,
    });
    expect(seen[0]?.headers).toEqual({
      authorization: "Bearer oauth-token",
      "anthropic-beta": "oauth-2025-04-20",
      "user-agent": "claude-cli/2.1.0 (external, cli)",
    });
  });

  it("asks for the reset grants and skips spend", async () => {
    const d = deps(() => Response.json({ cedar_ember: { eligible: true, grants: [] } }));
    await readClaudeResetCredits(LOGIN, d);
    expect(d.calls).toEqual([
      "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1",
    ]);
  });

  it("reads nothing from keychain logins, missing or expired logins, or failed requests", async () => {
    const ok = () => Response.json({ cedar_ember: { eligible: true, grants: [] } });
    const keychain = { ...deps(ok), platform: "darwin" as const };
    const missing = deps(ok, {});
    const expired = deps(ok, {
      ...FILES,
      [CREDENTIALS]: `{"claudeAiOauth":{"accessToken":"t","expiresAt":${NOW}}}`,
    });
    expect(await readClaudeResetCredits(LOGIN, keychain)).toBeUndefined();
    expect(await readClaudeResetCredits(LOGIN, missing)).toBeUndefined();
    expect(await readClaudeResetCredits(LOGIN, expired)).toBeUndefined();
    expect([keychain.calls, missing.calls, expired.calls]).toEqual([[], [], []]);
    await expect(
      readClaudeResetCredits(
        LOGIN,
        deps(() => Response.json({}, { status: 429 })),
      ),
    ).rejects.toThrow("Claude usage API returned 429");
  });
});

describe("redeemClaudeResetCredit", () => {
  const ids = { grantId: "grant_a", requestId: "r-1" };

  it("claims the grant for the organization", async () => {
    let body: unknown;
    let method: string | undefined;
    const d = deps((_url, init) => {
      method = init.method;
      body = JSON.parse(String(init.body));
      return Response.json({ result: "reset" });
    });
    expect(await redeemClaudeResetCredit(LOGIN, d, ids)).toBe("reset");
    expect(method).toBe("POST");
    expect(d.calls).toEqual([
      "https://api.anthropic.com/api/organizations/org-1/reset_rate_limits",
    ]);
    expect(body).toEqual({ program: "cedar_ember", grant_id: "grant_a", request_id: "r-1" });
  });

  it("maps every claim result", async () => {
    const claim = (result: string) =>
      redeemClaudeResetCredit(
        LOGIN,
        deps(() => Response.json({ result })),
        ids,
      );
    expect(await claim("not_limited")).toBe("nothingToReset");
    expect(await claim("already_used")).toBe("alreadyRedeemed");
    expect(await claim("ineligible")).toBe("noCredit");
    await expect(claim("cooldown")).rejects.toThrow("cooling down");
    await expect(claim("unavailable")).rejects.toThrow("could not confirm");
    await expect(claim("surprise")).rejects.toThrow("could not redeem");
  });

  it("explains refused and failed claims", async () => {
    const status = (code: number) =>
      redeemClaudeResetCredit(
        LOGIN,
        deps(() => Response.json({}, { status: code })),
        ids,
      );
    await expect(status(429)).rejects.toThrow("rate limiting");
    await expect(status(401)).rejects.toThrow("Sign in to Claude again");
    await expect(status(403)).rejects.toThrow("Sign in to Claude again");
    await expect(status(500)).rejects.toThrow("could not redeem");
    await expect(status(300)).rejects.toThrow("could not redeem");
  });

  it("sends nothing without a well-formed grant or a signed-in organization", async () => {
    const d = deps(() => Response.json({ result: "reset" }), {
      [CREDENTIALS]: FILES[CREDENTIALS]!,
    });
    await expect(redeemClaudeResetCredit(LOGIN, d, ids)).rejects.toThrow("Sign in to Claude again");
    await expect(
      redeemClaudeResetCredit(LOGIN, d, { grantId: "Bad Id", requestId: "r" }),
    ).rejects.toThrow("malformed");
    expect(d.calls).toEqual([]);
  });
});

describe("claudeLogin", () => {
  it("reads the CLI's home login, or CLAUDE_CONFIG_DIR's when set", () => {
    expect(claudeLogin({}, "/home/me")).toEqual({
      configDir: NodePath.join("/home/me", ".claude"),
      accountConfigPath: NodePath.join("/home/me", ".claude.json"),
    });
    expect(claudeLogin({ CLAUDE_CONFIG_DIR: " /work " }, "/home/me")).toEqual({
      configDir: "/work",
      accountConfigPath: NodePath.join("/work", ".claude.json"),
    });
    expect(claudeLogin({ CLAUDE_CONFIG_DIR: " " }, "/home/me").configDir).toBe(
      NodePath.join("/home/me", ".claude"),
    );
  });
});
