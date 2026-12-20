import { describe, expect, it } from "vitest";
import { limitAccounts } from "./limitAccounts.js";
import type { ProviderUsage } from "./limitAccounts.js";

const fetchedAt = "2026-11-26T18:37:25.950Z";

const usage = (overrides: Partial<ProviderUsage>): ProviderUsage => ({
  providerId: "claude",
  displayName: "Claude (me@example.com)",
  status: "available",
  planLabel: null,
  sourceLabel: null,
  fetchedAt,
  windows: [],
  error: null,
  ...overrides,
});

const weekly = {
  id: "weekly",
  label: "Weekly",
  usedPct: 23,
  remainingPct: 77,
  resetsAt: "2026-11-29T08:00:00.140351+00:00",
  durationSeconds: 604800,
};

describe("limitAccounts", () => {
  it("turns each Paseo usage entry into an account of its provider", () => {
    const { accounts } = limitAccounts([
      usage({ planLabel: " Max 20x ", sourceLabel: " Claude Code ", windows: [weekly] }),
    ]);
    expect(accounts).toEqual([
      {
        key: "claude:0",
        driver: "claude",
        providerLabel: "Claude",
        displayName: "Claude (me@example.com)",
        email: "me@example.com",
        plan: "Max",
        planLabel: "Max 20x",
        source: "Claude Code",
        checkedAt: fetchedAt,
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 23,
            resetsAt: "2026-11-29T08:00:00.140351+00:00",
            windowDurationMins: 10080,
          },
        ],
      },
    ]);
  });

  it("leaves out a blank plan and source", () => {
    const { accounts } = limitAccounts([
      usage({ planLabel: " ", sourceLabel: "", windows: [weekly] }),
    ]);
    expect(accounts[0]).toMatchObject({ planLabel: undefined, source: undefined });
  });

  it("names the provider from its display name without the account", () => {
    const { accounts } = limitAccounts([
      usage({ providerId: "antigravity", displayName: "Antigravity", windows: [weekly] }),
    ]);
    expect(accounts[0]).toMatchObject({ providerLabel: "Antigravity", displayName: "Antigravity" });
  });

  it("derives the used share from the remaining one and clamps it", () => {
    const windows = [
      { ...weekly, id: "a", usedPct: null, remainingPct: 30 },
      { ...weekly, id: "b", usedPct: 130 },
      { ...weekly, id: "c", usedPct: null, remainingPct: null },
      { ...weekly, id: "d", usedPct: 0, remainingPct: 30 },
      { ...weekly, id: "e", usedPct: -5 },
    ];
    const { accounts } = limitAccounts([usage({ providerId: "x", displayName: "X", windows })]);
    expect(accounts[0]!.windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["a", 70],
      ["b", 100],
      ["d", 0],
      ["e", 0],
    ]);
  });

  it.each([null, undefined, "1970-01-01T00:00:00Z", "nonsense"])(
    "treats reset %s as no reset",
    (resetsAt) => {
      const { accounts } = limitAccounts([usage({ windows: [{ ...weekly, resetsAt }] })]);
      expect(accounts[0]!.windows[0]!.resetsAt).toBeUndefined();
    },
  );

  it("sorts window kinds by length and leaves unknown lengths as other", () => {
    const windows = [
      { ...weekly, id: "s", durationSeconds: 18000 },
      { ...weekly, id: "m", durationSeconds: 30 * 86400 },
      { ...weekly, id: "o", durationSeconds: undefined },
      { ...weekly, id: "z", durationSeconds: 0 },
    ];
    const { accounts } = limitAccounts([usage({ providerId: "x", displayName: "X", windows })]);
    expect(accounts[0]!.windows.map((window) => [window.kind, window.windowDurationMins])).toEqual([
      ["session", 300],
      ["monthly", 43200],
      ["other", undefined],
      ["other", undefined],
    ]);
  });

  it("labels Codex plan windows by kind and drops its model-scoped limits", () => {
    const windows = [
      { ...weekly, id: "five_hour", label: "5-hour", durationSeconds: 18000 },
      { ...weekly, id: "weekly", label: "Weekly" },
      { ...weekly, id: "code_review:weekly", label: "Code review · Weekly" },
      { ...weekly, id: "limit:x:weekly", label: "Weekly" },
    ];
    const { accounts } = limitAccounts([
      usage({ providerId: "codex", displayName: "Codex (me)", windows }),
    ]);
    expect(accounts[0]!.windows.map((window) => [window.id, window.label])).toEqual([
      ["five_hour", "Session"],
      ["weekly", "Weekly"],
    ]);
  });

  it("names Antigravity windows the way T3 does", () => {
    const windows = [
      { ...weekly, id: "gemini-5h", label: "Gemini · 5h", durationSeconds: 18000 },
      { ...weekly, id: "3p-weekly", label: "Claude and GPT · Weekly" },
      { ...weekly, id: "gemini-argon-weekly", label: "Gemini Argon · Weekly" },
      { ...weekly, id: "other", label: "Flash · Daily", durationSeconds: 86400 },
    ];
    const { accounts } = limitAccounts([
      usage({ providerId: "antigravity", displayName: "Antigravity", windows }),
    ]);
    expect(accounts[0]!.windows.map((window) => window.label)).toEqual([
      "Gemini · 5-hour",
      "Claude & GPT (shared) · Weekly",
      "Gemini Argon · Weekly",
      "Flash · Daily",
    ]);
  });

  it("falls back to T3's family names when Antigravity reports no group", () => {
    const windows = ["gemini-argon-weekly", "gemini-carbon-weekly", "flash-weekly"].map((id) => ({
      ...weekly,
      id,
      label: "Weekly",
    }));
    const { accounts } = limitAccounts([
      usage({ providerId: "antigravity", displayName: "Antigravity", windows }),
    ]);
    expect(accounts[0]!.windows.map((window) => window.label)).toEqual([
      "Gemini Argon · Weekly",
      "Gemini Carbon · Weekly",
      "flash-weekly · Weekly",
    ]);
  });

  it("keeps Claude's scoped weekly labels and only renames its main weekly id", () => {
    const windows = [{ ...weekly, id: "weekly_fable", label: "Weekly · Fable" }];
    const { accounts } = limitAccounts([usage({ windows })]);
    expect(accounts[0]!.windows[0]).toMatchObject({ id: "weekly_fable", label: "Weekly · Fable" });
  });

  it("reads a Claude plan by its first word and no plan elsewhere", () => {
    const plan = (providerId: string, planLabel: string | null) =>
      limitAccounts([usage({ providerId, planLabel, windows: [weekly] })]).accounts[0]!.plan;
    expect(plan("claude", "pro ai")).toBe("Pro");
    expect(plan("claude", null)).toBeUndefined();
    expect(plan("codex", "plus")).toBe("Plus");
    expect(plan("codex", " prolite ")).toBe("Pro 100");
    expect(plan("codex", "pro")).toBe("Pro 200");
    expect(plan("codex", "business")).toBeUndefined();
    expect(plan("cursor", "pro")).toBeUndefined();
  });

  it("orders T3's providers first, then the sources only Paseo has", () => {
    const { accounts } = limitAccounts([
      usage({ providerId: "openrouter-host", displayName: "O", windows: [weekly] }),
      usage({ providerId: "zai", displayName: "Z", windows: [weekly] }),
      usage({ providerId: "kimi", displayName: "K", windows: [weekly] }),
      usage({ providerId: "opencode-go", displayName: "G", windows: [weekly] }),
      usage({ providerId: "antigravity", displayName: "Antigravity", windows: [weekly] }),
      usage({ providerId: "claude", windows: [weekly] }),
      usage({ providerId: "codex", displayName: "Codex", windows: [weekly] }),
      usage({ providerId: "claude", displayName: "Claude (b)", windows: [weekly] }),
    ]);
    expect(accounts.map((account) => account.key)).toEqual([
      "codex:6",
      "claude:5",
      "claude:7",
      "opencode-go:3",
      "antigravity:4",
      "kimi:2",
      "zai:1",
      "openrouter-host:0",
    ]);
  });

  it("reports unreadable or empty providers as problems instead of accounts", () => {
    const { accounts, problems } = limitAccounts([
      usage({ status: "error", error: "Login rejected" }),
      usage({ status: "unavailable", displayName: "Codex", providerId: "codex" }),
      usage({ displayName: "Cursor", providerId: "cursor" }),
    ]);
    expect(accounts).toEqual([]);
    expect(problems).toEqual([
      {
        driver: "claude",
        displayName: "Claude (me@example.com)",
        status: "error",
        message: "Login rejected",
      },
      {
        driver: "codex",
        displayName: "Codex",
        status: "unavailable",
        message: "Could not read limits.",
      },
      {
        driver: "cursor",
        displayName: "Cursor",
        status: "available",
        message: "No limits reported.",
      },
    ]);
  });

  it("lists a balance-only login as a balance, not as missing limits", () => {
    const details = [
      { id: "balance:CNY", label: "Balance", value: "¥110.00", tone: "ok" as const },
      { id: "granted:CNY", label: "Granted", value: "¥10.00" },
    ];
    const read = limitAccounts([
      usage({ providerId: "pi", displayName: "Pi (DeepSeek)", details }),
    ]);
    expect(read.problems).toEqual([]);
    expect(read.accounts).toEqual([]);
    expect(read.balances).toEqual([
      { key: "pi:0", driver: "pi", providerLabel: "Pi", displayName: "Pi (DeepSeek)", details },
    ]);
  });

  it("lists a login reporting a single balance figure as a balance", () => {
    const details = [{ id: "balance:USD", label: "Balance", value: "$4.20" }];
    const read = limitAccounts([usage({ providerId: "pi", displayName: "Pi (Kimi)", details })]);
    expect(read.problems).toEqual([]);
    expect(read.balances.map((balance) => balance.details)).toEqual([details]);
  });

  it("dates a report without a fetch time at the epoch", () => {
    const { accounts } = limitAccounts([usage({ fetchedAt: null, windows: [weekly] })]);
    expect(accounts[0]!.checkedAt).toBe("1970-01-01T00:00:00.000Z");
  });

  it("emits a balance-only card when structured balances are reported without windows", () => {
    const balance = {
      id: "credits",
      label: "Prepaid credits",
      used: 12.5,
      remaining: 37.5,
      limit: 50,
      unit: "usd" as const,
      resetsAt: "2026-12-01T00:00:00Z",
      tone: "ok" as const,
    };
    const read = limitAccounts([
      usage({ providerId: "pi", displayName: "Pi (API)", windows: [], balances: [balance] }),
    ]);
    expect(read.problems).toEqual([]);
    expect(read.accounts).toEqual([]);
    expect(read.balances).toEqual([
      {
        key: "pi:0",
        driver: "pi",
        providerLabel: "Pi",
        displayName: "Pi (API)",
        balances: [balance],
        details: [],
      },
    ]);
  });

  it("keeps structured balances on pooled accounts that also report windows", () => {
    const balance = {
      id: "extra_usage",
      label: "Extra usage",
      used: 8,
      remaining: 12,
      limit: 20,
      unit: "usd" as const,
      resetsAt: "1970-01-01T00:00:00Z",
      tone: "warning" as const,
    };
    const read = limitAccounts([usage({ windows: [weekly], balances: [balance] })]);
    expect(read.problems).toEqual([]);
    expect(read.balances).toEqual([]);
    expect(read.accounts[0]!.balances).toEqual([
      {
        ...balance,
        resetsAt: null,
      },
    ]);
  });

  it("sanitizes non-finite balance numbers to null", () => {
    const read = limitAccounts([
      usage({
        providerId: "codex",
        displayName: "Codex",
        windows: [],
        balances: [
          {
            id: "credits",
            label: "Credits",
            used: Number.NaN,
            remaining: Number.POSITIVE_INFINITY,
            limit: 100,
            unit: "credits",
          },
        ],
      }),
    ]);
    expect(read.balances[0]!.balances).toEqual([
      {
        id: "credits",
        label: "Credits",
        used: null,
        remaining: null,
        limit: 100,
        unit: "credits",
        resetsAt: null,
      },
    ]);
  });
});
