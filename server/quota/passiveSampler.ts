import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { parseUsageReportChangedEvent } from "../../shared/contracts/quotaSnapshots.js";

const USAGE_REPORT_CHANGED_EVENT = "status.usage_report_changed" as const;

export interface PassiveQuotaEventSubscription {
  readonly ready?: Promise<unknown>;
  subscribe(observer: {
    snapshot(snapshot: unknown): void;
    update(message: unknown): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<unknown>;
}

export interface PassiveQuotaHost {
  observeEvents?(
    eventTypes: (typeof USAGE_REPORT_CHANGED_EVENT)[],
  ): PassiveQuotaEventSubscription;
}

const DEFAULT_RETRY_BACKOFF_MS = 15_000;

export interface PassiveQuotaSamplerOptions {
  readonly recordSnapshots: (snapshots: readonly QuotaSnapshotInput[]) => unknown;
  readonly now?: () => number;
  readonly retryBackoffMs?: number;
}

export interface PassiveQuotaSampler {
  attach(paseo: PassiveQuotaHost | null | undefined): void;
  dispose(): void;
}

/**
 * Passively subscribes once to Paseo's `status.usage_report_changed` daemon event stream
 * so quota history captures fresh turn/report updates without calling `providers.listUsage()`,
 * spawning vendor CLIs, or synthesizing local timestamps. Fully fail-open.
 */
export function createPassiveQuotaSampler(
  options: PassiveQuotaSamplerOptions,
): PassiveQuotaSampler {
  const now = options.now ?? Date.now;
  const retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
  let attached = false;
  let disposed = false;
  let nextRetryAt = 0;
  let subscription: PassiveQuotaEventSubscription | null = null;
  let unsubscribe: (() => void) | null = null;

  function releaseHandle(
    handle: PassiveQuotaEventSubscription | null,
    stop: (() => void) | null,
  ): void {
    if (stop) {
      try {
        stop();
      } catch {
        // Ignore listener teardown failures.
      }
    }
    if (handle) {
      try {
        void Promise.resolve(handle.release()).catch(() => {});
      } catch {
        // Ignore subscription release failures.
      }
    }
  }

  function detachOnFailure(handle: PassiveQuotaEventSubscription): void {
    if (disposed || subscription !== handle) return;
    const stop = unsubscribe;
    subscription = null;
    unsubscribe = null;
    attached = false;
    nextRetryAt = now() + retryBackoffMs;
    releaseHandle(handle, stop);
  }

  function handleMessage(message: unknown): void {
    if (disposed) return;
    try {
      const snapshots = parseUsageReportChangedEvent(message);
      if (snapshots.length === 0) return;
      options.recordSnapshots(snapshots);
    } catch {
      // Passive event capture is strictly best-effort and must never crash the plugin process.
    }
  }

  return {
    attach(paseo) {
      if (disposed || attached) return;
      if (nextRetryAt > 0 && now() < nextRetryAt) return;
      if (!paseo || typeof paseo.observeEvents !== "function") return;
      let handle: PassiveQuotaEventSubscription | null = null;
      let stop: (() => void) | null = null;
      try {
        handle = paseo.observeEvents([USAGE_REPORT_CHANGED_EVENT]);
        stop = handle.subscribe({
          snapshot: () => {},
          update: handleMessage,
          error: () => {
            if (handle) detachOnFailure(handle);
          },
        });
        subscription = handle;
        unsubscribe = stop;
        attached = true;
        nextRetryAt = 0;
        if (handle.ready && typeof handle.ready.catch === "function") {
          const boundHandle = handle;
          handle.ready.catch(() => detachOnFailure(boundHandle));
        }
      } catch {
        releaseHandle(handle, stop);
        subscription = null;
        unsubscribe = null;
        attached = false;
        nextRetryAt = now() + retryBackoffMs;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      attached = false;
      const handle = subscription;
      const stop = unsubscribe;
      subscription = null;
      unsubscribe = null;
      releaseHandle(handle, stop);
    },
  };
}
