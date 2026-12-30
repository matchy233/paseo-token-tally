// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): apps/web/src/components/usage/
// usageBreakdown.ts and usageProviders.ts, reshaped for this plugin's bucket contract.
import type { ActivityBucket } from "../shared/activity.js";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import { totalTokens as tokenCount } from "../shared/tokenTotals.js";
import type {
  CategoryCost,
  TokenTotals,
  UsageBucket,
  UsageProvider,
  UsageSummary,
} from "../shared/usage.js";
import {
  type Amount,
  amountOf,
  type BreakdownAmount,
  groupBy,
  metricValue,
  rankRows,
  share,
  sharesOf,
  sums,
  totalOf,
  type UsageMetric,
} from "./amounts.js";

export { type Amount, metricValue, share, tokenCount, type UsageMetric };

/** Chart and list order when nothing else ranks them. */
export const PROVIDER_ORDER: readonly UsageProvider[] = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
  "copilot",
  "omp",
  "kilo",
];
export const ALL_PROVIDERS: ReadonlySet<UsageProvider> = new Set(PROVIDER_ORDER);

/** Plan limits also cover providers that have no transcripts. */
export const QUOTA_PROVIDER_ORDER: readonly QuotaProvider[] = [...PROVIDER_ORDER, "mistral-vibe"];
export const ALL_QUOTA_PROVIDERS: ReadonlySet<QuotaProvider> = new Set(QUOTA_PROVIDER_ORDER);

export const PROVIDER_LABELS: Record<QuotaProvider, string> = {
  codex: "Codex",
  claude: "Claude Code",
  grok: "Grok Build",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  muse: "Muse Code",
  copilot: "GitHub Copilot",
  omp: "OMP",
  kilo: "Kilo Code",
  "mistral-vibe": "Mistral Vibe",
};

export { knownProvider } from "../shared/contracts/quotaSnapshots.js";

/** Read problems worth showing above the overview. Missing CLIs are normal and stay quiet. */
export function usageNotices(summary: UsageSummary, visible: ReadonlySet<UsageProvider>): string[] {
  const notices = summary.sources
    .filter((source) => source.status === "failed" && visible.has(source.provider))
    .map(
      (source) =>
        `${PROVIDER_LABELS[source.provider]}: ${source.message ?? "usage could not be read."}`,
    );
  if (summary.pricing.status === "unavailable") {
    notices.push("Model prices are unavailable, so costs may read $0.00.");
  }
  return notices;
}

export interface MergedUsageProject {
  name: string;
  root: string | null;
  remote: string | null;
  /** Summed across machines; a session counts on the machine that read it. */
  sessions?: number;
  roots: Record<string, string | null>;
}

/** A bucket after the merge, still tied to the machine that read it. */
export interface MergedUsageBucket extends UsageBucket {
  readonly serverId: string;
}

export interface MergedActivityBucket extends ActivityBucket {
  readonly serverId: string;
}

export type MergedUsageAgent = NonNullable<UsageSummary["agents"]>[string] & {
  /** The machine the agent runs on, and its id there; the merged key joins the two. */
  readonly serverId: string;
  readonly id: string;
};

export interface MergedUsageSummary extends Omit<
  UsageSummary,
  "buckets" | "activityBuckets" | "projects" | "agents"
> {
  buckets: MergedUsageBucket[];
  activityBuckets?: MergedActivityBucket[];
  projects: Record<string, MergedUsageProject>;
  agents: Record<string, MergedUsageAgent>;
}

export interface MachineSummaryContribution {
  readonly serverId: string;
  readonly summary: UsageSummary;
}

const TOKENS = [
  "uncachedInputTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
  "outputTokens",
  "reasoningTokens",
] as const satisfies readonly (keyof TokenTotals)[];
const CATEGORIES = [
  "input",
  "cacheRead",
  "cacheWrite",
  "output",
] as const satisfies readonly (keyof CategoryCost)[];

/** As `sums`, but a figure that every row leaves out stays absent. */
const knownSums = <Field extends string>(
  rows: Parameters<typeof sums<Field>>[0],
  fields: readonly Field[],
): Partial<Record<Field, number>> =>
  sums(
    rows,
    fields.filter((field) => rows.some((row) => row[field] !== undefined)),
  );

