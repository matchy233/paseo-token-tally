import type { PluginServerContext } from "@getpaseo/plugin/server";
import { historySettings } from "./shared/historySettings.js";
import { priceSettings } from "./shared/priceSettings.js";
import { getUsageSummary } from "./shared/usage.js";
import { usageAccessSettings } from "./shared/usageAccessSettings.js";
import { usageFilterSettings } from "./shared/usageFilterSettings.js";
import { createDaemonUsageService } from "./server/usageSummary.js";

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const history = server.registerSettings(historySettings);
  const filter = server.registerSettings(usageFilterSettings);
  const access = server.registerSettings(usageAccessSettings);
  const usage = createDaemonUsageService(
    () => prices.read(),
    () => history.read(),
    () => filter.read(),
    () => access.read(),
  );
  server.handle(getUsageSummary, (input, ctx) => usage.readSummary(input, ctx.paseo));
  return () => {};
}
