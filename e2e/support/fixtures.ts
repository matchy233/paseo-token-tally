import { mkdir, writeFile } from "node:fs/promises";
import * as NodePath from "node:path";

const HOUR_MS = 3_600_000;

export const E2E_MODELS = {
  claudePriced: "claude-sonnet-4-5",
  claudeUnpriced: "custom-e2e-model",
  codexPriced: "gpt-5",
} as const;

export const E2E_PROJECTS = {
  alpha: "alpha-app",
  beta: "beta-lib",
} as const;

const SEEDED_RATES = {
  [E2E_MODELS.claudePriced]: {
    input_cost_per_token: 0.000003,
    output_cost_per_token: 0.000015,
    cache_read_input_token_cost: 0.0000003,
    cache_creation_input_token_cost: 0.00000375,
  },
  [E2E_MODELS.codexPriced]: {
    input_cost_per_token: 0.00000125,
    output_cost_per_token: 0.00001,
    cache_read_input_token_cost: 0.000000125,
  },
} as const;

interface ClaudeTurnSpec {
  readonly timestampMs: number;
  readonly sessionId: string;
  readonly requestId: string;
  readonly messageId: string;
  readonly model: string;
  readonly cwd: string;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
}

function claudeTurnLine(spec: ClaudeTurnSpec): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(spec.timestampMs).toISOString(),
    sessionId: spec.sessionId,
    requestId: spec.requestId,
    cwd: spec.cwd,
    message: {
      id: spec.messageId,
      model: spec.model,
      usage: {
        input_tokens: spec.inputTokens,
        cache_read_input_tokens: spec.cacheReadTokens,
        cache_creation_input_tokens: spec.cacheCreationTokens,
        output_tokens: spec.outputTokens,
      },
    },
  });
}

function codexRolloutLines(spec: {
  readonly timestampMs: number;
  readonly sessionId: string;
  readonly cwd: string;
  readonly model: string;
  readonly responseId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}): string {
  const iso = new Date(spec.timestampMs).toISOString();
  const lines = [
    {
      type: "session_meta",
      timestamp: iso,
      payload: { id: spec.sessionId, cwd: spec.cwd },
    },
    {
      type: "turn_context",
      timestamp: iso,
      payload: { model: spec.model },
    },
    {
      type: "token_usage_record",
      timestamp: iso,
      payload: {
        response_id: spec.responseId,
        usage: {
          input_tokens: spec.inputTokens,
          cached_input_tokens: spec.cachedInputTokens,
          cache_write_input_tokens: 0,
          output_tokens: spec.outputTokens,
          reasoning_output_tokens: spec.reasoningTokens,
          total_tokens: spec.inputTokens + spec.outputTokens,
        },
      },
    },
  ];
  return lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
}

function utcDateSegments(timestampMs: number): [string, string, string] {
  const date = new Date(timestampMs);
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return [year, month, day];
}

