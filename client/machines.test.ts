import { describe, expect, it } from "vitest";
import type { UsageSummary } from "../shared/usage.js";
import { bucket, summary } from "./fixture.js";
import type { HostUsage } from "./hosts.js";
import {
  combineMachines,
  hostStateFromError,
  hostUsage,
  type MachineQuery,
  machineNotice,
} from "./machines.js";

const usage = summary([bucket("2026-11-26", "claude", "sonnet", 10, 100)]);

describe("hostStateFromError", () => {
  it("reads an unknown or disconnected host as offline", () => {
    expect(hostStateFromError(new Error("Unknown Paseo host: srv-x")).state).toBe("offline");
    expect(hostStateFromError(new Error("Paseo host is disconnected: srv-x")).state).toBe(
      "offline",
    );
  });

  it("reads a missing or stopped plugin as not installed", () => {
    expect(
      hostStateFromError(new Error("Request failed: Plugin is not available: token-tally")).state,
    ).toBe("not-installed");
  });

  it("reads an old plugin revision as incompatible", () => {
    expect(
      hostStateFromError(
        new Error("Request failed: Plugin token-tally does not contribute RPC usage.summary"),
      ).state,
    ).toBe("incompatible");
    const invalid = new Error("bad output");
    invalid.name = "ZodError";
    expect(hostStateFromError(invalid).state).toBe("incompatible");
  });

  it("keeps any other failure's message", () => {
    expect(hostStateFromError(new Error("Request failed: disk full"))).toEqual({
      state: "failed",
      message: "Request failed: disk full",
    });
    expect(hostStateFromError("boom")).toEqual({ state: "failed", message: "boom" });
  });
});

describe("hostUsage", () => {
  const base = { serverId: "a", label: "Laptop" };

  it("is ok and fresh when an online host answered", () => {
    expect(
      hostUsage({ ...base, online: true, summary: usage, placeholder: false, error: null }),
    ).toEqual({ ...base, state: "ok", summary: usage, stale: false });
  });

  it("keeps the last answer of a host that went offline, marked stale", () => {
    expect(
      hostUsage({ ...base, online: false, summary: usage, placeholder: false, error: null }),
    ).toEqual({ ...base, state: "ok", summary: usage, stale: true, message: "offline" });
  });

  it("does not count another range's answer for an offline host", () => {
    expect(
      hostUsage({ ...base, online: false, summary: usage, placeholder: true, error: null }),
    ).toEqual({ ...base, state: "offline" });
  });

  it("is offline with no answer, loading while the first answer is on its way", () => {
    expect(hostUsage({ ...base, online: false, placeholder: false, error: null }).state).toBe(
      "offline",
    );
    expect(hostUsage({ ...base, online: true, placeholder: false, error: null }).state).toBe(
      "loading",
    );
  });

  it("classifies a failed first answer", () => {
    expect(
      hostUsage({
        ...base,
        online: true,
        placeholder: false,
        error: new Error("Request failed: Plugin is not available: token-tally"),
      }).state,
    ).toBe("not-installed");
  });

  it("keeps the previous answer stale when a refresh fails", () => {
    expect(
      hostUsage({
        ...base,
        online: true,
        summary: usage,
        placeholder: false,
        error: new Error("Request failed: disk full"),
      }),
    ).toEqual({
      ...base,
      state: "ok",
      summary: usage,
      stale: true,
      message: "Request failed: disk full",
    });
  });
});

function host(serverId: string, label: string, fields: Partial<HostUsage> = {}): HostUsage {
  return { serverId, label, state: "ok", summary: usage, stale: false, ...fields };
}

describe("machineNotice", () => {
  const notice = (hosts: HostUsage[], counted: string[], skipped = []) =>
    machineNotice(hosts, { summary: null, counted, skipped }, "UTC");

  it("says nothing with one machine", () => {
    expect(notice([host("a", "Desk")], ["a"])).toBeNull();
  });

  it("counts the machines, summarizes loading inline, and lists non-loading issues", () => {
    expect(
      notice(
        [
          host("a", "Desk"),
          host("b", "Laptop", { state: "offline", summary: undefined }),
          host("c", "Pi", { state: "not-installed", summary: undefined }),
          host("d", "Old", { state: "incompatible", summary: undefined }),
          host("e", "Box", { state: "failed", summary: undefined, message: "disk full" }),
          host("f", "Slow", { state: "loading", summary: undefined }),
        ],
        ["a"],
      ),
    ).toEqual([
      "1 of 6 machines counted · Slow loading",
      "Laptop offline",
      "Pi has no Token Tally plugin",
      "Old needs a plugin update",
      "Box failed: disk full",
    ]);

    expect(
      notice(
        [
          host("a", "Desk"),
          host("b", "SlowA", { state: "loading", summary: undefined }),
          host("c", "SlowB", { state: "loading", summary: undefined }),
        ],
        ["a"],
      ),
    ).toEqual(["1 of 3 machines counted · 2 loading"]);
  });

  it("marks stale machines with their read time and names skipped duplicates", () => {
    expect(
      machineNotice(
        [host("a", "Desk"), host("b", "WSL", { stale: true, message: "offline" })],
        {
          summary: null,
          counted: ["a", "b"],
          skipped: [{ serverId: "b", provider: "claude", duplicateOf: "a" }],
        },
        "UTC",
      ),
    ).toEqual([
      "2 of 2 machines counted",
      "WSL offline, from 5:00 PM",
      "Claude Code on WSL skipped, same files as Desk",
    ]);
  });
});

