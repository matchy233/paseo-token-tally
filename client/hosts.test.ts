import { describe, expect, it } from "vitest";
import type { ActivityBucket } from "../shared/activity.js";
import type { UsageSummary } from "../shared/usage.js";
import { mergeMachineSummaries, tokenCount } from "./aggregate.js";
import { bucket, summary } from "./fixture.js";
import { type HostUsage, mergeHostUsage } from "./hosts.js";

interface Held {
  readonly id: string;
  readonly day: string;
  readonly tokens: number;
  readonly firstAtMs?: number;
  readonly project?: string;
  readonly agent?: string;
  /** The session reached its agent through a parent session. */
  readonly inherited?: boolean;
  readonly errors?: number;
}

interface MachineOptions {
  readonly storeId?: string;
  /** Tokens per day of records that name no session. */
  readonly unnamed?: Readonly<Record<string, number>>;
  /** Tool calls beside the one every `held` session makes per day. */
  readonly tools?: readonly ToolCalls[];
  readonly server?: "current" | "without-presence" | "without-tokens";
}

interface ToolCalls
  extends Pick<Held, "id" | "day" | "project" | "agent" | "firstAtMs" | "errors"> {
  readonly calls?: number;
}

const toolCall = ({ day, project, agent, calls = 1, errors = 0 }: ToolCalls) =>
  ({
    bucket: day,
    provider: "claude",
    project: project ?? null,
    agent: agent ?? null,
    kind: "tool",
    namespace: null,
    name: "Bash",
    calls,
    errors,
  }) satisfies ActivityBucket;

function attribution({ project, agent, inherited = false }: Partial<Held>) {
  return project || agent
    ? { project: project ?? null, agent: agent ?? null, inherited }
    : null;
}

/** A machine whose Claude usage is `held`: one bucket row and one tool call per session and day. */
function machine(
  serverId: string,
  held: readonly Held[],
  { storeId, unnamed = {}, tools = [], server = "current" }: MachineOptions = {},
): HostUsage {
  const ids = [...new Set(held.map(({ id }) => id))];
  const base = summary(
    [
      ...held.map(({ day, tokens, project = null, agent = null }) =>
        bucket(day, "claude", "opus", tokens / 100, tokens, { project, agent }),
      ),
      ...Object.entries(unnamed).map(([day, tokens]) =>
        bucket(day, "claude", "opus", tokens / 100, tokens, { project: null, agent: null }),
      ),
    ],
    { claude: ids.length },
  );
  const agents = [...new Set(held.flatMap(({ agent }) => (agent ? [agent] : [])))];
  const projects = [...new Set(held.flatMap(({ project }) => (project ? [project] : [])))];
  const usage: UsageSummary = {
    ...base,
    sources: base.sources
      .filter(({ provider }) => provider === "claude")
      .map((source) => ({ ...source, ...(storeId === undefined ? {} : { storeId }) })),
    activityBuckets: [...held, ...tools].map(toolCall),
    outsideSessions: new Set(held.filter(({ agent }) => !agent).map(({ id }) => id)).size,
    agents: Object.fromEntries(
      agents.map((id) => [
        id,
        {
          title: id,
          provider: "claude",
          project: null,
          workspace: null,
          parentId: null,
          archived: false,
          sessions: new Set(held.filter(({ agent }) => agent === id).map((entry) => entry.id)).size,
          childSessions: 0,
        },
      ]),
    ),
    projects: Object.fromEntries(
      projects.map((name) => [
        name,
        {
          name,
          root: `/${serverId}/${name}`,
          remote: null,
          sessions: new Set(held.filter(({ project }) => project === name).map(({ id }) => id)).size,
        },
      ]),
    ),
    ...(server === "without-presence"
      ? {}
      : {
          sessionPresence: ids.map((sessionId) => {
            const days = held.filter(({ id }) => id === sessionId);
            return {
              provider: "claude" as const,
              sessionId,
              buckets: days.map(({ day }) => day),
              ...(server === "without-tokens"
                ? {}
                : {
                    tokens: days.map(({ tokens }) => tokens),
                    firstAtMs: days.map(({ firstAtMs = 1 }) => firstAtMs),
                  }),
              attribution: attribution(days[0] ?? {}),
            };
          }),
          toolPresence: [...held, ...tools].map((entry: ToolCalls) => ({
            provider: "claude" as const,
            sessionId: entry.id,
            buckets: [entry.day],
            calls: [entry.calls ?? 1],
            results: [entry.errors ?? 0],
            firstAtMs: [entry.firstAtMs ?? 1],
            attribution: attribution(entry),
          })),
        }),
  };
  return { serverId, label: serverId, state: "ok", summary: usage };
}

