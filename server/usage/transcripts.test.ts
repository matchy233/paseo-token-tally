import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat } from "./codex.js";
import { listTranscriptFiles, readTranscriptRecords } from "./transcripts.js";

let dir: string;
beforeEach(async () => {
  dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-transcripts-"));
});
afterEach(async () => {
  await NodeFS.rm(dir, { recursive: true, force: true });
});

const claudeLine = (id: string, output = 10) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-11-20T01:00:00.000Z",
    sessionId: "s1",
    message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: output } },
  });

const codexLines = {
  meta: JSON.stringify({ type: "session_meta", payload: { id: "c1" } }),
  context: JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol" } }),
  count: (input: number, total: number) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-20T01:00:00.000Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: input, output_tokens: 1 },
          total_token_usage: { input_tokens: total, output_tokens: total / input },
        },
      },
    }),
};

describe("listTranscriptFiles", () => {
  it("walks nested folders for .jsonl and .jsonl.zst files modified since the cutoff", async () => {
    await NodeFS.mkdir(NodePath.join(dir, "a", "b"), { recursive: true });
    await NodeFS.writeFile(NodePath.join(dir, "a", "b", "one.jsonl"), "");
    await NodeFS.writeFile(NodePath.join(dir, "a", "two.jsonl.zst"), "");
    await NodeFS.writeFile(NodePath.join(dir, "notes.txt"), "");
    const old = NodePath.join(dir, "old.jsonl");
    await NodeFS.writeFile(old, "");
    await NodeFS.utimes(old, new Date("2020-01-01"), new Date("2020-01-01"));

    const listed = await listTranscriptFiles(dir, Date.parse("2025-01-01"));
    expect(listed.files.map((file) => NodePath.basename(file.path)).sort()).toEqual([
      "one.jsonl",
      "two.jsonl.zst",
    ]);
    expect(listed.walked).toHaveLength(3);
  });

  it("walks more sibling folders than it reads at once, keeping walk order", async () => {
    const names = Array.from({ length: 40 }, (_, index) => `d${String(index).padStart(2, "0")}`);
    for (const name of names) {
      await NodeFS.mkdir(NodePath.join(dir, name, "x"), { recursive: true });
      await NodeFS.writeFile(NodePath.join(dir, name, "x", "t.jsonl"), "");
    }
    const listed = await listTranscriptFiles(dir, 0);
    expect(listed.files).toHaveLength(40);
    expect(listed.failedPaths).toBe(0);
    expect(
      listed.walked.map((path) => NodePath.relative(dir, path).split(NodePath.sep)[0]).sort(),
    ).toEqual(names);
  });

  // Junctions need no privilege on Windows; elsewhere the type is ignored and a symlink is made.
  const linkDir = (target: string, path: string) => NodeFS.symlink(target, path, "junction");
  const listedNames = async (root: string) => {
    const listed = await listTranscriptFiles(root, 0);
    return {
      names: listed.files.map((file) => NodePath.relative(root, file.path)).sort(),
      failedPaths: listed.failedPaths,
    };
  };

  it("walks a linked folder that points outside the root", async () => {
    const outside = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-outside-"));
    try {
      await NodeFS.writeFile(NodePath.join(outside, "one.jsonl"), "");
      await linkDir(outside, NodePath.join(dir, "linked"));

      expect(await listedNames(dir)).toEqual({
        names: [NodePath.join("linked", "one.jsonl")],
        failedPaths: 0,
      });
    } finally {
      await NodeFS.rm(outside, { recursive: true, force: true });
    }
  });

  it("lists a folder reached by a link and by its own path once, and stops at a link loop", async () => {
    await NodeFS.mkdir(NodePath.join(dir, "real"));
    await NodeFS.writeFile(NodePath.join(dir, "real", "one.jsonl"), "");
    await linkDir(NodePath.join(dir, "real"), NodePath.join(dir, "same"));
    await linkDir(dir, NodePath.join(dir, "real", "loop"));

    const { names, failedPaths } = await listedNames(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/one\.jsonl$/);
    expect(failedPaths).toBe(0);
  });

  it("skips broken links without counting them as unread", async () => {
    await linkDir(NodePath.join(dir, "gone"), NodePath.join(dir, "broken"));
    await linkDir(NodePath.join(dir, "gone"), NodePath.join(dir, "broken.jsonl"));
    await NodeFS.writeFile(NodePath.join(dir, "one.jsonl"), "");

    const listed = await listTranscriptFiles(dir, 0);
    expect(listed.files.map((file) => NodePath.basename(file.path))).toEqual(["one.jsonl"]);
    expect(listed.walked.map((path) => NodePath.basename(path)).sort()).toEqual([
      "broken.jsonl",
      "one.jsonl",
    ]);
    expect(listed.failedPaths).toBe(0);
  });

  it.skipIf(process.platform === "win32")("lists only regular files", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync("mkfifo", [NodePath.join(dir, "pipe.jsonl")]);
    await NodeFS.writeFile(NodePath.join(dir, "one.jsonl"), "");

    expect(await listedNames(dir)).toEqual({ names: ["one.jsonl"], failedPaths: 0 });
  });

  it("reports a missing root as unread, not as an error", async () => {
    const listed = await listTranscriptFiles(NodePath.join(dir, "absent"), 0);
    expect(listed).toEqual({ files: [], walked: [], failedPaths: 1 });
  });
});

