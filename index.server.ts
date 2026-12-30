import type {
  PluginServerContext,
  PluginSettings,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import type { ZodType, output as ZodOutput } from "zod";
import { listAntigravityLoginLimits } from "./shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "./shared/claudeLimits.js";
import type { ResetCreditProvider } from "./shared/contracts/resetCredits.js";
import { historySettings } from "./shared/historySettings.js";
import { limitsSettings } from "./shared/limitsSettings.js";
import { priceSettings } from "./shared/priceSettings.js";
import { getQuotaHistory, recordQuotaSnapshots } from "./shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { createPiUsageSource } from "./server/piUsageSource.js";
import { createPassiveQuotaSampler } from "./server/quota/passiveSampler.js";
import { createQuotaHistoryService } from "./server/quota/service.js";
import { createDaemonAccountServices } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

/** Follows a setting. Its value is `undefined` while the file is unread, unreadable or invalid. */
function followSettings<Schema extends ZodType>(
  settings: PluginSettings<Schema>,
  onChange?: (values: ZodOutput<Schema> | undefined) => void,
) {
  let current: ZodOutput<Schema> | undefined;
  let isLoaded = false;
  function apply(state?: PluginSettingsState<Schema>): void {
    current = state?.status === "ready" ? state.values : undefined;
    isLoaded = true;
    onChange?.(current);
  }
  const stop = settings.subscribe(apply);
  const firstRead = settings
    .read()
    .catch(() => undefined)
    .then((state) => {
      if (!isLoaded) apply(state);
    });
  return {
    stop,
    firstRead,
    current: () => current,
    async read() {
      if (!isLoaded) await firstRead;
      return current;
    },
  };
}

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const historyFile = server.registerSettings(historySettings);
  const limitsFile = server.registerSettings(limitsSettings);

  const passiveSampler = createPassiveQuotaSampler({
    recordSnapshots: (snapshots) => quotaHistory.recordSnapshots(snapshots),
  });
  const history = followSettings(historyFile);
  const limits = followSettings(limitsFile, (settings) => {
    // Paseo releases a caller's event subscriptions as soon as its RPC returns.
    if (settings?.quotaHistoryEnabled) passiveSampler.attach(server.paseo);
    else passiveSampler.detach();
  });
  const quotaHistory = createQuotaHistoryService({
    paseo: server.paseo,
    isEnabled: () => limits.current()?.quotaHistoryEnabled === true,
    isPassiveCodexScanEnabled: () => limits.current()?.passiveCodexScan === true,
    // Never default to a destructive cutoff while history settings are unread or invalid.
    getRetentionDays: () => history.current()?.retentionDays ?? null,
    onStorageError: (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      console.warn(`Quota history storage error: ${detail}`);
    },
  });

  server.registerUsageSource(
    createPiUsageSource({
      isEnabled: async () => (await limits.read())?.piBalances === true,
    }),
  );

  const usage = createDaemonUsageService(
    server.dataDir,
    () => prices.read(),
    () => historyFile.read(),
  );
  // Warm passive Codex rollout history asynchronously at daemon boot so foreground chart reads
  // hit committed SQLite immediately without waiting on rollout directory scans.
  void Promise.all([limits.firstRead, history.firstRead]).then(() =>
    quotaHistory.warmPassiveScan(30),
  );
  const { resetCredits, claudeLimits, antigravityLimits } = createDaemonAccountServices({
    onQuotaSnapshots: (snapshots) => void quotaHistory.recordSnapshots(snapshots),
  });
  server.handle(getUsageSummary, (input, ctx) => usage.readSummary(input, ctx.paseo));
  server.handle(listResetCredits, async (_input, ctx) => {
    const settings = await limits.read();
    const enabled = new Set<ResetCreditProvider>(["claude"]);
    if (settings?.codexResetCredits) enabled.add("codex");
    const result = await resetCredits.list(ctx.paseo, { enabledProviders: enabled });
    if (settings?.quotaHistoryEnabled) {
      if (result.accounts.some((account) => account.provider === "codex")) {
        await quotaHistory.recheckCodexOwner();
      }
      quotaHistory.observeResetCredits(result.accounts);
    }
    return result;
  });
  server.handle(redeemResetCredit, async (input, ctx) => {
    if (input.provider === "codex") {
      const state = await limitsFile.read();
      if (state.status !== "ready" || !state.values.codexResetCredits) {
        throw new Error("Codex reset credits are disabled or the settings are unavailable.");
      }
    }
    const result = await resetCredits.use(input, ctx.paseo);
    if (result.outcome === "reset") {
      if (input.provider === "codex") await quotaHistory.recheckCodexOwner();
      quotaHistory.recordCreditRedemption({
        provider: input.provider,
        accountKey: input.email ?? `${input.provider}-local`,
        atMs: Date.now(),
      });
    }
    return result;
  });
  server.handle(listClaudeLoginLimits, async (_input, ctx) => {
    if (!(await limits.read())?.claudeExtraLogins) return { accounts: [] };
    const result = await claudeLimits(ctx.paseo);
    quotaHistory.recordClaudeLimits(result.accounts);
    return result;
  });
  server.handle(listAntigravityLoginLimits, async (input, ctx) => {
    if (!(await limits.read())?.antigravityExtraLogins) return { accounts: [] };
    const result = await antigravityLimits(ctx.paseo, input.email);
    quotaHistory.recordAntigravityLimits(result.accounts);
    return result;
  });
  server.handle(recordQuotaSnapshots, async (input) => {
    if (!(await limits.read())?.quotaHistoryEnabled) return { recorded: 0, resetsDetected: 0 };
    if (input.creditRedeemed?.provider === "codex") await quotaHistory.recheckCodexOwner();
    return quotaHistory.recordSnapshots(input.snapshots, input.creditRedeemed);
  });
  server.handle(getQuotaHistory, async (input) => {
    await Promise.all([limits.read(), history.firstRead]);
    return quotaHistory.getHistory(input);
  });
  return () => {
    history.stop();
    limits.stop();
    passiveSampler.dispose();
    quotaHistory.close();
  };
}
