import { PassThrough } from "node:stream";
import { connectCodexRpc } from "./codex.js";

export const REDEEM = "account/rateLimitResetCredit/consume";

/** What Codex's app-server says about the login in one home; without `email` or `type`, none. */
export interface CodexLogin {
  readonly type?: string;
  readonly email?: string | null;
  readonly accountId?: string | undefined;
  readonly credits?: number;
  readonly fails?: "account/read" | "account/rateLimits/read" | typeof REDEEM;
}

/** Connects to an app-server for the login in `home` and notes the methods it was asked for. */
export function openCodex(login: CodexLogin, home: string, methods: string[] = []) {
  const { type = "chatgpt", email, accountId, credits = 0, fails } = login;
  const isSignedIn = email !== undefined || login.type !== undefined;
  const results: Record<string, unknown> = {
    "account/read": { account: isSignedIn ? { type, email, planType: "plus" } : null },
    "account/rateLimits/read": {
      accountId,
      rateLimits: { primary: { usedPercent: credits, windowDurationMins: 300 } },
      rateLimitResetCredits: { availableCount: credits },
    },
    [REDEEM]: { outcome: "reset" },
  };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let isReady = false;
  stdin.on("data", (line) => {
    const { id, method } = JSON.parse(String(line));
    if (method === "initialized") isReady = true;
    if (id === undefined) return;
    methods.push(method);
    let error: string | undefined;
    if (!isReady && method !== "initialize") error = "Not initialized";
    if (fails === method) error = `cannot open ${home}/auth.json`;
    const answer = error ? { error: { message: error } } : { result: results[method] ?? {} };
    stdout.write(`${JSON.stringify({ id, ...answer })}\n`);
  });
  return connectCodexRpc({ stdin, stdout });
}
