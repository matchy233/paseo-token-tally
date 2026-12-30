import type { UsageBucket, UsageProvider, UsageSummary } from "../shared/usage.js";
import { type MachineSummaryContribution, tokenCount } from "./aggregate.js";
import { groupBy, sums } from "./amounts.js";

export interface HostContribution extends MachineSummaryContribution {
  readonly label: string;
}

export interface SkippedProvider {
  readonly serverId: string;
  readonly provider: UsageProvider;
  readonly duplicateOf: string;
}

/**
 * Usage and tool calls are compared apart: a copy cut short can hold a call without the usage that
 * follows it, and Antigravity keeps the two in separate files.
 */
type Ledgers<Part> = Readonly<Record<"usage" | "tools", Part>>;

/** Null and nothing at all give the same key. */
const keyOf = (...names: readonly unknown[]) => names.join("\u0000");

/** The finest part of a summary that can be left out: rows below it do not name their session. */
type UnitName = Pick<UsageBucket, "provider" | "bucket" | "project" | "agent">;

const unitKey = (serverId: string, { provider, bucket, project, agent }: UnitName) =>
  keyOf(serverId, provider, bucket, project, agent);

/**
 * What one session used, or how often it called tools, inside one time bucket on one machine.
 * Without an attribution it has neither `project` nor `agent`.
 */
interface SessionSlice extends UnitName {
  readonly sessionId: string;
  readonly inherited?: boolean;
  readonly firstAtMs: number;
  /** Tokens or tool calls. */
  readonly amount: number;
  /** What the tool calls returned; 0 for usage. */
  readonly results: number;
}

interface Holder extends HostContribution {
  /** Null when the server is too old to say what each session did. */
  readonly slices: Ledgers<readonly SessionSlice[]> | null;
}

type Presence = NonNullable<UsageSummary["sessionPresence"]>[number];

const slicesOf = (
  { provider, sessionId, attribution, buckets, firstAtMs }: Presence,
  amounts: readonly number[] | undefined,
  results?: readonly number[],
): SessionSlice[] =>
  buckets.map((bucket, index) => ({
    provider,
    sessionId,
    ...attribution,
    bucket,
    firstAtMs: firstAtMs?.[index] ?? 0,
    amount: amounts?.[index] ?? 0,
    results: results?.[index] ?? 0,
  }));

function sessionSlices({ sessionPresence, toolPresence }: UsageSummary): Holder["slices"] {
  if (!toolPresence || !sessionPresence?.every(({ tokens, firstAtMs }) => tokens && firstAtMs)) {
    return null;
  }
  return {
    usage: sessionPresence.flatMap((session) => slicesOf(session, session.tokens)),
    tools: toolPresence.flatMap((session) => slicesOf(session, session.calls, session.results)),
  };
}

/**
 * Providers left out whole because an earlier machine has the same store id. The id only samples
 * the oldest sessions, so it decides just the pairs whose sessions cannot be compared.
 */
function copiedStores(holders: readonly Holder[]): SkippedProvider[] {
  const kept: { readonly holder: Holder; readonly store: string }[] = [];
  return holders.flatMap((holder) =>
    holder.summary.sources.flatMap(({ provider, storeId }) => {
      if (storeId === undefined) return [];
      const store = `${provider}:${storeId}`;
      const owner = kept.find(
        (entry) =>
          entry.store === store && (entry.holder.slices === null || holder.slices === null),
      );
      if (owner) {
        return [{ serverId: holder.serverId, provider, duplicateOf: owner.holder.serverId }];
      }
      kept.push({ holder, store });
      return [];
    }),
  );
}

const sliceKey = ({ provider, sessionId, bucket, firstAtMs }: SessionSlice) =>
  keyOf(provider, sessionId, bucket, firstAtMs);

/** Session logs only grow, so of two copies the fuller one has everything the other has. */
const contains = (copy: SessionSlice, slice: SessionSlice) =>
  copy.amount === slice.amount ? copy.results >= slice.results : copy.amount > slice.amount;

interface Unit {
  readonly serverId: string;
  readonly key: string;
  readonly slices: readonly SessionSlice[];
  readonly amount: number;
  readonly results: number;
  /** False when its rows also count records that name no session. */
  readonly explained: boolean;
}

/** A unit sorts after every unit it contains. */
const bySize = (left: Unit, right: Unit) =>
  left.amount - right.amount ||
  left.results - right.results ||
  left.slices.length - right.slices.length;

function unitsOf({ serverId, slices, summary }: Holder, ledger: keyof Ledgers<unknown>): Unit[] {
  if (!slices) return [];
  const nameOf = (part: UnitName) => unitKey(serverId, part);
  const rows =
    ledger === "usage"
      ? summary.buckets.map((row) => ({ key: nameOf(row), amount: tokenCount(row.totals) }))
      : (summary.activityBuckets ?? []).map((row) => ({ key: nameOf(row), amount: row.calls }));
  const counted = groupBy(rows, ({ key }) => key);
  return Array.from(groupBy(slices[ledger], nameOf), ([key, held]) => {
    const size = sums(held, ["amount", "results"]);
    const known = counted.get(key);
    const explained = known !== undefined && sums(known, ["amount"]).amount === size.amount;
    return { serverId, key, slices: held, ...size, explained };
  });
}

/**
 * The units another machine holds in full, each with that machine. A unit goes only while what
 * covers it stays, so the last copy of a slice never does. The smallest go first, so of a unit and
 * its parts the whole one stays, and of equal ones the first machine's.
 */
