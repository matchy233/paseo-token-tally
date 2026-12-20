// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): apps/web/src/components/usage/
// usageBreakdown.ts and usageProviders.ts, reshaped for this plugin's bucket contract.
import { canonicalModel } from "../shared/modelNames.js";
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
  "copilot",
  "omp",
  "kilo",
  "hermes",
  "lmstudio",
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
  copilot: "GitHub Copilot",
  omp: "OMP",
  kilo: "Kilo Code",
  hermes: "Hermes",
  lmstudio: "LM Studio",
};

const PROVIDER_MARKERS = [
  ["claude", ["claude", "anthropic"]],
  ["codex", ["codex", "openai"]],
  ["antigravity", ["antigravity", "gemini"]],
  ["grok", ["grok"]],
  ["cursor", ["cursor"]],
  ["opencode", ["opencode"]],
  ["muse", ["muse"]],
  ["copilot", ["copilot"]],
  ["omp", ["omp"]],
  ["kilo", ["kilo"]],
  ["hermes", ["hermes"]],
  ["lmstudio", ["lmstudio", "lm studio"]],
] as const satisfies readonly (readonly [UsageProvider, readonly string[]])[];

/** Maps a Paseo provider ID (e.g. from listUsage) onto a known usage provider. */
export function knownProvider(providerId: string): UsageProvider | null {
  const id = providerId.toLowerCase();
  if (id === "pi") return "pi";
  if (id === "omp") return "omp";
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

export type MergedUsageAgent = NonNullable<UsageSummary["agents"]>[string] & {
  /** The machine the agent runs on, and its id there; the merged key joins the two. */
  readonly serverId: string;
  readonly id: string;
};

export interface MergedUsageSummary
  extends Omit<UsageSummary, "buckets" | "projects" | "agents"> {
  buckets: MergedUsageBucket[];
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
      const fastCostUsd = sumOptional(prior.fastCostUsd, entry.fastCostUsd);
      const ultrafastCostUsd = sumOptional(prior.ultrafastCostUsd, entry.ultrafastCostUsd);
      const speedPremiumUsd = sumOptional(prior.speedPremiumUsd, entry.speedPremiumUsd);
      buckets.set(key, {
        ...prior,
        totals: sumFields(prior.totals, entry.totals),
        categoryCostUsd: sumFields(prior.categoryCostUsd, entry.categoryCostUsd),
        costUsd: prior.costUsd + entry.costUsd,
        cacheSavingsUsd: prior.cacheSavingsUsd + entry.cacheSavingsUsd,
        ...(fastCostUsd === undefined ? {} : { fastCostUsd }),
        ...(ultrafastCostUsd === undefined ? {} : { ultrafastCostUsd }),
        ...(speedPremiumUsd === undefined ? {} : { speedPremiumUsd }),
        records: prior.records + entry.records,
        unpricedRecords: prior.unpricedRecords + entry.unpricedRecords,
        unpricedTokens: (prior.unpricedTokens ?? 0) + (entry.unpricedTokens ?? 0),
      });
    }
  }
  return [...buckets.values()];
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
  const { outsideSessions: _base, ...rest } = base;
  return {
    ...rest,
    ...(outsideSessions === undefined ? {} : { outsideSessions }),
    buckets: mergeAttributedBuckets(contributions),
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
  /** Provider with the largest share of this model's tokens; drives its mark and color. */
  readonly provider: UsageProvider;
  /** Every provider that contributed to this model, largest token share first. */
  readonly providers?: readonly UsageProvider[];
  readonly model: string;
  readonly costShare: number;
  readonly tokenShare: number;
  /** Every record of this model lacked a price, so its cost is unknown rather than zero. */
  readonly unpriced: boolean;
  /** Tokens of the records that had no known price. */
  readonly unpricedTokens: number;
}

/** Every provider behind a model row; fixtures without `providers` fall back to its primary. */
export function modelProviders(
  model: Pick<ModelTotals, "provider" | "providers">,
): readonly UsageProvider[] {
  return model.providers && model.providers.length > 0 ? model.providers : [model.provider];
}

export interface PeriodTotals extends Amount {
  readonly period: string;
  readonly byProvider: Partial<Record<UsageProvider, Amount>>;
}

export interface TokenSplit {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  /** Part of `outputTokens` spent on reasoning; zero when the provider does not report it. */
  readonly reasoningTokens: number;
}

export interface SpeedCost {
  readonly standard: number;
  readonly fast: number;
  readonly ultrafast: number;
  readonly premium: number;
}

export interface UsageOverview extends Amount, TokenSplit {
  readonly sessions: number | null;
  readonly cacheSavingsUsd: number;
  readonly categoryCost: CategoryCost;
  /** Provider-reported cost that could not be split across token types. */
  readonly unsplitCostUsd: number;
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
  model: string;
  providers: Map<UsageProvider, MutableAmount>;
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
  cacheSavingsUsd: number;
  fastCostUsd: number;
  ultrafastCostUsd: number;
  speedPremiumUsd: number;
  records: number;
  unpricedRecords: number;
}

