// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): apps/web/src/components/usage/
// usageBreakdown.ts and usageProviders.ts, reshaped for this plugin's bucket contract.
import type { ActivityBucket } from "../shared/activity.js";
import type { CategoryCost, UsageBucket, UsageProvider, UsageSummary } from "../shared/usage.js";

export type UsageMetric = "cost" | "tokens";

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
];
export const ALL_PROVIDERS: ReadonlySet<UsageProvider> = new Set(PROVIDER_ORDER);

export const PROVIDER_LABELS: Record<UsageProvider, string> = {
  codex: "Codex",
  claude: "Claude Code",
  grok: "Grok Build",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  muse: "Muse Code",
};

const PROVIDER_MARKERS = [
  ["claude", ["claude", "anthropic"]],
  ["codex", ["codex", "openai"]],
  ["antigravity", ["antigravity", "gemini"]],
  ["grok", ["grok"]],
  ["cursor", ["cursor"]],
  ["opencode", ["opencode"]],
  ["muse", ["muse"]],
] as const satisfies readonly (readonly [UsageProvider, readonly string[]])[];

/** Maps a Paseo provider ID (e.g. from listUsage) onto a known usage provider. */
export function knownProvider(providerId: string): UsageProvider | null {
  const id = providerId.toLowerCase();
  if (id === "pi") return "pi";
  return (
    PROVIDER_MARKERS.find(([, markers]) =>
      markers.some((marker) => id.includes(marker)),
    )?.[0] ?? null
  );
}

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

export interface MergedUsageSummary
  extends Omit<UsageSummary, "buckets" | "activityBuckets" | "projects" | "agents"> {
  buckets: MergedUsageBucket[];
  activityBuckets?: MergedActivityBucket[];
  projects: Record<string, MergedUsageProject>;
  agents: Record<string, MergedUsageAgent>;
}

export interface MachineSummaryContribution {
  readonly serverId: string;
  readonly summary: UsageSummary;
}

function qualifiedAgentId(serverId: string, agentId: string | null | undefined): string | null {
  return agentId == null ? null : `${serverId}:${agentId}`;
}

function sumFields<T extends object>(left: T, right: T): T {
  const values = left as Record<string, number>;
  const other = right as Record<string, number>;
  return Object.fromEntries(
    Object.keys(values).map((key) => [key, values[key]! + (other[key] ?? 0)]),
  ) as T;
}

type BucketFigures = Omit<UsageBucket, "bucket" | "provider" | "model" | "project" | "agent">;

const optionalFigure = (key: string, value: number | undefined) =>
  value === undefined ? {} : { [key]: value };

/** Adds two buckets' figures; an optional figure stays absent only when both lack it. */
export function sumBucketFigures(prior: UsageBucket, entry: UsageBucket): BucketFigures {
  // Older servers omit the priced count; their savings covered every cached token.
  const pricedCached = (bucket: UsageBucket) =>
    bucket.pricedCachedInputTokens ?? bucket.totals.cachedInputTokens;
  const pricedCachedInputTokens =
    prior.pricedCachedInputTokens === undefined && entry.pricedCachedInputTokens === undefined
      ? undefined
      : pricedCached(prior) + pricedCached(entry);
  return {
    totals: sumFields(prior.totals, entry.totals),
    categoryCostUsd: sumFields(prior.categoryCostUsd, entry.categoryCostUsd),
    costUsd: prior.costUsd + entry.costUsd,
    cacheSavingsUsd: prior.cacheSavingsUsd + entry.cacheSavingsUsd,
    records: prior.records + entry.records,
    unpricedRecords: prior.unpricedRecords + entry.unpricedRecords,
    ...optionalFigure("unpricedTokens", sumOptional(prior.unpricedTokens, entry.unpricedTokens)),
    ...optionalFigure("pricedCachedInputTokens", pricedCachedInputTokens),
    ...optionalFigure("fastCostUsd", sumOptional(prior.fastCostUsd, entry.fastCostUsd)),
    ...optionalFigure(
      "ultrafastCostUsd",
      sumOptional(prior.ultrafastCostUsd, entry.ultrafastCostUsd),
    ),
    ...optionalFigure("speedPremiumUsd", sumOptional(prior.speedPremiumUsd, entry.speedPremiumUsd)),
  };
}

