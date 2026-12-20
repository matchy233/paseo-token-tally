import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { createPiUsageSource, discoverPiBalances, fetchPiBalance } from "./piUsageSource.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function piHome(auth: unknown): Promise<NodeJS.ProcessEnv> {
  const dir = await mkdtemp(join(tmpdir(), "pi-usage-"));
  tempDirs.push(dir);
  await writeFile(join(dir, "auth.json"), JSON.stringify(auth));
  return { PI_CODING_AGENT_DIR: dir };
}

const globalScope = { kind: "global" } as const;

test("discovers API-key logins that have a balance endpoint", async () => {
  const env = await piHome({
    deepseek: { type: "api_key", key: "ds-key" },
    "moonshotai-cn": { type: "api_key", key: "ms-key" },
    anthropic: { type: "oauth", access: "x" },
    openai: { type: "api_key", key: "ignored" },
  });
  expect(await discoverPiBalances(globalScope, env)).toEqual([
    {
      key: "deepseek",
      label: "DeepSeek",
      harness: "Pi",
      provider: "pi",
      input: { provider: "deepseek" },
    },
    {
      key: "moonshotai-cn",
      label: "Moonshot (CN)",
      harness: "Pi",
      provider: "pi",
      input: { provider: "moonshotai-cn" },
    },
  ]);
  expect(
    await discoverPiBalances({ kind: "session", provider: "pi", env: {}, offline: false }, env),
  ).toEqual([]);
});

test("returns empty list when Pi auth file is missing", async () => {
  expect(
    await discoverPiBalances(globalScope, { PI_CODING_AGENT_DIR: join(tmpdir(), "no-such-pi-dir") }),
  ).toEqual([]);
});

test("reports DeepSeek balances per currency", async () => {
  const env = await piHome({ deepseek: { type: "api_key", key: "ds-key" } });
  const report = await fetchPiBalance(
    { provider: "deepseek" },
    async (url, init) => {
      expect(url).toBe("https://api.deepseek.com/user/balance");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer ds-key");
      return Response.json({
        is_available: true,
        balance_infos: [
          {
            currency: "CNY",
            total_balance: "110.00",
            granted_balance: "10.00",
            topped_up_balance: "100.00",
          },
        ],
      });
    },
    env,
  );
  expect(report).toEqual({
    status: "available",
    windows: [],
    details: [
      { id: "balance:CNY", label: "Balance", value: "¥110.00", tone: "ok" },
      { id: "granted:CNY", label: "Granted", value: "¥10.00" },
      { id: "topped_up:CNY", label: "Topped up", value: "¥100.00" },
    ],
  });
});

test("reports Moonshot CN and global balances with zero balance flagged danger", async () => {
  const env = await piHome({
    "moonshotai-cn": { type: "api_key", key: "ms-cn" },
    moonshotai: { type: "api_key", key: "ms-us" },
  });
  const cnReport = await fetchPiBalance(
    { provider: "moonshotai-cn" },
    async (url) => {
      expect(url).toBe("https://api.moonshot.cn/v1/users/me/balance");
      return Response.json({
        data: { available_balance: 25.5, cash_balance: 20, voucher_balance: 5.5 },
      });
    },
    env,
  );
  expect(cnReport).toEqual({
    status: "available",
    windows: [],
    details: [
      { id: "balance:CNY", label: "Balance", value: "¥25.50", tone: "ok" },
      { id: "cash:CNY", label: "Cash", value: "¥20.00" },
      { id: "voucher:CNY", label: "Voucher", value: "¥5.50" },
    ],
  });

  const usReport = await fetchPiBalance(
    { provider: "moonshotai" },
    async (url) => {
      expect(url).toBe("https://api.moonshot.ai/v1/users/me/balance");
      return Response.json({
        data: { available_balance: 0, cash_balance: 0, voucher_balance: 0 },
      });
    },
    env,
  );
  expect(usReport).toEqual({
    status: "available",
    windows: [],
    details: [
      { id: "balance:USD", label: "Balance", value: "$0.00", tone: "danger" },
      { id: "cash:USD", label: "Cash", value: "$0.00" },
      { id: "voucher:USD", label: "Voucher", value: "$0.00" },
    ],
  });
});

test("skips command-backed keys and marks rejected keys unavailable", async () => {
  const env = await piHome({
    deepseek: { type: "api_key", key: "!op read op://dev/deepseek/key" },
    "moonshotai-cn": { type: "api_key", key: "expired" },
  });
  const cmdReport = await fetchPiBalance(
    { provider: "deepseek" },
    async () => {
      throw new Error("should not fetch");
    },
    env,
  );
  expect(cmdReport).toEqual({
    status: "unavailable",
    problem: {
      kind: "no_quota",
      detail: "Pi gets the DeepSeek key from a command, so Paseo cannot check the balance.",
    },
  });

  const rejected = await fetchPiBalance(
    { provider: "moonshotai-cn" },
    async () => new Response("unauthorized", { status: 401 }),
    env,
  );
  expect(rejected).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401 },
  });
});

test("createPiUsageSource skips discovery and fetch when disabled", async () => {
  const source = createPiUsageSource({ isEnabled: () => false });
  expect(source.id).toBe("token-tally-pi");
  expect(await source.discover(globalScope)).toEqual([]);
  expect(await source.fetch({ provider: "deepseek" })).toEqual({
    status: "unavailable",
    problem: {
      kind: "no_quota",
      detail: "Pi API-key balance checking is disabled in Token Tally settings.",
    },
  });
});
