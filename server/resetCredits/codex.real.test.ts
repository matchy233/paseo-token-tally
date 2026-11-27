import { describe, expect, it } from "vitest";

import { openCodex } from "./daemon.js";

// Starts the real `codex app-server` and completes its handshake; it reads no account data.
// Run with CODEX_REAL=1 on a machine with Codex installed.
describe.runIf(process.env["CODEX_REAL"] === "1")("codex app-server on this machine", () => {
  it("starts, initializes and stops", async () => {
    const rpc = await openCodex();
    await expect(rpc.close()).resolves.toBeUndefined();
  }, 30_000);
});
