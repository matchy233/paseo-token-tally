import { describe, expect, it } from "vitest";

import { collectLimitPools, type LimitAccount } from "./limits.js";
import { redeemAttempt, segmentDetails } from "./segmentDetails.js";
import type { ResetCreditChoice } from "./resetCredits.js";

const now = new Date(2026, 10, 26, 15, 0).getTime();
const resetsAt = new Date(2026, 10, 26, 19, 59).toISOString();
const account = (key: string, overrides: Partial<LimitAccount> = {}): LimitAccount => ({
  key,
  driver: "claude",
  providerLabel: "Claude",
  displayName: `Claude (${key}@x.com)`,
  email: `${key}@x.com`,
  plan: undefined,
  planLabel: "Claude Pro Subscription",
  source: "Claude Code",
  checkedAt: new Date(now).toISOString(),
  windows: [
    {
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 5,
      windowDurationMins: 300,
      resetsAt,
    },
  ],
  ...overrides,
});
const pool = (...accounts: LimitAccount[]) => collectLimitPools(accounts, now)[0]!.windows[0]!;

describe("segmentDetails", () => {
  it("shows who the account is, how much is left, when it returns and its pool share", () => {
    const window = pool(
      account("a"),
      account("b", { windows: [{ ...account("b").windows[0]!, usedPercent: 50 }] }),
    );
    const member = window.members.find((candidate) => candidate.account.key === "a")!;
    const reset = window.resets.find((candidate) => candidate.member.account.key === "a");
    expect(segmentDetails(member, reset, now)).toEqual({
      title: "Claude",
      email: "a@x.com",
      account: [
        { label: "Plan", value: "Claude Pro Subscription" },
        { label: "Via", value: "Claude Code" },
      ],
      window: [
        { label: "Left", value: "95%" },
        { label: "Resets", value: "7:59 PM · in 4h 59m" },
        { label: "Even pace", value: "100% left by now" },
        { label: "Restores", value: `+${reset!.restoresPercent}% of pool` },
      ],
      choices: [],
    });
    expect(reset!.restoresPercent).toBeGreaterThan(0);
  });

  it("names an account without an email by its label and leaves out what is unknown", () => {
    const bare = account("a", {
      email: undefined,
      displayName: "Antigravity",
      planLabel: undefined,
      source: undefined,
      windows: [{ id: "w", kind: "other", label: "Quota", usedPercent: 20 }],
    });
    const details = segmentDetails(pool(bare).members[0]!, undefined, now);
    expect(details).toMatchObject({ title: "Antigravity", email: undefined, account: [] });
    expect(details.window).toEqual([{ label: "Left", value: "80%" }]);
  });

  it("leaves out a reset that restores nothing", () => {
    const member = pool(account("a")).members[0]!;
    const details = segmentDetails(member, { member, at: now + 1, restoresPercent: 0 }, now);
    expect(details.window.map((row) => row.label)).not.toContain("Restores");
    expect(
      segmentDetails(member, { member, at: now + 1, restoresPercent: 1 }, now).window.at(-1),
    ).toEqual({
      label: "Restores",
      value: "+1% of pool",
    });
  });

  it("offers the account's banked resets", () => {
    const banked = account("a", {
      resetCredits: {
        provider: "claude",
        email: "a@x.com",
        availableCount: 1,
        options: [
          { creditId: "g", label: "Full reset", description: "Refills.", availableCount: 1 },
        ],
      },
    });
    expect(
      segmentDetails(pool(banked).members[0]!, undefined, now).choices.map(
        (choice) => choice.summary,
      ),
    ).toEqual(["Full reset · 1 left"]);
  });
});

describe("redeemAttempt", () => {
  const choice = (key: string, email: string | null = "me@x.com"): ResetCreditChoice => ({
    key,
    provider: "claude",
    email,
    creditId: key,
    summary: "",
    confirmDescription: "",
  });

  it("keeps the idempotency key while retrying the same credit, and starts afresh for another", () => {
    const first = redeemAttempt(null, choice("g1"), () => 0);
    expect(first).toEqual({ key: "claude:me@x.com:g1", requestId: "a".repeat(32) });
    expect(redeemAttempt(first, choice("g1"), () => 0.5)).toBe(first);
    expect(redeemAttempt(first, choice("g1", "work@x.com"), () => 0.5)).not.toBe(first);
    expect(redeemAttempt(first, choice("g2"), () => 0.5)).toEqual({
      key: "claude:me@x.com:g2",
      requestId: "s".repeat(32),
    });
  });
});
