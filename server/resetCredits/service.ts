import type {
  AccountResetCredits,
  ResetCreditOutcome,
  ResetCreditProvider,
  listResetCredits,
  redeemResetCredit,
} from "../../shared/resetCredits.js";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

/** Paseo's own Claude usage source polls the same endpoint, and a 429 there lasts tens of minutes. */
const FRESH_MS = 5 * 60_000;
const PROVIDER_NAMES: Record<ResetCreditProvider, string> = { claude: "Claude", codex: "Codex" };

export interface ResetCreditReader {
  /** The banked resets of the login on this daemon; undefined when there is none to read. */
  read(): Promise<AccountResetCredits | undefined>;
  use(creditId: string | null, requestId: string): Promise<ResetCreditOutcome>;
}

export type ResetCreditReaders = Record<ResetCreditProvider, ResetCreditReader>;

interface Reading {
  readonly at: number;
  readonly account: AccountResetCredits | undefined;
}

export function createResetCreditService(deps: {
  readonly readers: ResetCreditReaders;
  readonly now: () => number;
  readonly log: (message: string) => void;
}) {
  const providers = Object.keys(deps.readers) as ResetCreditProvider[];
  const readings = new Map<ResetCreditProvider, Reading>();
  // One redemption per provider at a time: two clicks must not race to spend two credits.
  const redemptions = new Map<ResetCreditProvider, Promise<unknown>>();

  async function readProvider(provider: ResetCreditProvider): Promise<string | null> {
    const last = readings.get(provider);
    if (last && deps.now() - last.at < FRESH_MS) return null;
    try {
      readings.set(provider, { at: deps.now(), account: await deps.readers[provider].read() });
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`Reading ${PROVIDER_NAMES[provider]} reset credits failed: ${message}`);
      // Keep the last good answer, but wait out the freshness window before asking again.
      readings.set(provider, { at: deps.now(), account: last?.account });
      return `${PROVIDER_NAMES[provider]}: ${message}`;
    }
  }

  async function list(): Promise<RpcOutput<typeof listResetCredits>> {
    const errors = await Promise.all(providers.map(readProvider));
    return {
      accounts: providers.flatMap((provider) => readings.get(provider)?.account ?? []),
      errors: errors.filter((error): error is string => error !== null),
    };
  }

  function use(
    input: RpcInput<typeof redeemResetCredit>,
  ): Promise<RpcOutput<typeof redeemResetCredit>> {
    const previous = redemptions.get(input.provider) ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(async () => {
        try {
          return {
            outcome: await deps.readers[input.provider].use(input.creditId, input.requestId),
          };
        } finally {
          readings.delete(input.provider);
        }
      });
    redemptions.set(input.provider, run);
    return run;
  }

  return { list, use };
}
