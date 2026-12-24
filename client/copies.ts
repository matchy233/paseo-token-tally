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

/** What one session did inside one time bucket on one machine. */
interface SessionSlice {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly bucket: string;
  readonly tokens: number;
  readonly firstAtMs: number;
  readonly attribution: NonNullable<UsageSummary["sessionPresence"]>[number]["attribution"];
  /** It only called tools there, so it is not one of the bucket's counted sessions. */
  readonly toolsOnly: boolean;
}

interface Holder extends HostContribution {
  /** Null when the server is too old to say what each session used. */
  readonly slices: readonly SessionSlice[] | null;
}

/** The finest part of a summary that can be left out: rows below it do not name their session. */
function unitKey(
  provider: UsageProvider,
  bucket: string,
  owner: { readonly project?: string | null; readonly agent?: string | null } | null,
): string {
  return JSON.stringify([provider, bucket, owner?.project ?? null, owner?.agent ?? null]);
}

function sessionSlices({
  sessionPresence,
  toolPresence = [],
}: UsageSummary): SessionSlice[] | null {
  if (sessionPresence === undefined) return null;
  const slices: SessionSlice[] = [];
  const sessions = [
    ...sessionPresence.map((session) => ({ ...session, toolsOnly: false })),
    ...toolPresence.map((session) => ({ ...session, toolsOnly: true })),
  ];
  for (const session of sessions) {
    const { provider, sessionId, attribution, toolsOnly } = session;
    for (const [index, bucket] of session.buckets.entries()) {
      const tokens = session.tokens?.[index];
      const firstAtMs = session.firstAtMs?.[index];
      if (tokens === undefined || firstAtMs === undefined) return null;
      slices.push({ provider, sessionId, bucket, tokens, firstAtMs, attribution, toolsOnly });
    }
  }
  return slices;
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

/**
 * The machine whose copy of each slice counts. Session logs only grow, so of two that start with
 * the same record the one with more tokens contains the other. The first machine wins a tie.
 */
function fullestCopies(holders: readonly Holder[]): ReadonlyMap<string, string> {
  const fullest = new Map<string, { serverId: string; tokens: number }>();
  for (const { serverId, slices } of holders) {
    for (const slice of slices ?? []) {
      const key = sliceKey(slice);
      const held = fullest.get(key);
      if (held === undefined || slice.tokens > held.tokens) {
        fullest.set(key, { serverId, tokens: slice.tokens });
      }
    }
  }
  return new Map([...fullest].map(([key, { serverId }]) => [key, serverId]));
}

/** Units of `holder` made up of nothing but copies, each with the machine that has the original. */
function copiedUnits(
  { serverId, summary, slices }: Holder,
  fullest: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const copied = new Map<string, { tokens: number; duplicateOf: string }>();
  // A session of its own counts even without tokens: it can still have reported a cost.
  const own = new Set<string>();
  for (const slice of slices ?? []) {
    const owner = fullest.get(sliceKey(slice));
    const key = unitKey(slice.provider, slice.bucket, slice.attribution);
    if (owner === undefined || owner === serverId) {
      own.add(key);
      continue;
    }
    const held = copied.get(key);
    if (held === undefined) copied.set(key, { tokens: slice.tokens, duplicateOf: owner });
    else held.tokens += slice.tokens;
  }
  const used = new Map<string, number>();
  for (const entry of summary.buckets) {
    const key = unitKey(entry.provider, entry.bucket, entry);
    used.set(key, (used.get(key) ?? 0) + tokenCount(entry.totals));
  }
  // Tokens the copies do not explain belong to another session, or to records that name none.
  return new Map(
    [...copied].flatMap(([key, { tokens, duplicateOf }]) =>
      tokens === (used.get(key) ?? 0) && !own.has(key) ? [[key, duplicateOf] as const] : [],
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
    if (slice.toolsOnly) continue;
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
  units: ReadonlyMap<string, string>,
): SkippedProvider[] {
  const owners = new Map<UsageProvider, string | undefined>();
  for (const entry of [...summary.buckets, ...(summary.activityBuckets ?? [])]) {
    const owner = units.get(unitKey(entry.provider, entry.bucket, entry));
    const held = owners.has(entry.provider) ? owners.get(entry.provider) : owner;
    owners.set(entry.provider, owner === undefined ? undefined : held);
  }
  return [...owners].flatMap(([provider, duplicateOf]) =>
    duplicateOf === undefined ? [] : [{ serverId, provider, duplicateOf }],
  );
}

function leaveOut(
  holder: Holder,
  providers: ReadonlySet<UsageProvider>,
  units: ReadonlyMap<string, string> = new Map(),
): Holder {
  if (providers.size === 0 && units.size === 0) return holder;
  const keeps = (provider: UsageProvider, bucket: string, owner: Parameters<typeof unitKey>[2]) =>
    !providers.has(provider) && !units.has(unitKey(provider, bucket, owner));
  const { summary, slices } = holder;
  return {
    ...holder,
    slices:
      slices?.filter(({ provider, bucket, attribution }) => keeps(provider, bucket, attribution)) ??
      null,
    summary: {
      ...summary,
      buckets: summary.buckets.filter((entry) => keeps(entry.provider, entry.bucket, entry)),
      ...(summary.activityBuckets === undefined
        ? {}
        : {
            activityBuckets: summary.activityBuckets.filter((entry) =>
              keeps(entry.provider, entry.bucket, entry),
            ),
          }),
      sources: summary.sources.filter(({ provider }) => !providers.has(provider)),
    },
  };
}

const providersOf = (skipped: readonly SkippedProvider[], host: string) =>
  new Set(skipped.flatMap(({ serverId, provider }) => (serverId === host ? [provider] : [])));

/**
 * Leaves out usage that another machine also holds, as when session files were moved or synced.
 * A unit goes only when every token in it is a copy, so usage found on one machine alone always
 * counts; a unit mixing both counts its copies twice. Machine order settles ties.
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
  const fullest = fullestCopies(compared);
  const seen = new Set<string>();
  const kept = compared.map((holder) => {
    const units = copiedUnits(holder, fullest);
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
      summary: slices === null ? summary : recountSessions(summary, slices, seen),
    };
  });
  return { contributions: kept, skipped };
}