describe("combineMachines", () => {
  const desk = summary([bucket("2026-11-26", "claude", "sonnet", 10, 100)]);
  const laptop = summary([bucket("2026-11-26", "codex", "gpt", 5, 50)]);
  function query(
    serverId: string,
    label: string,
    fields: Partial<MachineQuery<{ request: string; summary: UsageSummary }>> = {},
  ) {
    return {
      serverId,
      label,
      online: true,
      placeholder: false,
      fetching: false,
      error: null,
      ...fields,
    };
  }
  const deskQuery = query("desk", "Desk", { data: { request: "desk-window", summary: desk } });
  const laptopQuery = query("laptop", "Laptop", {
    data: { request: "laptop-window", summary: laptop },
  });

  it("orders this host first and adds up every selected machine", () => {
    const view = combineMachines([laptopQuery, deskQuery], "desk", new Set());
    expect(view.hosts.map((host) => host.serverId)).toEqual(["desk", "laptop"]);
    expect(view.merged.counted).toEqual(["desk", "laptop"]);
    expect(view.usage?.request).toBe("desk-window");
    expect(view.usage?.summary.buckets.map((entry) => entry.costUsd)).toEqual([10, 5]);
    expect(view).toMatchObject({ stale: false, refreshing: false, error: null });
    expect(view.live).toEqual(["desk", "laptop"]);
  });

  it("leaves a hidden machine out of the totals and the refresh", () => {
    const view = combineMachines([deskQuery, laptopQuery], "desk", new Set(["desk"]));
    expect(view.merged.counted).toEqual(["laptop"]);
    expect(view.usage?.request).toBe("laptop-window");
    expect(view.live).toEqual(["laptop"]);
  });

  it("does not ask an offline machine again but keeps its last answer", () => {
    const view = combineMachines([deskQuery, { ...laptopQuery, online: false }], "desk", new Set());
    expect(view.merged.counted).toEqual(["desk", "laptop"]);
    expect(view.live).toEqual(["desk"]);
  });

  it("reports another range's answer and a refresh in flight while all hosts are still pending", () => {
    const view = combineMachines(
      [
        { ...deskQuery, placeholder: true },
        { ...laptopQuery, placeholder: true, fetching: true },
      ],
      "desk",
      new Set(),
    );
    expect(view).toMatchObject({ stale: true, refreshing: true });
    expect(view.merged.counted).toEqual(["desk", "laptop"]);
  });

  it("drops stale placeholder answers once any selected machine returns fresh data for the new range", () => {
    const view = combineMachines(
      [
        { ...deskQuery, placeholder: true, fetching: true },
        { ...laptopQuery, placeholder: false },
      ],
      "desk",
      new Set(),
    );
    expect(view.merged.counted).toEqual(["laptop"]);
    expect(view.usage?.summary.buckets.map((entry) => entry.costUsd)).toEqual([5]);
    expect(view.hosts.find((host) => host.serverId === "desk")?.state).toBe("loading");
    expect(view).toMatchObject({ stale: false, refreshing: true });
  });

  it("waits while a machine loads, then names the failure when none answered", () => {
    expect(combineMachines([query("desk", "Desk")], "desk", new Set()).error).toBeNull();
    const failed = combineMachines(
      [query("desk", "Desk", { error: new Error("Request failed: disk full") })],
      "desk",
      new Set(),
    );
    expect(failed.usage).toBeUndefined();
    expect(failed.error?.message).toBe("Request failed: disk full");
    const offline = combineMachines([query("desk", "Desk", { online: false })], "desk", new Set());
    expect(offline.error?.message).toBe("No machine could be read.");
  });
});
