import { describe, expect, it } from "vitest";

import { providerSource } from "./tally.js";

const dir = (files: [] | null, unreadPaths = 0) => ({
  provider: "codex" as const,
  dir: "/d",
  files,
  unreadPaths,
});
const tally = (scannedFiles: number, malformed = 0) => ({
  sessions: new Set(["s"]),
  scannedFiles,
  malformed,
});

describe("providerSource", () => {
  it("is missing when no directory exists", () => {
    expect(providerSource("codex", [dir(null), dir(null)], undefined)).toEqual({
      provider: "codex",
      status: "missing",
      sessions: 0,
      scannedFiles: 0,
      message: null,
    });
  });

  it("fails when paths could not be read and nothing was", () => {
    expect(providerSource("codex", [dir([], 2)], tally(0))).toMatchObject({
      status: "failed",
      message: "2 path(s) could not be read; usage may be incomplete.",
    });
  });

  it("hashes distinct, sorted session names across all directories for the provider", () => {
    const dirs = [
      { ...dir([]), storeSessionNames: ["b.jsonl", "a.jsonl"] },
      { ...dir([]), storeSessionNames: ["b.jsonl"] },
    ];
    expect(providerSource("codex", dirs, undefined).storeId).toBe(
      "2f13fe1f2feb249482b61efeff4c262d4262a5810e7fa005b66d400d46c003a9",
    );
  });

  it("names one skipped record in the singular", () => {
    expect(providerSource("codex", [dir([])], tally(1, 1)).message).toBe(
      "1 malformed or inconsistent usage record was skipped; usage may be incomplete.",
    );
    expect(providerSource("codex", [dir([])], tally(1, 2)).message).toBe(
      "2 malformed or inconsistent usage records were skipped; usage may be incomplete.",
    );
  });

  it("stays ok with a warning when some paths were read", () => {
    expect(providerSource("codex", [dir([], 1), dir(null)], tally(3, 2))).toEqual({
      provider: "codex",
      status: "ok",
      sessions: 1,
      scannedFiles: 3,
      message:
        "1 path(s) could not be read; usage may be incomplete. 2 malformed or inconsistent usage records were skipped; usage may be incomplete.",
    });
  });
});
