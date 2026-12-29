import {
  RESET_CREDITS_FRESH_MS,
  type AccountResetCredits,
  type ResetCreditOutcome,
  type ResetCreditProvider,
} from "../../shared/contracts/resetCredits.js";
import type { listResetCredits, redeemResetCredit } from "../../shared/resetCredits.js";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { ProviderConfigClient } from "../claudeHomes.js";

/** Paseo's own Claude usage source polls the same endpoint, and a 429 there lasts tens of minutes. */
export const FRESH_MS = RESET_CREDITS_FRESH_MS;
export const ERROR_RETRY_MS = 30_000;
const PROVIDER_NAMES: Record<ResetCreditProvider, string> = { claude: "Claude", codex: "Codex" };

export type ResetCreditReadResult =
  | AccountResetCredits[]
  | {
      readonly accounts: AccountResetCredits[];
      readonly errors?: readonly string[];
      /** Shown like errors, but a re-read would not change them, so they keep the full cache time. */
      readonly notices?: readonly string[];
    };

export interface ResetCreditReader {
  /** The banked resets of every login this daemon can read; empty when there is none. */
  read(paseo?: ProviderConfigClient): Promise<ResetCreditReadResult>;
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
  readonly errors: readonly string[];
  readonly notices: readonly string[];
}

function normalizeReadResult(
  provider: ResetCreditProvider,
  raw: ResetCreditReadResult,
): Omit<Reading, "at"> {
  if (Array.isArray(raw)) return { accounts: raw, errors: [], notices: [] };
  const prefix = `${PROVIDER_NAMES[provider]}: `;
  const named = (messages: readonly string[] = []) =>
    messages.map((message) => (message.startsWith(prefix) ? message : `${prefix}${message}`));
  return { accounts: raw.accounts, errors: named(raw.errors), notices: named(raw.notices) };
}

export function createResetCreditService(deps: {
  readonly readers: ResetCreditReaders;
  readonly now: () => number;
  readonly log: (message: string) => void;
}) {
  const providers = Object.keys(deps.readers) as ResetCreditProvider[];
  const readings = new Map<ResetCreditProvider, Reading>();
  const inflight = new Map<ResetCreditProvider, Promise<readonly string[]>>();
  const generation = new Map<ResetCreditProvider, number>();
  // One redemption per provider at a time: two clicks must not race to spend two credits.
  const redemptions = new Map<ResetCreditProvider, Promise<unknown>>();

  function invalidateProvider(provider: ResetCreditProvider): void {
    generation.set(provider, (generation.get(provider) ?? 0) + 1);
    readings.delete(provider);
    inflight.delete(provider);
  }

  function readProvider(
    provider: ResetCreditProvider,
    paseo: ProviderConfigClient | undefined,
  ): Promise<readonly string[]> {
    const last = readings.get(provider);
    const ttlMs = last && last.errors.length > 0 ? ERROR_RETRY_MS : FRESH_MS;
    if (last && deps.now() - last.at < ttlMs) {
      return Promise.resolve([...last.errors, ...last.notices]);
    }

    const active = inflight.get(provider);
    if (active) return active;

    const gen = generation.get(provider) ?? 0;
    let task!: Promise<readonly string[]>;
    task = (async (): Promise<readonly string[]> => {
      try {
        const result = normalizeReadResult(provider, await deps.readers[provider].read(paseo));
        for (const err of result.errors) {
          deps.log(`Reading ${PROVIDER_NAMES[provider]} reset credits partially failed: ${err}`);
        }
        if ((generation.get(provider) ?? 0) === gen) {
          readings.set(provider, { at: deps.now(), ...result });
        }
        return [...result.errors, ...result.notices];
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const formatted = `${PROVIDER_NAMES[provider]}: ${message}`;
        deps.log(`Reading ${PROVIDER_NAMES[provider]} reset credits failed: ${message}`);
        if ((generation.get(provider) ?? 0) === gen) {
          // Keep the last good answer, retry after a short backoff, and retain the error text.
          readings.set(provider, {
            at: deps.now(),
            accounts: last?.accounts ?? [],
            errors: [formatted],
            notices: [],
          });
        }
        return [formatted];
      } finally {
        if (inflight.get(provider) === task) inflight.delete(provider);
      }
    })();

    inflight.set(provider, task);
    return task;
  }

  async function list(
    paseo?: ProviderConfigClient,
    options?: { readonly enabledProviders?: ReadonlySet<ResetCreditProvider> },
  ): Promise<RpcOutput<typeof listResetCredits>> {
    const active = options?.enabledProviders
      ? providers.filter((provider) => options.enabledProviders!.has(provider))
      : providers;
    const errors = await Promise.all(active.map((provider) => readProvider(provider, paseo)));
    return {
      accounts: active.flatMap((provider) => readings.get(provider)?.accounts ?? []),
      errors: errors.flat(),
    };
  }

  function use(
    input: RpcInput<typeof redeemResetCredit>,
    paseo?: ProviderConfigClient,
  ): Promise<RpcOutput<typeof redeemResetCredit>> {
    const previous = redemptions.get(input.provider) ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(async () => {
        invalidateProvider(input.provider);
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
          invalidateProvider(input.provider);
        }
      });
    redemptions.set(input.provider, run);
    return run;
  }

  return { list, use };
}
