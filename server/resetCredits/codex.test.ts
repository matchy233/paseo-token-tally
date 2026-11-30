import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import {
  codexResetCredits,
  connectCodexRpc,
  readCodexResetCredits,
  redeemCodexResetCredit,
  type CodexRpc,
} from "./codex.js";

const credit = (overrides: Record<string, unknown>) => ({
  id: "c1",
  status: "available",
  grantedAt: 1,
  resetType: "codexRateLimits",
  ...overrides,
});

describe("codexResetCredits", () => {
  it("offers the next credit with the soonest expiry of the available ones", () => {
    expect(
      codexResetCredits(
        {
          availableCount: 2,
          credits: [
            credit({
              expiresAt: 1_800_000_000,
              title: "Rate limit reset",
              description: "Clears your limits.",
            }),
            credit({ id: "c2", expiresAt: 1_790_000_000 }),
            credit({ id: "c3", status: "redeemed", expiresAt: 1_700_000_000 }),
          ],
        },
        "me@example.com",
      ),
    ).toEqual({
      provider: "codex",
      email: "me@example.com",
      availableCount: 2,
      options: [
        {
          creditId: null,
          label: "Rate limit reset",
          description: "Clears your limits.",
          availableCount: 2,
          expiresAt: new Date(1_790_000_000_000).toISOString(),
        },
      ],
    });
  });

  it("reads the expiry of a single credit", () => {
    expect(
      codexResetCredits(
        { availableCount: 1, credits: [credit({ expiresAt: 1_790_000_000 })] },
        null,
      )?.options[0]?.expiresAt,
    ).toBe(new Date(1_790_000_000_000).toISOString());
  });

  it("names the reset itself when Codex gives only a count", () => {
    expect(codexResetCredits({ availableCount: 1, credits: null }, null)).toEqual({
      provider: "codex",
      email: null,
      availableCount: 1,
      options: [
        {
          creditId: null,
          label: "Codex reset",
          description: "Resets your current Codex rate-limit windows.",
          availableCount: 1,
        },
      ],
    });
  });

  it("offers nothing when no credit is banked or the answer is unreadable", () => {
    expect(codexResetCredits({ availableCount: 0, credits: [] }, null)).toEqual({
      provider: "codex",
      email: null,
      availableCount: 0,
      options: [],
    });
    expect(codexResetCredits({ availableCount: -1 }, null)).toBeUndefined();
    expect(codexResetCredits(null, null)).toBeUndefined();
  });
});

/** A fake app-server: answers each request line through `answer`, records what it was sent. */
function fakeServer(answer: (method: string, params: unknown) => unknown) {
  const input = new PassThrough();
  const output = new PassThrough();
  const sent: { method: string; params: unknown; id?: number }[] = [];
  let buffer = "";
  input.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const message = JSON.parse(buffer.slice(0, newline)) as {
        id?: number;
        method: string;
        params: unknown;
      };
      buffer = buffer.slice(newline + 1);
      sent.push(message);
      if (message.id !== undefined) {
        const result = answer(message.method, message.params);
        const reply =
          result instanceof Error
            ? { id: message.id, error: { code: -1, message: result.message } }
            : { id: message.id, result };
        // Split the reply to prove the reader joins partial lines.
        const line = `${JSON.stringify(reply)}\n`;
        output.write(`{"method":"note","params":{}}\n${line.slice(0, 5)}`);
        output.write(line.slice(5));
      }
      newline = buffer.indexOf("\n");
    }
  });
  return { stdin: input, stdout: output, sent };
}

