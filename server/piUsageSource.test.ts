import { expect, it } from "vitest";
import { tempFolder } from "./files.fixtures.js";
import { createPiUsageSource, discoverPiBalances, fetchPiBalance } from "./piUsageSource.js";

const everywhere = { kind: "global" } as const;
const key = (value: string) => ({ type: "api_key", key: value });
const piWith = async (auth: object) => ({
  PI_CODING_AGENT_DIR: await tempFolder({ "auth.json": auth }),
});

it("finds the keys whose provider tells a balance, and shows it", async () => {
  const environment = await piWith({
    deepseek: key("ds"),
    "moonshotai-cn": key("ms"),
    anthropic: { type: "oauth", access: "x" },
  });
  const found = await discoverPiBalances(everywhere, environment);
  expect(found.map((one) => one.key)).toEqual(["deepseek", "moonshotai-cn"]);

  const yuan = { currency: "CNY", total_balance: "110.00" };
  const deepseek = {
    is_available: true,
    balance_infos: [{ ...yuan, granted_balance: "10.00", topped_up_balance: "100.00" }],
  };
  const moonshot = { data: { available_balance: 0, cash_balance: 0, voucher_balance: 0 } };
  for (const [provider, answer, value, tone] of [
    ["deepseek", deepseek, "¥110.00", "ok"],
    ["moonshotai-cn", moonshot, "¥0.00", "danger"],
  ] as const) {
    const fetchApi = async () => Response.json(answer);
    expect(await fetchPiBalance({ provider }, fetchApi, environment)).toMatchObject({
      status: "available",
      details: expect.arrayContaining([{ id: "balance:CNY", label: "Balance", value, tone }]),
    });
  }
});

it("asks nobody with a key a command would print, and says when a key is refused", async () => {
  const environment = await piWith({
    deepseek: key("!op read op://dev/deepseek/key"),
    "moonshotai-cn": key("expired"),
  });
  const refuse = async () => new Response("unauthorized", { status: 401 });
  expect(await fetchPiBalance({ provider: "deepseek" }, refuse, environment)).toMatchObject({
    status: "unavailable",
    problem: { kind: "no_quota" },
  });
  expect(await fetchPiBalance({ provider: "moonshotai-cn" }, refuse, environment)).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401 },
  });
});

it("reads nothing while the user has it turned off", async () => {
  const source = createPiUsageSource({ isEnabled: () => false });
  expect(source.id).toBe("token-tally-pi");
  expect(await source.discover(everywhere)).toEqual([]);
  expect(await source.fetch({ provider: "deepseek" })).toMatchObject({ status: "unavailable" });
});
