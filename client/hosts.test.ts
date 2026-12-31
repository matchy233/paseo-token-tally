import { describe, expect, it } from "vitest";
import type { UsageSummary } from "../shared/usage.js";
import { tokenCount } from "./aggregate.js";
import { groupBy } from "./amounts.js";
import { type HostUsage, mergeHostUsage } from "./hosts.js";
import { activityBucket, bucket, summary } from "./usage.fixtures.js";

/** What one session did on one day, on one machine. */
interface Held {
  readonly id: string;
  readonly day: string;
  readonly tokens?: number;
  readonly firstAtMs?: number;
  readonly project?: string;
  readonly agent?: string;
  /** The session reached its agent through a parent session. */
  readonly inherited?: boolean;
  readonly calls?: number;
  readonly errors?: number;
}

interface MachineOptions {
  readonly storeId?: string;
  /** Tokens on Monday that no session explains. */
  readonly unnamed?: number;
  /** Sessions that only called a tool. */
  readonly tools?: readonly Held[];
  readonly server?: "without-presence" | "without-tokens";
}

const MON = "2026-11-23";
const TUE = "2026-11-24";
const provider = "claude" as const;

const attribution = ({ project, agent, inherited = false }: Partial<Held>) =>
  project || agent ? { project: project ?? null, agent: agent ?? null, inherited } : null;

/** A machine whose Claude usage is `held`: a usage row and a tool call per session and day. */
function machine(
  serverId: string,
  held: readonly Held[],
  { storeId, unnamed, tools = [], server }: MachineOptions = {},
): HostUsage {
  const called = [...held, ...tools];
  const sessions = (entries: readonly Held[]) => new Set(entries.map(({ id }) => id)).size;
  const named = <Entry>(
    key: "agent" | "project",
    describe: (name: string, count: number) => Entry,
  ) =>
    Object.fromEntries(
      Array.from(groupBy(held, (entry) => entry[key])).flatMap(([name, entries]) =>
        name ? [[name, describe(name, sessions(entries))]] : [],
      ),
    );
  const rows = unnamed ? [...held, { id: "", day: MON, tokens: unnamed }] : held;
  const base = summary(
    rows.map(({ day, tokens = 0, project = null, agent = null }) =>
      bucket(day, provider, "opus", tokens / 100, tokens, { project, agent }),
    ),
    { claude: sessions(held) },
  );
  const usage: UsageSummary = {
    ...base,
    sources: [{ ...base.sources[0]!, ...(storeId && { storeId }) }],
    activityBuckets: called.map(({ day, project = null, agent = null, calls = 1, errors = 0 }) =>
      activityBucket("tool", "Bash", calls, { bucket: day, project, agent, errors }),
    ),
    outsideSessions: sessions(held.filter(({ agent }) => !agent)),
    agents: named("agent", (title, count) => ({
      title,
      provider,
      project: null,
      workspace: null,
      parentId: null,
      archived: false,
      sessions: count,
      childSessions: 0,
    })),
    projects: named("project", (name, count) => ({
      name,
      root: `/${serverId}/${name}`,
      remote: null,
      sessions: count,
    })),
  };
  const presence: Pick<UsageSummary, "sessionPresence" | "toolPresence"> = {
    sessionPresence: Array.from(
      groupBy(held, ({ id }) => id),
      ([sessionId, days]) => ({
        provider,
        sessionId,
        buckets: days.map(({ day }) => day),
        ...(server !== "without-tokens" && {
          tokens: days.map(({ tokens = 0 }) => tokens),
          firstAtMs: days.map(({ firstAtMs = 1 }) => firstAtMs),
        }),
        attribution: attribution(days[0]!),
      }),
    ),
    toolPresence: called.map(({ id, day, calls = 1, errors = 0, firstAtMs = 1, ...entry }) => ({
      provider,
      sessionId: id,
      buckets: [day],
      calls: [calls],
      results: [errors],
      firstAtMs: [firstAtMs],
      attribution: attribution(entry),
    })),
  };
  return {
    serverId,
    label: serverId,
    state: "ok",
    summary: { ...usage, ...(server !== "without-presence" && presence) },
  };
}

/** What the screen shows for `hosts`. */
function shown(hosts: readonly HostUsage[]) {
  const all = new Set(hosts.map(({ serverId }) => serverId));
  const { summary: usage, skipped } = mergeHostUsage(hosts, all);
  const tokens: Record<string, number> = {};
  for (const { bucket: day, totals } of usage!.buckets) {
    tokens[day] = (tokens[day] ?? 0) + tokenCount(totals);
  }
  const sum = (key: "calls" | "errors") =>
    usage!.activityBuckets!.reduce((total, row) => total + row[key], 0);
  return {
    tokens,
    calls: sum("calls"),
    errors: sum("errors"),
    sessions: usage!.sources[0]?.sessions,
    outsideSessions: usage!.outsideSessions,
    projectSessions: usage!.projects?.["app"]?.sessions,
    agents: Object.entries(usage!.agents!).map(
      ([id, agent]) => `${id}: ${agent.sessions}, ${agent.childSessions} of them below another`,
    ),
    skipped: skipped.map(({ serverId, duplicateOf }) => `${serverId} copies ${duplicateOf}`),
  };
}

