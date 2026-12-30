import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { writeFileAtomically } from "./files.js";
import { asObject, nonEmptyString, parseObject } from "./json.js";

export interface AgentInfo {
  readonly id: string;
  readonly title: string | null;
  readonly provider: string;
  readonly cwd: string;
  readonly parentId: string | null;
  readonly archived: boolean;
  /**
   * Null when the entry only names the session, which then keeps the project it would have
   * without this entry; other sessions are not grouped under it.
   */
  readonly projectRoot: string | null;
  readonly workspace: string | null;
}

interface AgentListEntry {
  agent: {
    id: string;
    title: string | null;
    provider: string;
    cwd: string;
    labels: Record<string, string>;
    archivedAt?: string | null;
    persistence: { sessionId: string } | null;
  };
  project: {
    checkout: {
      mainRepoRoot: string | null;
      worktreeRoot?: string | null;
    };
    workspaceName?: string | null;
  } | null;
}

export interface AgentDirectoryClient {
  agents: {
    list(options: {
      filter: {
        includeArchived: boolean;
        includeInternal: boolean;
        includeBackground: boolean;
      };
      page: { limit: number; cursor?: string };
    }): Promise<{
      entries: AgentListEntry[];
      pageInfo: { nextCursor: string | null; hasMore: boolean };
    }>;
  };
}

function agentInfo({ agent, project }: AgentListEntry): AgentInfo {
  return {
    id: agent.id,
    title: agent.title,
    provider: agent.provider,
    cwd: agent.cwd,
    parentId: agent.labels["paseo.parent-agent-id"] ?? null,
    archived: agent.archivedAt != null,
    projectRoot: project?.checkout.mainRepoRoot ?? project?.checkout.worktreeRoot ?? agent.cwd,
    workspace: project?.workspaceName ?? null,
  };
}

const PLUGIN_PERSISTENCE_PREFIX = "plugin:";

function unwrapSessionId(raw: string): string {
  if (!raw.startsWith(PLUGIN_PERSISTENCE_PREFIX)) return raw;
  const data = asObject(parseObject(raw.slice(PLUGIN_PERSISTENCE_PREFIX.length))?.["data"]);
  return nonEmptyString(data?.["sessionId"]) ?? raw;
}

/**
 * A failed or unavailable agent listing must never prevent local usage from loading. With a
 * `savedFile`, a successful listing is saved there, and a reader without a Paseo client (the
 * Token Tally Hub agent, say) reads the last saved listing instead.
 */
export async function loadAgentDirectory(
  paseo: AgentDirectoryClient | undefined,
  savedFile?: string,
): Promise<Map<string, AgentInfo>> {
  if (paseo === undefined) {
    return savedFile === undefined ? new Map() : readSavedDirectory(savedFile);
  }
  const listed = await listAgentDirectory(paseo);
  if (listed === null) return new Map();
  if (savedFile !== undefined) await saveDirectory(savedFile, listed);
  return listed;
}

const SAVED_VERSION = 1;
const lastSavedTextByFile = new Map<string, string>();

async function saveDirectory(file: string, directory: Map<string, AgentInfo>): Promise<void> {
  const text = JSON.stringify({ version: SAVED_VERSION, entries: [...directory] });
  if (lastSavedTextByFile.get(file) === text) return;
  try {
    await NodeFS.mkdir(NodePath.dirname(file), { recursive: true });
    await writeFileAtomically(file, text);
    lastSavedTextByFile.set(file, text);
  } catch {
    // The next listing writes it again.
  }
}

function savedAgent(value: unknown): AgentInfo | null {
  const raw = asObject(value);
  const id = nonEmptyString(raw?.["id"]);
  const provider = nonEmptyString(raw?.["provider"]);
  const cwd = nonEmptyString(raw?.["cwd"]);
  if (raw == null || !id || !provider || !cwd) return null;
  const optional = (key: string) => nonEmptyString(raw[key]) ?? null;
  return {
    id,
    title: optional("title"),
    provider,
    cwd,
    parentId: optional("parentId"),
    archived: raw["archived"] === true,
    projectRoot: optional("projectRoot"),
    workspace: optional("workspace"),
  };
}

async function readSavedDirectory(file: string): Promise<Map<string, AgentInfo>> {
  const saved = await NodeFS.readFile(file, "utf8").then(parseObject, () => null);
  const entries = saved?.["version"] === SAVED_VERSION ? saved["entries"] : undefined;
  const directory = new Map<string, AgentInfo>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(entry)) continue;
    const sessionId = nonEmptyString(entry[0]);
    const agent = savedAgent(entry[1]);
    if (sessionId && agent !== null) directory.set(sessionId, agent);
  }
  return directory;
}

async function listAgentDirectory(
  paseo: AgentDirectoryClient,
): Promise<Map<string, AgentInfo> | null> {
  const directory = new Map<string, AgentInfo>();
  let cursor: string | undefined;
  try {
    for (;;) {
      const result = await paseo.agents.list({
        filter: { includeArchived: true, includeInternal: true, includeBackground: true },
        page: { limit: 200, cursor },
      });
      for (const entry of result.entries) {
        const sessionId = entry.agent.persistence?.sessionId;
        if (sessionId !== undefined) directory.set(unwrapSessionId(sessionId), agentInfo(entry));
      }
      if (!result.pageInfo.hasMore || result.pageInfo.nextCursor === null) return directory;
      cursor = result.pageInfo.nextCursor;
    }
  } catch {
    return null;
  }
}
