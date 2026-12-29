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
        providerUsageToQuotaSnapshots(
          [{ ...vibeListedUsage, fetchedAt: "2026-12-20T12:00:00Z" }],
          nowMs,
        ),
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
