import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";

import { codexEnv, connectCodexRpc, readCodexQuotaSnapshot } from "./codex.js";
import { createCodexAccounts } from "./codexAccounts.js";

/** What the synthetic app-server answers for one Codex home. */
interface Login {
  type?: string;
  email?: string | null;
  accountId?: string;
  credits?: number;
  fails?: "account/read" | "account/rateLimits/read" | "account/rateLimitResetCredit/consume";
}

const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tt-codex-accounts-"));
afterAll(() => NodeFS.rmSync(root, { recursive: true, force: true }));
let cases = 0;

function setup(logins: Record<string, Login>) {
  const dir = NodePath.join(root, `private-home-${++cases}`);
  const homes = Object.keys(logins).map((name) => NodePath.join(dir, name));
  for (const home of homes) NodeFS.mkdirSync(home, { recursive: true });
  const connections: { home: string; methods: string[] }[] = [];
  const snapshotted: string[] = [];
  const logged: string[] = [];
  let beforeOpen = (_home: string) => {};
  const open = async (home: string) => {
    beforeOpen(home);
    const login = logins[NodePath.basename(home)]!;
    const connection = { home: NodePath.basename(home), methods: [] as string[] };
    connections.push(connection);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.on("data", (chunk) => {
      const { id, method } = JSON.parse(String(chunk));
      if (id === undefined) return;
      connection.methods.push(method);
      if (login.fails === method) {
        const message = `cannot open ${home}/auth.json`;
        stdout.write(`${JSON.stringify({ id, error: { message } })}\n`);
        return;
      }
      const results: Record<string, unknown> = {
        "account/read": {
          account:
            login.email === undefined && !login.type
              ? null
              : { type: login.type ?? "chatgpt", email: login.email, planType: "plus" },
        },
        "account/rateLimits/read": {
          accountId: login.accountId,
          rateLimits: {
            primary: { usedPercent: login.credits ?? 0, windowDurationMins: 300 },
          },
          rateLimitResetCredits: { availableCount: login.credits ?? 0 },
        },
        "account/rateLimitResetCredit/consume": { outcome: "reset" },
      };
      stdout.write(`${JSON.stringify({ id, result: results[method] ?? {} })}\n`);
    });
    return connectCodexRpc({ stdin, stdout });
  };
  const directories = async () => [...homes, NodePath.join(dir, "never-signed-in")];
  const accounts = createCodexAccounts({
    homes: directories,
    redemptionHomes: directories,
    now: () => 0,
    log: (message) => logged.push(message),
    onQuotaSnapshots: (snapshots) =>
      snapshotted.push(...snapshots.map((s) => `${s.accountKey}:${s.usedPct}`)),
    open,
  });
  const consumed = () =>
    connections.filter((c) => c.methods.includes("account/rateLimitResetCredit/consume"));
  return {
    accounts,
    open: (name: string) => () => open(NodePath.join(dir, name)),
    connections,
    consumed,
    snapshotted,
    logged,
    dir,
    onOpen: (hook: typeof beforeOpen) => (beforeOpen = hook),
  };
}

async function listCredits(accounts: ReturnType<typeof setup>["accounts"]) {
  const result = await accounts.read();
  const listed = Array.isArray(result) ? result : result.accounts;
  return {
    result,
    redeem: (email: string | null) => {
      const chosen = listed.find((entry) => entry.email?.toLowerCase() === email?.toLowerCase());
      return accounts.use(email, chosen?.options[0]?.creditId ?? null, "req-1");
    },
  };
}