/** Older servers omit the priced count; their savings covered every cached token. */
const pricedCachedTokens = ({ pricedCachedInputTokens, totals }: UsageBucket) =>
  pricedCachedInputTokens ?? totals.cachedInputTokens;

export function sumBucketFigures(
  prior: UsageBucket,
  entry: UsageBucket,
): Omit<UsageBucket, "bucket" | "provider" | "model" | "project" | "agent"> {
  const rows = [prior, entry];
  return {
    totals: sums([prior.totals, entry.totals], TOKENS),
    categoryCostUsd: sums([prior.categoryCostUsd, entry.categoryCostUsd], CATEGORIES),
    ...sums(rows, ["costUsd", "cacheSavingsUsd", "records", "unpricedRecords"]),
    ...knownSums(rows, ["unpricedTokens", "fastCostUsd", "ultrafastCostUsd", "speedPremiumUsd"]),
    ...(rows.some(({ pricedCachedInputTokens }) => pricedCachedInputTokens !== undefined)
      ? { pricedCachedInputTokens: pricedCachedTokens(prior) + pricedCachedTokens(entry) }
      : {}),
  };
}

export const sumActivityFigures = (prior: ActivityBucket, entry: ActivityBucket) => ({
  ...sums([prior, entry], ["calls", "errors"]),
  ...knownSums(
    [prior, entry],
    ["durationMs", "durationCount", "estInputTokens", "estOutputTokens"],
  ),
});

const agentKey = (serverId: string, id: string | null | undefined) =>
  id == null ? null : `${serverId}:${id}`;

/** Every machine's rows, each with the machine that read it. */
const taggedRows = <Row extends Pick<UsageBucket, "project" | "agent">>(
  contributions: readonly MachineSummaryContribution[],
  rowsOf: (summary: UsageSummary) => readonly Row[] | undefined,
) =>
  contributions.flatMap(({ serverId, summary }) =>
    (rowsOf(summary) ?? []).map((row) => ({
      ...row,
      serverId,
      project: row.project ?? null,
      agent: agentKey(serverId, row.agent),
    })),
  );

function mergeProjects(contributions: readonly MachineSummaryContribution[]) {
  const projects = new Map<string, MergedUsageProject>();
  for (const { serverId, summary } of contributions) {
    for (const [key, project] of Object.entries(summary.projects ?? {})) {
      const held = projects.get(key);
      projects.set(key, {
        name: held?.name ?? project.name,
        root: held?.root ?? project.root,
        remote: held?.remote ?? project.remote,
        roots: { ...held?.roots, [serverId]: project.root },
        ...knownSums([held ?? {}, project], ["sessions"]),
      });
    }
  }
  return Object.fromEntries(projects);
}

/** Rebuilds attribution after the host merger has selected sources, pricing and duplicate stores. */
export function mergeMachineSummaries(
  base: UsageSummary,
  contributions: readonly MachineSummaryContribution[],
): MergedUsageSummary {
  const { outsideSessions: _outside, activityBuckets: _activity, ...rest } = base;
  const summaries = contributions.map(({ summary }) => summary);
  return {
    ...rest,
    ...knownSums(summaries, ["outsideSessions"]),
    buckets: taggedRows(contributions, ({ buckets }) => buckets),
    ...(summaries.some(({ activityBuckets }) => activityBuckets)
      ? { activityBuckets: taggedRows(contributions, ({ activityBuckets }) => activityBuckets) }
      : {}),
    projects: mergeProjects(contributions),
    agents: Object.fromEntries(
      contributions.flatMap(({ serverId, summary }) =>
        Object.entries(summary.agents ?? {}).map(([id, agent]) => [
          `${serverId}:${id}`,
          { ...agent, serverId, id, parentId: agentKey(serverId, agent.parentId) },
        ]),
      ),
    ),
  };
}

export interface ProviderTotals extends BreakdownAmount {
  readonly provider: UsageProvider;
  /** Null when a filter narrower than providers leaves the count without a true figure. */
  readonly sessions: number | null;
}

