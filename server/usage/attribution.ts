import type { UsageSummary } from "../../shared/contracts/usage.js";
import type { AgentInfo } from "../agentDirectory.js";
import { sanitizeGitRemoteUrl, sanitizeProjectKey } from "./gitRemote.js";
import { isWithinDirectory, type ProjectInfo } from "./projectRoots.js";

export interface AttributionSession {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

export interface SessionAttribution {
  readonly project: string | null;
  readonly agent: string | null;
  /**
   * The agent owns an ancestor session, not this one (a Codex child thread, say). Claude subagent
   * lines carry their parent's session id, so they never count here.
   */
  readonly inherited: boolean;
}

type AttributedProject = Required<NonNullable<UsageSummary["projects"]>[string]>;
type AttributedAgent = Required<NonNullable<UsageSummary["agents"]>[string]>;

export interface AttributionResult {
  readonly sessions: ReadonlyMap<string, SessionAttribution>;
  /** Their session counts stay 0 until `countSessions`. */
  readonly projects: ReadonlyMap<string, AttributedProject>;
  readonly agents: ReadonlyMap<string, AttributedAgent>;
}

export function agentProjectRoots(directory: ReadonlyMap<string, AgentInfo>): ReadonlySet<string> {
  return new Set(
    [...directory.values()].flatMap(({ projectRoot }) =>
      projectRoot === null ? [] : [projectRoot],
    ),
  );
}

interface FoundAgent {
  readonly agent: AgentInfo | null;
  readonly inherited: boolean;
  /** From the nearest entry that owns a project, which an entry without one leaves in force. */
  readonly projectRoot: string | null;
}

function findAgent(
  session: AttributionSession,
  sessions: ReadonlyMap<string, AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
): FoundAgent {
  const visited = new Set<string>();
  let found: FoundAgent = { agent: null, inherited: false, projectRoot: null };
  let sessionId = session.sessionId;
  let parentId = session.parentSessionId;
  for (let hops = 0; hops < 32; hops += 1) {
    if (visited.has(sessionId)) return found;
    visited.add(sessionId);
    const agent = directory.get(sessionId);
    if (agent !== undefined) {
      if (found.agent === null) found = { ...found, agent, inherited: hops > 0 };
      if (agent.projectRoot !== null) return { ...found, projectRoot: agent.projectRoot };
    }
    if (parentId === undefined) return found;
    sessionId = parentId;
    parentId = sessions.get(sessionId)?.parentSessionId;
  }
  return found;
}

export function attribute(
  input: Iterable<AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
  projectOf: (cwd: string) => ProjectInfo | null,
): AttributionResult {
  const byId = new Map([...input].map((session) => [session.sessionId, session]));
  const sessions = new Map<string, SessionAttribution>();
  const projects = new Map<string, AttributedProject>();
  const agents = new Map<string, AttributedAgent>();
  // Longest first, so the first root that holds a folder is the closest one.
  const roots = [...agentProjectRoots(directory)]
    .filter((root) => projectOf(root) !== null)
    .sort((a, b) => b.length - a.length);
  const ownerOf = (cwd: string) => roots.find((root) => isWithinDirectory(cwd, root)) ?? cwd;

  for (const session of byId.values()) {
    const { agent, inherited, projectRoot } = findAgent(session, byId, directory);
    const folder = projectRoot ?? (session.cwd ? ownerOf(session.cwd) : null);
    const project = folder === null ? null : projectOf(folder);
    const projectKey = project === null ? null : sanitizeProjectKey(project.key);
    sessions.set(session.sessionId, { project: projectKey, agent: agent?.id ?? null, inherited });
    if (project !== null && projectKey !== null) {
      projects.set(projectKey, {
        name: project.name,
        root: project.root,
        remote: project.remote === null ? null : sanitizeGitRemoteUrl(project.remote),
        sessions: 0,
      });
    }
    if (agent !== null) {
      agents.set(agent.id, {
        title: agent.title,
        provider: agent.provider,
        project: projectKey,
        workspace: agent.workspace,
        parentId: agent.parentId,
        archived: agent.archived,
        sessions: 0,
        childSessions: 0,
      });
    }
  }
  return { sessions, projects, agents };
}

/**
 * Counts each attributed session id once toward its project and agent, and returns how many have no
 * agent; ids `attribute()` never saw count nowhere.
 */
export function countSessions(
  { sessions, projects, agents }: AttributionResult,
  sessionIds: Iterable<string>,
): number {
  let outsideSessions = 0;
  for (const sessionId of new Set(sessionIds)) {
    const session = sessions.get(sessionId);
    if (session === undefined) continue;
    const project = projects.get(session.project ?? "");
    if (project !== undefined) project.sessions += 1;
    const agent = agents.get(session.agent ?? "");
    if (agent === undefined) outsideSessions += 1;
    else {
      agent.sessions += 1;
      if (session.inherited) agent.childSessions += 1;
    }
  }
  return outsideSessions;
}
