import { describe, expect, it } from "vitest";
import { allowedProvidersFor } from "./usageAccess.js";

const allowed = {
  codex: true,
  claude: true,
  grok: true,
  cursor: true,
  opencode: true,
  antigravity: true,
  pi: true,
  muse: true,
  copilot: true,
  omp: true,
  kilo: true,
  hermes: true,
  lmstudio: true,
};

describe("allowedProvidersFor", () => {
  it("allows everything when no settings source is wired (unit tests and old hosts)", async () => {
    expect((await allowedProvidersFor(undefined)).size).toBe(13);
  });

  it("reads nothing before the first-open question is answered", async () => {
    const providers = await allowedProvidersFor(async () => ({
      status: "ready",
      values: { answered: false, allowed },
    }));
    expect(providers.size).toBe(0);
  });

  it("returns only allowed providers after an answer", async () => {
    const providers = await allowedProvidersFor(async () => ({
      status: "ready",
      values: { answered: true, allowed: { ...allowed, claude: false, grok: false } },
    }));
    expect([...providers].sort()).toEqual([
      "antigravity",
      "codex",
      "copilot",
      "cursor",
      "hermes",
      "kilo",
      "lmstudio",
      "muse",
      "omp",
      "opencode",
      "pi",
    ]);
  });

  it("reads nothing for invalid or failed settings", async () => {
    expect(
      (await allowedProvidersFor(async () => ({ status: "invalid", error: "bad" }))).size,
    ).toBe(0);
    expect(
      (
        await allowedProvidersFor(async () => {
          throw new Error("unavailable");
        })
      ).size,
    ).toBe(0);
  });
});
