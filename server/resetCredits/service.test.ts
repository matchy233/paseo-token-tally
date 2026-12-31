import { expect, it, vi } from "vitest";
import type {
  AccountResetCredits,
  ResetCreditOutcome,
  ResetCreditProvider,
} from "../../shared/contracts/resetCredits.js";
import { createResetCreditService } from "./service.js";

const MINUTE = 60_000;
const account = (provider: ResetCreditProvider, availableCount: number): AccountResetCredits => ({
  provider,
  email: `${provider}@example.com`,
  availableCount,
  options: [],
});

function start() {
  let now = 1_000_000;
  const reader = (provider: ResetCreditProvider) => ({
    read: vi.fn(async () => [account(provider, 1)]),
    use: vi.fn(async (): Promise<ResetCreditOutcome> => "reset"),
  });
  const readers = { claude: reader("claude"), codex: reader("codex") };
  const service = createResetCreditService({ readers, now: () => now, log: () => {} });
  const both = [account("claude", 1), account("codex", 1)];
  return { ...readers, ...service, both, advance: (ms: number) => (now += ms) };
}

it("asks once in 5 minutes, and in 30 s after a failure, which keeps the last answer", async () => {
  const { advance, both, claude, codex, list } = start();
  const reads = () => [claude.read.mock.calls.length, codex.read.mock.calls.length];
  await list();
  advance(5 * MINUTE - 1);
  expect(await list()).toEqual({ accounts: both, errors: [] });
  expect(reads()).toEqual([1, 1]);
  advance(1);
  claude.read.mockRejectedValueOnce(new Error("429"));
  const failed = { accounts: both, errors: ["Claude: 429"] };
  expect(await list()).toEqual(failed);
  advance(29_999);
  expect(await list()).toEqual(failed);
  expect(reads()).toEqual([2, 2]);
  advance(1);
  expect(await list()).toEqual({ accounts: both, errors: [] });
  expect(reads()).toEqual([3, 2]);
});

it("shares a running read, but asks again after a redemption", async () => {
  const { codex, list, use } = start();
  const answers: ((availableCount: number) => void)[] = [];
  codex.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push((availableCount) => resolve([account("codex", availableCount)]));
      }),
  );
  const left = async (listed: ReturnType<typeof list>) =>
    (await listed).accounts.find(({ provider }) => provider === "codex")?.availableCount;
  const early = [left(list()), left(list())];
  expect(answers).toHaveLength(1);
  const input = { provider: "codex", email: null, creditId: null, requestId: "r1" } as const;
  await use(input);
  const late = left(list());
  expect(answers).toHaveLength(2);
  answers[1]!(0);
  expect(await late).toBe(0);
  answers[0]!(1);
  await Promise.all(early);
  expect(await left(list())).toBe(0);
  await use(input);
  const again = left(list());
  answers[2]!(3);
  expect(await again).toBe(3);
});

it("redeems one after the other, each with what the user chose", async () => {
  const { claude, use } = start();
  let settle!: (outcome: ResetCreditOutcome) => void;
  claude.use.mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)));
  const chosen = { provider: "claude", email: "claude@example.com", creditId: "g1" } as const;
  const uses = ["r1", "r2"].map((requestId) => use({ ...chosen, requestId }));
  await new Promise((resolve) => setImmediate(resolve));
  expect(claude.use.mock.calls).toEqual([["claude@example.com", "g1", "r1", undefined]]);
  settle("noCredit");
  expect(await Promise.all(uses)).toEqual([{ outcome: "noCredit" }, { outcome: "reset" }]);
  expect(claude.use).toHaveBeenLastCalledWith("claude@example.com", "g1", "r2", undefined);
});
