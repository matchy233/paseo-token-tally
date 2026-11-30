import { describe, expect, it } from "vitest";

import type { AccountResetCredits } from "../shared/resetCredits.js";
import type { LimitAccount } from "./limits.js";
import {
  accountEmail,
  formatUpcoming,
  newRequestId,
  outcomeText,
  popoverPlacement,
  resetCreditChoices,
  resetCreditFailureText,
  withResetCredits,
} from "./resetCredits.js";

const account = (driver: string, displayName: string, email?: string): LimitAccount => ({
  key: `${driver}:${displayName}`,
  driver,
  providerLabel: driver,
  displayName,
  email,
  plan: undefined,
  planLabel: undefined,
  source: undefined,
  checkedAt: "",
  windows: [],
});
const credits = (
  provider: "claude" | "codex",
  email: string | null,
  availableCount = 1,
): AccountResetCredits => ({
  provider,
  email,
  availableCount,
  options: [],
});

describe("accountEmail", () => {
  it("reads the email Paseo puts in the account label", () => {
    expect(accountEmail("Claude (Me@Example.com)")).toBe("me@example.com");
    expect(accountEmail("Claude (Work)")).toBeUndefined();
    expect(accountEmail("Claude")).toBeUndefined();
  });
});

describe("withResetCredits", () => {
  it("gives each provider's credits to the account with the same email", () => {
    const accounts = [
      account("claude", "Claude (a@x.com)", "a@x.com"),
      account("claude", "Claude (b@x.com)", "b@x.com"),
      account("codex", "Codex (a@x.com)", "a@x.com"),
    ];
    const result = withResetCredits(accounts, [
      credits("claude", "B@x.com", 2),
      credits("codex", "a@x.com", 3),
    ]);
    expect(result.map((entry) => entry.resetCredits?.availableCount)).toEqual([undefined, 2, 3]);
  });

  it("counts a Claude profile such as claude-work as Claude", () => {
    const accounts = [
      account("claude", "Claude (a@x.com)", "a@x.com"),
      account("claude-work", "Claude (Work) (b@x.com)", "b@x.com"),
    ];
    const result = withResetCredits(accounts, [
      credits("claude", "a@x.com", 1),
      credits("claude", "b@x.com", 2),
    ]);
    expect(result.map((entry) => entry.resetCredits?.availableCount)).toEqual([1, 2]);
  });

  it("gives credits with no email to a provider's only account", () => {
    const one = withResetCredits([account("codex", "Codex")], [credits("codex", null)]);
    const two = withResetCredits(
      [
        account("claude", "Claude (a@x.com)", "a@x.com"),
        account("claude", "Claude (b@x.com)", "b@x.com"),
      ],
      [credits("claude", null)],
    );
    expect(one[0]?.resetCredits?.availableCount).toBe(1);
    expect(two.map((entry) => entry.resetCredits)).toEqual([undefined, undefined]);
  });

  it("leaves accounts alone when there are no credits", () => {
    const accounts = [account("claude", "Claude (a@x.com)", "a@x.com")];
    expect(withResetCredits(accounts, [])).toEqual(accounts);
  });
});

describe("resetCreditChoices", () => {
  const NOW = Date.parse("2026-11-26T12:00:00Z");
  it("says what each kind restores, how many are left and when it expires", () => {
    const choices = resetCreditChoices(
      {
        provider: "claude",
        email: "me@x.com",
        availableCount: 3,
        options: [
          {
            creditId: "g1",
            label: "Full reset",
            description: "Refills your 5-hour and weekly limits.",
            availableCount: 1,
            expiresAt: new Date(NOW + (14 * 24 + 1) * 3_600_000).toISOString(),
          },
          {
            creditId: null,
            label: "Codex reset",
            description: "Resets things.",
            availableCount: 2,
          },
        ],
      },
      NOW,
    );
    expect(choices).toEqual([
      {
        key: "g1",
        provider: "claude",
        email: "me@x.com",
        creditId: "g1",
        summary: "Full reset · 1 left · expires in 14d 1h",
        confirmDescription:
          "Full reset: Refills your 5-hour and weekly limits. This cannot be undone.",
      },
      {
        key: "next",
        provider: "claude",
        email: "me@x.com",
        creditId: null,
        summary: "Codex reset · 2 left",
        confirmDescription: "Codex reset: Resets things. This cannot be undone.",
      },
    ]);
  });
});

describe("outcomeText", () => {
  it("explains each redemption outcome", () => {
    expect(outcomeText("reset")).toBe("Reset applied. Your windows have cleared.");
    expect(outcomeText("nothingToReset")).toBe("Nothing to reset right now.");
    expect(outcomeText("noCredit")).toBe("No reset credit left.");
    expect(outcomeText("alreadyRedeemed")).toBe("That credit was already redeemed.");
  });
});

describe("resetCreditFailureText", () => {
  it("shows the reason the server gave, falling back only when there is none", () => {
    expect(resetCreditFailureText(new Error("Sign in to Claude again."))).toBe(
      "Sign in to Claude again.",
    );
    expect(resetCreditFailureText("Socket closed")).toBe("Socket closed");
    expect(resetCreditFailureText({ message: "This provider is disabled." })).toBe(
      "This provider is disabled.",
    );
    for (const failure of [new Error(" "), "", {}, null, { message: 7 }]) {
      expect(resetCreditFailureText(failure)).toBe("Could not use the reset credit.");
    }
  });
});

describe("formatUpcoming", () => {
  const now = new Date(2026, 10, 26, 15, 0).getTime();
  it("shows the clock time today, 'tomorrow at' tomorrow, else the date", () => {
    expect(formatUpcoming(new Date(2026, 10, 26, 19, 59).toISOString(), now)).toBe("7:59 PM");
    expect(formatUpcoming(new Date(2026, 10, 26, 0, 5).toISOString(), now)).toBe("12:05 AM");
    expect(formatUpcoming(new Date(2026, 10, 27, 12, 0).toISOString(), now)).toBe(
      "tomorrow at 12:00 PM",
    );
    expect(formatUpcoming(new Date(2026, 11, 3, 9, 30).toISOString(), now)).toBe("12/3 9:30 AM");
    expect(formatUpcoming(new Date(2027, 0, 3, 9, 30).toISOString(), now)).toBe("1/3/2027 9:30 AM");
    expect(formatUpcoming("garbage", now)).toBe("");
  });
});

describe("popoverPlacement", () => {
  const size = { width: 288, height: 200 };
  it("centers the popover above its segment", () => {
    expect(popoverPlacement({ x: 300, y: 400, width: 100, height: 32 }, size, 1000)).toEqual({
      left: 206,
      top: 194,
    });
  });

  it("keeps it inside the container and drops below when there is no room above", () => {
    expect(popoverPlacement({ x: 0, y: 100, width: 40, height: 20 }, size, 1000)).toEqual({
      left: 0,
      top: 126,
    });
    expect(popoverPlacement({ x: 950, y: 400, width: 40, height: 20 }, size, 1000)).toEqual({
      left: 712,
      top: 194,
    });
    expect(popoverPlacement({ x: 0, y: 400, width: 40, height: 20 }, size, 200)).toEqual({
      left: 0,
      top: 194,
    });
    expect(popoverPlacement({ x: 0, y: 206, width: 40, height: 20 }, size, 1000).top).toBe(0);
  });
});

describe("newRequestId", () => {
  it("makes a key Claude and Codex accept as an idempotency key", () => {
    const id = newRequestId(() => 0.5);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(id).toHaveLength(32);
    expect(newRequestId(Math.random)).not.toBe(newRequestId(Math.random));
  });
});
