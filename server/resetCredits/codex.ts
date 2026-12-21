// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): the reset-credit parts of
// apps/server/src/provider/codexUsageLimits.ts and Drivers/CodexDriver.ts. Codex reads and redeems
// its own credits through `codex app-server`, so the daemon never handles the Codex token.
import type { Readable, Writable } from "node:stream";
import { z } from "zod";

import {
  ResetCreditOutcome,
  type AccountResetCredits,
  type ResetCreditOption,
} from "../../shared/contracts/resetCredits.js";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { parseCodexRateLimitsPayload } from "../quota/normalize.js";

const REQUEST_TIMEOUT_MS = 20_000;

const ResetCredit = z.object({
  status: z.string(),
  expiresAt: z.number().nullable().optional(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});
type ResetCredit = z.infer<typeof ResetCredit>;
const ResetCreditsSummary = z.object({
  availableCount: z.number().int().nonnegative(),
  credits: z.array(ResetCredit).nullable().optional(),
});
const AccountResponse = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.string().nullable().optional(),
      planType: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});
const RateLimitsResponse = z.object({
  rateLimits: z.unknown().optional(),
  rateLimitResetCredits: z.unknown().optional(),
});
const ConsumeResponse = z.object({ outcome: ResetCreditOutcome });

/** Codex's credit summary as one "next credit" option, as T3 offers it. */
export function codexResetCredits(
  summary: unknown,
  email: string | null,
): AccountResetCredits | undefined {
  const parsed = ResetCreditsSummary.safeParse(summary);
  if (!parsed.success) return undefined;
  const { availableCount, credits } = parsed.data;
  return {
    provider: "codex",
    email,
    availableCount,
    options: availableCount === 0 ? [] : [nextCreditOption(availableCount, credits ?? [])],
  };
}

function nextCreditOption(
  availableCount: number,
  credits: readonly ResetCredit[],
): ResetCreditOption {
  const available = credits.filter((credit) => credit.status === "available");
  const expiries = available.flatMap((credit) =>
    typeof credit.expiresAt === "number" ? [credit.expiresAt] : [],
  );
  const first = available[0];
  return {
    creditId: null,
    label: first?.title || "Codex reset",
    description: first?.description || "Resets your current Codex rate-limit windows.",
    availableCount,
    ...(expiries.length > 0
      ? { expiresAt: new Date(Math.min(...expiries) * 1000).toISOString() }
      : {}),
  };
}

export interface CodexRpc {
  request(method: string, params: unknown): Promise<unknown>;
  close(): Promise<void>;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

const RpcReply = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

/** Joins chunks into lines. Split only on LF: U+2028/U+2029 are valid raw characters inside Codex JSON. */
function lineReader(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = "";
  return (chunk) => {
    const lines = (buffer + chunk.toString()).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) if (line.trim()) onLine(line.trim());
  };
}

