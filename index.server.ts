import type { PluginServerContext } from "@getpaseo/plugin/server";
import { priceSettings } from "./shared/priceSettings.js";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { createDaemonResetCreditService } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const usage = createDaemonUsageService(() => prices.read());
  const resetCredits = createDaemonResetCreditService();
  server.handle(getUsageSummary, (input, ctx) => usage.readSummary(input, ctx.paseo));
  server.handle(listResetCredits, () => resetCredits.list());
  server.handle(redeemResetCredit, (input) => resetCredits.use(input));
  return () => {};
}
