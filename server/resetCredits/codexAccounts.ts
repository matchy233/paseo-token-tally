// The Codex logins' reset credits: one app-server per CODEX_HOME, matched to accounts by email.
import { createHash, randomUUID } from "node:crypto";
import * as NodeFS from "node:fs/promises";

import type { AccountResetCredits } from "../../shared/contracts/resetCredits.js";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import { errorCode } from "../files.js";
import {
  CodexRefusal,
  readCodexAccount,
  readCodexLogin,
  redeemCodexResetCredit,
  type CodexReading,
  type CodexRpc,
} from "./codex.js";
import type { ResetCreditReader } from "./service.js";

const UNREADABLE = "A Codex login could not be read. See the daemon log.";

export interface CodexAccountsDeps {
  /** Every CODEX_HOME to read. Never one of an API-key provider: its login is not the one it uses. */
  readonly homes: (paseo?: ProviderConfigClient) => Promise<readonly string[]>;
  readonly redemptionHomes: (paseo?: ProviderConfigClient) => Promise<readonly string[]>;
  readonly open: (home: string) => Promise<CodexRpc>;
  readonly now: () => number;
  readonly log: (message: string) => void;
  readonly onQuotaSnapshots?: ((snapshots: readonly QuotaSnapshotInput[]) => void) | undefined;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Reading = CodexReading & { readonly home: string };
type Group = [Reading, ...Reading[]];

/** Homes signed in under one email, in home order; a missing email is its own group. */
function byEmail(readings: readonly Reading[]): Map<string | null, Group> {
  const groups = new Map<string | null, Group>();
  for (const reading of readings) {
    const email = reading.login.email?.toLowerCase() ?? null;
    const group = groups.get(email);
    if (group) group.push(reading);
    else groups.set(email, [reading]);
  }
  return groups;
}

/** Why a group's credits are not listed, when it has any to withhold. */
function withheldNotice(group: Group): string[] {
  if (!group.some((reading) => reading.credits?.availableCount)) return [];
  const { email } = group[0].login;
  return email === null
    ? ["A Codex login reports no email, so its resets are unavailable."]
    : [`Resets for ${email} are unavailable: more than one Codex login uses that email.`];
}

/** A directory that does not exist holds no login, and Codex refuses to start on one. */
async function existing(homes: readonly string[]): Promise<string[]> {
  const found = await Promise.all(
    homes.map((home) =>
      NodeFS.stat(home).then(
        () => home,
        (error: unknown) => (errorCode(error) === "ENOENT" ? null : home),
      ),
    ),
  );
  return found.filter((home) => home !== null);
}

/** Runs `use` on every home; a failure is logged with its path and left out of the answers. */
async function perHome<Value>(
  homes: readonly string[],
  log: (message: string) => void,
  use: (home: string) => Promise<Value>,
): Promise<{ readonly values: { home: string; value: Value }[]; readonly failed: number }> {
  const settled = await Promise.all(
    homes.map(async (home) => {
      try {
        return { home, value: await use(home) };
      } catch (error) {
        log(`Reading the Codex login in ${home} failed: ${errorText(error)}`);
        return null;
      }
    }),
  );
  const values = settled.filter((entry) => entry !== null);
  return { values, failed: homes.length - values.length };
}

export function createCodexAccounts(deps: CodexAccountsDeps): ResetCreditReader {
  // Two clients may have listed different workspaces under one email. Bind each choice to
  // its original login without sending local paths or workspace IDs to clients.
  const session = randomUUID();
  function choiceId(home: string, email: string, accountId: string): string {
    return createHash("sha256")
      .update(JSON.stringify([session, home, email, accountId]))
      .digest("hex");
  }

  /** The one home signed in as `email`; refuses whenever that cannot be proven. */
  async function homeSignedInAs(
    email: string,
    paseo: ProviderConfigClient | undefined,
  ): Promise<string> {
    const folders = await deps.redemptionHomes(paseo).catch((error: unknown) => {
      deps.log(`Checking Codex sign-ins failed: ${errorText(error)}`);
      throw new CodexRefusal("Nothing was spent. Check the Paseo and ZeroSub account settings.");
    });
    const homes = await existing(folders);
    const { values, failed } = await perHome(homes, deps.log, (home) =>
      readCodexLogin(() => deps.open(home)),
    );
    // An unread login could share the email, so the match would not be provably unique.
    if (failed > 0) throw new CodexRefusal("Nothing was spent: a Codex login could not be read.");
    const [match, ...others] = values.filter(
      (entry) => entry.value?.email?.toLowerCase() === email,
    );
    if (!match) throw new CodexRefusal(`No Codex login is signed in as ${email}.`);
    if (others.length > 0) {
      throw new CodexRefusal(`More than one Codex login uses ${email}. Nothing was spent.`);
    }
    return match.home;
  }

  return {
    async read(paseo) {
      const homes = await existing(await deps.homes(paseo));
      const { values, failed } = await perHome(homes, deps.log, (home) =>
        readCodexAccount(() => deps.open(home), deps.now()),
      );
      if (homes.length > 0 && failed === homes.length) throw new Error(UNREADABLE);

      const errors = failed > 0 ? [UNREADABLE] : [];
      const readings: Reading[] = [];
      for (const { home, value } of values) {
        if (!value) continue;
        readings.push({ ...value, home });
        if (value.failure === undefined) continue;
        deps.log(`Reading the limits in ${home} failed: ${errorText(value.failure)}`);
        const owner = value.login.email ?? "a Codex login";
        errors.push(`Could not read the resets of ${owner}. See the daemon log.`);
      }

      const accounts: AccountResetCredits[] = [];
      const notices: string[] = [];
      const snapshots: QuotaSnapshotInput[] = [];
      for (const [email, group] of byEmail(readings)) {
        const [{ home, credits, accountId, snapshots: first }] = group;
        // History is keyed by email, so only the first home with one may write to it.
        snapshots.push(...first);
        if (email === null || group.length > 1) {
          notices.push(...withheldNotice(group));
        } else if (!accountId?.trim()) {
          if (credits?.availableCount) {
            notices.push(
              `Resets for ${email} are unavailable because Codex did not return a workspace ID.`,
            );
          }
        } else if (credits) {
          const creditId = choiceId(home, email, accountId);
          accounts.push({
            ...credits,
            options: credits.options.map((item) => ({ ...item, creditId })),
          });
        }
      }
      if (snapshots.length > 0) deps.onQuotaSnapshots?.(snapshots);
      return { accounts, errors, notices };
    },

    async use(email, creditId, requestId, paseo) {
      const wanted = email?.trim().toLowerCase();
      if (!wanted)
        throw new CodexRefusal("This Codex login has no email, so it cannot be matched.");
      try {
        const home = await homeSignedInAs(wanted, paseo);
        return await redeemCodexResetCredit(() => deps.open(home), requestId, {
          email: wanted,
          matchesWorkspace: (accountId) => creditId === choiceId(home, wanted, accountId),
        });
      } catch (error) {
        if (error instanceof CodexRefusal) throw error;
        deps.log(`Redeeming a Codex reset failed: ${errorText(error)}`);
        throw new Error("Codex could not redeem the reset. See the daemon log.");
      }
    },
  };
}