/** What the screen shows for `hosts`: the same two steps `useMachineUsage` takes. */
function shown(...hosts: readonly HostUsage[]) {
  const merged = mergeHostUsage(hosts, new Set(hosts.map(({ serverId }) => serverId)));
  if (merged.summary === null) throw new Error("no machine counted");
  const usage = mergeMachineSummaries(merged.summary, merged.contributions);
  const tokens: Record<string, number> = {};
  for (const entry of usage.buckets) {
    tokens[entry.bucket] = (tokens[entry.bucket] ?? 0) + tokenCount(entry.totals);
  }
  return {
    tokens,
    calls: (usage.activityBuckets ?? []).reduce((sum, { calls }) => sum + calls, 0),
    errors: (usage.activityBuckets ?? []).reduce((sum, { errors }) => sum + errors, 0),
    sessions: usage.sources.find(({ provider }) => provider === "claude")?.sessions,
    outsideSessions: usage.outsideSessions,
    projectSessions: usage.projects?.["app"]?.sessions,
    agents: Object.fromEntries(
      Object.entries(usage.agents ?? {}).map(([id, agent]) => [
        id,
        [agent.sessions, agent.childSessions],
      ]),
    ),
    skipped: merged.skipped,
  };
}

const MON = "2026-11-23";
const TUE = "2026-11-24";