describe("connectCodexRpc", () => {
  it("initializes, then pairs each answer with its request", async () => {
    const server = fakeServer((method) => (method === "initialize" ? {} : { method }));
    const rpc = await connectCodexRpc(server);
    expect(await Promise.all([rpc.request("a", { x: 1 }), rpc.request("b", null)])).toEqual([
      { method: "a" },
      { method: "b" },
    ]);
    expect(server.sent.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "a",
      "b",
    ]);
    expect(server.sent[0]?.params).toMatchObject({ clientInfo: { name: "token_tally_plugin" } });
    expect(server.sent[1]).not.toHaveProperty("id");
  });

  it("rejects with Codex's error message", async () => {
    const rpc = await connectCodexRpc(
      fakeServer((method) => (method === "initialize" ? {} : new Error("not signed in"))),
    );
    await expect(rpc.request("a", null)).rejects.toThrow("not signed in");
  });

  it("gives up on a request Codex never answers", async () => {
    const rpc = await connectCodexRpc(
      fakeServer((method) => (method === "initialize" ? {} : undefined)),
    );
    vi.useFakeTimers();
    try {
      const silent = connectCodexRpc({ stdin: new PassThrough(), stdout: new PassThrough() });
      vi.advanceTimersByTime(20_000);
      await expect(silent).rejects.toThrow("Codex did not answer initialize.");
    } finally {
      vi.useRealTimers();
    }
    await rpc.close();
  });

  it("rejects pending requests when Codex exits", async () => {
    const server = fakeServer((method) => (method === "initialize" ? {} : undefined));
    server.stdin.removeAllListeners("data");
    const pending = connectCodexRpc(server);
    server.stdout.end();
    await expect(pending).rejects.toThrow("Codex exited");
  });
});

function fakeRpc(
  answers: Record<string, unknown>,
): CodexRpc & { calls: [string, unknown][]; closed: boolean } {
  const rpc = {
    calls: [] as [string, unknown][],
    closed: false,
    async request(method: string, params: unknown) {
      rpc.calls.push([method, params]);
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async close() {
      rpc.closed = true;
    },
  };
  return rpc;
}

describe("readCodexResetCredits", () => {
  it("reads the signed-in account and its banked resets, then closes Codex", async () => {
    const rpc = fakeRpc({
      "account/read": { account: { type: "chatgpt", email: "me@example.com", planType: "plus" } },
      "account/rateLimits/read": { rateLimits: {}, rateLimitResetCredits: { availableCount: 1 } },
    });
    expect(await readCodexResetCredits(async () => rpc)).toMatchObject({
      email: "me@example.com",
      availableCount: 1,
    });
    expect(rpc.calls.map(([method]) => method)).toEqual([
      "account/read",
      "account/rateLimits/read",
    ]);
    expect(rpc.closed).toBe(true);
  });

  it("reads nothing for API-key logins, and closes Codex after a failure", async () => {
    const apiKey = fakeRpc({ "account/read": { account: { type: "apiKey" } } });
    expect(await readCodexResetCredits(async () => apiKey)).toBeUndefined();
    const failing = fakeRpc({
      "account/read": { account: { type: "chatgpt", email: null } },
      "account/rateLimits/read": new Error("boom"),
    });
    await expect(readCodexResetCredits(async () => failing)).rejects.toThrow("boom");
    expect([apiKey.closed, failing.closed]).toEqual([true, true]);
  });
});

describe("redeemCodexResetCredit", () => {
  it("redeems the next credit under the attempt's idempotency key", async () => {
    const rpc = fakeRpc({ "account/rateLimitResetCredit/consume": { outcome: "reset" } });
    expect(await redeemCodexResetCredit(async () => rpc, "r-1")).toBe("reset");
    expect(rpc.calls).toEqual([
      ["account/rateLimitResetCredit/consume", { idempotencyKey: "r-1" }],
    ]);
    expect(rpc.closed).toBe(true);
  });

  it("refuses an outcome it does not know", async () => {
    const rpc = fakeRpc({ "account/rateLimitResetCredit/consume": { outcome: "maybe" } });
    await expect(redeemCodexResetCredit(async () => rpc, "r-1")).rejects.toThrow(
      "Codex could not redeem the reset.",
    );
  });
});
