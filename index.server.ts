import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listAntigravityLoginLimits } from "./shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "./shared/claudeLimits.js";
import type { ResetCreditProvider } from "./shared/contracts/resetCredits.js";
import { historySettings } from "./shared/historySettings.js";
import {
  DEFAULT_LIMITS_SETTINGS,
  type LimitsSettings,
  limitsSettings,
} from "./shared/limitsSettings.js";
import { priceSettings } from "./shared/priceSettings.js";
import { getQuotaHistory, recordQuotaSnapshots } from "./shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { createPiUsageSource } from "./server/piUsageSource.js";
import { createPassiveQuotaSampler } from "./server/quota/passiveSampler.js";
import { createQuotaHistoryService } from "./server/quota/service.js";
import { createDaemonAccountServices } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const history = server.registerSettings(historySettings);
  const limitsConfig = server.registerSettings(limitsSettings);

  let currentLimits: LimitsSettings = { ...DEFAULT_LIMITS_SETTINGS };
  // Never default to a destructive cutoff while history settings are unread or invalid.
  let currentRetentionDays: number | null = null;
  let historyConfigLoaded = false;
  let limitsConfigLoaded = false;

  const stopHistorySub = history.subscribe((state) => {
    currentRetentionDays = state.status === "ready" ? state.values.retentionDays : null;
    historyConfigLoaded = true;
  });
  const stopLimitsSub = limitsConfig.subscribe((state) => {
    currentLimits = state.status === "ready" ? state.values : { ...DEFAULT_LIMITS_SETTINGS };
    limitsConfigLoaded = true;
  });
  const historyConfigReady = history
    .read()
    .then((state) => {
      if (!historyConfigLoaded) {
        currentRetentionDays = state.status === "ready" ? state.values.retentionDays : null;
        historyConfigLoaded = true;
      }
      return currentRetentionDays;
    })
    .catch(() => {
      if (!historyConfigLoaded) {
        currentRetentionDays = null;
        historyConfigLoaded = true;
      }
      return currentRetentionDays;
    });
  const limitsConfigReady = limitsConfig
    .read()
    .then((state) => {
      if (!limitsConfigLoaded) {
        if (state.status === "ready") currentLimits = state.values;
        limitsConfigLoaded = true;
      }
      return currentLimits;
    })
    .catch(() => {
      limitsConfigLoaded = true;
      return currentLimits;
    });

  async function readLimitsConfig(): Promise<LimitsSettings> {
    if (limitsConfigLoaded) return currentLimits;
    return limitsConfigReady;
  }

  server.registerUsageSource(
    createPiUsageSource({
      isEnabled: async () => (await readLimitsConfig()).piBalances,
    }),
  );

  const usage = createDaemonUsageService(
    server.dataDir,
    () => prices.read(),
    () => history.read(),
  );
  const quotaHistory = createQuotaHistoryService({
    isEnabled: () => currentLimits.quotaHistoryEnabled,
    isPassiveCodexScanEnabled: () => currentLimits.passiveCodexScan,
    getRetentionDays: () => currentRetentionDays,
    onStorageError: (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      console.warn(`Quota history storage error: ${detail}`);
    },
  });
  // Warm passive Codex rollout history asynchronously at daemon boot so foreground chart reads
  // hit committed SQLite immediately without waiting on rollout directory scans.
  void Promise.all([limitsConfigReady, historyConfigReady]).then(() =>
    quotaHistory.warmPassiveScan(30),
  );
  const passiveSampler = createPassiveQuotaSampler({
    recordSnapshots: (snapshots) => quotaHistory.recordSnapshots(snapshots),
  });
  const stopTurnSampling = server.addHook("agent.turn.after", async (_payload, ctx) => {
    if (currentLimits.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
  });
  const { resetCredits, claudeLimits, antigravityLimits } = createDaemonAccountServices({
    onQuotaSnapshots: (snapshots) => {
      quotaHistory.recordSnapshots(snapshots);
    },
  });
  server.handle(getUsageSummary, (input, ctx) => {
    if (currentLimits.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
    return usage.readSummary(input, ctx.paseo);
  });
  server.handle(listResetCredits, async (_input, ctx) => {
    const cfg = await readLimitsConfig();
    if (cfg.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
    const enabled = new Set<ResetCreditProvider>(["claude"]);
    if (cfg.codexResetCredits) enabled.add("codex");
    const result = await resetCredits.list(ctx.paseo, { enabledProviders: enabled });
    if (cfg.quotaHistoryEnabled) quotaHistory.observeResetCredits(result.accounts);
    return result;
  });
  server.handle(redeemResetCredit, async (input, ctx) => {
    const cfg = await readLimitsConfig();
    if (cfg.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
    const result = await resetCredits.use(input, ctx.paseo);
    if (result.outcome === "reset") {
      quotaHistory.recordCreditRedemption({
        provider: input.provider,
        accountKey: input.email ?? `${input.provider}-local`,
        atMs: Date.now(),
      });
    }
    return result;
  });
  server.handle(listClaudeLoginLimits, async (_input, ctx) => {
    const cfg = await readLimitsConfig();
    if (cfg.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
    if (!cfg.claudeExtraLogins) return { accounts: [] };
    const result = await claudeLimits(ctx.paseo);
    quotaHistory.recordClaudeLimits(result.accounts);
    return result;
  });
  server.handle(listAntigravityLoginLimits, async (_input, ctx) => {
    const cfg = await readLimitsConfig();
    if (cfg.quotaHistoryEnabled) passiveSampler.attach(ctx.paseo);
    if (!cfg.antigravityExtraLogins) return { accounts: [] };
    const result = await antigravityLimits(ctx.paseo);
    quotaHistory.recordAntigravityLimits(result.accounts);
    return result;
  });
  server.handle(recordQuotaSnapshots, async (input) => {
    const cfg = await readLimitsConfig();
    if (!cfg.quotaHistoryEnabled) return { recorded: 0, resetsDetected: 0 };
    return quotaHistory.recordSnapshots(input.snapshots, input.creditRedeemed);
  });
  server.handle(getQuotaHistory, async (input) => {
    await Promise.all([readLimitsConfig(), historyConfigReady]);
    return quotaHistory.getHistory(input);
  });
  return () => {
    stopHistorySub();
    stopLimitsSub();
    stopTurnSampling();
    passiveSampler.dispose();
    quotaHistory.close();
  };
}
