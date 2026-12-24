import type { UsageProvider, UsageSummary } from "../shared/usage.js";
import { tokenCount } from "./aggregate.js";

export interface HostContribution {
  readonly serverId: string;
  readonly label: string;
  readonly summary: UsageSummary;
}

export interface SkippedProvider {
  readonly serverId: string;
  readonly provider: UsageProvider;
  readonly duplicateOf: string;
}

/** What one session used, or how often it called tools, inside one time bucket on one machine. */
interface SessionSlice {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly bucket: string;
  /** Tokens or tool calls. */
  readonly amount: number;
  /** What the tool calls returned; 0 for usage. */
  readonly results: number;
  readonly firstAtMs: number;
  readonly attribution: NonNullable<UsageSummary["sessionPresence"]>[number]["attribution"];
}

/**
 * Usage and tool calls are compared apart: a copy cut short can hold a call without the usage that
 * follows it, and Antigravity keeps the two in separate files.
 */
interface Ledgers<Part> {
  readonly usage: Part;
  readonly tools: Part;
}

interface Holder extends HostContribution {
  /** Null when the server is too old to say what each session did. */
  readonly slices: Ledgers<readonly SessionSlice[]> | null;
}

/** The finest part of a summary that can be left out: rows below it do not name their session. */
function unitKey(
  provider: UsageProvider,
  bucket: string,
  owner: { readonly project?: string | null; readonly agent?: string | null } | null,
): string {
  return JSON.stringify([provider, bucket, owner?.project ?? null, owner?.agent ?? null]);
}

interface PresentSession
  extends Pick<SessionSlice, "provider" | "sessionId" | "attribution"> {
  readonly buckets: readonly string[];
  readonly amounts: readonly number[];
  readonly results?: readonly number[];
  readonly firstAtMs: readonly number[];
}

function slicesOf({ buckets, amounts, results, firstAtMs, ...session }: PresentSession): SessionSlice[] {
  return buckets.map((bucket, index) => ({
    ...session,
    bucket,
    amount: amounts[index] ?? 0,
    results: results?.[index] ?? 0,
    firstAtMs: firstAtMs[index] ?? 0,
  }));
}

function sessionSlices({ sessionPresence, toolPresence }: UsageSummary): Holder["slices"] {
  if (sessionPresence === undefined || toolPresence === undefined) return null;
  const usage: SessionSlice[] = [];
  for (const { tokens, firstAtMs, ...session } of sessionPresence) {
    if (tokens === undefined || firstAtMs === undefined) return null;
    usage.push(...slicesOf({ ...session, amounts: tokens, firstAtMs }));
  }
  const tools = toolPresence.flatMap(({ calls, ...session }) =>
    slicesOf({ ...session, amounts: calls }),
  );
  return { usage, tools };
}

/**
 * Providers left out whole because an earlier machine has the same store id. The id only samples
 * the oldest sessions, so it decides just the pairs whose sessions cannot be compared.
 */
function copiedStores(holders: readonly Holder[]): SkippedProvider[] {
  const skipped: SkippedProvider[] = [];
  const owners = new Map<string, Holder[]>();
  for (const holder of holders) {
    for (const { provider, storeId } of holder.summary.sources) {
      if (storeId === undefined) continue;
      const key = `${provider}:${storeId}`;
      const earlier = owners.get(key) ?? [];
      const owner = earlier.find(({ slices }) => slices === null || holder.slices === null);
      if (owner === undefined) owners.set(key, [...earlier, holder]);
      else skipped.push({ serverId: holder.serverId, provider, duplicateOf: owner.serverId });
    }
  }
  return skipped;
}

const sliceKey = ({ provider, sessionId, bucket, firstAtMs }: SessionSlice) =>
  JSON.stringify([provider, sessionId, bucket, firstAtMs]);

const isLonger = (slice: SessionSlice, held: SessionSlice) =>
  slice.amount === held.amount ? slice.results > held.results : slice.amount > held.amount;

/**
 * The machine whose copy of each slice counts. Session logs only grow, so of two that start at the
 * same time the one with more in it contains the other. The first machine wins a tie.
 */