function copiedUnits(
  holders: readonly Holder[],
  ledger: keyof Ledgers<unknown>,
): ReadonlyMap<string, string> {
  const units = holders.flatMap((holder) => unitsOf(holder, ledger));
  const copies = groupBy(
    units.flatMap((unit) => unit.slices.map((slice) => ({ unit, slice }))),
    ({ slice }) => sliceKey(slice),
  );
  const dropped = new Set<Unit>();
  const keeperOf = ({ serverId }: Unit, slice: SessionSlice) =>
    copies
      .get(sliceKey(slice))
      ?.find(
        (copy) =>
          copy.unit.serverId !== serverId && !dropped.has(copy.unit) && contains(copy.slice, slice),
      )?.unit.serverId;
  for (const unit of [...units].reverse().sort(bySize)) {
    if (unit.explained && unit.slices.every((slice) => keeperOf(unit, slice) !== undefined)) {
      dropped.add(unit);
    }
  }
  return new Map(
    [...dropped].flatMap((unit) => {
      const duplicateOf = unit.slices.map((slice) => keeperOf(unit, slice)).find(Boolean);
      return duplicateOf === undefined ? [] : [[unit.key, duplicateOf] as const];
    }),
  );
}

/** Counts sessions again from `slices`; one that `seen` already has adds nothing to a shared total. */
function recountSessions(
  { serverId, summary }: HostContribution,
  slices: readonly SessionSlice[],
  seen: Set<string>,
): UsageSummary {
  const counts = new Map<string, number>();
  for (const { provider, sessionId, project, agent, inherited } of slices) {
    const add = (...total: readonly string[]) => {
      const key = keyOf(...total);
      const once = keyOf(key, provider, sessionId);
      if (seen.has(once)) return;
      seen.add(once);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    };
    add("source", provider);
    if (project != null) add("project", project);
    if (agent === null) add("outside");
    // Agents belong to one machine, so another machine's copy never shares their totals.
    if (agent != null) add("agent", serverId, agent);
    if (agent != null && inherited) add("child", serverId, agent);
  }
  const count = (...total: readonly string[]) => counts.get(keyOf(...total)) ?? 0;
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
        {
          ...agent,
          sessions: count("agent", serverId, id),
          childSessions: count("child", serverId, id),
        },
      ]),
    ),
  };
}

/** Providers of a machine that did something, all of it inside `units`. */
function copiedProviders(
  { serverId, summary }: Holder,
  units: Ledgers<ReadonlyMap<string, string>>,
): SkippedProvider[] {
  const ownersIn = (ledger: keyof Ledgers<unknown>, rows: readonly UnitName[] = []) =>
    rows.map((row) => ({
      provider: row.provider,
      duplicateOf: units[ledger].get(unitKey(serverId, row)),
    }));
  const rows = [
    ...ownersIn("usage", summary.buckets),
    ...ownersIn("tools", summary.activityBuckets),
  ];
  return [...groupBy(rows, ({ provider }) => provider)].flatMap(([provider, held]) => {
    const { duplicateOf } = held.find((row) => row.duplicateOf === undefined) ?? held[0]!;
    return duplicateOf === undefined ? [] : [{ serverId, provider, duplicateOf }];
  });
}

const NO_UNITS: Ledgers<ReadonlyMap<string, string>> = { usage: new Map(), tools: new Map() };

function leaveOut(holder: Holder, skipped: readonly SkippedProvider[], units = NO_UNITS): Holder {
  const { serverId, summary, slices } = holder;
  const providers = new Set(
    skipped.filter((entry) => entry.serverId === serverId).map(({ provider }) => provider),
  );
  if (providers.size + units.usage.size + units.tools.size === 0) return holder;
  const keeps = (ledger: keyof Ledgers<unknown>) => (part: UnitName) =>
    !providers.has(part.provider) && !units[ledger].has(unitKey(serverId, part));
  return {
    ...holder,
    slices: slices && {
      usage: slices.usage.filter(keeps("usage")),
      tools: slices.tools.filter(keeps("tools")),
    },
    summary: {
      ...summary,
      buckets: summary.buckets.filter(keeps("usage")),
      ...(summary.activityBuckets
        ? { activityBuckets: summary.activityBuckets.filter(keeps("tools")) }
        : {}),
      sources: summary.sources.filter(({ provider }) => !providers.has(provider)),
    },
  };
}

/**
 * Leaves out usage that another machine also holds, as when session files were moved or synced.
 * A unit goes only when everything in it is a copy, so what one machine alone has always counts; two
 * units that each hold something of their own count what they share twice. Machine order settles ties.
 */
export function withoutCopies(contributions: readonly HostContribution[]): {
  readonly contributions: readonly HostContribution[];
  readonly skipped: readonly SkippedProvider[];
} {
  const holders = contributions.map((contribution): Holder => ({
    ...contribution,
    slices: sessionSlices(contribution.summary),
  }));
  const stores = copiedStores(holders);
  const compared = holders.map((holder) => leaveOut(holder, stores));
  const units = { usage: copiedUnits(compared, "usage"), tools: copiedUnits(compared, "tools") };
  const providers = compared.flatMap((holder) => copiedProviders(holder, units));
  const seen = new Set<string>();
  return {
    contributions: compared.map((holder) => {
      const { slices, ...kept } = leaveOut(holder, providers, units);
      return slices ? { ...kept, summary: recountSessions(kept, slices.usage, seen) } : kept;
    }),
    skipped: [...stores, ...providers],
  };
}