function mergeAttributedBuckets(
  contributions: readonly MachineSummaryContribution[],
): MergedUsageBucket[] {
  const buckets = new Map<string, MergedUsageBucket>();
  for (const { serverId, summary } of contributions) {
    for (const entry of summary.buckets) {
      const project = entry.project ?? null;
      const agent = qualifiedAgentId(serverId, entry.agent);
      const key = JSON.stringify([
        serverId,
        entry.bucket,
        entry.provider,
        entry.model,
        project,
        agent,
      ]);
      const prior = buckets.get(key);
      if (prior === undefined) {
        buckets.set(key, { ...entry, project, agent, serverId });
        continue;
      }
      buckets.set(key, { ...prior, ...sumBucketFigures(prior, entry) });
    }
  }
  return [...buckets.values()];
}

function mergeAttributedActivityBuckets(
  contributions: readonly MachineSummaryContribution[],
): MergedActivityBucket[] | undefined {
  let hasAny = false;
  const buckets = new Map<string, MergedActivityBucket>();
  for (const { serverId, summary } of contributions) {
    if (summary.activityBuckets === undefined) continue;
    hasAny = true;
    for (const entry of summary.activityBuckets) {
      const project = entry.project ?? null;
      const agent = qualifiedAgentId(serverId, entry.agent);
      const namespace = entry.namespace ?? null;
      const key = JSON.stringify([
        serverId,
        entry.bucket,
        entry.provider,
        project,
        agent,
        entry.kind,
        namespace,
        entry.name,
      ]);
      const prior = buckets.get(key);
      if (prior === undefined) {
        buckets.set(key, { ...entry, project, agent, namespace, serverId });
        continue;
      }
      const durationMs = sumOptional(prior.durationMs, entry.durationMs);
      const durationCount = sumOptional(prior.durationCount, entry.durationCount);
      const estInputTokens = sumOptional(prior.estInputTokens, entry.estInputTokens);
      const estOutputTokens = sumOptional(prior.estOutputTokens, entry.estOutputTokens);
      buckets.set(key, {
        ...prior,
        calls: prior.calls + entry.calls,
        errors: prior.errors + entry.errors,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(durationCount === undefined ? {} : { durationCount }),
        ...(estInputTokens === undefined ? {} : { estInputTokens }),
        ...(estOutputTokens === undefined ? {} : { estOutputTokens }),
      });
    }
  }
  return hasAny ? [...buckets.values()] : undefined;
}

function sumOptional(left: number | undefined, right: number | undefined): number | undefined {
  return left === undefined && right === undefined ? undefined : (left ?? 0) + (right ?? 0);
}

function mergeProjects(contributions: readonly MachineSummaryContribution[]) {
  const projects = new Map<string, MergedUsageProject>();
  for (const { serverId, summary } of contributions) {
    for (const [key, project] of Object.entries(summary.projects ?? {})) {
      const held = projects.get(key);
      if (held === undefined) {
        projects.set(key, { ...project, roots: { [serverId]: project.root } });
      } else {
        held.roots[serverId] = project.root;
        const sessions = sumOptional(held.sessions, project.sessions);
        if (sessions !== undefined) held.sessions = sessions;
        held.root ??= project.root;
        held.remote ??= project.remote;
      }
    }
  }
  return Object.fromEntries(projects);
}

function mergeAgents(contributions: readonly MachineSummaryContribution[]) {
  const agents = new Map<string, MergedUsageAgent>();
  for (const { serverId, summary } of contributions) {
    for (const [id, agent] of Object.entries(summary.agents ?? {})) {
      agents.set(`${serverId}:${id}`, {
        ...agent,
        serverId,
        id,
        parentId: qualifiedAgentId(serverId, agent.parentId),
      });
    }
  }
  return Object.fromEntries(agents);
}

/** Rebuilds attribution after the host merger has selected sources, pricing and duplicate stores. */
export function mergeMachineSummaries(
  base: UsageSummary,
  contributions: readonly MachineSummaryContribution[],
): MergedUsageSummary {
  const outsideSessions = contributions.reduce<number | undefined>(
    (sum, { summary }) => sumOptional(sum, summary.outsideSessions),
    undefined,
  );
  const { outsideSessions: _base, activityBuckets: _baseActivity, ...rest } = base;
  const activityBuckets = mergeAttributedActivityBuckets(contributions);
  return {
    ...rest,
    ...(outsideSessions === undefined ? {} : { outsideSessions }),
    buckets: mergeAttributedBuckets(contributions),
    ...(activityBuckets === undefined ? {} : { activityBuckets }),
    projects: mergeProjects(contributions),
    agents: mergeAgents(contributions),
  };
}

