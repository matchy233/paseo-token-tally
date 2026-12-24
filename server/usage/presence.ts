import type {
  SessionPresence,
  UsageProvider,
  UsageResolution,
} from "../../shared/contracts/usage.js";
import { makeBucketLabeler } from "./aggregate.js";
import type { SessionAttribution } from "./attribution.js";

interface HeldBucket {
  tokens: number;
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

const sessionKey = ({ provider, sessionId }: PresentRecord) => `${provider}\u0000${sessionId}`;

export class PresenceRecorder {
  readonly #label: (timestampMs: number) => string;
  readonly #sessions = new Map<string, HeldSession>();

  constructor(timeZone: string, resolution: UsageResolution) {
    this.#label = makeBucketLabeler(timeZone, resolution);
  }

  has(record: PresentRecord): boolean {
    return (
      this.#sessions.get(sessionKey(record))?.buckets.has(this.#label(record.timestampMs)) ?? false
    );
  }

  add(record: PresentRecord, tokens: number): void {
    if (record.sessionId.length === 0) return;
    const key = sessionKey(record);
    let held = this.#sessions.get(key);
    if (held === undefined) {
      held = { provider: record.provider, sessionId: record.sessionId, buckets: new Map() };
      this.#sessions.set(key, held);
    }
    const label = this.#label(record.timestampMs);
    const bucket = held.buckets.get(label);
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
