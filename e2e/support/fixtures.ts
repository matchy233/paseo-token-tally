import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const E2E_MODELS = {
  claudePriced: "claude-sonnet-4-5",
  claudeUnpriced: "custom-e2e-model",
  codexPriced: "gpt-5",
} as const;

export const E2E_PROJECTS = { alpha: "alpha-app", beta: "beta-lib" } as const;

const RATES = {
  [E2E_MODELS.claudePriced]: {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 3e-7,
    cache_creation_input_token_cost: 3.75e-6,
  },
  [E2E_MODELS.codexPriced]: {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 1.25e-7,
  },
};

/** Writes sessions of Claude Code and Codex up to now, and prices, so that none are fetched. */
export async function seedUsage(home: string, paseoHome: string) {
  const { claudePriced, claudeUnpriced, codexPriced } = E2E_MODELS;
  const alpha = join(home, "projects", E2E_PROJECTS.alpha);
  const beta = join(home, "projects", E2E_PROJECTS.beta);
  await mkdir(alpha, { recursive: true });
  await mkdir(beta, { recursive: true });

  const now = Date.now();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const turn = (
    sessionId: string,
    hoursAgo: number,
    [input, cached, created, output]: readonly number[] = [1_000, 1_000, 200, 200],
    { cwd = alpha, model = claudePriced as string } = {},
  ) => ({
    type: "assistant",
    timestamp: at(hoursAgo),
    sessionId,
    requestId: `request-${hoursAgo}`,
    cwd,
    message: {
      id: `message-${hoursAgo}`,
      model,
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cached,
        cache_creation_input_tokens: created,
        output_tokens: output,
      },
    },
  });
  const codexLine = (type: string, payload: object) => ({ type, timestamp: at(2), payload });
  const codexDay = at(2).slice(0, 10).replaceAll("-", "/");

  const sessions: Readonly<Record<string, readonly object[]>> = {
    ".claude/projects/alpha-app/recent.jsonl": [
      turn("recent", 2, [15_000, 25_000, 5_000, 3_000]),
      ...Array.from({ length: 10 }, (_, hour) => turn("recent", 4 + hour)),
    ],
    ".claude/projects/alpha-app/earlier.jsonl": [
      turn("earlier", 30, [8_000, 10_000, 2_000, 1_500]),
      ...Array.from({ length: 12 }, (_, day) => turn(`day-${day}`, (15 + day) * 24)),
    ],
    ".claude/projects/beta-lib/unpriced.jsonl": [
      turn("unpriced", 3, [10_000, 2_000, 1_000, 2_000], { cwd: beta, model: claudeUnpriced }),
    ],
    [`.codex/sessions/${codexDay}/rollout-alpha.jsonl`]: [
      codexLine("session_meta", { id: "codex", cwd: alpha }),
      codexLine("turn_context", { model: codexPriced }),
      codexLine("token_usage_record", {
        response_id: "response",
        usage: {
          input_tokens: 12_000,
          cached_input_tokens: 4_000,
          cache_write_input_tokens: 0,
          output_tokens: 1_500,
          reasoning_output_tokens: 300,
          total_tokens: 13_500,
        },
      }),
    ],
  };
  const write = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  for (const [name, lines] of Object.entries(sessions)) {
    await write(join(home, name), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  const rates = join(paseoHome, "plugin-data/token-tally/litellm-rates.json");
  await write(rates, JSON.stringify({ fetchedAtMs: now, document: RATES }));
}