export interface Amount {
  readonly costUsd: number;
  readonly totalTokens: number;
}

export interface ProviderTotals extends Amount {
  readonly provider: UsageProvider;
  /** Null when a filter narrower than providers leaves the count without a true figure. */
  readonly sessions: number | null;
  readonly costShare: number;
  readonly tokenShare: number;
}

export interface ModelTotals extends Amount {
  readonly provider: UsageProvider;
  readonly model: string;
  readonly costShare: number;
  readonly tokenShare: number;
  /** Every record of this model lacked a price, so its cost is unknown rather than zero. */
  readonly unpriced: boolean;
  /** Tokens of the records that had no known price. */
  readonly unpricedTokens: number;
}

export interface PeriodTotals extends Amount {
  readonly period: string;
  readonly byProvider: Partial<Record<UsageProvider, Amount>>;
}

/** Reasoning is already inside output, so token counts leave it out. */
export interface TokenSplit {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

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

interface MutableAmount {
  costUsd: number;
  totalTokens: number;
}

interface ModelAccumulator extends MutableAmount {
  provider: UsageProvider;
  model: string;
  records: number;
  unpricedRecords: number;
  unpricedTokens: number;
}

export const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

function addAmount(target: MutableAmount, costUsd: number, totalTokens: number) {
  target.costUsd += costUsd;
  target.totalTokens += totalTokens;
}

export function tokenCount(totals: TokenSplit): number {
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}

function amountIn<Key>(map: Map<Key, MutableAmount>, key: Key): MutableAmount {
  const existing = map.get(key);
  if (existing) return existing;
  const created = { costUsd: 0, totalTokens: 0 };
  map.set(key, created);
  return created;
}

interface Running {
  readonly split: { -readonly [Key in keyof TokenSplit]: number };
  readonly categoryCost: { -readonly [Key in keyof CategoryCost]: number };
  readonly speedCost: { -readonly [Key in Exclude<keyof SpeedCost, "standard">]: number };
  cacheSavingsUsd: number;
  pricedCachedInputTokens: number;
  records: number;
  unpricedRecords: number;
}

function addToRunning(running: Running, entry: UsageBucket) {
  for (const key of Object.keys(running.split) as (keyof TokenSplit)[])
    running.split[key] += entry.totals[key];
  for (const key of Object.keys(running.categoryCost) as (keyof CategoryCost)[]) {
    running.categoryCost[key] += entry.categoryCostUsd[key];
  }
  running.speedCost.fast += entry.fastCostUsd ?? 0;
  running.speedCost.ultrafast += entry.ultrafastCostUsd ?? 0;
  running.speedCost.premium += entry.speedPremiumUsd ?? 0;
  running.cacheSavingsUsd += entry.cacheSavingsUsd;
  running.pricedCachedInputTokens +=
    entry.pricedCachedInputTokens ?? entry.totals.cachedInputTokens;
  running.records += entry.records;
  running.unpricedRecords += entry.unpricedRecords;
}

function cacheSavingsStatus(cachedTokens: number, pricedTokens: number): CacheSavingsStatus {
  if (pricedTokens >= cachedTokens) return "available";
  return pricedTokens > 0 ? "partial" : "unavailable";
}

function addToModel(byModel: Map<string, ModelAccumulator>, entry: UsageBucket, tokens: number) {
  const key = `${entry.provider}:${entry.model}`;
  const model = byModel.get(key) ?? {
    provider: entry.provider,
    model: entry.model,
    costUsd: 0,
    totalTokens: 0,
    records: 0,
    unpricedRecords: 0,
    unpricedTokens: 0,
  };
  addAmount(model, entry.costUsd, tokens);
  model.records += entry.records;
  model.unpricedRecords += entry.unpricedRecords;
  model.unpricedTokens += entry.unpricedTokens ?? 0;
  byModel.set(key, model);
}

function addToPeriod(
  byPeriod: Map<string, Map<UsageProvider, MutableAmount>>,
  entry: UsageBucket,
  tokens: number,
) {
  const period = byPeriod.get(entry.bucket) ?? new Map<UsageProvider, MutableAmount>();
  byPeriod.set(entry.bucket, period);
  addAmount(amountIn(period, entry.provider), entry.costUsd, tokens);
}

export function summarizeUsage(
  summary: UsageSummary,
  periods: readonly string[],
  visible: ReadonlySet<UsageProvider>,
  countSessions = true,
): UsageOverview {
  const total: MutableAmount = { costUsd: 0, totalTokens: 0 };
  const running: Running = {
    split: {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    categoryCost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    speedCost: { fast: 0, ultrafast: 0, premium: 0 },
    cacheSavingsUsd: 0,
    pricedCachedInputTokens: 0,
    records: 0,
    unpricedRecords: 0,
  };
  const byProvider = new Map<UsageProvider, MutableAmount>();
  const byModel = new Map<string, ModelAccumulator>();
  const byPeriod = new Map<string, Map<UsageProvider, MutableAmount>>();

  for (const entry of summary.buckets.filter((bucket) => visible.has(bucket.provider))) {
    const tokens = tokenCount(entry.totals);
    addAmount(total, entry.costUsd, tokens);
    addToRunning(running, entry);
    addAmount(amountIn(byProvider, entry.provider), entry.costUsd, tokens);
    addToModel(byModel, entry, tokens);
    addToPeriod(byPeriod, entry, tokens);
  }
  const sessionsOf = (provider: UsageProvider) =>
    summary.sources
      .filter((source) => source.provider === provider)
      .reduce((sum, source) => sum + source.sessions, 0);
  const sessionCount = (providers: readonly UsageProvider[]) =>
    countSessions ? providers.reduce((sum, provider) => sum + sessionsOf(provider), 0) : null;

  const providers = PROVIDER_ORDER.flatMap((provider): ProviderTotals[] => {
    const amount = byProvider.get(provider);
    if (!visible.has(provider) || amount === undefined) return [];
    if (amount.costUsd <= 0 && amount.totalTokens <= 0) return [];
    return [
      {
        provider,
        ...amount,
        sessions: sessionCount([provider]),
        costShare: share(amount.costUsd, total.costUsd),
        tokenShare: share(amount.totalTokens, total.totalTokens),
      },
    ];
  });

  const models = [...byModel.values()]
    .map(
      (model): ModelTotals => ({
        provider: model.provider,
        model: model.model,
        costUsd: model.costUsd,
        totalTokens: model.totalTokens,
        costShare: share(model.costUsd, total.costUsd),
        tokenShare: share(model.totalTokens, total.totalTokens),
        unpriced: model.records > 0 && model.unpricedRecords === model.records,
        unpricedTokens: model.unpricedTokens,
      }),
    )
    .sort((left, right) => right.costUsd - left.costUsd || right.totalTokens - left.totalTokens);

  return {
    ...total,
    ...running.split,
    sessions: sessionCount(PROVIDER_ORDER.filter((provider) => visible.has(provider))),
    cacheSavingsUsd: running.cacheSavingsUsd,
    cacheSavingsStatus: cacheSavingsStatus(
      running.split.cachedInputTokens,
      running.pricedCachedInputTokens,
    ),
    categoryCost: running.categoryCost,
    speedCost: {
      ...running.speedCost,
      standard: Math.max(0, total.costUsd - running.speedCost.fast - running.speedCost.ultrafast),
    },
    records: running.records,
    unpricedRecords: running.unpricedRecords,
    providers,
    models,
    periods: periods.map((period) => periodTotals(period, byPeriod.get(period))),
  };
}

function periodTotals(
  period: string,
  cells: ReadonlyMap<UsageProvider, MutableAmount> | undefined,
): PeriodTotals {
  const byProvider: Partial<Record<UsageProvider, Amount>> = {};
  const total: MutableAmount = { costUsd: 0, totalTokens: 0 };
  for (const [provider, amount] of cells ?? []) {
    byProvider[provider] = { costUsd: amount.costUsd, totalTokens: amount.totalTokens };
    addAmount(total, amount.costUsd, amount.totalTokens);
  }
  return { period, ...total, byProvider };
}

export function metricValue(amount: Amount, metric: UsageMetric): number {
  return metric === "cost" ? amount.costUsd : amount.totalTokens;
}

export function modelKey(entry: Pick<ModelTotals, "provider" | "model">): string {
  return `${entry.provider}:${entry.model}`;
}

export function rankProviders(
  providers: readonly ProviderTotals[],
  metric: UsageMetric,
): readonly ProviderTotals[] {
  return [...providers].sort(
    (left, right) => metricValue(right, metric) - metricValue(left, metric),
  );
}

export function sortModels(
  models: readonly ModelTotals[],
  metric: UsageMetric,
): readonly ModelTotals[] {
  if (metric === "cost") return models;
  return [...models].sort(
    (left, right) => right.totalTokens - left.totalTokens || right.costUsd - left.costUsd,
  );
}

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
