import type { UsageProvider, UsageResolution } from "../../shared/contracts/usage.js";
import { makeBucketLabeler } from "./aggregate.js";
import type { SessionAttribution } from "./attribution.js";

interface HeldBucket {
  amount: number;
  results: number;
  firstAtMs: number;
}

interface HeldSession {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly buckets: Map<string, HeldBucket>;
}

interface PresentRecord {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly timestampMs: number;
}

interface Presence {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly buckets: string[];
  /** What was added in each of `buckets`, in the same order. */
  readonly amounts: number[];
  readonly results: number[];
  readonly firstAtMs: number[];
  readonly attribution: Pick<SessionAttribution, "project" | "agent" | "inherited"> | null;
}

/** Collects which sessions a summary counted, and how much of each in every bucket. */
export class PresenceRecorder {
  readonly #label: (timestampMs: number) => string;
  readonly #sessions = new Map<string, HeldSession>();

  constructor(timeZone: string, resolution: UsageResolution) {
    this.#label = makeBucketLabeler(timeZone, resolution);
  }

  add(record: PresentRecord, amount: number, results = 0): void {
    if (record.sessionId.length === 0) return;
    const key = `${record.provider}\u0000${record.sessionId}`;
    let held = this.#sessions.get(key);
    if (held === undefined) {
      held = { provider: record.provider, sessionId: record.sessionId, buckets: new Map() };
      this.#sessions.set(key, held);
    }
    const label = this.#label(record.timestampMs);
    const bucket = held.buckets.get(label);
    if (bucket === undefined) {
      held.buckets.set(label, { amount, results, firstAtMs: record.timestampMs });
      return;
    }
    bucket.amount += amount;
    bucket.results += results;
    bucket.firstAtMs = Math.min(bucket.firstAtMs, record.timestampMs);
  }

  finish(attributed: ReadonlyMap<string, SessionAttribution>): Presence[] {
    return [...this.#sessions.values()].map(({ provider, sessionId, buckets }) => {
      const found = attributed.get(sessionId);
      const ascending = [...buckets].sort(([left], [right]) => (left < right ? -1 : 1));
      return {
        provider,
        sessionId,
        buckets: ascending.map(([label]) => label),
        amounts: ascending.map(([, bucket]) => bucket.amount),
        results: ascending.map(([, bucket]) => bucket.results),
        firstAtMs: ascending.map(([, bucket]) => bucket.firstAtMs),
        attribution:
          found === undefined
            ? null
            : { project: found.project, agent: found.agent, inherited: found.inherited },
      };
    });
  }
}