type Expected = Partial<ReturnType<typeof shown>>;

const old = { id: "old", day: MON, tokens: 100 };
const app = (id: string, day: string, tokens: number) => ({ id, day, tokens, project: "app" });
const later = (tokens: number, firstAtMs: number) => ({ id: "old", day: TUE, tokens, firstAtMs });

describe("usage of sessions held by several machines", () => {
  it.each<[string, HostUsage[], Expected]>([
    [
      "keeps what only one has when both hold the same old sessions",
      [
        machine("a", [old], { storeId: "same" }),
        machine("b", [old, { id: "new", day: TUE, tokens: 200 }], { storeId: "same" }),
      ],
      { tokens: { [MON]: 100, [TUE]: 200 }, calls: 2, sessions: 2, skipped: [] },
    ],
    [
      "counts copied sessions once when the stores differ",
      [
        machine("a", [app("old", MON, 100)], { storeId: "a" }),
        machine("b", [app("old", MON, 100), app("new", TUE, 200)], { storeId: "b" }),
      ],
      {
        tokens: { [MON]: 100, [TUE]: 200 },
        calls: 2,
        sessions: 2,
        outsideSessions: 2,
        projectSessions: 2,
        skipped: [],
      },
    ],
    [
      "skips those whose usage is all copies and says so",
      ["a", "b", "c"].map((id) => machine(id, [app("s1", MON, 100), app("s2", TUE, 50)])),
      {
        tokens: { [MON]: 100, [TUE]: 50 },
        calls: 2,
        errors: 0,
        sessions: 2,
        outsideSessions: 2,
        projectSessions: 2,
        agents: [],
        skipped: ["b copies a", "c copies a"],
      },
    ],
    [
      "keeps both parts of a session continued on both, as one session",
      [machine("a", [old, later(50, 2)]), machine("b", [old, later(70, 3)])],
      { tokens: { [MON]: 100, [TUE]: 120 }, sessions: 1 },
    ],
    [
      "counts a session for each agent that ran it",
      [
        machine("a", [
          { ...old, agent: "x" },
          { ...later(50, 2), agent: "x" },
        ]),
        machine("b", [{ ...later(70, 3), agent: "y", inherited: true }]),
      ],
      {
        sessions: 1,
        outsideSessions: 0,
        agents: ["a:x: 1, 0 of them below another", "b:y: 1, 1 of them below another"],
      },
    ],
    [
      "takes no copy on a machine that does not know the agent for a session of no agent",
      [
        machine("a", [
          { ...old, agent: "x" },
          { ...later(50, 2), agent: "x" },
        ]),
        machine("c", [app("old", MON, 100)]),
      ],
      { tokens: { [MON]: 100, [TUE]: 50 }, outsideSessions: 0, skipped: ["c copies a"] },
    ],
    [
      "keeps a day that also holds usage no session explains",
      [machine("a", [old]), machine("b", [old], { unnamed: 30 })],
      { tokens: { [MON]: 130 } },
    ],
    [
      "keeps a session of its own that reported a cost and no tokens beside a copy",
      [machine("a", [old]), machine("b", [old, { id: "own", day: MON }])],
      { tokens: { [MON]: 100 }, sessions: 2, skipped: ["a copies b"] },
    ],
    [
      // Rows do not name their session, so the copy cannot be taken out of either day.
      "keeps the day of both when each has a session of its own beside a copy",
      [
        machine("a", [old, { id: "own-a", day: MON, tokens: 7 }]),
        machine("b", [old, { id: "own-b", day: MON, tokens: 9 }]),
      ],
      { tokens: { [MON]: 216 }, calls: 4, sessions: 3, skipped: [] },
    ],
    [
      "keeps tool calls of its own on a day without usage beside a copy",
      [machine("a", [old]), machine("b", [old], { tools: [{ id: "own", day: TUE }] })],
      { tokens: { [MON]: 100 }, calls: 2, sessions: 1, skipped: [] },
    ],
    [
      "keeps tool calls of a session of its own on the day of a copy, and drops copied ones",
      [
        machine("a", [old], { tools: [{ id: "called", day: TUE }] }),
        machine("b", [old], { tools: [{ id: "called", day: TUE }] }),
        machine("c", [old], { tools: [{ id: "own", day: MON }] }),
      ],
      { calls: 3, sessions: 1, skipped: ["b copies a"] },
    ],
  ])("%s", (_, hosts, expected) => {
    expect(shown(hosts)).toMatchObject(expected);
  });

  const orders = <Item>(items: readonly Item[]): Item[][] =>
    items.length === 0
      ? [[]]
      : items.flatMap((first) =>
          orders(items.filter((item) => item !== first)).map((rest) => [first, ...rest]),
        );
  const called = { id: "called", day: TUE };
  const grown = { id: "grown", day: MON };
  const failed = { errors: 1 };
  const s = old;
  const t = { id: "t", day: MON, tokens: 50 };
  const u = { id: "u", day: MON, tokens: 25 };

  it.each<[string, HostUsage[], Expected]>([
    [
      "the longer of two copies",
      [machine("a", [{ ...old, tokens: 60 }]), machine("b", [old])],
      { tokens: { [MON]: 100 } },
    ],
    [
      "the longer of two copied lists of tool calls",
      [
        machine("a", [old], { tools: [called] }),
        machine("b", [old], { tools: [{ ...called, calls: 3 }] }),
      ],
      { calls: 4 },
    ],
    [
      "the copy that goes on to the result of its last tool call",
      [
        machine("a", [], { tools: [called] }),
        machine("b", [], { tools: [{ ...called, ...failed }] }),
      ],
      { calls: 1, errors: 1 },
    ],
    [
      "the machine that has all of a day another has a part of",
      [
        machine("whole", [old, { ...grown, tokens: 50, ...failed }]),
        machine("cut", [old, { ...grown, tokens: 20 }]),
      ],
      { tokens: { [MON]: 150 }, calls: 2, errors: 1, sessions: 2, skipped: ["cut copies whole"] },
    ],
    [
      "the machine that has all of a day another misses a session of",
      [machine("whole", [old, { ...grown, tokens: 50, ...failed }]), machine("cut", [old])],
      { tokens: { [MON]: 150 }, calls: 2, errors: 1, sessions: 2, skipped: ["cut copies whole"] },
    ],
    [
      "the one of three that has what the others hold apart",
      [machine("a", [s]), machine("b", [t]), machine("c", [s, t])],
      { tokens: { [MON]: 150 }, calls: 2, sessions: 2 },
    ],
    [
      "the one of three that has what the others hold in overlapping parts",
      [machine("a", [s, t]), machine("b", [t, u]), machine("c", [s, t, u])],
      { tokens: { [MON]: 175 }, calls: 3, sessions: 3 },
    ],
    [
      "the one of three that has the results of both others",
      [
        machine("a", [{ ...s, ...failed }, t]),
        machine("b", [s, { ...t, ...failed }]),
        machine("c", [
          { ...s, ...failed },
          { ...t, ...failed },
        ]),
      ],
      { tokens: { [MON]: 150 }, calls: 2, errors: 2, sessions: 2 },
    ],
    [
      "the one of three that has the sessions without tokens of both others",
      [
        machine("a", [s, { id: "f1", day: MON }]),
        machine("b", [s, { id: "f2", day: MON }]),
        machine("c", [s, { id: "f1", day: MON }, { id: "f2", day: MON }]),
      ],
      { tokens: { [MON]: 100 }, calls: 3, sessions: 3 },
    ],
  ])("counts %s, in any order", (_, hosts, expected) => {
    for (const order of orders(hosts)) expect(shown(order)).toMatchObject(expected);
  });

  it.each([100, 0])(
    "counts a tool call once when only one copy goes on to its usage of %i tokens",
    (tokens) => {
      const cut = machine("a", [], { tools: [{ id: "s", day: MON }] });
      const whole = machine("b", [{ id: "s", day: MON, tokens, firstAtMs: 2 }]);
      const { toolPresence } = cut.summary!;
      expect(
        shown([cut, { ...whole, summary: { ...whole.summary!, toolPresence } }]),
      ).toMatchObject({ tokens: { [MON]: tokens }, calls: 1, sessions: 1, skipped: [] });
    },
  );

  it.each(["without-presence", "without-tokens"] as const)(
    "compares whole stores with a server %s",
    (server) => {
      const current = machine("a", [old], { storeId: "same" });
      const older = machine("b", [old], { storeId: "same", server });
      const other = machine("c", [{ id: "c", day: TUE, tokens: 5 }], { storeId: "other" });
      expect(shown([current, older, other])).toMatchObject({
        tokens: { [MON]: 100, [TUE]: 5 },
        skipped: ["b copies a"],
      });
      // A copy that was itself skipped cannot stand in for the ones that remain.
      expect(shown([older, current, machine("c", [old], { storeId: "other" })])).toMatchObject({
        tokens: { [MON]: 200 },
        skipped: ["a copies b"],
      });
    },
  );
});
