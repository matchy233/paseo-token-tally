import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  parseUsageReportChangedEvent,
  providerUsageToQuotaSnapshots,
} from "../../shared/contracts/quotaSnapshots.js";
import {
  VIBE_ACCOUNT,
  vibeListedUsage,
  vibeReportChangedEvent,
} from "../../shared/mistralVibe.fixtures.js";
import { tempFolder } from "../files.fixtures.js";
import { at } from "./quota.fixtures.js";
import { createQuotaHistoryService } from "./service.js";

function start(dbPath = ":memory:") {
  const now = () => at("20T13:00");
  const service = createQuotaHistoryService({ dbPath, enablePassiveCodexScan: false, now });
  onTestFinished(() => service.close());
  return service;
}

it("keeps two logins without a name apart, and their ids to itself", async () => {
  const service = start();
  const { type, payload } = vibeReportChangedEvent("2026-12-20T12:00:00Z");
  const { report: sent } = payload;
  for (const usedPct of [15, 65]) {
    const windows = [{ ...sent.report.windows[0], usedPct, remainingPct: 100 - usedPct }];
    const report = {
      ...sent,
      id: `mistral-vibe:private-locator-${usedPct}`,
      account: {},
      report: { ...sent.report, windows },
    };
    const event = { type, payload: { ...payload, report } };
    service.recordSnapshots(parseUsageReportChangedEvent(event));
  }
  const { series } = await service.getHistory({ provider: "mistral-vibe" });
  expect(series.map(({ currentRemainingPct }) => currentRemainingPct).sort()).toEqual([35, 85]);
  expect(JSON.stringify(series)).not.toContain("private-locator");
});

it("adds a listed reading to one pushed before, also after a restart", async () => {
  const path = join(await tempFolder(), "quota-history.sqlite");
  const writer = start(path);
  const pushed = vibeReportChangedEvent("2026-12-19T12:00:00Z");
  writer.recordSnapshots(parseUsageReportChangedEvent(pushed));
  const listed = { ...vibeListedUsage, fetchedAt: "2026-12-20T12:00:00Z" };
  writer.recordSnapshots(providerUsageToQuotaSnapshots([listed]));
  writer.close();
  const { series } = await start(path).getHistory({ days: 7, provider: "mistral-vibe" });
  const account = { accountKey: VIBE_ACCOUNT, durationSeconds: null };
  expect(series.toSorted((a, b) => a.windowId.localeCompare(b.windowId))).toMatchObject([
    {
      ...account,
      windowId: "api_monthly",
      windowLabel: "API · Monthly",
      currentRemainingPct: 0,
    },
    { ...account, windowId: "monthly", windowLabel: "Monthly", currentRemainingPct: 58 },
  ]);
});
