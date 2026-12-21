import type { PluginHostSummary } from "@getpaseo/plugin/client";
import { createContext, useContext } from "react";
import type { input, output, ZodType } from "zod";
import type { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import type { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { UsageSummary, UsageSummaryInput } from "../shared/contracts/usage.js";
import type { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import type { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import type { LimitsReader } from "./limitsReader.js";
import type { SettingsTransport } from "./settingsApi.js";

/** One RPC as a plain call, typed by its contract's schemas. */
export type RpcCall<Contract extends { readonly input: ZodType; readonly output: ZodType }> = (
  input: input<Contract["input"]>,
) => Promise<output<Contract["output"]>>;

/**
 * Everything the Usage screen and its settings read or write. Inside Paseo it is the plugin's
 * RPCs on the screen's host; a page that embeds the screen elsewhere (a self-hosted hub) supplies
 * its own. Components reached from `publicUi.ts` read data only through this.
 */
export interface UsageBackend {
  /** Machines to read; null reads only the screen's host. */
  readonly machines: readonly PluginHostSummary[] | null;
  readonly summarize: (serverId: string, input: UsageSummaryInput) => Promise<UsageSummary>;
  /** Undefined when the host cannot report limits. */
  readonly readLimits: LimitsReader | undefined;
  readonly listResetCredits: RpcCall<typeof listResetCredits>;
  readonly redeemResetCredit: RpcCall<typeof redeemResetCredit>;
  readonly listClaudeLogins: RpcCall<typeof listClaudeLoginLimits>;
  readonly listAntigravityLogins: RpcCall<typeof listAntigravityLoginLimits>;
  readonly readQuotaHistory: RpcCall<typeof getQuotaHistory>;
  readonly recordQuotaSnapshots: RpcCall<typeof recordQuotaSnapshots>;
  readonly settings: {
    readonly history: SettingsTransport;
    readonly limits: SettingsTransport;
    readonly prices: SettingsTransport;
  };
}

export const UsageBackendContext = createContext<UsageBackend | null>(null);

export function useUsageBackend(): UsageBackend {
  const backend = useContext(UsageBackendContext);
  if (!backend) throw new Error("The Usage screen needs a UsageBackendContext provider.");
  return backend;
}