/** Newline-delimited JSON-RPC over a Codex app-server's stdio, after Codex's initialize handshake. */
export async function connectCodexRpc(io: {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly close?: () => Promise<void>;
}): Promise<CodexRpc> {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed = false;
  let fatalError: Error | null = null;

  const closeOnce = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await io.close?.().catch(() => {});
  };

  const failAll = (error: Error): void => {
    if (fatalError === null) fatalError = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    void closeOnce();
  };

  const toError = (error: unknown): Error =>
    error instanceof Error ? error : new Error(String(error));

  const writeMessage = (payload: string): void => {
    try {
      io.stdin.write(payload, (error) => {
        if (error) failAll(toError(error));
      });
    } catch (error) {
      failAll(toError(error));
    }
  };

  const settle = (line: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      failAll(new Error(`Codex sent malformed JSON: ${toError(error).message}`));
      return;
    }
    const reply = RpcReply.safeParse(parsed);
    if (!reply.success) return; // A notification or a request from Codex: nothing to answer here.
    const waiter = pending.get(reply.data.id);
    pending.delete(reply.data.id);
    if (reply.data.error) waiter?.reject(new Error(reply.data.error.message));
    else waiter?.resolve(reply.data.result);
  };

  io.stdout.on("data", lineReader(settle));
  io.stdout.on("error", (error) => failAll(toError(error)));
  io.stdin.on("error", (error) => failAll(toError(error)));
  io.stdout.on("end", () => failAll(new Error("Codex exited before it answered.")));

  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      if (fatalError !== null) {
        reject(fatalError);
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex did not answer ${method}.`));
      }, REQUEST_TIMEOUT_MS);
      const done =
        <Value>(fn: (value: Value) => void) =>
        (value: Value) => {
          clearTimeout(timer);
          fn(value);
        };
      pending.set(id, { resolve: done(resolve), reject: done(reject) });
      writeMessage(`${JSON.stringify({ id, method, params })}\n`);
    });

  try {
    await request("initialize", {
      clientInfo: {
        name: "token_tally_plugin",
        title: "Paseo Token Tally plugin",
        version: "0.0.0",
      },
    });
    writeMessage(`${JSON.stringify({ method: "initialized", params: {} })}\n`);
  } catch (error) {
    await closeOnce();
    throw error;
  }
  return { request, close: closeOnce };
}

export type OpenCodexRpc = () => Promise<CodexRpc>;

async function withCodex<Value>(
  open: OpenCodexRpc,
  use: (rpc: CodexRpc) => Promise<Value>,
): Promise<Value> {
  const rpc = await open();
  try {
    return await use(rpc);
  } finally {
    await rpc.close();
  }
}

/** Extracts normalized quota snapshots from Codex `account/rateLimits/read`'s `rateLimits` payload. */
export function parseCodexRateLimits(
  rawRateLimits: unknown,
  meta: {
    readonly email: string | null;
    readonly planType?: string | null;
    readonly capturedAtMs: number;
  },
): QuotaSnapshotInput[] {
  return parseCodexRateLimitsPayload(rawRateLimits, {
    accountKey: meta.email?.trim().toLowerCase() || "codex-local",
    accountLabel: meta.email?.trim() || "Codex",
    planType: meta.planType ?? null,
    capturedAtMs: meta.capturedAtMs,
    source: "cli",
  });
}

/** Reads both banked reset credits and live rate-limit windows from Codex `app-server`. */
export function readCodexQuotaSnapshot(
  open: OpenCodexRpc,
  nowMs = Date.now(),
): Promise<{
  readonly credits: AccountResetCredits | undefined;
  readonly snapshots: QuotaSnapshotInput[];
}> {
  return withCodex(open, async (rpc) => {
    const account = AccountResponse.parse(
      await rpc.request("account/read", { refreshToken: false }),
    ).account;
    if (account?.type !== "chatgpt") return { credits: undefined, snapshots: [] };
    const email = account.email?.trim() || null;
    const limits = RateLimitsResponse.parse(await rpc.request("account/rateLimits/read", null));
    return {
      credits: codexResetCredits(limits.rateLimitResetCredits, email),
      snapshots: parseCodexRateLimits(limits.rateLimits, {
        email,
        planType: account.planType ?? null,
        capturedAtMs: nowMs,
      }),
    };
  });
}

/** The signed-in ChatGPT account's banked resets; undefined for API-key and signed-out logins. */
export function readCodexResetCredits(
  open: OpenCodexRpc,
): Promise<AccountResetCredits | undefined> {
  return withCodex(open, async (rpc) => {
    const account = AccountResponse.parse(
      await rpc.request("account/read", { refreshToken: false }),
    ).account;
    if (account?.type !== "chatgpt") return undefined;
    const email = account.email?.trim() || null;
    const limits = RateLimitsResponse.parse(await rpc.request("account/rateLimits/read", null));
    return codexResetCredits(limits.rateLimitResetCredits, email);
  });
}

/** Redeems Codex's next credit. `requestId` is the attempt's idempotency key. */
export function redeemCodexResetCredit(
  open: OpenCodexRpc,
  requestId: string,
): Promise<ResetCreditOutcome> {
  return withCodex(open, async (rpc) => {
    const response = ConsumeResponse.safeParse(
      await rpc.request("account/rateLimitResetCredit/consume", { idempotencyKey: requestId }),
    );
    if (!response.success) throw new Error("Codex could not redeem the reset.");
    return response.data.outcome;
  });
}
