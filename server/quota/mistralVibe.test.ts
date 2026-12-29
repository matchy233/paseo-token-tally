import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { QuotaHistoryOutput } from "../../shared/contracts/quota.js";
import {
  parseUsageReportChangedEvent,
  providerUsageToQuotaSnapshots,
} from "../../shared/contracts/quotaSnapshots.js";
import { VIBE_ACCOUNT, vibeListedUsage, vibeReportChangedEvent } from "../../shared/mistralVibe.fixtures.js";
import { createQuotaHistoryService } from "./service.js";

describe("Mistral Vibe quota history", () => {
  it("keeps monthly readings from two unlabeled API logins separate in the same time bucket", async () => {
    const at = "2026-12-20T12:00:00Z";
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      enablePassiveCodexScan: false,
      now: () => Date.parse(at) + 60_000,
    });
    try {
      const { type, payload } = vibeReportChangedEvent(at);
      const entry = payload.report;
      for (const usedPct of [15, 65]) {
        const monthly = { ...entry.report.windows[0], usedPct, remainingPct: 100 - usedPct };
        const report = {
          ...entry,
          id: `mistral-vibe:private-locator-${usedPct}`,
          account: {},
          report: { ...entry.report, windows: [monthly] },
        };
        service.recordSnapshots(parseUsageReportChangedEvent({ type, payload: { ...payload, report } }));
      }
      const { series } = await service.getHistory({ provider: "mistral-vibe" });
      expect(series.map((s) => s.currentRemainingPct).sort()).toEqual([35, 85]);
      expect(JSON.stringify(series)).not.toContain("private-locator");
    } finally {
      service.close();
    }
  });

  it("keeps pushed and listed readings in the same monthly series across a restart", async () => {
    const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-vibe-"));
    const dbPath = NodePath.join(dir, "quota-history.sqlite");
    const nowMs = Date.parse("2026-12-20T13:00:00Z");
    const open = () =>
      createQuotaHistoryService({ dbPath, enablePassiveCodexScan: false, now: () => nowMs });
    try {
      const writer = open();
      writer.recordSnapshots(
        parseUsageReportChangedEvent(vibeReportChangedEvent("2026-12-19T12:00:00Z")),
      );
      writer.recordSnapshots(
        providerUsageToQuotaSnapshots([{ ...vibeListedUsage, fetchedAt: "2026-12-20T12:00:00Z" }]),
      );
      writer.close();

      const reader = open();
      const history = QuotaHistoryOutput.parse(
        await reader.getHistory({ days: 7, provider: "mistral-vibe" }),
      );
      reader.close();

      const series = [...history.series].sort((a, b) => b.windowId.localeCompare(a.windowId));
      expect(
        series.map((series) => ({
          account: series.accountKey,
          window: series.windowId,
          label: series.windowLabel,
          remaining: series.currentRemainingPct,
          duration: series.durationSeconds,
        })),
      ).toEqual([
        { account: VIBE_ACCOUNT, window: "monthly", label: "Monthly", remaining: 58, duration: null },
        {
          account: VIBE_ACCOUNT,
          window: "api_monthly",
          label: "API · Monthly",
          remaining: 0,
          duration: null,
        },
      ]);
    } finally {
      await NodeFS.rm(dir, { recursive: true, force: true });
    }
  });
});