function fullestCopies(
  holders: readonly Holder[],
  ledger: keyof Ledgers<unknown>,
): ReadonlyMap<string, string> {
  const fullest = new Map<string, { serverId: string; slice: SessionSlice }>();
  for (const { serverId, slices } of holders) {
    for (const slice of slices?.[ledger] ?? []) {
      const key = sliceKey(slice);
      const held = fullest.get(key);
      if (held === undefined || isLonger(slice, held.slice)) fullest.set(key, { serverId, slice });
    }
  }
  return new Map([...fullest].map(([key, { serverId }]) => [key, serverId]));
}

interface UnitRow {
  readonly provider: UsageProvider;
  readonly bucket: string;
  readonly project?: string | null;
  readonly agent?: string | null;
  readonly amount: number;
}

/** Units of a machine made up of nothing but copies, each with the machine that has the original. */
function copiedUnits(
  serverId: string,
  slices: readonly SessionSlice[],
  rows: readonly UnitRow[],
  fullest: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const copied = new Map<string, { amount: number; duplicateOf: string }>();
  // A session of its own counts even without tokens: it can still have reported a cost.
  const own = new Set<string>();
  for (const slice of slices) {
    const owner = fullest.get(sliceKey(slice));
    const key = unitKey(slice.provider, slice.bucket, slice.attribution);
    if (owner === undefined || owner === serverId) {
      own.add(key);
      continue;
    }
    const held = copied.get(key);
    if (held === undefined) copied.set(key, { amount: slice.amount, duplicateOf: owner });
    else held.amount += slice.amount;
  }
  const counted = new Map<string, number>();
  for (const row of rows) {
    const key = unitKey(row.provider, row.bucket, row);
    counted.set(key, (counted.get(key) ?? 0) + row.amount);
  }
  // What the copies do not explain belongs to another session, or to records that name none.
  return new Map(
    [...copied].flatMap(([key, { amount, duplicateOf }]) =>
      amount === counted.get(key) && !own.has(key) ? [[key, duplicateOf] as const] : [],
    ),
  );
}

/** Counts sessions again from `slices`; one that `seen` already has adds nothing to a shared total. */
function recountSessions(
  summary: UsageSummary,
  slices: readonly SessionSlice[],
  seen: Set<string>,
): UsageSummary {
  const counts = new Map<string, number>();
  // Agents belong to one machine, so another machine's copy never shares their totals.
  const seenHere = new Set<string>();
  const add = (known: Set<string>, { provider, sessionId }: SessionSlice, ...total: string[]) => {
    const key = JSON.stringify(total);
    const once = JSON.stringify([key, provider, sessionId]);
    if (known.has(once)) return;
    known.add(once);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const slice of slices) {
    add(seen, slice, "source", slice.provider);
    if (slice.attribution === null) continue;
    const { project, agent, inherited } = slice.attribution;
    if (project !== null) add(seen, slice, "project", project);
    if (agent === null) add(seen, slice, "outside");
    else add(seenHere, slice, "agent", agent);
    if (agent !== null && inherited) add(seenHere, slice, "child", agent);
  }
  const count = (...total: string[]) => counts.get(JSON.stringify(total)) ?? 0;
  return {
    ...summary,
    sources: summary.sources.map((source) => ({
      ...source,
      sessions: count("source", source.provider),
    })),
    outsideSessions: count("outside"),
    projects: Object.fromEntries(
      Object.entries(summary.projects ?? {}).map(([key, project]) => [
        key,
        { ...project, sessions: count("project", key) },
      ]),
    ),
    agents: Object.fromEntries(
      Object.entries(summary.agents ?? {}).map(([id, agent]) => [
        id,
        { ...agent, sessions: count("agent", id), childSessions: count("child", id) },
      ]),
    ),
  };
}