describe("usage of sessions held by several machines", () => {
  it("keeps what only one machine has when both hold the same old sessions", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const result = shown(
      machine("a", [old], { storeId: "same" }),
      machine("b", [old, { id: "new", day: TUE, tokens: 200 }], { storeId: "same" }),
    );
    expect(result).toMatchObject({
      tokens: { [MON]: 100, [TUE]: 200 },
      calls: 2,
      sessions: 2,
      skipped: [],
    });
  });

  it("counts copied sessions once when the stores differ", () => {
    const old = { id: "old", day: MON, tokens: 100, project: "app" };
    const result = shown(
      machine("a", [old], { storeId: "a" }),
      machine("b", [old, { id: "new", day: TUE, tokens: 200, project: "app" }], { storeId: "b" }),
    );
    expect(result).toMatchObject({
      tokens: { [MON]: 100, [TUE]: 200 },
      calls: 2,
      sessions: 2,
      outsideSessions: 2,
      projectSessions: 2,
      skipped: [],
    });
  });

  it("skips a provider whose usage is all copies and says so", () => {
    const held = [
      { id: "s1", day: MON, tokens: 100, project: "app" },
      { id: "s2", day: TUE, tokens: 50, project: "app" },
    ];
    expect(shown(machine("a", held), machine("b", held), machine("c", held))).toEqual({
      tokens: { [MON]: 100, [TUE]: 50 },
      calls: 2,
      errors: 0,
      sessions: 2,
      outsideSessions: 2,
      projectSessions: 2,
      agents: {},
      skipped: [
        { serverId: "b", provider: "claude", duplicateOf: "a" },
        { serverId: "c", provider: "claude", duplicateOf: "a" },
      ],
    });
  });

  it("keeps both parts of a session continued on both machines, as one session", () => {
    const start = { id: "s", day: MON, tokens: 100 };
    const result = shown(
      machine("a", [start, { id: "s", day: TUE, tokens: 50, firstAtMs: 2 }]),
      machine("b", [start, { id: "s", day: TUE, tokens: 70, firstAtMs: 3 }]),
    );
    expect(result).toMatchObject({ tokens: { [MON]: 100, [TUE]: 120 }, sessions: 1 });
  });

  it("counts a session for each agent that ran it, and a copy for none", () => {
    const start = { id: "s", day: MON, tokens: 100, agent: "x" };
    const onA = machine("a", [start, { id: "s", day: TUE, tokens: 50, firstAtMs: 2, agent: "x" }]);
    const onB = machine("b", [{ id: "s", day: TUE, tokens: 70, firstAtMs: 3, agent: "y", inherited: true }]);
    expect(shown(onA, onB)).toMatchObject({
      sessions: 1,
      outsideSessions: 0,
      agents: { "a:x": [1, 0], "b:y": [1, 1] },
    });
    // Another machine does not know the agent, so its copy looks like a session of no agent.
    const copy = machine("c", [{ id: "s", day: MON, tokens: 100, project: "app" }]);
    expect(shown(onA, copy)).toMatchObject({
      tokens: { [MON]: 100, [TUE]: 50 },
      outsideSessions: 0,
      skipped: [{ serverId: "c", provider: "claude", duplicateOf: "a" }],
    });
  });

  it("keeps the longer of two copies, whichever machine has it", () => {
    const partial = machine("a", [{ id: "s", day: MON, tokens: 60 }]);
    const whole = machine("b", [{ id: "s", day: MON, tokens: 100 }]);
    expect(shown(partial, whole).tokens).toEqual({ [MON]: 100 });
    expect(shown(whole, partial).tokens).toEqual({ [MON]: 100 });
  });

  it("keeps a day that also holds usage no session explains", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const result = shown(machine("a", [old]), machine("b", [old], { unnamed: { [MON]: 30 } }));
    expect(result.tokens).toEqual({ [MON]: 130 });
  });

  it("keeps a session of its own that reported a cost and no tokens beside a copy", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const own = { id: "own", day: MON, tokens: 0 };
    const result = shown(machine("a", [old]), machine("b", [old, own]));
    expect(result).toMatchObject({
      tokens: { [MON]: 100 },
      sessions: 2,
      skipped: [{ serverId: "a", provider: "claude", duplicateOf: "b" }],
    });
  });

  it("keeps the day of both machines when each has a session of its own beside a copy", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const result = shown(
      machine("a", [old, { id: "own-a", day: MON, tokens: 7 }]),
      machine("b", [old, { id: "own-b", day: MON, tokens: 9 }]),
    );
    // Rows do not name their session, so the copy cannot be taken out of either day.
    expect(result).toMatchObject({ tokens: { [MON]: 216 }, calls: 4, sessions: 3, skipped: [] });
  });

  it("keeps tool calls of its own on a day without usage beside a copy", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const own = machine("b", [old], { tools: [{ id: "own", day: TUE }] });
    expect(shown(machine("a", [old]), own)).toMatchObject({
      tokens: { [MON]: 100 },
      calls: 2,
      sessions: 1,
      skipped: [],
    });
  });

  it("keeps tool calls of a session of its own on the day of a copy, and drops copied ones", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const called = { id: "called", day: TUE };
    const result = shown(
      machine("a", [old], { tools: [called] }),
      machine("b", [old], { tools: [called] }),
      machine("c", [old], { tools: [{ id: "own", day: MON }] }),
    );
    expect(result).toMatchObject({
      calls: 3,
      sessions: 1,
      skipped: [{ serverId: "b", provider: "claude", duplicateOf: "a" }],
    });
  });

  it("keeps the longer of two copied lists of tool calls", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const partial = machine("a", [old], { tools: [{ id: "called", day: TUE, calls: 1 }] });
    const whole = machine("b", [old], { tools: [{ id: "called", day: TUE, calls: 3 }] });
    expect(shown(partial, whole).calls).toBe(4);
    expect(shown(whole, partial).calls).toBe(4);
  });

  it("keeps the copy that goes on to the result of its last tool call", () => {
    const called = { id: "called", day: TUE };
    const cut = machine("a", [], { tools: [called] });
    const whole = machine("b", [], { tools: [{ ...called, errors: 1 }] });
    expect(shown(cut, whole)).toMatchObject({ calls: 1, errors: 1 });
    expect(shown(whole, cut)).toMatchObject({ calls: 1, errors: 1 });
  });

  it("counts a day once when one machine has all of it and another a part", () => {
    const old = { id: "old", day: MON, tokens: 100 };
    const whole = machine("whole", [old, { id: "grown", day: MON, tokens: 50, errors: 1 }]);
    const cut = machine("cut", [old, { id: "grown", day: MON, tokens: 20 }]);
    const missing = machine("missing", [old]);
    const once = { tokens: { [MON]: 150 }, calls: 2, errors: 1, sessions: 2 };
    for (const part of [cut, missing]) {
      const skipped = [{ serverId: part.serverId, provider: "claude", duplicateOf: "whole" }];
      expect(shown(part, whole)).toMatchObject({ ...once, skipped });
      expect(shown(whole, part)).toMatchObject({ ...once, skipped });
    }
  });

  describe("when one of three machines has all that the others hold in parts", () => {
    const s = { id: "s", day: MON, tokens: 100 };
    const t = { id: "t", day: MON, tokens: 50 };
    const u = { id: "u", day: MON, tokens: 25 };
    const free = { id: "free", day: MON, tokens: 0 };
    const failed = { errors: 1 };
    it.each([
      ["apart", [s], [t], [s, t], { tokens: { [MON]: 150 }, calls: 2, sessions: 2 }],
      ["overlapping", [s, t], [t, u], [s, t, u], { tokens: { [MON]: 175 }, calls: 3, sessions: 3 }],
      [
        "equal but for results",
        [{ ...s, ...failed }, t],
        [s, { ...t, ...failed }],
        [{ ...s, ...failed }, { ...t, ...failed }],
        { tokens: { [MON]: 150 }, calls: 2, errors: 2, sessions: 2 },
      ],
      [
        "equal but for sessions without tokens",
        [s, { ...free, id: "f1" }],
        [s, { ...free, id: "f2" }],
        [s, { ...free, id: "f1" }, { ...free, id: "f2" }],
        { tokens: { [MON]: 100 }, calls: 3, sessions: 3 },
      ],
    ])("counts it once in any order: %s", (_, first, second, all, once) => {
      const [a, b, c] = [machine("a", first), machine("b", second), machine("c", all)];
      for (const order of [[a, b, c], [a, c, b], [c, a, b], [b, a, c]]) {
        expect(shown(...order)).toMatchObject(once);
      }
    });
  });

  it.each([100, 0])(
    "counts a tool call once when only one copy goes on to its usage of %i tokens",
    (tokens) => {
      const cut = machine("a", [], { tools: [{ id: "s", day: MON }] });
      const whole = machine("b", [{ id: "s", day: MON, tokens, firstAtMs: 2 }]);
      const result = shown(cut, {
        ...whole,
        summary: {
          ...whole.summary!,
          toolPresence: cut.summary!.toolPresence,
        },
      });
      expect(result).toMatchObject({
        tokens: { [MON]: tokens },
        calls: 1,
        sessions: 1,
        skipped: [],
      });
    },
  );

  it.each(["without-presence", "without-tokens"] as const)(
    "compares whole stores with a server %s",
    (server) => {
      const old = { id: "old", day: MON, tokens: 100 };
      const current = machine("a", [old], { storeId: "same" });
      const older = machine("b", [old], { storeId: "same", server });
      const other = machine("c", [{ id: "c", day: TUE, tokens: 5 }], { storeId: "other" });
      expect(shown(current, older, other)).toMatchObject({
        tokens: { [MON]: 100, [TUE]: 5 },
        skipped: [{ serverId: "b", provider: "claude", duplicateOf: "a" }],
      });
      // A copy that was itself skipped cannot stand in for the ones that remain.
      expect(shown(older, current, machine("c", [old], { storeId: "other" }))).toMatchObject({
        tokens: { [MON]: 200 },
        skipped: [{ serverId: "a", provider: "claude", duplicateOf: "b" }],
      });
    },
  );
});
