import { PassThrough, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import { codexEnv, codexResetCredits, connectCodexRpc, readCodexQuotaSnapshot } from "./codex.js";
import { type CodexLogin, openCodex } from "./codex.fixtures.js";

it.each<[string, string, (stdout: PassThrough) => Error | null]>([
  [
    "answers with something other than JSON",
    "Codex sent malformed JSON",
    (stdout) => {
      stdout.write("not-json\n");
      return null;
    },
  ],
  ["no longer listens", "write EOF", () => new Error("write EOF")],
])("fails every request, and closes once, when Codex %s", async (_, message, respond) => {
  const stdout = new PassThrough();
  const stdin = new Writable({
    write(line, _encoding, done) {
      const { method } = JSON.parse(String(line));
      if (method === "initialize") stdout.write('{"id":1,"result":{}}\n');
      done(method === "account/read" ? respond(stdout) : null);
    },
  });
  const close = vi.fn(async () => {});
  const rpc = await connectCodexRpc({ stdin, stdout, close });
  await expect(rpc.request("account/read", {})).rejects.toThrow(message);
  await expect(rpc.request("account/read", {})).rejects.toThrow(message);
  expect(close).toHaveBeenCalledOnce();
});

it("shows when the first of an account's resets expires", () => {
  const credit = (title: string, day: string) => ({
    status: "available",
    expiresAt: Date.parse(`${day}T00:00:00Z`) / 1000,
    title,
  });
  const credits = [credit("Reset", "2026-12-25"), credit("Soonest", "2026-12-18")];
  expect(codexResetCredits({ availableCount: 2, credits }, "codex@example.com")).toMatchObject({
    provider: "codex",
    email: "codex@example.com",
    availableCount: 2,
    options: [{ expiresAt: "2026-12-18T00:00:00.000Z" }],
  });
});

it("reads the resets and limits of one login, or fails", async () => {
  const read = (login: CodexLogin) => readCodexQuotaSnapshot(() => openCodex(login, "/home"), 0);
  expect(await read({ email: "a@example.com", credits: 2 })).toMatchObject({
    credits: { availableCount: 2 },
    snapshots: [{ accountKey: "a@example.com" }],
  });
  expect(await read({ type: "apiKey" })).toEqual({ snapshots: [] });
  const stale = read({ email: "c@example.com", fails: "account/rateLimits/read" });
  await expect(stale).rejects.toThrow("cannot open");
});

it("keeps keys and another home of this process away from Codex", () => {
  const inherited = {
    PATH: "/bin",
    Codex_Home: "/elsewhere",
    OPENAI_API_KEY: "k",
    openai_base_url: "u",
    CODEX_API_KEY: "k",
    CODEX_ACCESS_TOKEN: "t",
  };
  expect(codexEnv(inherited, "/work")).toEqual({ PATH: "/bin", CODEX_HOME: "/work" });
});
