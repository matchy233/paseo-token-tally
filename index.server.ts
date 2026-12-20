import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listAntigravityLoginLimits } from "./shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "./shared/claudeLimits.js";
import { historySettings } from "./shared/historySettings.js";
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
  server.registerUsageSource(createPiUsageSource());
  const prices = server.registerSettings(priceSettings);
  const history = server.registerSettings(historySettings);
  const usage = createDaemonUsageService(
    () => prices.read(),
    () => history.read(),
  );
  const quotaHistory = createQuotaHistoryService();
  const passiveSampler = createPassiveQuotaSampler({
    recordSnapshots: (snapshots) => quotaHistory.recordSnapshots(snapshots),
  });
  const stopTurnSampling = server.addHook("agent.turn.after", async (_payload, ctx) => {
    passiveSampler.attach(ctx.paseo);
  });
  const { resetCredits, claudeLimits, antigravityLimits } = createDaemonAccountServices({
    onQuotaSnapshots: (snapshots) => {
      quotaHistory.recordSnapshots(snapshots);
    },
  });
  server.handle(getUsageSummary, (input, ctx) => {
    passiveSampler.attach(ctx.paseo);
    return usage.readSummary(input, ctx.paseo);
  });
  server.handle(listResetCredits, (_input, ctx) => {
    passiveSampler.attach(ctx.paseo);
    return resetCredits.list(ctx.paseo);
  });
  server.handle(redeemResetCredit, async (input, ctx) => {
    passiveSampler.attach(ctx.paseo);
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
    passiveSampler.attach(ctx.paseo);
    const result = await claudeLimits(ctx.paseo);
    quotaHistory.recordClaudeLimits(result.accounts);
    return result;
  });
  server.handle(listAntigravityLoginLimits, async (_input, ctx) => {
    passiveSampler.attach(ctx.paseo);
    const result = await antigravityLimits(ctx.paseo);
    quotaHistory.recordAntigravityLimits(result.accounts);
    return result;
  });
  server.handle(recordQuotaSnapshots, (input) =>
    quotaHistory.recordSnapshots(input.snapshots, input.creditRedeemed),
  );
  server.handle(getQuotaHistory, (input) => quotaHistory.getHistory(input));
  return () => {
    stopTurnSampling();
    passiveSampler.dispose();
    quotaHistory.close();
  };
}