function addToRunning(running: Running, entry: UsageBucket) {
  for (const key of Object.keys(running.split) as (keyof TokenSplit)[])
    running.split[key] += entry.totals[key];
  for (const key of Object.keys(running.categoryCost) as (keyof CategoryCost)[]) {
    running.categoryCost[key] += entry.categoryCostUsd[key];
  }
  running.cacheSavingsUsd += entry.cacheSavingsUsd;
  running.fastCostUsd += entry.fastCostUsd ?? 0;
  running.ultrafastCostUsd += entry.ultrafastCostUsd ?? 0;
  running.speedPremiumUsd += entry.speedPremiumUsd ?? 0;
  running.records += entry.records;
  running.unpricedRecords += entry.unpricedRecords;
}

function addToModel(byModel: Map<string, ModelAccumulator>, entry: UsageBucket, tokens: number) {
  const key = canonicalModel(entry.provider, entry.model);
  const model = byModel.get(key) ?? {
    model: key,
    providers: new Map(),
    costUsd: 0,
    totalTokens: 0,
    records: 0,
    unpricedRecords: 0,
    unpricedTokens: 0,
  };
  addAmount(model, entry.costUsd, tokens);
  addAmount(amountIn(model.providers, entry.provider), entry.costUsd, tokens);
  model.records += entry.records;
  model.unpricedRecords += entry.unpricedRecords;
  model.unpricedTokens += entry.unpricedTokens ?? 0;
  byModel.set(key, model);
}

function rankedModelProviders(
  providers: ReadonlyMap<UsageProvider, MutableAmount>,
): readonly UsageProvider[] {
  return [...providers.entries()]
    .sort(
      ([leftProvider, left], [rightProvider, right]) =>
        right.totalTokens - left.totalTokens ||
        right.costUsd - left.costUsd ||
        PROVIDER_ORDER.indexOf(leftProvider) - PROVIDER_ORDER.indexOf(rightProvider),
    )
    .map(([provider]) => provider);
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
    cacheSavingsUsd: 0,
    fastCostUsd: 0,
    ultrafastCostUsd: 0,
    speedPremiumUsd: 0,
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
    .map((model): ModelTotals => {
      const modelProviderList = rankedModelProviders(model.providers);
      return {
        provider: modelProviderList[0]!,
        providers: modelProviderList,
        model: model.model,
        costUsd: model.costUsd,
        totalTokens: model.totalTokens,
        costShare: share(model.costUsd, total.costUsd),
        tokenShare: share(model.totalTokens, total.totalTokens),
        unpriced: model.records > 0 && model.unpricedRecords === model.records,
        unpricedTokens: model.unpricedTokens,
      };
    })
    .sort((left, right) => right.costUsd - left.costUsd || right.totalTokens - left.totalTokens);

  const splitCost =
    running.categoryCost.input +
    running.categoryCost.cacheRead +
    running.categoryCost.cacheWrite +
    running.categoryCost.output;
  return {
    ...total,
    ...running.split,
    sessions: sessionCount(PROVIDER_ORDER.filter((provider) => visible.has(provider))),
    cacheSavingsUsd: running.cacheSavingsUsd,
    categoryCost: running.categoryCost,
    unsplitCostUsd: Math.max(0, total.costUsd - splitCost),
    speedCost: {
      standard: Math.max(0, total.costUsd - running.fastCostUsd - running.ultrafastCostUsd),
      fast: running.fastCostUsd,
      ultrafast: running.ultrafastCostUsd,
      premium: running.speedPremiumUsd,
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

export function modelKey(entry: Pick<ModelTotals, "model">): string {
  return entry.model;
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

const TYPE_COLORS = { input: 0.6, cacheRead: 0.3, cacheWrite: 0.72, other: 0.44, output: 1 };

export function costTypeSegments(cost: CategoryCost, unsplit = 0): readonly ShareSegment[] {
  return [
    { label: "Input", value: cost.input, ink: TYPE_COLORS.input },
    { label: "Cache read", value: cost.cacheRead, ink: TYPE_COLORS.cacheRead },
    { label: "Cache write", value: cost.cacheWrite, ink: TYPE_COLORS.cacheWrite },
    { label: "Output", value: cost.output, ink: TYPE_COLORS.output },
    {
      label: "Other",
      value: unsplit >= 0.005 ? unsplit : 0,
      ink: TYPE_COLORS.other,
    },
  ];
}

export function tokenTypeSegments(tokens: TokenSplit): readonly ShareSegment[] {
  const thinking = Math.min(tokens.outputTokens, tokens.reasoningTokens);
  const otherOutput = tokens.outputTokens - thinking;
  return [
    { label: "Input", value: tokens.uncachedInputTokens, ink: TYPE_COLORS.input },
    { label: "Cache read", value: tokens.cachedInputTokens, ink: TYPE_COLORS.cacheRead },
    { label: "Cache write", value: tokens.cacheCreationTokens, ink: TYPE_COLORS.cacheWrite },
    { label: "Thinking", value: thinking, ink: TYPE_COLORS.other },
    {
      label: thinking > 0 ? "Other output" : "Output",
      value: otherOutput,
      ink: TYPE_COLORS.output,
    },
  ];
}

export function speedCostSegments(cost: SpeedCost): readonly ShareSegment[] {
  return [
    { label: "Standard", value: cost.standard, ink: 0.34 },
    { label: "Fast", value: cost.fast, ink: 0.66 },
    { label: "Ultrafast", value: cost.ultrafast, ink: 1 },
  ];
}
