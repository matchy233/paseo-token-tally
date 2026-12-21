import type {
  SessionPresence,
  UsageProvider,
  UsageResolution,
} from "../../shared/contracts/usage.js";
import { makeBucketLabeler } from "./aggregate.js";
import type { SessionAttribution } from "./attribution.js";
import type { UsageRecord } from "./records.js";

interface HeldSession {
  readonly provider: UsageProvider;
  readonly sessionId: string;
  readonly buckets: Set<string>;
}

export class PresenceRecorder {
  readonly #label: (timestampMs: number) => string;
  readonly #sessions = new Map<string, HeldSession>();

  constructor(timeZone: string, resolution: UsageResolution) {
    this.#label = makeBucketLabeler(timeZone, resolution);
  }

  add(record: UsageRecord): void {
    const key = `${record.provider}\u0000${record.sessionId}`;
    let held = this.#sessions.get(key);
    if (held === undefined) {
      held = { provider: record.provider, sessionId: record.sessionId, buckets: new Set() };
      this.#sessions.set(key, held);
    }
    held.buckets.add(this.#label(record.timestampMs));
  }

  finish(attributed: ReadonlyMap<string, SessionAttribution>): SessionPresence[] {
    return [...this.#sessions.values()].map(({ provider, sessionId, buckets }) => {
      const found = attributed.get(sessionId);
      return {
        provider,
        sessionId,
        buckets: [...buckets].sort(),
        attribution:
          found === undefined
            ? null
            : { project: found.project, agent: found.agent, inherited: found.inherited },
      };
    });
  }
}
