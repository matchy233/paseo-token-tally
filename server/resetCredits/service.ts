import type {
  AccountResetCredits,
  ResetCreditOutcome,
  ResetCreditProvider,
  listResetCredits,
  redeemResetCredit,
} from "../../shared/resetCredits.js";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { ProviderConfigClient } from "../claudeHomes.js";

/** Paseo's own Claude usage source polls the same endpoint, and a 429 there lasts tens of minutes. */
export const FRESH_MS = 5 * 60_000;
const PROVIDER_NAMES: Record<ResetCreditProvider, string> = { claude: "Claude", codex: "Codex" };

export interface ResetCreditReader {
  /** The banked resets of every login this daemon can read; empty when there is none. */
  read(paseo?: ProviderConfigClient): Promise<AccountResetCredits[]>;
  /** `email` names which login to spend from; null when the account has no email. */
  use(
    email: string | null,
    creditId: string | null,
    requestId: string,
    paseo?: ProviderConfigClient,
  ): Promise<ResetCreditOutcome>;
}

export type ResetCreditReaders = Record<ResetCreditProvider, ResetCreditReader>;

interface Reading {
  readonly at: number;
  readonly accounts: readonly AccountResetCredits[];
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

  async function readProvider(
    provider: ResetCreditProvider,
    paseo: ProviderConfigClient | undefined,
  ): Promise<string | null> {
    const last = readings.get(provider);
    if (last && deps.now() - last.at < FRESH_MS) return null;
    try {
      const accounts = await deps.readers[provider].read(paseo);
      readings.set(provider, { at: deps.now(), accounts });
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`Reading ${PROVIDER_NAMES[provider]} reset credits failed: ${message}`);
      // Keep the last good answer, but wait out the freshness window before asking again.
      readings.set(provider, { at: deps.now(), accounts: last?.accounts ?? [] });
      return `${PROVIDER_NAMES[provider]}: ${message}`;
    }
  }

  async function list(
    paseo?: ProviderConfigClient,
    allowed?: ReadonlySet<string>,
  ): Promise<RpcOutput<typeof listResetCredits>> {
    const visible = providers.filter((provider) => allowed === undefined || allowed.has(provider));
    const errors = await Promise.all(
      visible.map((provider) => readProvider(provider, paseo)),
    );
    return {
      accounts: visible.flatMap((provider) => readings.get(provider)?.accounts ?? []),
      errors: errors.filter((error): error is string => error !== null),
    };
  }

  function use(
    input: RpcInput<typeof redeemResetCredit>,
    paseo?: ProviderConfigClient,
    allowed?: ReadonlySet<string>,
  ): Promise<RpcOutput<typeof redeemResetCredit>> {
    if (allowed !== undefined && !allowed.has(input.provider)) {
      throw new Error(`${PROVIDER_NAMES[input.provider]} usage access is not allowed.`);
    }
    const previous = redemptions.get(input.provider) ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(async () => {
        try {
          return {
            outcome: await deps.readers[input.provider].use(
              input.email,
              input.creditId,
              input.requestId,
              paseo,
            ),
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
