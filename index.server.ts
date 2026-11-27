import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { createDaemonResetCreditService } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

export default function contribute(server: PluginServerContext) {
  const usage = createDaemonUsageService();
  const resetCredits = createDaemonResetCreditService();
  server.handle(getUsageSummary, (input) => usage.readSummary(input));
  server.handle(listResetCredits, () => resetCredits.list());
  server.handle(redeemResetCredit, (input) => resetCredits.use(input));
  return () => {};
}