async function writeJsonLines(filePath: string, lines: readonly string[]): Promise<void> {
  await mkdir(NodePath.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
}

/**
 * Writes deterministic synthetic Claude + Codex transcripts and an offline-safe LiteLLM rate
 * cache into an isolated temp `home` and `paseoHome`.
 */
export async function seedSyntheticFixtures(options: {
  readonly home: string;
  readonly paseoHome: string;
  readonly nowMs?: number;
}): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const alphaDir = NodePath.join(options.home, "projects", E2E_PROJECTS.alpha);
  const betaDir = NodePath.join(options.home, "projects", E2E_PROJECTS.beta);
  await Promise.all([
    mkdir(alphaDir, { recursive: true }),
    mkdir(betaDir, { recursive: true }),
  ]);

  const ratesPath = NodePath.join(
    options.paseoHome,
    "plugin-data",
    "token-tally",
    "litellm-rates.json",
  );
  await mkdir(NodePath.dirname(ratesPath), { recursive: true });
  await writeFile(
    ratesPath,
    JSON.stringify({ fetchedAtMs: nowMs, document: SEEDED_RATES }),
    "utf8",
  );

  const claudeAlphaDir = NodePath.join(options.home, ".claude", "projects", "alpha-app");
  const claudeBetaDir = NodePath.join(options.home, ".claude", "projects", "beta-lib");

  const hourlyTurns = Array.from({ length: 10 }, (_, index) => {
    const hoursAgo = index + 4;
    return claudeTurnLine({
      timestampMs: nowMs - hoursAgo * HOUR_MS,
      sessionId: "claude-alpha-recent",
      requestId: `req-alpha-hourly-${hoursAgo}`,
      messageId: `msg-alpha-hourly-${hoursAgo}`,
      model: E2E_MODELS.claudePriced,
      cwd: alphaDir,
      inputTokens: 1_000,
      cacheReadTokens: 1_000,
      cacheCreationTokens: 200,
      outputTokens: 200,
    });
  });

  await writeJsonLines(NodePath.join(claudeAlphaDir, "session-recent.jsonl"), [
    claudeTurnLine({
      timestampMs: nowMs - 2 * HOUR_MS,
      sessionId: "claude-alpha-recent",
      requestId: "req-alpha-recent",
      messageId: "msg-alpha-recent",
      model: E2E_MODELS.claudePriced,
      cwd: alphaDir,
      inputTokens: 15_000,
      cacheReadTokens: 25_000,
      cacheCreationTokens: 5_000,
      outputTokens: 3_000,
    }),
    ...hourlyTurns,
  ]);

  const dailyHistoryTurns = Array.from({ length: 12 }, (_, index) => {
    const daysAgo = index + 15;
    return claudeTurnLine({
      timestampMs: nowMs - daysAgo * 24 * HOUR_MS,
      sessionId: `claude-alpha-day-${daysAgo}`,
      requestId: `req-alpha-day-${daysAgo}`,
      messageId: `msg-alpha-day-${daysAgo}`,
      model: E2E_MODELS.claudePriced,
      cwd: alphaDir,
      inputTokens: 1_000,
      cacheReadTokens: 1_000,
      cacheCreationTokens: 200,
      outputTokens: 200,
    });
  });

  await writeJsonLines(NodePath.join(claudeAlphaDir, "session-earlier.jsonl"), [
    claudeTurnLine({
      timestampMs: nowMs - 30 * HOUR_MS,
      sessionId: "claude-alpha-earlier",
      requestId: "req-alpha-earlier",
      messageId: "msg-alpha-earlier",
      model: E2E_MODELS.claudePriced,
      cwd: alphaDir,
      inputTokens: 8_000,
      cacheReadTokens: 10_000,
      cacheCreationTokens: 2_000,
      outputTokens: 1_500,
    }),
    ...dailyHistoryTurns,
  ]);

  await writeJsonLines(NodePath.join(claudeBetaDir, "session-unpriced.jsonl"), [
    claudeTurnLine({
      timestampMs: nowMs - 3 * HOUR_MS,
      sessionId: "claude-beta-unpriced",
      requestId: "req-beta-unpriced",
      messageId: "msg-beta-unpriced",
      model: E2E_MODELS.claudeUnpriced,
      cwd: betaDir,
      inputTokens: 10_000,
      cacheReadTokens: 2_000,
      cacheCreationTokens: 1_000,
      outputTokens: 2_000,
    }),
  ]);

  const codexTimestampMs = nowMs - 2 * HOUR_MS + 120_000;
  const [year, month, day] = utcDateSegments(codexTimestampMs);
  const codexFile = NodePath.join(
    options.home,
    ".codex",
    "sessions",
    year,
    month,
    day,
    "rollout-e2e-alpha.jsonl",
  );
  await mkdir(NodePath.dirname(codexFile), { recursive: true });
  await writeFile(
    codexFile,
    codexRolloutLines({
      timestampMs: codexTimestampMs,
      sessionId: "codex-alpha-recent",
      cwd: alphaDir,
      model: E2E_MODELS.codexPriced,
      responseId: "resp-codex-alpha",
      inputTokens: 12_000,
      cachedInputTokens: 4_000,
      outputTokens: 1_500,
      reasoningTokens: 300,
    }),
    "utf8",
  );
}