export interface ModelTotals extends BreakdownAmount {
  readonly provider: UsageProvider;
  readonly model: string;
  /** Every record of this model lacked a price, so its cost is unknown rather than zero. */
  readonly unpriced: boolean;
  /** Tokens of the records that had no known price. */
  readonly unpricedTokens: number;
}

export interface PeriodTotals extends Amount {
  readonly period: string;
  readonly byProvider: Partial<Record<UsageProvider, Amount>>;
}

export type TokenSplit = Readonly<TokenTotals>;

/**
 * Whether `cacheSavingsUsd` covers every cached token: some lacked a cache-read price when
 * `partial`, and all of them when `unavailable`.
 */
export type CacheSavingsStatus = "available" | "partial" | "unavailable";

/** Each speed's share of the cost; the premium is the part of fast and ultrafast over standard. */
export interface SpeedCost {
  readonly standard: number;
  readonly fast: number;
  readonly ultrafast: number;
  readonly premium: number;
}

export interface UsageOverview extends Amount, TokenSplit {
  readonly sessions: number | null;
  readonly cacheSavingsUsd: number;
  readonly cacheSavingsStatus: CacheSavingsStatus;
  readonly categoryCost: CategoryCost;
  readonly speedCost: SpeedCost;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly providers: readonly ProviderTotals[];
  readonly models: readonly ModelTotals[];
  readonly periods: readonly PeriodTotals[];
}

export interface ShareSegment {
  readonly label: string;
  readonly value: number;
  /** Ink strength over the page background, 0–1. */
  readonly ink: number;
}

export function modelKey(entry: Pick<ModelTotals, "provider" | "model">): string {
  return `${entry.provider}:${entry.model}`;
}

function cacheSavingsStatus(cachedTokens: number, pricedTokens: number): CacheSavingsStatus {
  if (pricedTokens >= cachedTokens) return "available";
  return pricedTokens > 0 ? "partial" : "unavailable";
}

function modelTotals(rows: readonly UsageBucket[], whole: Amount): ModelTotals {
  const { provider, model } = rows[0]!;
  const { records, unpricedRecords, unpricedTokens } = sums(rows, [
    "records",
    "unpricedRecords",
    "unpricedTokens",
  ]);
  return {
    provider,
    model,
    ...sharesOf(amountOf(rows), whole),
    unpriced: records > 0 && unpricedRecords === records,
    unpricedTokens,
  };
}

function periodTotals(period: string, rows: readonly UsageBucket[]): PeriodTotals {
  const amounts = [...groupBy(rows, ({ provider }) => provider)].map(
    ([provider, used]) => [provider, amountOf(used)] as const,
  );
  return {
    period,
    ...totalOf(amounts.map(([, amount]) => amount)),
    byProvider: Object.fromEntries(amounts),
  };
}

export function summarizeUsage(
  summary: UsageSummary,
  periods: readonly string[],
  visible: ReadonlySet<UsageProvider>,
  countSessions = true,
): UsageOverview {
  const buckets = summary.buckets.filter(({ provider }) => visible.has(provider));
  const byProvider = groupBy(buckets, ({ provider }) => provider);
  const byPeriod = groupBy(buckets, ({ bucket }) => bucket);
  const whole = amountOf(buckets);
  const tokens = sums(
    buckets.map(({ totals }) => totals),
    TOKENS,
  );
  const speeds = sums(buckets, ["fastCostUsd", "ultrafastCostUsd", "speedPremiumUsd"]);
  const sessionsOf = (counts: (provider: UsageProvider) => boolean) =>
    countSessions
      ? sums(
          summary.sources.filter(({ provider }) => counts(provider)),
          ["sessions"],
        ).sessions
      : null;
  return {
    ...whole,
    ...tokens,
    ...sums(buckets, ["cacheSavingsUsd", "records", "unpricedRecords"]),
    sessions: sessionsOf((provider) => visible.has(provider)),
    cacheSavingsStatus: cacheSavingsStatus(
      tokens.cachedInputTokens,
      buckets.reduce((sum, bucket) => sum + pricedCachedTokens(bucket), 0),
    ),
    categoryCost: sums(
      buckets.map(({ categoryCostUsd }) => categoryCostUsd),
      CATEGORIES,
    ),
    speedCost: {
      standard: Math.max(0, whole.costUsd - speeds.fastCostUsd - speeds.ultrafastCostUsd),
      fast: speeds.fastCostUsd,
      ultrafast: speeds.ultrafastCostUsd,
      premium: speeds.speedPremiumUsd,
    },
    providers: PROVIDER_ORDER.flatMap((provider) => {
      const amount = sharesOf(amountOf(byProvider.get(provider) ?? []), whole);
      return amount.costUsd > 0 || amount.totalTokens > 0
        ? [{ provider, ...amount, sessions: sessionsOf((other) => other === provider) }]
        : [];
    }),
    models: rankRows(
      Array.from(groupBy(buckets, modelKey).values(), (rows) => modelTotals(rows, whole)),
      "cost",
    ),
    periods: periods.map((period) => periodTotals(period, byPeriod.get(period) ?? [])),
  };
}

