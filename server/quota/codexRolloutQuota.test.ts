import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { jsonLines, tempFolder, writeFiles } from "../files.fixtures.js";
import {
  scanCodexRolloutRateLimits,
  scanCodexRolloutRateLimitsWithFingerprints,
} from "./codexRolloutQuota.js";
import { at, rolloutLine } from "./quota.fixtures.js";

it("reads what a rollout gained, and one that was written anew from its start", async () => {
  const path = ".codex/sessions/2026/12/20/rollout-grow.jsonl";
  const line = (time: string, usedPct: number) => rolloutLine(at(`20T${time}`), usedPct);
  const home = await tempFolder({ [path]: [line("10:00", 20), line("10:20", 40)] });
  const options = { environment: {}, home, sinceMs: at("20T09:59") };
  const scan = async (environment: NodeJS.ProcessEnv = {}) => {
    const found = await scanCodexRolloutRateLimitsWithFingerprints({ ...options, environment });
    return [found.hadReadErrors, found.snapshots.map(({ usedPct }) => usedPct)];
  };
  expect(await scan()).toEqual([false, [20, 40]]);
  await NodeFS.appendFile(join(home, path), jsonLines([line("10:40", 65)]));
  expect(await scan()).toEqual([false, [20, 40, 65]]);
  expect(await scanCodexRolloutRateLimits(options)).toHaveLength(3);
  await writeFiles(home, { [path]: [line("11:00", 12)] });
  expect(await scan()).toEqual([false, [12]]);
  expect(await scan({ CODEX_HOME: `${home}\0invalid` })).toEqual([true, []]);
});
