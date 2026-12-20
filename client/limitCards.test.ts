import { describe, expect, it } from "vitest";
import { cardLayout, limitsModel, nextRefill, poolBarLayout, segmentLabel } from "./limitCards.js";
import { collectLimitPools, type LimitAccount, type LimitWindow } from "./limits.js";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const session: LimitWindow = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
};
const account = (key: string, windows: readonly LimitWindow[]): LimitAccount => ({
  key,
  driver: "claude",
  providerLabel: "Claude",
  displayName: `Claude (${key})`,
  email: undefined,
  plan: undefined,
  planLabel: undefined,
  source: undefined,
  checkedAt: "2026-09-03T11:00:00.000Z",
  windows,
});
const row = (...accounts: LimitAccount[]) => collectLimitPools(accounts, now)[0]!.windows[0]!;

describe("nextRefill", () => {
  it("is the first future reset that restores quota, on pooled bars only", () => {
    const pooled = row(
      account("a", [{ ...session, usedPercent: 0, resetsAt: "2026-09-03T13:00:00.000Z" }]),
      account("b", [{ ...session, usedPercent: 70, resetsAt: "2026-09-03T15:00:00.000Z" }]),
    );
    expect(nextRefill(pooled, now)).toMatchObject({
      restoresPercent: 35,
      at: Date.parse("2026-09-03T15:00:00.000Z"),
    });
    expect(nextRefill(row(account("a", [session])), now)).toBeNull();
  });

  it("skips a reset landing now and one that restores nothing", () => {
    const pooled = row(
      account("a", [{ ...session, usedPercent: 2, resetsAt: "2026-09-03T12:00:00.000Z" }]),
      account("b", [{ ...session, usedPercent: 0, resetsAt: "2026-09-03T13:00:00.000Z" }]),
      account("c", [{ ...session, usedPercent: 3, resetsAt: "2026-09-03T15:00:00.000Z" }]),
    );
    expect(nextRefill(pooled, now)).toMatchObject({
      restoresPercent: 1,
      at: Date.parse("2026-09-03T15:00:00.000Z"),
    });
  });

  it("skips resets already due", () => {
    const due = row(
      account("a", [{ ...session, resetsAt: "2026-09-03T11:00:00.000Z" }]),
      account("b", [{ ...session, resetsAt: undefined }]),
    );
    expect(nextRefill(due, now)).toBeNull();
  });
});

