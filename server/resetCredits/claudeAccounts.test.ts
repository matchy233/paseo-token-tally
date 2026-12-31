import { join } from "node:path";
import { expect, it } from "vitest";
import { claudeLogins } from "./claude.js";
import { claudeComputer, DEFAULT, HOME, resets, WORK } from "./claude.fixtures.js";
import { createClaudeAccounts } from "./claudeAccounts.js";

/** Two folders whose logins share an email. Organization "a" is signed in with token "a". */
function start() {
  const computer = claudeComputer();
  const { answers, clock, deps, signIn } = computer;
  const logins = async () => claudeLogins(HOME, [DEFAULT, WORK]);
  const { read, use } = createClaudeAccounts(deps, logins).resetCredits;
  const list = async () => {
    const result = await read();
    if (Array.isArray(result)) throw new Error("expected accounts with errors");
    return result;
  };
  return {
    ...computer,
    list,
    signIn: (folder: string, organization: string, token = organization) =>
      signIn(folder, token, { organization }),
    /** What a client's dialog holds of the first reset it was shown. */
    card: async () => (await list()).accounts[0]!.options[0]!.creditId!,
    redeem: (creditId: string) => use("me@example.com", creditId, "r1"),
    offer: (...tokens: string[]) => {
      for (const token of tokens) answers[token] = resets("g1");
    },
    /** The next read asks Anthropic again. */
    wait: () => (clock.now += 5 * 60_000),
  };
}
const REFUSED = "Nothing was spent";

it("spends from the organization that has a reset, not from the first with that email", async () => {
  const { card, list, offer, redeem, redeemed, signIn } = start();
  signIn(DEFAULT, "a");
  signIn(WORK, "b");
  offer("b");
  expect((await list()).accounts).toMatchObject([{ email: "me@example.com", availableCount: 1 }]);
  expect(await redeem(await card())).toBe("reset");
  expect(redeemed).toEqual(["b b"]);
});

it("offers nothing where two organizations with one email have resets", async () => {
  const { list, offer, redeem, redeemed, signIn } = start();
  signIn(DEFAULT, "a");
  signIn(WORK, "b");
  offer("a", "b");
  expect(await list()).toMatchObject({
    accounts: [],
    notices: [expect.stringContaining("more than one Claude organization")],
  });
  await expect(redeem("g1")).rejects.toThrow(REFUSED);
  expect(redeemed).toEqual([]);
});

it("withdraws a reset once a second organization offers it too", async () => {
  const { card, list, offer, redeem, redeemed, signIn, wait } = start();
  signIn(DEFAULT, "a");
  signIn(WORK, "b");
  offer("b");
  const shown = await card();
  offer("a");
  wait();
  expect((await list()).accounts).toEqual([]);
  await expect(redeem(shown)).rejects.toThrow(REFUSED);
  expect(redeemed).toEqual([]);
});

it("refuses after the login changed, and does not show the new one what the old one had", async () => {
  const { card, list, offer, redeem, redeemed, signIn } = start();
  signIn(DEFAULT, "a");
  offer("a", "a2");
  await expect(redeem("g1")).rejects.toThrow(REFUSED);
  const shown = await card();
  signIn(DEFAULT, "c");
  await expect(redeem(shown)).rejects.toThrow(REFUSED);
  expect((await list()).accounts).toMatchObject([{ availableCount: 0 }]);
  expect(redeemed).toEqual([]);
  signIn(DEFAULT, "a", "a2");
  expect(await redeem(await card())).toBe("reset");
  expect(redeemed).toEqual(["a a2"]);
});

it("does not move an open dialog to the organization that signed in after it", async () => {
  const { card, offer, redeem, redeemed, signIn } = start();
  signIn(DEFAULT, "a");
  offer("a", "b");
  const dialog = await card();
  expect(dialog).not.toBe("g1");
  signIn(DEFAULT, "b");
  const other = await card();
  expect(other).not.toBe(dialog);
  await expect(redeem(dialog)).rejects.toThrow(REFUSED);
  expect(redeemed).toEqual([]);
  expect(await redeem(other)).toBe("reset");
  expect(redeemed).toEqual(["b b"]);
});

it("keeps a dialog valid while its login is read again, also if that fails", async () => {
  const { answers, card, list, offer, redeem, redeemed, signIn, wait } = start();
  signIn(DEFAULT, "a");
  offer("a");
  const dialog = await card();
  wait();
  expect(await card()).toBe(dialog);
  wait();
  answers["a"] = 503;
  expect((await list()).accounts).toEqual([]);
  expect(await redeem(dialog)).toBe("reset");
  expect(redeemed).toEqual(["a a"]);
});

it("tells the client no path or content of a file it cannot read", async () => {
  const { card, files, list, offer, redeem, signIn } = start();
  signIn(DEFAULT, "a");
  offer("a");
  const shown = await card();
  files[join(DEFAULT, ".credentials.json")] = '{"accessToken":sk-secret';
  await expect(redeem(shown)).rejects.toThrow(/^Claude could not redeem the reset\.$/);
  expect(await list()).toMatchObject({
    accounts: [],
    errors: ["Could not read the resets of a Claude login. See the daemon log."],
  });
});