/** Providers of `holder` that did something, all of it inside `units`. */
function copiedProviders(
  { serverId, summary }: Holder,
  units: Ledgers<ReadonlyMap<string, string>>,
): SkippedProvider[] {
  const owners = new Map<UsageProvider, string | undefined>();
  const note = (provider: UsageProvider, owner: string | undefined) => {
    const held = owners.has(provider) ? owners.get(provider) : owner;
    owners.set(provider, owner === undefined ? undefined : held);
  };
  for (const entry of summary.buckets) {
    note(entry.provider, units.usage.get(unitKey(entry.provider, entry.bucket, entry)));
  }
  for (const entry of summary.activityBuckets ?? []) {
    note(entry.provider, units.tools.get(unitKey(entry.provider, entry.bucket, entry)));
  }
  return [...owners].flatMap(([provider, duplicateOf]) =>
    duplicateOf === undefined ? [] : [{ serverId, provider, duplicateOf }],
  );
}

const NO_UNITS: Ledgers<ReadonlyMap<string, string>> = { usage: new Map(), tools: new Map() };

function leaveOut(
  holder: Holder,
  providers: ReadonlySet<UsageProvider>,
  units = NO_UNITS,
): Holder {
  if (providers.size === 0 && units.usage.size === 0 && units.tools.size === 0) return holder;
  const keeps =
    (ledger: keyof Ledgers<unknown>) =>
    (
      { provider, bucket }: Pick<SessionSlice, "provider" | "bucket">,
      owner: Parameters<typeof unitKey>[2],
    ) =>
      !providers.has(provider) && !units[ledger].has(unitKey(provider, bucket, owner));
  const keepsUsage = keeps("usage");
  const keepsTools = keeps("tools");
  const { summary, slices } = holder;
  return {
    ...holder,
    slices: slices && {
      usage: slices.usage.filter((slice) => keepsUsage(slice, slice.attribution)),
      tools: slices.tools.filter((slice) => keepsTools(slice, slice.attribution)),
    },
    summary: {
      ...summary,
      buckets: summary.buckets.filter((entry) => keepsUsage(entry, entry)),
      ...(summary.activityBuckets === undefined
        ? {}
        : { activityBuckets: summary.activityBuckets.filter((entry) => keepsTools(entry, entry)) }),
      sources: summary.sources.filter(({ provider }) => !providers.has(provider)),
    },
  };
}

const providersOf = (skipped: readonly SkippedProvider[], host: string) =>
  new Set(skipped.flatMap(({ serverId, provider }) => (serverId === host ? [provider] : [])));

/**
 * Leaves out usage that another machine also holds, as when session files were moved or synced.
 * A unit goes only when everything in it is a copy, so what one machine alone has always counts; a
 * unit mixing both counts its copies twice. Machine order settles ties.
 */
export function withoutCopies(contributions: readonly HostContribution[]): {
  readonly contributions: readonly HostContribution[];
  readonly skipped: readonly SkippedProvider[];
} {
  const holders = contributions.map((contribution): Holder => ({
    ...contribution,
    slices: sessionSlices(contribution.summary),
  }));
  const skipped = copiedStores(holders);
  const compared = holders.map((holder) => leaveOut(holder, providersOf(skipped, holder.serverId)));
  const fullest = {
    usage: fullestCopies(compared, "usage"),
    tools: fullestCopies(compared, "tools"),
  };
  const seen = new Set<string>();
  const kept = compared.map((holder) => {
    const { buckets, activityBuckets = [] } = holder.summary;
    const units = {
      usage: copiedUnits(
        holder.serverId,
        holder.slices?.usage ?? [],
        buckets.map((entry) => ({ ...entry, amount: tokenCount(entry.totals) })),
        fullest.usage,
      ),
      tools: copiedUnits(
        holder.serverId,
        holder.slices?.tools ?? [],
        activityBuckets.map((entry) => ({ ...entry, amount: entry.calls })),
        fullest.tools,
      ),
    };
    const providers = copiedProviders(holder, units);
    skipped.push(...providers);
    const { serverId, label, summary, slices } = leaveOut(
      holder,
      providersOf(providers, holder.serverId),
      units,
    );
    return {
      serverId,
      label,
      summary: slices === null ? summary : recountSessions(summary, slices.usage, seen),
    };
  });
  return { contributions: kept, skipped };
}
