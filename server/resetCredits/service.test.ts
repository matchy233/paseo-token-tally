import { describe, expect, it } from "vitest";

import type { AccountResetCredits, ResetCreditProvider } from "../../shared/resetCredits.js";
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

describe("createResetCreditService", () => {
  it("lists each provider's signed-in account", async () => {
    const { service } = setup();
    expect(await service.list()).toEqual({ accounts: [account("claude")], errors: [] });
  });

  it("lists every account a provider reads, in order", async () => {
    const { service } = setup({
      claude: {
        read: async () => [account("claude", 1, "me"), account("claude", 2, "work")],
        use: async () => "reset",
      },
    });
    expect((await service.list()).accounts.map((entry) => entry.email)).toEqual([
      "me@example.com",
      "work@example.com",
    ]);
  });

  it("sends the chosen account's email to the provider when redeeming", async () => {
    const { service, uses } = setup();
    await service.use({
      provider: "claude",
      email: "work@example.com",
      creditId: "g",
      requestId: "r-2",
    });
    expect(uses).toEqual(["claude:work@example.com:g:r-2"]);
  });

  it("answers from its last read for five minutes", async () => {
    const { service, reads, advance } = setup();
    await service.list();
    advance(5 * 60_000 - 1);
    await service.list();
    expect(reads).toEqual(["claude", "codex"]);
    advance(1);
    await service.list();
    expect(reads).toEqual(["claude", "codex", "claude", "codex"]);
  });

  it("reports a failed read and keeps that provider's last good answer", async () => {
    let fail = false;
    const { service, advance } = setup({
      claude: {
        read: async () => {
          if (fail) throw new Error("Claude usage API returned 429");
          return [account("claude", 2)];
        },
        use: async () => "reset",
      },
    });
    await service.list();
    fail = true;
    advance(5 * 60_000);
    expect(await service.list()).toEqual({
      accounts: [account("claude", 2)],
      errors: ["Claude: Claude usage API returned 429"],
    });
  });

  it("redeems through the provider and reads that provider afresh afterwards", async () => {
    const { service, reads, uses } = setup();
    await service.list();
    expect(
      await service.use({ provider: "codex", email: null, creditId: null, requestId: "r-1" }),
    ).toEqual({ outcome: "noCredit" });
    await service.list();
    expect(uses).toEqual(["codex:null:null:r-1"]);
    expect(reads).toEqual(["claude", "codex", "codex"]);
  });

  it("runs one redemption per provider at a time", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { service } = setup({
      claude: {
        read: async () => [],
        use: async (_email, _creditId, requestId) => {
          order.push(`start ${requestId}`);
          if (requestId === "a") await gate;
          order.push(`end ${requestId}`);
          return "reset";
        },
      },
    });
    const first = service.use({ provider: "claude", email: null, creditId: "g", requestId: "a" });
    const second = service
      .use({ provider: "claude", email: null, creditId: "g", requestId: "b" })
      .catch(() => "failed");
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("lets a later redemption run after an earlier one fails", async () => {
    let calls = 0;
    const { service } = setup({
      claude: {
        read: async () => [],
        use: async () => {
          calls += 1;
          if (calls === 1) throw new Error("Claude could not redeem the reset.");
          return "reset";
        },
      },
    });
    await expect(
      service.use({ provider: "claude", email: null, creditId: "g", requestId: "a" }),
    ).rejects.toThrow("could not redeem");
    expect(
      await service.use({ provider: "claude", email: null, creditId: "g", requestId: "a" }),
    ).toEqual({ outcome: "reset" });
  });
});
