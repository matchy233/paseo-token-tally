import type { PluginServerContext } from "@getpaseo/plugin/server";
import { hashAccountKey } from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { listClaudeLoginLimits } from "./shared/claudeLimits.js";
import { listExternalUsage } from "./shared/externalUsage.js";
import { historySettings } from "./shared/historySettings.js";
import { priceSettings } from "./shared/priceSettings.js";
import { listResetCredits, redeemResetCredit } from "./shared/resetCredits.js";
import { getUsageSummary } from "./shared/usage.js";
import { usageAccessSettings } from "./shared/usageAccessSettings.js";
import { usageFilterSettings } from "./shared/usageFilterSettings.js";
import {
  appendUsageLimitsRow,
  USAGE_LIMITS_ROW_KIND,
  USAGE_LIMITS_ROW_VERSION,
} from "./shared/usageLimitsRow.js";
import { usageSourcesSettings } from "./shared/usageSourcesSettings.js";
import { createDaemonAccountServices } from "./server/resetCredits/daemon.js";
import { createDaemonUsageService } from "./server/usageSummary.js";
import { allowedProvidersFor } from "./server/usageAccess.js";
import { createExternalUsageService, type ExternalUsageService } from "./server/external/service.js";
import type { HubProviderKind } from "./server/external/cliproxy.js";

function registerHubUsageSource(
  server: PluginServerContext,
  external: ExternalUsageService,
  provider: HubProviderKind,
  label: string,
) {
  const input = z.object({ sourceId: z.string().min(1), accountId: z.string().min(1) });
  server.registerUsageSource({
    id: `token-tally-${provider}`,
    label,
    providers: [provider],
    input,
    discover: async (scope) => {
      if (scope.kind !== "global") return [];
      const targets = await external.discoverHubTargets(provider);
      return targets.map((target) => ({
        key: hashAccountKey(`${target.sourceId}:${target.accountId}`),
        label: target.label,
        harness: target.sourceLabel,
        provider,
        input: { sourceId: target.sourceId, accountId: target.accountId },
      }));
    },
    fetch: async (raw) => {
      const parsed = input.safeParse(raw);
      if (!parsed.success) return { status: "error", error: "Invalid hub account input." };
      const result = await external.fetchHubAccount(
        parsed.data.sourceId,
        provider,
        parsed.data.accountId,
      );
      if (!result.account) {
        return { status: "error", error: result.error ?? "Could not read the hub account." };
      }
      const account = result.account;
      if (account.status !== "available") {
        return {
          status: "error",
          error: account.error ?? "The hub could not read this account's usage.",
        };
      }
      return {
        status: "available",
        ...(account.planLabel ? { planLabel: account.planLabel } : {}),
        windows: account.windows.map((window) => ({
          id: window.id,
          label: window.label,
          usedPct: window.usedPercent,
          remainingPct: 100 - window.usedPercent,
          resetsAt: window.resetsAt ?? null,
          ...(window.windowDurationMins === undefined
            ? {}
            : { durationSeconds: window.windowDurationMins * 60 }),
        })),
      };
    },
  });
}

export default function contribute(server: PluginServerContext) {
  const prices = server.registerSettings(priceSettings);
  const history = server.registerSettings(historySettings);
  const filter = server.registerSettings(usageFilterSettings);
  const access = server.registerSettings(usageAccessSettings);
  const sources = server.registerSettings(usageSourcesSettings);
  const usage = createDaemonUsageService(
    () => prices.read(),
    () => history.read(),
    () => filter.read(),
    () => access.read(),
  );
  const external = createExternalUsageService({
    readSettings: () => sources.read(),
    readAccess: () => access.read(),
  });
  registerHubUsageSource(server, external, "codex", "Token Tally Codex");
  registerHubUsageSource(server, external, "claude", "Token Tally Claude");
  registerHubUsageSource(server, external, "grok", "Token Tally Grok");
  const { resetCredits, claudeLimits } = createDaemonAccountServices();
  const allowed = () => allowedProvidersFor(() => access.read());
  server.handle(getUsageSummary, (input, ctx) => usage.readSummary(input, ctx.paseo));
  server.handle(listExternalUsage, (input) => external.read(input.refresh === true));
  server.handle(appendUsageLimitsRow, async (input, ctx) => {
    const providers = await allowed();
    if (providers.size === 0 || (input.provider !== null && !providers.has(input.provider))) {
      return { status: "needsAccess" as const };
    }
    const id = `usage-limits:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    await ctx.paseo.agents.ref(input.agentId).timeline.append({
      type: "plugin",
      id,
      kind: USAGE_LIMITS_ROW_KIND,
      version: USAGE_LIMITS_ROW_VERSION,
      data: {
        provider: input.provider,
        model: input.model,
        requestedAt: new Date().toISOString(),
      },
    });
    return { status: "appended" as const, id };
  });
  server.handle(listResetCredits, async (_input, ctx) =>
    resetCredits.list(ctx.paseo, await allowed()),
  );
  server.handle(redeemResetCredit, async (input, ctx) => {
    if (input.sourceId && input.accountId) {
      if (!input.creditId) throw new Error("A reset credit is needed.");
      const outcome = await external.consumeResetCredit(
        input.sourceId,
        input.accountId,
        input.creditId,
      );
      return { outcome };
    }
    return resetCredits.use(input, ctx.paseo, await allowed());
  });
  server.handle(listClaudeLoginLimits, async (_input, ctx) => {
    const providers = await allowed();
    return providers.has("claude") ? claudeLimits(ctx.paseo) : { accounts: [] };
  });
  return () => {};
}
