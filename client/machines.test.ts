import { describe, expect, it } from "vitest";
import { bucket, summary } from "./fixture.js";
import type { HostUsage } from "./hosts.js";
import {
  hostStateFromError,
  hostUsage,
  machineFilterLabel,
  machineNotice,
  toggleMachine,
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
      hostStateFromError(new Error("Request failed: Plugin is not available: cost-usage")).state,
    ).toBe("not-installed");
  });

  it("reads an old plugin revision as incompatible", () => {
    expect(
      hostStateFromError(
        new Error("Request failed: Plugin cost-usage does not contribute RPC usage.summary"),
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
        error: new Error("Request failed: Plugin is not available: cost-usage"),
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

describe("machineFilterLabel", () => {
  const hosts = [host("a", "Desk"), host("b", "Laptop"), host("c", "Server")];

  it("names all, one, or a count of the machines", () => {
    expect(machineFilterLabel(hosts, new Set())).toBe("All machines");
    expect(machineFilterLabel(hosts, new Set(["a", "c"]))).toBe("Laptop");
    expect(machineFilterLabel(hosts, new Set(["c"]))).toBe("2 machines");
  });
});

describe("toggleMachine", () => {
  it("hides and shows a machine but never hides the last one", () => {
    expect([...toggleMachine(["a", "b"], new Set(), "a")]).toEqual(["a"]);
    expect([...toggleMachine(["a", "b"], new Set(["a"]), "a")]).toEqual([]);
    expect([...toggleMachine(["a", "b"], new Set(["a"]), "b")]).toEqual(["a"]);
  });
});

describe("machineNotice", () => {
  const notice = (hosts: HostUsage[], counted: string[], skipped = []) =>
    machineNotice(hosts, { summary: null, counted, skipped }, "UTC");

  it("says nothing with one machine", () => {
    expect(notice([host("a", "Desk")], ["a"])).toBeNull();
  });

  it("counts the machines and names why the others are missing", () => {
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
    ).toBe(
      "1 of 6 machines counted · Laptop offline · Pi has no Cost & usage plugin · Old needs a plugin update · Box failed: disk full · Slow loading",
    );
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
    ).toBe(
      "2 of 2 machines counted · WSL offline, from 5:00 PM · Claude Code on WSL skipped, same files as Desk",
    );
  });
});
