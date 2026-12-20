import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import {
  ActivityAggregator,
  classifyToolCall,
  dedupeActivityWithinFile,
  estimatePayloadTokens,
  parseMcpToolName,
  skillNameFromPath,
  type ActivityRecord,
} from "./activity.js";
import { antigravityTranscriptFormat } from "./antigravityActivity.js";
import { claudeUsageFormat, initialClaudeScanState, parseClaudeActivityLine } from "./claude.js";
import { codexUsageFormat, initialCodexScanState, parseCodexActivityLine } from "./codex.js";
import { readOpenCodeUsage } from "./opencode.js";
import { piUsageFormat } from "./pi.js";
import type { TranscriptFormat } from "./records.js";
import { decodeScanCache, encodeScanCache, type CachedFile, type ScanCache } from "./scanCache.js";
import { createUsageService } from "./service.js";

describe("activity classification", () => {
  it("extracts skill names from SKILL.md paths", () => {
    expect(skillNameFromPath("/home/user/.claude/skills/frontend-design/SKILL.md")).toBe(
      "frontend-design",
    );
    expect(skillNameFromPath("C:\\Users\\dev\\.agents\\skills\\run-workflow\\SKILL.md")).toBe(
      "run-workflow",
    );
    expect(skillNameFromPath("/tmp/not-a-skill/README.md")).toBeNull();
  });

  it("parses MCP tool names in double-underscore and colon conventions", () => {
    expect(parseMcpToolName("mcp__github__create_issue")).toEqual({
      namespace: "github",
      name: "create_issue",
    });
    expect(parseMcpToolName("mcp:paseo:list_agents")).toEqual({
      namespace: "paseo",
      name: "list_agents",
    });
    expect(parseMcpToolName("Bash")).toBeNull();
  });

  it("classifies tools, skills, MCP calls, subagents, and SKILL.md reads", () => {
    expect(classifyToolCall("Bash", { command: "git status" })).toEqual([
      { kind: "tool", name: "Bash" },
    ]);
    expect(classifyToolCall("Skill", { skill: "systematic-debugging" })).toEqual([
      { kind: "skill", name: "systematic-debugging" },
    ]);
    expect(
      classifyToolCall("call_mcp_tool", { ServerName: "paseo", ToolName: "list_agents" }),
    ).toEqual([{ kind: "mcp", namespace: "paseo", name: "list_agents" }]);
    expect(classifyToolCall("mcp__linear__list_issues", {})).toEqual([
      { kind: "mcp", namespace: "linear", name: "list_issues" },
    ]);
    expect(classifyToolCall("Agent", { subagent_type: "Explore" })).toEqual([
      { kind: "subagent", name: "Explore" },
    ]);
    expect(
      classifyToolCall("invoke_subagent", { TypeName: "research", Role: "Codebase Researcher" }),
    ).toEqual([{ kind: "subagent", name: "research" }]);
    expect(
      classifyToolCall("Read", { file_path: "/home/u/.claude/skills/brainstorming/SKILL.md" }),
    ).toEqual([
      { kind: "tool", name: "Read" },
      { kind: "skill", name: "brainstorming" },
    ]);
  });
});