describe("Codex reset credits across logins", () => {
  it("lists each ChatGPT login and spends only on the home signed in to the chosen email", async () => {
    const { accounts, consumed, snapshotted } = setup({
      default: { email: "a@example.com", accountId: "acct-a", credits: 1 },
      work: { email: "b@example.com", accountId: "acct-b", credits: 2 },
      keyed: { type: "apiKey" },
      empty: {},
    });

    const { result, redeem } = await listCredits(accounts);
    expect(result).toMatchObject({
      accounts: [
        { email: "a@example.com", availableCount: 1 },
        { email: "b@example.com", availableCount: 2 },
      ],
      errors: [],
      notices: [],
    });
    expect(snapshotted).toEqual(["a@example.com:1", "b@example.com:2"]);

    expect(await redeem("B@example.com")).toBe("reset");
    expect(consumed()).toEqual([
      {
        home: "work",
        methods: [
          "initialize",
          "account/read",
          "account/rateLimits/read",
          "account/rateLimitResetCredit/consume",
        ],
      },
    ]);
  });

  it("withholds credits that no single home can be matched to", async () => {
    const { accounts, snapshotted } = setup({
      default: { email: "a@example.com", accountId: "acct-a", credits: 1 },
      copy: { email: "A@example.com", accountId: "acct-a2", credits: 3 },
      nameless: { email: null, credits: 1 },
    });

    const result = await accounts.read();

    expect(result).toMatchObject({ accounts: [], errors: [] });
    expect("notices" in result && result.notices).toEqual([
      "Resets for a@example.com are unavailable: more than one Codex login uses that email.",
      "A Codex login reports no email, so its resets are unavailable.",
    ]);
    // One history series per account: the first home's readings, never two interleaved.
    expect(snapshotted).toEqual(["a@example.com:1", "codex-local:1"]);
  });

  it.each([undefined, "  "])("keeps quota history but cannot spend without a workspace ID (%s)", async (accountId) => {
    const { accounts, consumed, snapshotted } = setup({
      default: { email: "a@example.com", accountId, credits: 1 },
    });
    const { result, redeem } = await listCredits(accounts);
    expect(result).toMatchObject({ accounts: [], notices: [expect.stringContaining("workspace ID")] });
    expect(snapshotted).toEqual(["a@example.com:1"]);
    await expect(redeem("a@example.com")).rejects.toThrow();
    expect(consumed()).toHaveLength(0);
  });

  it("keeps the readable logins when one home fails, without naming paths", async () => {
    const { accounts, logged, dir } = setup({
      default: { email: "a@example.com", accountId: "acct-a", credits: 1 },
      broken: { email: "b@example.com", fails: "account/read" },
      stale: { email: "c@example.com", fails: "account/rateLimits/read" },
    });

    const result = await accounts.read();

    expect(result).toMatchObject({
      accounts: [{ email: "a@example.com" }],
      errors: [
        "A Codex login could not be read. See the daemon log.",
        "Could not read the resets of c@example.com. See the daemon log.",
      ],
    });
    expect(JSON.stringify(result)).not.toContain(NodePath.basename(dir));
    expect(logged.join("\n")).toContain("broken");
  });

  it("fails the read when no home can be read, so the last answer is kept", async () => {
    const { accounts, dir } = setup({ default: { fails: "account/read" } });

    const failure = await accounts.read().catch((error: Error) => error.message);

    expect(failure).toBe("A Codex login could not be read. See the daemon log.");
    expect(failure).not.toContain(dir);
  });

  it.each<[string, Record<string, Login>, string | null, string]>([
    ["no email", { default: { email: null, credits: 1 } }, null, "no email"],
    [
      "an email no home is signed in to",
      { default: { email: "a@example.com" } },
      "gone@example.com",
      "No Codex login",
    ],
    [
      "an email two homes share",
      {
        default: { email: "a@example.com", accountId: "acct-a" },
        copy: { email: "a@example.com", accountId: "acct-a" },
      },
      "a@example.com",
      "More than one",
    ],
    [
      "a home whose account cannot be read",
      { default: { email: "a@example.com" }, broken: { fails: "account/read" } },
      "a@example.com",
      "could not be read",
    ],
    [
      "a consume the server rejects",
      { default: { email: "a@example.com", accountId: "acct-a", credits: 1, fails: "account/rateLimitResetCredit/consume" } },
      "a@example.com",
      "could not redeem",
    ],
  ])("refuses to redeem for %s", async (_name, logins, email, reason) => {
    const { accounts, consumed, dir } = setup(logins);

    const { redeem } = await listCredits(accounts);
    const failure = await redeem(email).catch((error: Error) => error.message);

    expect(failure).toContain(reason);
    expect(failure).not.toContain(NodePath.basename(dir));
    expect(consumed()).toHaveLength(reason === "could not redeem" ? 1 : 0);
  });

  it.each<[string, Login]>([
    ["email", { email: "b@example.com", accountId: "acct-a" }],
    ["workspace", { email: "a@example.com", accountId: "acct-team" }],
    ["account id, which is now missing", { email: "a@example.com" }],
  ])("does not spend when the listed login changed its %s", async (_name, next) => {
    const login: Login = { email: "a@example.com", accountId: "acct-a", credits: 1 };
    const { accounts, consumed, connections, onOpen } = setup({ default: login });
    const { redeem } = await listCredits(accounts);
    const listed = connections.length;
    // The switch lands after the matching scan and before the consuming connection starts.
    onOpen(() => {
      if (connections.length > listed) Object.assign(login, { accountId: undefined }, next);
    });

    await expect(redeem("a@example.com")).rejects.toThrow("login changed");
    expect(consumed()).toEqual([]);
  });

  it("refuses an old card after another client lists a new workspace under the same email", async () => {
    const login = { email: "a@example.com", accountId: "personal", credits: 1 };
    const { accounts, consumed } = setup({ default: login });
    const oldCard = await listCredits(accounts);
    login.accountId = "team";
    await accounts.read();

    await expect(oldCard.redeem(login.email)).rejects.toThrow("login changed");
    expect(consumed()).toEqual([]);
  });

  it("keeps the library's one-login reading: credits and windows, or the failure", async () => {
    const { open } = setup({
      default: { email: "a@example.com", credits: 2 },
      keyed: { type: "apiKey" },
      stale: { email: "c@example.com", fails: "account/rateLimits/read" },
    });

    expect(await readCodexQuotaSnapshot(open("default"), 0)).toMatchObject({
      credits: { availableCount: 2 },
      snapshots: [{ accountKey: "a@example.com" }],
    });
    expect(await readCodexQuotaSnapshot(open("keyed"), 0)).toEqual({ snapshots: [] });
    await expect(readCodexQuotaSnapshot(open("stale"), 0)).rejects.toThrow("cannot open");
  });

  it("keeps inherited credentials and another CODEX_HOME away from the app-server", () => {
    expect(
      codexEnv(
        {
          PATH: "/bin",
          Codex_Home: "/elsewhere",
          OPENAI_API_KEY: "k",
          openai_base_url: "u",
          CODEX_API_KEY: "k",
          CODEX_ACCESS_TOKEN: "t",
        },
        "/homes/work",
      ),
    ).toEqual({ PATH: "/bin", CODEX_HOME: "/homes/work" });
  });
});
