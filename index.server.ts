import type { PluginServerContext } from "@getpaseo/plugin/server";
import { historySettings } from "./shared/historySettings.js";
import { priceSettings } from "./shared/priceSettings.js";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { createDaemonResetCreditService } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const history = server.registerSettings(historySettings);
  const usage = createDaemonUsageService(
    () => prices.read(),
    () => history.read(),
  );
  const resetCredits = createDaemonResetCreditService();
  server.handle(getUsageSummary, (input, ctx) => usage.readSummary(input, ctx.paseo));
  server.handle(listResetCredits, (_input, ctx) => resetCredits.list(ctx.paseo));
  server.handle(redeemResetCredit, (input, ctx) => resetCredits.use(input, ctx.paseo));
  return () => {};
}
