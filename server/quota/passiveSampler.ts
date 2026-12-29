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
  detach(): void;
  dispose(): void;
}

export function createPassiveQuotaSampler(
  options: PassiveQuotaSamplerOptions,
): PassiveQuotaSampler {
  const now = options.now ?? Date.now;
  const retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
  let disposed = false;
  let nextRetryAt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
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

  function detach(): void {
    clearTimeout(retry);
    retry = undefined;
    nextRetryAt = 0;
    const handle = subscription;
    const stop = unsubscribe;
    subscription = null;
    unsubscribe = null;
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

  function attach(paseo: PassiveQuotaHost | null | undefined): void {
    if (disposed || subscription || now() < nextRetryAt || !paseo?.observeEvents) return;
    clearTimeout(retry);
    let handle: PassiveQuotaEventSubscription | null = null;
    function onFailure(): void {
      if (disposed || subscription !== handle || retry) return;
      detach();
      nextRetryAt = now() + retryBackoffMs;
      retry = setTimeout(() => {
        nextRetryAt = 0;
        attach(paseo);
      }, retryBackoffMs);
      retry.unref();
    }
    retry = undefined;
    try {
      handle = paseo.observeEvents([USAGE_REPORT_CHANGED_EVENT]);
      subscription = handle;
      void handle.ready?.catch(onFailure);
      const stop = handle.subscribe({
        snapshot: () => {},
        update: (message) => {
          if (subscription === handle) handleMessage(message);
        },
        error: onFailure,
      });
      if (subscription === handle) unsubscribe = stop;
      else stop();
    } catch {
      onFailure();
    }
  }

  return {
    attach,
    detach,
    dispose() {
      disposed = true;
      detach();
    },
  };
}
