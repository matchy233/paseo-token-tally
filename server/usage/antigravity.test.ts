// Test shapes ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/antigravityUsageReader.test.ts
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { antigravityRoots, createAntigravityReader } from "./antigravity.js";
import {
  protoBytes,
  protoNumber,
  protoText,
  seedAntigravityDatabase as seed,
} from "./antigravity.fixtures.js";
import { parseRateTable, priceUsage } from "./pricing.js";

let dir: string;
beforeEach(async () => {
  dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-antigravity-"));
});
afterEach(async () => {
  await NodeFS.rm(dir, { recursive: true, force: true });
});

const records = (result: Awaited<ReturnType<ReturnType<typeof createAntigravityReader>>>) =>
  result.files.flatMap((file) => file.records);

describe("Antigravity reader", () => {
  it("uses the matching generation model for each model-less step", async () => {
    seed(NodePath.join(dir, "model-switch.db"), {
      gen: [
        [0, protoBytes(1, protoText(19, "Gemini 3 Pro"))],
        [1, protoBytes(1, protoText(19, "Claude Opus 4.6"))],
      ],
      steps: [
        [0, protoBytes(9, protoNumber(2, 10))],
        [1, protoBytes(9, protoNumber(2, 11))],
      ],
    });
    const result = await createAntigravityReader()([dir], 0);

    expect(result.errors).toEqual([]);
    expect(records(result).map((record) => [record.model, record.sessionId])).toEqual([
      ["gemini-3-pro", "model-switch"],
      ["claude-opus-4-6", "model-switch"],
    ]);
  });

  it("prices effort and routing variants at their base model", async () => {
    seed(NodePath.join(dir, "variants.db"), {
      gen: [
        [0, protoBytes(1, protoText(19, "Gemini 3.7 Flash Control"))],
        [
          3,
          protoBytes(1, [
            ...protoText(19, "Gemini 3.8 Flash High"),
            ...protoBytes(4, [...protoNumber(2, 100), ...protoText(11, "response")]),
          ]),
        ],
      ],
      steps: [
        [0, protoBytes(9, protoNumber(2, 10))],
        [1, protoBytes(9, [...protoNumber(1, 1319), ...protoNumber(2, 11)])],
        [2, protoBytes(9, [...protoNumber(1, 1132), ...protoNumber(2, 12)])],
        // A model-less step that only learns its model by merging with a named generation.
        [5, protoBytes(9, [...protoNumber(2, 100), ...protoText(11, "response")])],
      ],
    });
    const read = records(await createAntigravityReader()([dir], 0));

    expect(read.map((record) => [record.model, record.rateModel])).toEqual([
      ["gemini-3.7-flash-control", "gemini-3.7-flash"],
      ["gemini-3.8-flash-medium", "gemini-3.8-flash"],
      ["gemini-3.5-flash-high", "gemini-3.5-flash"],
      ["gemini-3.8-flash-high", "gemini-3.8-flash"],
    ]);
    const table = parseRateTable({
      "gemini-3.7-flash": { input_cost_per_token: 0.75e-6, output_cost_per_token: 3.75e-6 },
      "gemini-3.8-flash": { input_cost_per_token: 0.75e-6, output_cost_per_token: 3.75e-6 },
      "gemini-3.5-flash": { input_cost_per_token: 0.5e-6, output_cost_per_token: 3e-6 },
    });
    const costs = read.map((record) => priceUsage(table, record).costUsd);
    for (const [index, expected] of [7.5e-6, 8.25e-6, 6e-6, 75e-6].entries()) {
      expect(costs[index]).toBeCloseTo(expected, 12);
    }
  });

  it("merges aliases that bridge previously separate step records", async () => {
    seed(NodePath.join(dir, "bridge.db"), {
      steps: [
        [0, protoBytes(9, [...protoNumber(2, 100), ...protoText(11, "response")])],
        [1, protoBytes(9, [...protoNumber(3, 40), ...protoText(12, "provider")])],
      ],
      gen: [
        [
          0,
          protoBytes(1, [
            ...protoText(19, "Gemini 3 Pro"),
            ...protoBytes(4, [
              ...protoNumber(2, 50),
              ...protoNumber(5, 20),
              ...protoText(11, "response"),
              ...protoText(12, "provider"),
            ]),
          ]),
        ],
      ],
    });
    const read = records(await createAntigravityReader()([dir], 0));

    expect(read).toHaveLength(1);
    expect(read[0]?.totals).toEqual({
      uncachedInputTokens: 100,
      cachedInputTokens: 20,
      cacheCreationTokens: 0,
      outputTokens: 40,
      reasoningTokens: 0,
    });
  });

  it("learns numeric models from other databases and forgets them when that evidence is gone", async () => {
    seed(NodePath.join(dir, "a-usage.db"), {
      steps: [9001, 1319].map((id, idx) => [
        idx,
        protoBytes(9, [...protoNumber(1, id), ...protoNumber(2, 10)]),
      ]),
    });
    const read = createAntigravityReader();
    const first = records(await read([dir], 0)).map((record) => record.model);
    expect(first).toEqual(["antigravity-model-9001", "gemini-3.8-flash-medium"]);

    const evidence = NodePath.join(dir, "z-names.db");
    seed(evidence, {
      gen: [
        [
          0,
          protoBytes(1, [
            ...protoNumber(3, 9001),
            ...protoText(19, "gemini-default"),
            ...protoText(21, "Gemini 9.1 Flash (High)"),
          ]),
        ],
      ],
    });
    expect(records(await read([dir], 0)).map((record) => record.model)).toEqual([
      "gemini-9.1-flash-high",
      "gemini-3.8-flash-medium",
    ]);
    await NodeFS.rm(evidence);
    expect(records(await read([dir], 0)).map((record) => record.model)).toEqual(first);
  });

  it("keeps explicit model evidence separate from retries and conflicting names", async () => {
    const generation = (name: string, idx: number) =>
      protoBytes(1, [
        ...protoNumber(3, 1319),
        ...protoText(19, name),
        ...protoBytes(4, [
          ...protoNumber(1, 1319),
          ...protoNumber(2, 10),
          ...protoText(11, `r-${idx}`),
        ]),
        ...protoBytes(17, protoBytes(2, [...protoNumber(1, 1026), ...protoNumber(2, 12)])),
      ]);
    seed(NodePath.join(dir, "conflicts.db"), {
      gen: [
        [0, generation("Gemini 9.1 Flash", 0)],
        [1, generation("Gemini 9.2 Flash", 1)],
        [
          3,
          protoBytes(1, [
            ...protoText(19, "Gemini 9.3 Flash"),
            ...protoBytes(17, protoBytes(2, [...protoNumber(1, 9004), ...protoNumber(2, 10)])),
          ]),
        ],
      ],
      steps: [
        [
          10,
          protoBytes(9, [...protoNumber(1, 1319), ...protoNumber(2, 10), ...protoText(11, "r-0")]),
        ],
        [11, protoBytes(9, [...protoNumber(1, 9003), ...protoNumber(2, 10)])],
        [2, protoBytes(9, [...protoNumber(1, 1319), ...protoNumber(2, 10)])],
        [
          4,
          [
            ...protoBytes(24, protoText(12, "Claude 5.5 Opus (Thinking)")),
            ...protoBytes(9, [...protoNumber(1, 9005), ...protoNumber(2, 10)]),
          ],
        ],
      ],
    });
    const result = await createAntigravityReader()([dir], 0);

    expect(result.errors).toEqual([]);
    expect(
      records(result)
        .map(({ model }) => model)
        .sort(),
    ).toEqual(
      [
        "gemini-9.1-flash",
        "antigravity-model-9003",
        "antigravity-model-1319",
        "claude-opus-4-6",
        "gemini-9.2-flash",
        "claude-opus-4-6",
        "antigravity-model-9004",
        "claude-opus-5-5-thinking",
      ].sort(),
    );
  });

  it("reports a database with corrupt metadata and still reads the others", async () => {
    seed(NodePath.join(dir, "a-corrupt.db"), { steps: [[0, [0x0a, 0x05, 1]]] });
    seed(NodePath.join(dir, "b-varint.db"), { steps: [[0, [0x08, 0xff]]] });
    seed(NodePath.join(dir, "c-wire.db"), { steps: [[0, [0x0b]]] });
    seed(NodePath.join(dir, "d-good.db"), { steps: [[0, protoBytes(9, protoNumber(2, 10))]] });
    const result = await createAntigravityReader()([dir], 0);

    expect(result.errors.map((path) => NodePath.basename(path))).toEqual([
      "a-corrupt.db",
      "b-varint.db",
      "c-wire.db",
    ]);
    expect(records(result).map((record) => record.sessionId)).toEqual(["d-good"]);
  });

  it("drops records before the window and skips databases that are not conversation stores", async () => {
    const index = new DatabaseSync(NodePath.join(dir, "conversation_summaries.db"));
    index.exec("CREATE TABLE summaries (id TEXT)");
    index.close();
    seed(NodePath.join(dir, "old.db"), {
      steps: [[0, [...protoBytes(9, protoNumber(2, 10)), ...protoBytes(8, protoNumber(1, 1_000))]]],
    });
    const result = await createAntigravityReader()([dir, NodePath.join(dir, "absent")], 2_000_000);

    expect(result.errors).toEqual([]);
    expect(records(result)).toEqual([]);
  });

  it("extracts cwd and parentSessionId from trajectory_metadata_blob", async () => {
    const step = protoBytes(9, protoNumber(2, 10));
    seed(NodePath.join(dir, "win.db"), {
      steps: [[0, step]],
      trajectory: [
        [
          ...protoBytes(1, [
            ...protoText(1, "file:///c%3A/Users/dev/my%20repo"),
            ...protoText(2, "file:///C:/Users/dev/git-root"),
          ]),
          ...protoText(5, "parent-conv-1"),
        ],
      ],
    });
    seed(NodePath.join(dir, "posix.db"), {
      steps: [[0, step]],
      trajectory: [[...protoText(7, "file:///home/dev/project%20one")]],
    });
    seed(NodePath.join(dir, "git-root-only.db"), {
      steps: [[0, step]],
      trajectory: [[...protoBytes(1, protoText(2, "file:///C:/Users/dev/fallback-root"))]],
    });
    seed(NodePath.join(dir, "non-file.db"), {
      steps: [[0, step]],
      trajectory: [[...protoText(7, "https://example.com/workspace")]],
    });

    const result = await createAntigravityReader()([dir], 0);
    const bySession = new Map(records(result).map((record) => [record.sessionId, record]));

    expect(bySession.get("win")).toMatchObject({
      cwd: "C:\\Users\\dev\\my repo",
      parentSessionId: "parent-conv-1",
    });
    expect(bySession.get("posix")).toMatchObject({
      cwd: "/home/dev/project one",
    });
    expect(bySession.get("posix")?.parentSessionId).toBeUndefined();
    expect(bySession.get("git-root-only")).toMatchObject({
      cwd: "C:\\Users\\dev\\fallback-root",
    });
    expect(bySession.get("non-file")?.cwd).toBeUndefined();
  });

  it("preserves cwd and parentSessionId when merging duplicate records across databases", async () => {
    const step = protoBytes(9, [...protoNumber(2, 10), ...protoText(11, "shared-resp")]);
    seed(NodePath.join(dir, "a-no-origin.db"), {
      steps: [[0, step]],
    });
    seed(NodePath.join(dir, "b-with-origin.db"), {
      steps: [[0, step]],
      trajectory: [
        [
          ...protoBytes(1, protoText(1, "file:///Users/dev/repo")),
          ...protoText(5, "parent-1"),
        ],
      ],
    });

    const read = records(await createAntigravityReader()([dir], 0));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({
      cwd: "/Users/dev/repo",
      parentSessionId: "parent-1",
    });
  });
});

describe("antigravityRoots", () => {
  it("uses ANTIGRAVITY_DATA_DIR when set, else the default homes", () => {
    const posix = (dirs: string[]) => dirs.map((value) => value.replaceAll("\\", "/"));
    expect(posix(antigravityRoots({ ANTIGRAVITY_DATA_DIR: "/a, /b" }, "/h"))).toEqual(["/a", "/b"]);
    expect(posix(antigravityRoots({}, "/h"))).toEqual([
      "/h/.gemini/antigravity",
      "/h/.gemini/antigravity-cli",
      "/h/.gemini/antigravity-ide",
      "/h/.gemini/antigravity-backup",
      "/h/.config/antigravity",
    ]);
  });
});