/** Equal ones stay in provider order. */
export function rankProviders(
  providers: readonly ProviderTotals[],
  metric: UsageMetric,
): readonly ProviderTotals[] {
  return [...providers].sort(
    (left, right) => metricValue(right, metric) - metricValue(left, metric),
  );
}

/** Models already come ranked by cost. */
export const sortModels = (
  models: readonly ModelTotals[],
  metric: UsageMetric,
): readonly ModelTotals[] => (metric === "cost" ? models : rankRows(models, metric));

/** Periods with any activity, newest first, for the Day/Hour breakdown table. */
export function breakdownPeriods(periods: readonly PeriodTotals[]): readonly PeriodTotals[] {
  return periods.filter((period) => period.totalTokens > 0 || period.costUsd > 0).reverse();
}

/** Ink strengths over the page background, 0–1, shared by the cost and token splits. */
const INK = {
  input: 0.6,
  cacheRead: 0.3,
  cacheWrite: 0.72,
  thinking: 0.86,
  output: 1,
  other: 0.44,
} as const;

const MIN_UNSPLIT_USD = 0.005;

export function costTypeSegments(
  usage: Pick<UsageOverview, "categoryCost" | "costUsd">,
): readonly ShareSegment[] {
  const cost = usage.categoryCost;
  // Cost the categories leave out, such as a provider-reported cost without a token split.
  const unsplit = Math.max(
    0,
    usage.costUsd - (cost.input + cost.cacheRead + cost.cacheWrite + cost.output),
  );
  return [
    { label: "Input", value: cost.input, ink: INK.input },
    { label: "Cache read", value: cost.cacheRead, ink: INK.cacheRead },
    { label: "Cache write", value: cost.cacheWrite, ink: INK.cacheWrite },
    { label: "Output", value: cost.output, ink: INK.output },
    ...(unsplit >= MIN_UNSPLIT_USD ? [{ label: "Other", value: unsplit, ink: INK.other }] : []),
  ];
}

export function tokenTypeSegments(tokens: TokenSplit): readonly ShareSegment[] {
  const thinking = Math.min(tokens.reasoningTokens, tokens.outputTokens);
  const output: readonly ShareSegment[] =
    thinking > 0
      ? [
          { label: "Thinking", value: thinking, ink: INK.thinking },
          { label: "Other output", value: tokens.outputTokens - thinking, ink: INK.output },
        ]
      : [{ label: "Output", value: tokens.outputTokens, ink: INK.output }];
  return [
    { label: "Input", value: tokens.uncachedInputTokens, ink: INK.input },
    { label: "Cache read", value: tokens.cachedInputTokens, ink: INK.cacheRead },
    { label: "Cache write", value: tokens.cacheCreationTokens, ink: INK.cacheWrite },
    ...output,
  ];
}

export function speedCostSegments(cost: SpeedCost): readonly ShareSegment[] {
  return [
    { label: "Standard", value: cost.standard, ink: 0.34 },
    { label: "Fast", value: cost.fast, ink: 0.66 },
    { label: "Ultrafast", value: cost.ultrafast, ink: 1 },
  ];
}

/** Speeds other than standard ran; old servers never report them. */
export function hasSpeedCost(cost: SpeedCost): boolean {
  return cost.fast + cost.ultrafast > 0;
}