describe("readTranscriptRecords", () => {
  it("reads complete lines and keeps an unterminated tail apart", async () => {
    const file = NodePath.join(dir, "t.jsonl");
    await NodeFS.writeFile(file, `${claudeLine("m1")}\r\n{"type":"user"}\n${claudeLine("m2")}`);

    const parsed = await readTranscriptRecords(file, claudeUsageFormat);
    expect(parsed?.records.map((record) => record.dedupeKey)).toEqual(["m1:"]);
    expect(parsed?.tailRecords.map((record) => record.dedupeKey)).toEqual(["m2:"]);
    expect(parsed?.resumed).toBe(false);
  });

  it("resumes a grown file from its saved position and state", async () => {
    const file = NodePath.join(dir, "rollout.jsonl");
    await NodeFS.writeFile(
      file,
      [codexLines.meta, codexLines.context, codexLines.count(100, 100), ""].join("\n"),
    );
    const first = await readTranscriptRecords(file, codexUsageFormat);
    await NodeFS.appendFile(file, `${codexLines.count(100, 200)}\n`);

    const second = await readTranscriptRecords(file, codexUsageFormat, first?.position);
    expect(second?.resumed).toBe(true);
    expect(second?.records).toHaveLength(1);
    expect(second?.records[0]).toMatchObject({ model: "gpt-6.2-sol", sessionId: "c1" });
  });

  it("re-reads a file whose bytes before the saved position changed", async () => {
    const file = NodePath.join(dir, "t.jsonl");
    await NodeFS.writeFile(file, `${claudeLine("m1", 10)}\n`);
    const first = await readTranscriptRecords(file, claudeUsageFormat);
    await NodeFS.writeFile(file, `${claudeLine("x1", 99)}\n${claudeLine("x2")}\n`);

    const second = await readTranscriptRecords(file, claudeUsageFormat, first?.position);
    expect(second?.resumed).toBe(false);
    expect(second?.records.map((record) => record.dedupeKey)).toEqual(["x1:", "x2:"]);
  });

  it("reads zstd-compressed transcripts", async () => {
    const file = NodePath.join(dir, "t.jsonl.zst");
    await NodeFS.writeFile(file, NodeZlib.zstdCompressSync(Buffer.from(`${claudeLine("z1")}\n`)));

    const parsed = await readTranscriptRecords(file, claudeUsageFormat);
    expect(parsed?.records.map((record) => record.dedupeKey)).toEqual(["z1:"]);
    expect(parsed?.position.resumeOffset).toBe(0);
  });

  it("returns null for an unreadable file", async () => {
    expect(
      await readTranscriptRecords(NodePath.join(dir, "absent.jsonl"), claudeUsageFormat),
    ).toBeNull();
  });
});
