import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { tempFolder } from "../files.fixtures.js";
import { createCodexAccounts } from "./codexAccounts.js";
import { type CodexLogin, openCodex, REDEEM } from "./codex.fixtures.js";

const A = "a@example.com";
const signedIn = { email: A, accountId: "acct-a", credits: 1 };

/** Homes named after their keys. One more has never been signed in to. */
async function start(logins: Record<string, CodexLogin>) {
  const folder = await tempFolder(
    Object.fromEntries(Object.keys(logins).map((name) => [`${name}/.keep`, ""])),
  );
  const homes = async () =>
    [...Object.keys(logins), "never-used"].map((name) => join(folder, name));
  const connections: { home: string; methods: string[] }[] = [];
  const recorded: string[] = [];
  const logged: string[] = [];
  const accounts = createCodexAccounts({
    homes,
    redemptionHomes: homes,
    now: () => 0,
    log: (message) => logged.push(message),
    onQuotaSnapshots: (snapshots) =>
      recorded.push(...snapshots.map((one) => `${one.accountKey}:${one.usedPct}`)),
    async open(path) {
      const home = basename(path);
      const methods: string[] = [];
      connections.push({ home, methods });
      return openCodex(logins[home]!, path, methods);
    },
  });
  /** Lists the resets, and gives what a click on the one of `email` does. */
  async function list() {
    const result = await accounts.read();
    const listed = Array.isArray(result) ? result : result.accounts;
    const redeem = (email: string | null) => {
      const chosen = listed.find((one) => one.email?.toLowerCase() === email?.toLowerCase());
      return accounts.use(email, chosen?.options[0]?.creditId ?? null, "r1");
    };
    return { result, redeem };
  }
  const redeemed = () => connections.filter(({ methods }) => methods.includes(REDEEM));
  return { folder, list, redeemed, connections, recorded, logged };
}

const messageOf = (failure: Promise<unknown>) =>
  failure.then(String, (error: Error) => error.message);

it("lists each ChatGPT login and spends only in the home of the chosen one", async () => {
  const { list, recorded, redeemed } = await start({
    default: signedIn,
    work: { email: "b@example.com", accountId: "acct-b", credits: 2 },
    keyed: { type: "apiKey" },
    empty: {},
  });
  const { result, redeem } = await list();
  expect(result).toMatchObject({
    accounts: [
      { email: A, availableCount: 1 },
      { email: "b@example.com", availableCount: 2 },
    ],
    errors: [],
    notices: [],
  });
  expect(recorded).toEqual([`${A}:1`, "b@example.com:2"]);
  expect(await redeem("B@example.com")).toBe("reset");
  const methods = ["initialize", "account/read", "account/rateLimits/read", REDEEM];
  expect(redeemed()).toEqual([{ home: "work", methods }]);
});

it("offers nothing that it could not find one home for", async () => {
  const { list, recorded } = await start({
    default: signedIn,
    copy: { email: "A@example.com", accountId: "acct-a2", credits: 3 },
    nameless: { email: null, credits: 1 },
  });
  expect((await list()).result).toEqual({
    accounts: [],
    errors: [],
    notices: [
      "Resets for a@example.com are unavailable: more than one Codex login uses that email.",
      "A Codex login reports no email, so its resets are unavailable.",
    ],
  });
  // The first home speaks for an account, as two of them would take turns in its history.
  expect(recorded).toEqual([`${A}:1`, "codex-local:1"]);
});

it.each([undefined, "  "])(
  "spends nothing of an account with the workspace %j",
  async (accountId) => {
    const { list, recorded, redeemed } = await start({ default: { ...signedIn, accountId } });
    const { result, redeem } = await list();
    expect(result).toMatchObject({
      accounts: [],
      notices: [expect.stringContaining("workspace ID")],
    });
    expect(recorded).toEqual([`${A}:1`]);
    await expect(redeem(A)).rejects.toThrow();
    expect(redeemed()).toEqual([]);
  },
);

it("lists the logins it can read, and names no folder for the others", async () => {
  const { folder, list, logged } = await start({
    default: signedIn,
    broken: { email: "b@example.com", fails: "account/read" },
    stale: { email: "c@example.com", fails: "account/rateLimits/read" },
  });
  const { result } = await list();
  expect(result).toMatchObject({
    accounts: [{ email: A }],
    errors: [
      "A Codex login could not be read. See the daemon log.",
      "Could not read the resets of c@example.com. See the daemon log.",
    ],
  });
  expect(JSON.stringify(result)).not.toContain(basename(folder));
  expect(logged.join("\n")).toContain("broken");
});

it("fails if it can read no login, so that the last answer stays", async () => {
  const { list } = await start({ default: { fails: "account/read" } });
  await expect(list()).rejects.toThrow(/^A Codex login could not be read\. See the daemon log\.$/);
});

it.each<[string, Record<string, CodexLogin>, string | null, string]>([
  ["no email", { default: { email: null, credits: 1 } }, null, "no email"],
  ["an unknown email", { default: { email: A } }, "gone@example.com", "No Codex login"],
  ["an email of two homes", { default: signedIn, copy: signedIn }, A, "More than one"],
  [
    "an email while another home cannot be read",
    { default: { email: A }, broken: { fails: "account/read" } },
    A,
    "could not be read",
  ],
  ["a reset Codex refuses", { default: { ...signedIn, fails: REDEEM } }, A, "could not redeem"],
])("refuses to redeem for %s", async (_, logins, email, reason) => {
  const { folder, list, redeemed } = await start(logins);
  const message = await messageOf((await list()).redeem(email));
  expect(message).toContain(reason);
  expect(message).not.toContain(basename(folder));
  expect(redeemed()).toHaveLength(reason === "could not redeem" ? 1 : 0);
});

it.each<[string, CodexLogin]>([
  ["email", { ...signedIn, email: "b@example.com" }],
  ["workspace", { ...signedIn, accountId: "acct-team" }],
  ["workspace, which is missing now", { ...signedIn, accountId: undefined }],
])("spends nothing when the login changed its %s just before", async (_, changed) => {
  const logins: Record<string, CodexLogin> = { default: signedIn };
  const { connections, list, redeemed } = await start(logins);
  const { redeem } = await list();
  // The home is looked up with the old login. Only the connection that would spend has the new one.
  const listed = connections.length;
  Object.defineProperty(logins, "default", {
    get: () => (connections.length > listed + 1 ? changed : signedIn),
    enumerable: true,
  });
  await expect(redeem(A)).rejects.toThrow("login changed");
  expect(redeemed()).toEqual([]);
});

it("refuses a card from before another client listed a new workspace of that email", async () => {
  const logins: Record<string, CodexLogin> = { default: signedIn };
  const { list, redeemed } = await start(logins);
  const { redeem } = await list();
  logins["default"] = { ...signedIn, accountId: "team" };
  await list();
  await expect(redeem(A)).rejects.toThrow("login changed");
  expect(redeemed()).toEqual([]);
});
