import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempFolder } from "../files.fixtures.js";
import { seedOpenCodeDatabase } from "./opencode.fixtures.js";
import { parseOpenCodeMessage, readKiloUsage, readOpenCodeUsage } from "./opencode.js";
import { usageRecord } from "./transcripts.fixtures.js";

const at = 1_795_000_000_000;
const since = at - 1_000_000_000;
const answer = (over: object = {}) => ({
  role: "assistant",
  modelID: "glm-5",
  providerID: "zhipu",
  time: { created: at },
  cost: 0.25,
  tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
  ...over,
});
const parse = (over: object = {}) =>
  parseOpenCodeMessage(JSON.stringify(answer(over)), { id: "m1", sessionId: "s1" });

it("reads an answer, counting its reasoning as output", () => {
  expect(parse()).toEqual(
    usageRecord([100, 30, 10, 25, 5], {
      provider: "opencode",
      timestampMs: at,
      model: "glm-5",
      sessionId: "s1",
      reportedCostUsd: 0.25,
      dedupeKey: "opencode:m1",
    }),
  );
});

it("trusts a cost of zero only for the free models of OpenCode's own gateways", () => {
  expect(parse({ cost: 0 })?.reportedCostUsd).toBeNull();
  expect(parse({ cost: 0, providerID: "opencode", modelID: "big-free" })?.reportedCostUsd).toBe(0);
});

it("prices the models of OpenCode Go under LiteLLM's prefix", () => {
  const rateModel = "opencode_go/glm-5";
  expect(parse({ providerID: "opencode-go" })).toMatchObject({ model: "glm-5", rateModel });
});

it("skips messages of the user, those without tokens and those that are no JSON", () => {
  expect(parse({ role: "user" })).toBeNull();
  expect(parse({ tokens: {} })).toBeNull();
  expect(parseOpenCodeMessage("{")).toBeNull();
});

it("tells a folder without history from a database it cannot read", async () => {
  const empty = await tempFolder();
  const missing = { files: [], missing: true, error: false };
  expect(await readOpenCodeUsage(empty, 0)).toEqual(missing);
  expect(await readKiloUsage(empty, 0)).toEqual(missing);
  const broken = await tempFolder({ "opencode.db": "not a database" });
  expect(await readOpenCodeUsage(broken, 0)).toMatchObject({ missing: false, error: true });
});

it("reads the message files of older versions that changed since", async () => {
  const messages = "storage/message/ses_1";
  const root = await tempFolder({
    [`${messages}/new.json`]: answer(),
    [`${messages}/old.json`]: answer(),
  });
  await NodeFS.utimes(join(root, messages, "old.json"), 1_000, 1_000);
  expect(await readOpenCodeUsage(root, since)).toMatchObject({
    missing: false,
    files: [{ path: join(root, messages, "new.json"), records: [{ dedupeKey: "opencode:new" }] }],
  });
});

it("counts an answer once that is both in the database and in a file", async () => {
  const root = await tempFolder({ "storage/message/s1/m1.json": answer() });
  const path = join(root, "opencode.db");
  seedOpenCodeDatabase(path, {
    message: [
      ["m1", "s1", at, answer()],
      ["m2", "s1", at + 1, answer({ role: "user" })],
      ["m3", "s1", since - 1, answer()],
    ],
  });
  const { files, error } = await readOpenCodeUsage(root, since);
  expect(error).toBe(false);
  expect(files).toMatchObject([{ path, records: [{ dedupeKey: "opencode:m1" }] }]);
});

it.each([
  ["opencode", readOpenCodeUsage, "WITHOUT ROWID"],
  ["kilo", readKiloUsage, ""],
] as const)(
  "reads usage and tool calls from the database of %s",
  async (provider, read, partOptions) => {
    const root = await tempFolder();
    const time = { start: at + 100, end: at + 350 };
    const state = { status: "error", time, input: { command: "npm test" }, output: "failed" };
    seedOpenCodeDatabase(
      join(root, `${provider}.db`),
      {
        session: [["s1", "/work", null]],
        message: [["m1", "s1", at, answer()]],
        part: [["p1", "s1", at + 100, { type: "tool", tool: "bash", callID: "c1", state }]],
      },
      partOptions,
    );
    const origin = { provider, sessionId: "s1", cwd: "/work" };
    expect(await read(root, since)).toMatchObject({
      missing: false,
      error: false,
      files: [
        {
          records: [{ ...origin, model: "glm-5", dedupeKey: `${provider}:m1` }],
          activities: [
            { ...origin, kind: "tool", name: "bash", calls: 1, errors: 1, durationMs: 250 },
          ],
        },
      ],
    });
  },
);
