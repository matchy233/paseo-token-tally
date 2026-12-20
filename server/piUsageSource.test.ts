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

test("discovers balance-capable Pi API keys and reports DeepSeek and Moonshot balances", async () => {
  const env = await piHome({
    deepseek: { type: "api_key", key: "ds-key" },
    "moonshotai-cn": { type: "api_key", key: "ms-cn" },
    anthropic: { type: "oauth", access: "x" },
  });
  expect((await discoverPiBalances(globalScope, env)).map((d) => d.key)).toEqual([
    "deepseek",
    "moonshotai-cn",
  ]);

  const ds = await fetchPiBalance(
    { provider: "deepseek" },
    async () =>
      Response.json({
        is_available: true,
        balance_infos: [
          {
            currency: "CNY",
            total_balance: "110.00",
            granted_balance: "10.00",
            topped_up_balance: "100.00",
          },
        ],
      }),
    env,
  );
  expect(ds).toMatchObject({
    status: "available",
    details: expect.arrayContaining([{ id: "balance:CNY", label: "Balance", value: "¥110.00", tone: "ok" }]),
  });

  const ms = await fetchPiBalance(
    { provider: "moonshotai-cn" },
    async () =>
      Response.json({ data: { available_balance: 0, cash_balance: 0, voucher_balance: 0 } }),
    env,
  );
  expect(ms).toMatchObject({
    status: "available",
    details: expect.arrayContaining([{ id: "balance:CNY", label: "Balance", value: "¥0.00", tone: "danger" }]),
  });
});

test("skips command-backed keys, flags rejected keys, and stays disabled when opted out", async () => {
  const env = await piHome({
    deepseek: { type: "api_key", key: "!op read op://dev/deepseek/key" },
    "moonshotai-cn": { type: "api_key", key: "expired" },
  });
  expect(
    await fetchPiBalance({ provider: "deepseek" }, async () => {
      throw new Error("should not fetch");
    }, env),
  ).toMatchObject({ status: "unavailable", problem: { kind: "no_quota" } });

  expect(
    await fetchPiBalance(
      { provider: "moonshotai-cn" },
      async () => new Response("unauthorized", { status: 401 }),
      env,
    ),
  ).toEqual({ status: "unavailable", problem: { kind: "rejected", status: 401 } });

  const disabled = createPiUsageSource({ isEnabled: () => false });
  expect(disabled.id).toBe("token-tally-pi");
  expect(await disabled.discover(globalScope)).toEqual([]);
  expect(await disabled.fetch({ provider: "deepseek" })).toMatchObject({ status: "unavailable" });
});
