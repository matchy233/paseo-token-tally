import type {
  SessionPresence,
  UsageProvider,
  UsageResolution,
} from "../../shared/contracts/usage.js";
import { makeBucketLabeler } from "./aggregate.js";
import type { SessionAttribution } from "./attribution.js";
import { totalTokens, type UsageRecord } from "./records.js";

interface HeldBucket {
  tokens: number;
  firstAtMs: number;
}

interface HeldSession {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly buckets: Map<string, HeldBucket>;
}

export class PresenceRecorder {
  readonly #label: (timestampMs: number) => string;
  readonly #sessions = new Map<string, HeldSession>();

  constructor(timeZone: string, resolution: UsageResolution) {
    this.#label = makeBucketLabeler(timeZone, resolution);
  }

  add(record: UsageRecord): void {
    if (record.sessionId.length === 0) return;
    const key = `${record.provider}\u0000${record.sessionId}`;
    let held = this.#sessions.get(key);
    if (held === undefined) {
      held = { provider: record.provider, sessionId: record.sessionId, buckets: new Map() };
      this.#sessions.set(key, held);
    }
    const label = this.#label(record.timestampMs);
    const bucket = held.buckets.get(label);
    const tokens = totalTokens(record.totals);
    if (bucket === undefined) {
      held.buckets.set(label, { tokens, firstAtMs: record.timestampMs });
      return;
    }
    bucket.tokens += tokens;
    bucket.firstAtMs = Math.min(bucket.firstAtMs, record.timestampMs);
  }

  finish(attributed: ReadonlyMap<string, SessionAttribution>): SessionPresence[] {
    return [...this.#sessions.values()].map(({ provider, sessionId, buckets }) => {
      const found = attributed.get(sessionId);
      const ascending = [...buckets].sort(([left], [right]) => (left < right ? -1 : 1));
      return {
        provider,
        sessionId,
        buckets: ascending.map(([label]) => label),
        tokens: ascending.map(([, bucket]) => bucket.tokens),
        firstAtMs: ascending.map(([, bucket]) => bucket.firstAtMs),
        attribution:
          found === undefined
            ? null
            : { project: found.project, agent: found.agent, inherited: found.inherited },
      };
    });
  }
}