describe("provider activity extractors", () => {
  it("extracts Claude tool_use and matches tool_result errors via state", () => {
    const state = initialClaudeScanState();
    const callLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-04-10T10:00:00Z",
      sessionId: "sess-1",
      cwd: "/work/app",
      message: {
        content: [
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "npm test" } },
          {
            type: "tool_use",
            id: "toolu_2",
            name: "Skill",
            input: { skill: "tdd" },
          },
        ],
      },
    });
    const errorLine = JSON.stringify({
      type: "user",
      timestamp: "2026-04-10T10:00:05Z",
      sessionId: "sess-1",
      cwd: "/work/app",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: true, content: "fail" }],
      },
    });

    const first = parseClaudeActivityLine(callLine, state);
    const second = parseClaudeActivityLine(errorLine, state);
    const merged = dedupeActivityWithinFile([...first, ...second]);

    expect(merged).toEqual([
      expect.objectContaining({
        provider: "claude",
        kind: "tool",
        name: "Bash",
        calls: 1,
        errors: 1,
      }),
      expect.objectContaining({
        provider: "claude",
        kind: "skill",
        name: "tdd",
        calls: 1,
        errors: 0,
      }),
    ]);
  });

  it("extracts Codex function_call and function_call_output exit code errors", () => {
    const state = initialCodexScanState();
    const callLine = JSON.stringify({
      type: "response_item",
      timestamp: "2026-04-10T11:00:00Z",
      payload: {
        type: "function_call",
        call_id: "call_99",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: "cat /home/u/.agents/skills/my-skill/SKILL.md" }),
      },
    });
    const outputLine = JSON.stringify({
      type: "response_item",
      timestamp: "2026-04-10T11:00:02Z",
      payload: {
        type: "function_call_output",
        call_id: "call_99",
        output: "Process exited with code 1\nError: nope",
      },
    });

    const merged = dedupeActivityWithinFile([
      ...parseCodexActivityLine(callLine, state),
      ...parseCodexActivityLine(outputLine, state),
    ]);

    expect(merged).toEqual([
      expect.objectContaining({
        provider: "codex",
        kind: "tool",
        name: "exec_command",
        calls: 1,
        errors: 1,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "skill",
        name: "my-skill",
        calls: 1,
        errors: 0,
      }),
    ]);
  });

  it("extracts Codex item_completed McpToolCall (GitHub, Paseo, cua_repl) and Extension without double-counting top-level wrappers", () => {
    const state = codexUsageFormat.state!.initial();
    state.sessionId = "codex-app-session";
    const lines = [
      // Nested GitHub connector MCP call executed inside custom_tool_call: exec
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:00Z",
        payload: {
          type: "item_completed",
          item: {
            type: "McpToolCall",
            id: "exec-gh-1",
            server: "codex_apps",
            tool: "github.fetch_pr",
            appName: "GitHub",
            actionName: "fetch_pr",
            arguments: { repo_full_name: "org/repo", pr_number: 42 },
            status: "completed",
            duration: { secs: 1, nanos: 250_000_000 },
            result: { content: [{ type: "text", text: "pull request payload" }] },
          },
        },
      }),
      // Nested Paseo MCP call that failed
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:02Z",
        payload: {
          type: "item_completed",
          item: {
            type: "McpToolCall",
            id: "exec-paseo-1",
            server: "paseo",
            tool: "get_agent_status",
            arguments: { agentId: "a1" },
            status: "failed",
            error: { message: "timed out" },
          },
        },
      }),
      // Top-level function_call: js paired with item_completed McpToolCall cua_repl/js + output
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-04-10T11:01:05Z",
        payload: {
          type: "function_call",
          name: "js",
          call_id: "call_cua_1",
          arguments: JSON.stringify({ code: "await cua.getState();" }),
        },
      }),
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:06Z",
        payload: {
          type: "item_completed",
          item: {
            type: "McpToolCall",
            id: "call_cua_1",
            server: "cua_repl",
            tool: "js",
            pluginId: "unified-computer-use@openai-bundled",
            arguments: { code: "await cua.getState();" },
            status: "completed",
            duration: { secs: 0, nanos: 350_000_000 },
            result: { content: [{ type: "text", text: "ok" }] },
          },
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-04-10T11:01:07Z",
        payload: {
          type: "function_call_output",
          call_id: "call_cua_1",
          output: [{ type: "input_text", text: "ok" }],
        },
      }),
      // Nested web.search Extension inside exec
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:08Z",
        payload: {
          type: "item_completed",
          item: {
            type: "Extension",
            kind: "web.search",
            id: "exec-web-1",
            query: "codex plugins",
            results: [{ title: "Docs", url: "https://example.com" }],
          },
        },
      }),
      // Top-level sleep paired with clock.sleep Extension
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-04-10T11:01:09Z",
        payload: {
          type: "function_call",
          name: "sleep",
          call_id: "call_sleep_1",
          arguments: JSON.stringify({ duration_ms: 5000 }),
        },
      }),
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:14Z",
        payload: {
          type: "item_completed",
          item: {
            type: "Extension",
            kind: "clock.sleep",
            id: "call_sleep_1",
            durationMs: 5000,
          },
        },
      }),
    ];

    const raw = lines.flatMap((line) => parseCodexActivityLine(line, state));
    const merged = dedupeActivityWithinFile(raw);
    expect(merged).toEqual([
      expect.objectContaining({
        provider: "codex",
        kind: "mcp",
        namespace: "GitHub",
        name: "fetch_pr",
        calls: 1,
        errors: 0,
        durationMs: 1250,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "mcp",
        namespace: "paseo",
        name: "get_agent_status",
        calls: 1,
        errors: 1,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "mcp",
        namespace: "cua_repl",
        name: "js",
        calls: 1,
        errors: 0,
        durationMs: 350,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "tool",
        name: "web.search",
        calls: 1,
        errors: 0,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "tool",
        name: "sleep",
        calls: 1,
        errors: 0,
        durationMs: 5000,
      }),
    ]);

    // Also verify ActivityAggregator upgrades tool -> mcp when fed raw (un-deduped) records.
    const agg = new ActivityAggregator({
      timeZone: "UTC",
      resolution: "day",
      sinceMs: Date.parse("2026-04-10T00:00:00Z"),
      untilMs: Date.parse("2026-04-11T00:00:00Z"),
    });
    for (const rec of raw) agg.add(rec);
    const buckets = agg.finish();
    expect(buckets.find((b) => b.kind === "tool" && b.name === "js")).toBeUndefined();
    expect(buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "mcp", namespace: "GitHub", name: "fetch_pr", calls: 1 }),
        expect.objectContaining({ kind: "mcp", namespace: "cua_repl", name: "js", calls: 1 }),
        expect.objectContaining({ kind: "tool", name: "web.search", calls: 1 }),
      ]),
    );
  });

  it("extracts Pi toolCall and toolResult errors", () => {
    const state = piUsageFormat.state!.initial();
    const callLine = JSON.stringify({
      type: "message",
      timestamp: "2026-04-10T12:00:00Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "pi_1", name: "mcp__docs__search", arguments: {} }],
      },
    });
    const errLine = JSON.stringify({
      type: "message",
      timestamp: "2026-04-10T12:00:01Z",
      message: {
        role: "toolResult",
        toolCallId: "pi_1",
        isError: true,
      },
    });
    const merged = dedupeActivityWithinFile([
      ...piUsageFormat.parseActivityLine!(callLine, state),
      ...piUsageFormat.parseActivityLine!(errLine, state),
    ]);
    expect(merged).toEqual([
      expect.objectContaining({
        provider: "pi",
        kind: "mcp",
        namespace: "docs",
        name: "search",
        calls: 1,
        errors: 1,
      }),
    ]);
  });

  it("extracts Antigravity transcript.jsonl tool calls, skills, MCP, and subagents", () => {
    const line = JSON.stringify({
      step_index: 4,
      created_at: "2026-04-10T13:00:00Z",
      tool_calls: [
        { name: "read_file", args: { Path: "C:\\skills\\run-workflow\\SKILL.md" } },
        { name: "call_mcp_tool", args: { ServerName: "paseo", ToolName: "list_hosts" } },
        { name: "invoke_subagent", args: { TypeName: "research", Role: "Explorer" } },
      ],
    });
    const items = antigravityTranscriptFormat.parseActivityLine!(
      line,
      undefined,
      "/home/.gemini/antigravity/brain/conv-123/.system_generated/logs/transcript.jsonl",
    );
    expect(items).toEqual([
      expect.objectContaining({ provider: "antigravity", sessionId: "conv-123", kind: "tool", name: "read_file" }),
      expect.objectContaining({ provider: "antigravity", sessionId: "conv-123", kind: "skill", name: "run-workflow" }),
      expect.objectContaining({ provider: "antigravity", sessionId: "conv-123", kind: "mcp", namespace: "paseo", name: "list_hosts" }),
      expect.objectContaining({ provider: "antigravity", sessionId: "conv-123", kind: "subagent", name: "research" }),
    ]);
  });

  it("extracts OpenCode SQLite part tool calls with duration and error status", async () => {
    const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-oc-act-"));
    try {
      const db = new DatabaseSync(NodePath.join(dir, "opencode.db"));
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
        CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
      `);
      const ts = Date.parse("2026-04-10T14:00:00Z");
      db.prepare("INSERT INTO session VALUES (?, ?)").run("oc-s1", "/work/repo");
      db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(
        "m1",
        "oc-s1",
        ts,
        JSON.stringify({
          role: "assistant",
          modelID: "claude-sonnet-4-5",
          tokens: { input: 100, output: 50 },
        }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run(
        "p1",
        "m1",
        "oc-s1",
        ts,
        JSON.stringify({
          type: "tool",
          callID: "c1",
          tool: "bash",
          state: {
            status: "error",
            input: { command: "npm test" },
            time: { start: ts, end: ts + 1250 },
          },
        }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run(
        "p2",
        "m1",
        "oc-s1",
        ts + 2000,
        JSON.stringify({
          type: "tool",
          callID: "c2",
          tool: "skill",
          state: {
            status: "completed",
            input: { name: "plan-mode" },
            time: { start: ts + 2000, end: ts + 2100 },
          },
        }),
      );
      db.close();

      const result = await readOpenCodeUsage(dir, ts - 10_000);
      expect(result.files).toHaveLength(1);
      expect(result.files[0]?.activities).toEqual([
        expect.objectContaining({
          provider: "opencode",
          kind: "tool",
          name: "bash",
          calls: 1,
          errors: 1,
          durationMs: 1250,
          cwd: "/work/repo",
        }),
        expect.objectContaining({
          provider: "opencode",
          kind: "skill",
          name: "plan-mode",
          calls: 1,
          errors: 0,
          durationMs: 100,
        }),
      ]);
    } finally {
      await NodeFS.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("scan cache v5 activity round-trip", () => {
  it("encodes and decodes cached activities and tailActivities faithfully", () => {
    const activity: ActivityRecord = {
      provider: "claude",
      timestampMs: 1_700_000_000_000,
      sessionId: "s1",
      cwd: "/work/a",
      kind: "mcp",
      namespace: "github",
      name: "get_pr",
      calls: 2,
      errors: 1,
      durationMs: 420,
      estInputTokens: 120,
      estOutputTokens: 840,
      dedupeKey: "claude:tool:1",
    };
    const file: CachedFile = {
      size: 200,
      mtimeMs: 1_700_000_001_000,
      provider: "claude",
      records: [],
      tailRecords: [],
      activities: [activity],
      tailActivities: [{ ...activity, calls: 1, errors: 0, dedupeKey: null }],
      malformedRecords: [],
      position: { resumeOffset: 200, guardLength: 10, guardHash: 7, state: initialClaudeScanState() },
    };
    const cache: ScanCache = new Map([["/a.jsonl", file]]);
    const formats = new Map<string, TranscriptFormat<unknown>>([
      ["claude", claudeUsageFormat as TranscriptFormat<unknown>],
      ["codex", codexUsageFormat as TranscriptFormat<unknown>],
    ]) as Parameters<typeof decodeScanCache>[1];

    const encoded = encodeScanCache(cache);
    const decoded = decodeScanCache(encoded, formats).files;
    expect(decoded).toEqual(cache);

    // Legacy 11-field v5 activity tuples still decode and trigger a one-time backfill.
    const legacy = JSON.parse(encoded);
    legacy.files["/a.jsonl"].a = legacy.files["/a.jsonl"].a.map((row: unknown[]) => row.slice(0, 11));
    legacy.files["/a.jsonl"].ta = legacy.files["/a.jsonl"].ta.map((row: unknown[]) => row.slice(0, 11));
    const legacyDecoded = decodeScanCache(JSON.stringify(legacy), formats).files.get("/a.jsonl");
    expect(legacyDecoded?.needsActivityBackfill).toBe(true);
    expect(legacyDecoded?.activities?.[0]).toMatchObject({
      kind: "mcp",
      namespace: "github",
      name: "get_pr",
      calls: 2,
      errors: 1,
      durationMs: 420,
    });
  });
});

describe("usage service activityBuckets end-to-end", () => {
  it("emits activityBuckets alongside token usage buckets", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-svc-act-"));
    try {
      const claudeProjectDir = NodePath.join(home, ".claude", "projects", "demo");
      await NodeFS.mkdir(claudeProjectDir, { recursive: true });
      const ts = "2026-04-10T10:15:00.000Z";
      await NodeFS.writeFile(
        NodePath.join(claudeProjectDir, "session.jsonl"),
        [
          JSON.stringify({
            type: "assistant",
            timestamp: ts,
            sessionId: "s-demo",
            cwd: "/work/demo",
            requestId: "req-1",
            message: {
              id: "msg-1",
              model: "claude-sonnet-4-5",
              usage: { input_tokens: 1000, output_tokens: 200 },
              content: [
                { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
                { type: "tool_use", id: "t2", name: "mcp__paseo__list_agents", input: {} },
              ],
            },
          }),
          JSON.stringify({
            type: "user",
            timestamp: "2026-04-10T10:15:02.000Z",
            sessionId: "s-demo",
            cwd: "/work/demo",
            message: {
              content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "err" }],
            },
          }),
        ].join("\n") + "\n",
      );

      const service = createUsageService({
        home,
        environment: { HOME: home, CLAUDE_CONFIG_DIR: NodePath.join(home, ".claude") },
        dataDir: NodePath.join(home, "cache"),
        fetchJson: async () => ({
          "claude-sonnet-4-5": {
            input_cost_per_token: 3e-6,
            output_cost_per_token: 15e-6,
          },
        }),
        now: () => Date.parse("2026-04-10T12:00:00.000Z"),
      });

      try {
        const summary = await service.readSummary({
          since: "2026-04-10T00:00:00.000Z",
          until: "2026-04-11T00:00:00.000Z",
          resolution: "day",
          timeZone: "UTC",
        });

        expect(summary.buckets).toHaveLength(1);
        expect(summary.activityBuckets).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              bucket: "2026-04-10",
              provider: "claude",
              kind: "tool",
              name: "Bash",
              calls: 1,
              errors: 1,
            }),
            expect.objectContaining({
              bucket: "2026-04-10",
              provider: "claude",
              kind: "mcp",
              namespace: "paseo",
              name: "list_agents",
              calls: 1,
              errors: 0,
            }),
          ]),
        );
      } finally {
        await service.flush();
      }
    } finally {
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("detects Codex array-shaped Script failed outputs and clears resolved pendingTools", () => {
    const state = initialCodexScanState();
    const callLine = JSON.stringify({
      type: "response_item",
      timestamp: "2026-04-10T11:00:00Z",
      payload: {
        type: "custom_tool_call",
        call_id: "call_arr_1",
        name: "exec",
        input: "npm test",
      },
    });
    const outputLine = JSON.stringify({
      type: "response_item",
      timestamp: "2026-04-10T11:00:03Z",
      payload: {
        type: "custom_tool_call_output",
        call_id: "call_arr_1",
        output: [{ type: "input_text", text: "Script failed with exit code 1\nAssertionError" }],
      },
    });

    const first = parseCodexActivityLine(callLine, state);
    expect(state.pendingTools?.["call_arr_1"]).toBeDefined();
    const second = parseCodexActivityLine(outputLine, state);
    expect(state.pendingTools?.["call_arr_1"]).toBeUndefined();

    const merged = dedupeActivityWithinFile([...first, ...second]);
    expect(merged).toEqual([
      expect.objectContaining({
        provider: "codex",
        kind: "tool",
        name: "exec",
        calls: 1,
        errors: 1,
      }),
    ]);
  });

  it("preserves OpenCode token usage even when the part table uses WITHOUT ROWID or fails", async () => {
    const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-oc-norowid-"));
    try {
      const db = new DatabaseSync(NodePath.join(dir, "opencode.db"));
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
        CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT) WITHOUT ROWID;
      `);
      const ts = Date.parse("2026-04-10T14:00:00Z");
      db.prepare("INSERT INTO session VALUES (?, ?)").run("oc-s1", "/work/repo");
      db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(
        "m1",
        "oc-s1",
        ts,
        JSON.stringify({
          role: "assistant",
          modelID: "claude-sonnet-4-5",
          tokens: { input: 200, output: 80 },
        }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
        "p1",
        "oc-s1",
        ts + 50,
        JSON.stringify({
          type: "tool",
          tool: "bash",
          callID: "c1",
          state: { status: "completed", time: { start: ts + 50, end: ts + 250 } },
        }),
      );
      db.close();

      const read = await readOpenCodeUsage(dir, ts - 1000);
      expect(read.error).toBe(false);
      expect(read.files[0]?.records).toHaveLength(1);
      expect(read.files[0]?.activities).toHaveLength(1);
    } finally {
      await NodeFS.rm(dir, { recursive: true, force: true });
    }
  });

  it("tracks durationCount separately so average duration excludes untimed calls", () => {
    const agg = new ActivityAggregator({
      timeZone: "UTC",
      resolution: "day",
      sinceMs: Date.parse("2026-04-10T00:00:00Z"),
      untilMs: Date.parse("2026-04-11T00:00:00Z"),
    });
    agg.add({
      provider: "opencode",
      timestampMs: Date.parse("2026-04-10T01:00:00Z"),
      sessionId: "s1",
      kind: "tool",
      name: "bash",
      calls: 1,
      errors: 0,
      durationMs: 300,
      dedupeKey: "k1",
    });
    agg.add({
      provider: "opencode",
      timestampMs: Date.parse("2026-04-10T02:00:00Z"),
      sessionId: "s1",
      kind: "tool",
      name: "bash",
      calls: 1,
      errors: 0,
      dedupeKey: "k2",
    });
    agg.add({
      provider: "opencode",
      timestampMs: Date.parse("2026-04-10T03:00:00Z"),
      sessionId: "s1",
      kind: "tool",
      name: "bash",
      calls: 1,
      errors: 0,
      durationMs: 0,
      dedupeKey: "k3",
    });
    const buckets = agg.finish();
    expect(buckets).toEqual([
      expect.objectContaining({
        calls: 3,
        durationMs: 300,
        durationCount: 2,
      }),
    ]);
  });

  it("estimates tool input and output payload tokens while skipping base64 image blocks", () => {
    expect(estimatePayloadTokens("12345678")).toBe(2);
    expect(estimatePayloadTokens({ path: "/a/b/c.ts", text: "a".repeat(400) })).toBeGreaterThanOrEqual(100);
    expect(
      estimatePayloadTokens([
        { type: "text", text: "a".repeat(80) },
        { type: "image", data: "x".repeat(40_000) },
        "data:image/png;base64," + "y".repeat(40_000),
      ]),
    ).toBeLessThan(100);

    // Claude: tool_use input + successful tool_result output merge onto one deduped record
    const claudeState = initialClaudeScanState();
    const claudeMerged = dedupeActivityWithinFile([
      ...parseClaudeActivityLine(
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-04-10T10:00:00Z",
          sessionId: "s1",
          message: {
            content: [
              { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/src/index.ts" } },
            ],
          },
        }),
        claudeState,
      ),
      ...parseClaudeActivityLine(
        JSON.stringify({
          type: "user",
          timestamp: "2026-04-10T10:00:01Z",
          sessionId: "s1",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "t1", is_error: false, content: "x".repeat(4000) },
            ],
          },
        }),
        claudeState,
      ),
    ]);
    expect(claudeMerged).toHaveLength(1);
    expect(claudeMerged[0]?.estInputTokens).toBeGreaterThan(0);
    expect(claudeMerged[0]?.estOutputTokens).toBe(1000);

    // Codex: custom_tool_call + successful array output
    const codexState = initialCodexScanState();
    const codexMerged = dedupeActivityWithinFile([
      ...parseCodexActivityLine(
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-04-10T11:00:00Z",
          payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "ls -la" },
        }),
        codexState,
      ),
      ...parseCodexActivityLine(
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-04-10T11:00:01Z",
          payload: {
            type: "custom_tool_call_output",
            call_id: "c1",
            output: [{ type: "input_text", text: "y".repeat(800) }],
          },
        }),
        codexState,
      ),
    ]);
    expect(codexMerged).toHaveLength(1);
    expect(codexMerged[0]?.errors).toBe(0);
    expect(codexMerged[0]?.estInputTokens).toBe(2);
    expect(codexMerged[0]?.estOutputTokens).toBeGreaterThanOrEqual(200);

    // Aggregator sums estInputTokens and estOutputTokens across calls
    const agg = new ActivityAggregator({
      timeZone: "UTC",
      resolution: "day",
      sinceMs: Date.parse("2026-04-10T00:00:00Z"),
      untilMs: Date.parse("2026-04-11T00:00:00Z"),
    });
    for (const item of [...claudeMerged, ...codexMerged]) agg.add(item);
    expect(agg.finish()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "Read",
          estInputTokens: claudeMerged[0]?.estInputTokens,
          estOutputTokens: 1000,
        }),
        expect.objectContaining({
          name: "exec",
          estInputTokens: 2,
          estOutputTokens: codexMerged[0]?.estOutputTokens,
        }),
      ]),
    );
  });
});