describe("poolBarLayout", () => {
  const pooled = row(
    account("a", [session]),
    account("b", [{ ...session, resetsAt: undefined }]),
    account("c", []),
  );

  it("names accounts and grows segments from 672px, numbering them below that", () => {
    expect(poolBarLayout(pooled, 672)).toMatchObject({
      roomy: true,
      height: 32,
      showAccountName: true,
      legend: [],
    });
    const narrow = poolBarLayout(pooled, 671);
    expect(narrow).toMatchObject({ roomy: false, height: 20 });
    expect(narrow.legend.map(({ member, index }) => [member.account.key, index])).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("shows no legend and keeps a single row before the bar is measured", () => {
    const unmeasured = poolBarLayout(pooled, 0);
    expect(unmeasured.legend).toEqual([]);
    expect(unmeasured.columnsPerRow).toBe(3);
    expect(unmeasured.rows).toHaveLength(1);
  });

  it("leaves a lone account unnamed: the headline already says its share", () => {
    expect(poolBarLayout(row(account("a", [session])), 800).showAccountName).toBe(false);
  });

  it("wraps pooled segments onto new rows when segments would fall below minimum width", () => {
    const three = row(account("a", [session]), account("b", [session]), account("c", [session]));
    // 312px fits 2 segments (>= 140px each) but not 3 (~101px each): wraps 2 + 1 with equal-width spacer.
    const mobile = poolBarLayout(three, 312);
    expect(mobile.columnsPerRow).toBe(2);
    expect(mobile.rows.map((slots) => slots.map((s) => s?.column.account.key ?? null))).toEqual([
      ["a", "b"],
      ["c", null],
    ]);
    expect(mobile.rows[1]?.[0]?.position).toBe(2);

    // Very narrow container stacks 1 segment per row.
    const tiny = poolBarLayout(three, 260);
    expect(tiny.columnsPerRow).toBe(1);
    expect(tiny.rows.map((slots) => slots.map((s) => s?.column.account.key ?? null))).toEqual([
      ["a"],
      ["b"],
      ["c"],
    ]);

    // Wider container fits all 3 segments on one row.
    const desktop = poolBarLayout(three, 460);
    expect(desktop.columnsPerRow).toBe(3);
    expect(desktop.rows).toHaveLength(1);
  });

  it("wraps roomy bars when 4+ accounts would squeeze labels below roomy minimum width", () => {
    const four = row(
      account("a", [session]),
      account("b", [session]),
      account("c", [session]),
      account("d", [session]),
    );
    const roomyTight = poolBarLayout(four, 672);
    expect(roomyTight.roomy).toBe(true);
    expect(roomyTight.columnsPerRow).toBe(3);
    expect(
      roomyTight.rows.map((slots) => slots.map((s) => s?.column.account.key ?? null)),
    ).toEqual([
      ["a", "b", "c"],
      ["d", null, null],
    ]);

    const roomyWide = poolBarLayout(four, 840);
    expect(roomyWide.columnsPerRow).toBe(4);
    expect(roomyWide.rows).toHaveLength(1);
  });

  it("omits empty wrapped rows when trailing accounts lack that window", () => {
    const mobile = poolBarLayout(pooled, 312);
    expect(mobile.columnsPerRow).toBe(2);
    expect(mobile.rows.map((slots) => slots.map((s) => s?.column.account.key ?? null))).toEqual([
      ["a", "b"],
    ]);
  });
});

describe("segmentLabel", () => {
  it("counts banked reset credits", () => {
    const banked = (count: number) => ({
      ...account("a", [session]),
      resetCredits: {
        provider: "claude" as const,
        email: null,
        availableCount: count,
        options: [],
      },
    });
    expect(segmentLabel(row(banked(1)).members[0]!, now)).toMatch(/, 1 reset credit banked$/);
    expect(segmentLabel(row(banked(3)).members[0]!, now)).toMatch(/, 3 reset credits banked$/);
    expect(segmentLabel(row(banked(0)).members[0]!, now)).not.toMatch(/banked/);
  });

  it("reads the account, its share, the reset and the even pace", () => {
    expect(segmentLabel(row(account("a", [session])).members[0]!, now)).toBe(
      "Claude (a): 60% left, resets in 2h 0m, 40% of the window left",
    );
    expect(
      segmentLabel(row(account("a", [{ ...session, resetsAt: undefined }])).members[0]!, now),
    ).toBe("Claude (a): 60% left");
  });
});

describe("cardLayout", () => {
  it("puts the figures beside the bar, or above it when compact", () => {
    expect(cardLayout(false)).toEqual({
      flexDirection: "row",
      alignItems: "center",
      figuresWidth: 176,
      barFlex: 1,
    });
    expect(cardLayout(true)).toEqual({
      flexDirection: "column",
      alignItems: "stretch",
      figuresWidth: undefined,
      barFlex: undefined,
    });
  });
});

describe("limitsModel", () => {
  const entry = (providerId: string, displayName: string) => ({
    providerId,
    displayName,
    status: "available" as const,
    planLabel: null,
    sourceLabel: null,
    fetchedAt: null,
    error: null,
    windows: [{ id: "weekly", label: "Weekly", usedPct: 10, durationSeconds: 604800 }],
  });

  it("pools the providers the filter shows and keeps unknown ones", () => {
    const model = limitsModel(
      [entry("claude", "Claude"), entry("codex", "Codex"), entry("zai", "Z.ai")],
      new Set(["claude"]),
      now,
    );
    expect(model.pools.map((pool) => pool.driver)).toEqual(["claude", "zai"]);
    expect(model.empty).toBe(false);
  });

  it("puts each daemon login's reset credits on its account and reports failed reads", () => {
    const model = limitsModel([entry("claude", "Claude (me@x.com)")], new Set(["claude"]), now, {
      accounts: [{ provider: "claude", email: "me@x.com", availableCount: 2, options: [] }],
      errors: ["Codex: Codex exited before it answered."],
    });
    expect(model.pools[0]!.accounts[0]!.resetCredits?.availableCount).toBe(2);
    expect(model.notices).toEqual(["Codex: Codex exited before it answered."]);
  });

  it("warns when Paseo shows an earlier read because the latest one failed", () => {
    const model = limitsModel(
      [
        {
          ...entry("claude", "Claude (me@x.com)"),
          fetchedAt: "2026-09-03T11:48:00.000Z",
          error: "Rate limited by Claude.",
        },
      ],
      new Set(["claude"]),
      now,
    );
    expect(model.pools[0]!.accounts[0]!.windows[0]!.usedPercent).toBe(10);
    expect(model.notices).toEqual([
      "Claude (me@x.com): Rate limited by Claude — showing limits read 12m ago",
    ]);
  });

  it("is empty only without pools, balances, problems and notices", () => {
    expect(limitsModel([], new Set(), now)).toMatchObject({ empty: true });
    expect(limitsModel([{ ...entry("x", "X"), windows: [] }], new Set(), now)).toMatchObject({
      empty: false,
      problems: [
        { driver: "x", displayName: "X", status: "available", message: "No limits reported." },
      ],
      notices: [],
    });
    expect(
      limitsModel([], new Set(), now, { accounts: [], errors: ["Codex: timed out"] }),
    ).toMatchObject({ empty: false });
  });
});

describe("limitsModel with the Claude logins this plugin reads", () => {
  const paseo = (providerId: string, displayName: string) => ({
    providerId,
    displayName,
    status: "available" as const,
    planLabel: null,
    sourceLabel: "Claude",
    fetchedAt: null,
    error: null,
    windows: [{ id: "weekly", label: "Weekly", usedPct: 10, durationSeconds: 604800 }],
  });
  const login = (email: string, error: string | null = null, usedPct: number | null = 70) => ({
    email,
    planLabel: "Max 20x",
    fetchedAt: usedPct === null ? null : "2026-09-03T11:00:00.000Z",
    error,
    windows:
      usedPct === null
        ? []
        : [{ id: "weekly", label: "Weekly", usedPct, resetsAt: null, durationSeconds: 604800 }],
  });
  const none = { accounts: [], errors: [] };
  const claude = new Set(["claude"] as const);
  const emails = (model: ReturnType<typeof limitsModel>) =>
    model.pools.flatMap((pool) => pool.accounts.map((entry) => entry.email));

  it("adds only the accounts Paseo does not report, and Paseo's own entry wins", () => {
    const model = limitsModel(
      [paseo("claude", "Claude (Me@x.com)")],
      claude,
      now,
      {
        accounts: [{ provider: "claude", email: "work@x.com", availableCount: 2, options: [] }],
        errors: [],
      },
      [login("me@x.com"), login("work@x.com")],
    );
    expect(emails(model)).toEqual(["me@x.com", "work@x.com"]);
    const [mine, work] = model.pools[0]!.accounts;
    expect(mine!.windows[0]!.usedPercent).toBe(10);
    // Fresh planLabel from listClaudeLoginLimits upgrades stale/null Paseo planLabel.
    expect(mine!.planLabel).toBe("Max 20x");
    expect(work).toMatchObject({
      displayName: "Claude (work@x.com)",
      planLabel: "Max 20x",
      resetCredits: { availableCount: 2 },
    });
    expect(work!.windows[0]!.usedPercent).toBe(70);
    expect(model.notices).toEqual([]);
  });

  it("shows its own read of an account Paseo failed to read, in Paseo's place", () => {
    const failed = { ...paseo("claude", "Claude (me@x.com)"), status: "error" as const };
    const rateLimited = { ...failed, windows: [], error: "Rate limited by Claude." };
    const model = limitsModel(
      [rateLimited, paseo("claude", "Claude (b@x.com)")],
      claude,
      now,
      none,
      [login("me@x.com", "Claude usage API returned 429")],
    );
    expect(emails(model).sort()).toEqual(["b@x.com", "me@x.com"]);
    const mine = model.pools[0]!.accounts.find((account) => account.email === "me@x.com");
    expect(mine!.windows[0]!.usedPercent).toBe(70);
    expect(model.problems).toEqual([]);
    expect(model.notices).toEqual([
      "Claude (me@x.com): Claude usage API returned 429 — showing limits read 1h ago",
    ]);
  });

  it("keeps Paseo's failure when its own read has no limits either, or there is none", () => {
    const failed = { ...paseo("claude", "Claude (me@x.com)"), status: "error" as const };
    const rateLimited = { ...failed, windows: [], error: "Rate limited by Claude." };
    const problem = expect.objectContaining({
      displayName: "Claude (me@x.com)",
      message: "Rate limited by Claude.",
    });
    const unread = limitsModel([rateLimited], claude, now, none, [
      login("me@x.com", "Claude usage API returned 429", null),
    ]);
    expect(unread.pools).toEqual([]);
    expect(unread.problems).toEqual([problem]);
    expect(limitsModel([rateLimited], claude, now, none, []).problems).toEqual([problem]);
  });

  it("still adds an account another provider uses the same email for", () => {
    const model = limitsModel([paseo("codex", "Codex (me@x.com)")], claude, now, none, [
      login("me@x.com"),
    ]);
    expect(model.pools.map((pool) => pool.driver)).toEqual(["claude"]);
  });

  it("keeps stale windows with a notice, and shows a login never read as a problem", () => {
    const model = limitsModel([], claude, now, none, [
      login("stale@x.com", "Claude usage API returned 429"),
      login("new@x.com", "Login expired. Run claude to refresh it.", null),
    ]);
    expect(emails(model)).toEqual(["stale@x.com"]);
    expect(model.notices).toEqual([
      "Claude (stale@x.com): Claude usage API returned 429 — showing limits read 1h ago",
    ]);
    expect(model.problems).toEqual([
      expect.objectContaining({
        displayName: "Claude (new@x.com)",
        message: "Login expired. Run claude to refresh it.",
      }),
    ]);
  });

  it("hides them with their notices when the filter hides Claude", () => {
    const model = limitsModel([], new Set(), now, none, [
      login("stale@x.com", "Claude usage API returned 429"),
    ]);
    expect(model).toMatchObject({ empty: true, notices: [] });
  });
});
