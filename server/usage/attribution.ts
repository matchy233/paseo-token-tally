import * as NodePath from "node:path";

import type { AgentInfo } from "../agentDirectory.js";
import { sanitizeGitRemoteUrl, sanitizeProjectKey } from "./gitRemote.js";
import type { ProjectInfo } from "./projectRoots.js";

export interface AttributionSession {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

export interface SessionAttribution {
  readonly agent: string | null;
  readonly project: string | null;
  /**
   * The agent owns an ancestor session, not this one (a Codex child thread, say). Claude subagent
   * lines carry their parent's session id, so they never count here.
   */
  readonly inherited: boolean;
}

export interface AgentAttribution {
  readonly title: string | null;
  readonly provider: string;
  readonly project: string | null;
  readonly workspace: string | null;
  readonly parentId: string | null;
  readonly archived: boolean;
}

export interface AttributedProject {
  readonly name: string;
  readonly root: string | null;
  readonly remote: string | null;
}

export interface AttributionResult {
  readonly sessions: Map<string, SessionAttribution>;
  readonly projects: Record<string, AttributedProject>;
  readonly agents: Record<string, AgentAttribution>;
}

function containsPath(root: string, cwd: string): boolean {
  const relative = NodePath.relative(root, cwd);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

function longestProjectRoot(cwd: string, roots: readonly string[]): string | null {
  let longest: string | null = null;
  for (const root of roots) {
    if (containsPath(root, cwd) && (longest === null || root.length > longest.length)) {
      longest = root;
    }
  }
  return longest;
}

export function agentProjectRoots(directory: ReadonlyMap<string, AgentInfo>): ReadonlySet<string> {
  return new Set(
    [...directory.values()].flatMap(({ projectRoot }) => (projectRoot === null ? [] : [projectRoot])),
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

function findProject(
  session: AttributionSession,
  projectRoot: string | null,
  roots: readonly string[],
  projectOf: (cwd: string) => ProjectInfo | null,
): ProjectInfo | null {
  if (projectRoot !== null) return projectOf(projectRoot);
  if (!session.cwd) return null;
  return projectOf(longestProjectRoot(session.cwd, roots) ?? session.cwd);
}

function recordAttribution(
  session: AttributionSession,
  inputSessions: ReadonlyMap<string, AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
  roots: readonly string[],
  projectOf: (cwd: string) => ProjectInfo | null,
  sessions: Map<string, SessionAttribution>,
  projects: Map<string, AttributedProject>,
  agents: Map<string, AgentAttribution>,
): void {
  const { agent, inherited, projectRoot } = findAgent(session, inputSessions, directory);
  const project = findProject(session, projectRoot, roots, projectOf);
  const projectKey = project === null ? null : sanitizeProjectKey(project.key);
  sessions.set(session.sessionId, {
    agent: agent?.id ?? null,
    project: projectKey,
    inherited,
  });
  if (project !== null && projectKey !== null) {
    projects.set(projectKey, {
      name: project.name,
      root: project.root,
      remote: project.remote === null ? null : sanitizeGitRemoteUrl(project.remote),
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
    });
  }
}

export function attribute(
  input: Iterable<AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
  projectOf: (cwd: string) => ProjectInfo | null,
): AttributionResult {
  const inputSessions = new Map([...input].map((session) => [session.sessionId, session]));
  const sessions = new Map<string, SessionAttribution>();
  const projects = new Map<string, AttributedProject>();
  const agents = new Map<string, AgentAttribution>();
  const roots = [...agentProjectRoots(directory)].filter((root) => projectOf(root) !== null);
  for (const session of inputSessions.values()) {
    recordAttribution(
      session,
      inputSessions,
      directory,
      roots,
      projectOf,
      sessions,
      projects,
      agents,
    );
  }
  return { sessions, projects: Object.fromEntries(projects), agents: Object.fromEntries(agents) };
}

export interface CountedProject extends AttributedProject {
  readonly sessions: number;
}

export interface CountedAgent extends AgentAttribution {
  readonly sessions: number;
  readonly childSessions: number;
}

export interface SessionCounts {
  readonly projects: Record<string, CountedProject>;
  readonly agents: Record<string, CountedAgent>;
  readonly outsideSessions: number;
}

/** Counts each attributed session id once; ids `attribute()` never saw count nowhere. */
export function countSessions(
  attributed: AttributionResult,
  sessionIds: Iterable<string>,
): SessionCounts {
  const projectSessions = new Map<string, number>();
  const agentSessions = new Map<string, { sessions: number; childSessions: number }>();
  let outsideSessions = 0;
  for (const sessionId of new Set(sessionIds)) {
    const session = attributed.sessions.get(sessionId);
    if (session === undefined) continue;
    if (session.project !== null) {
      projectSessions.set(session.project, (projectSessions.get(session.project) ?? 0) + 1);
    }
    if (session.agent === null) {
      outsideSessions += 1;
      continue;
    }
    const held = agentSessions.get(session.agent) ?? { sessions: 0, childSessions: 0 };
    held.sessions += 1;
    if (session.inherited) held.childSessions += 1;
    agentSessions.set(session.agent, held);
  }
  return {
    projects: Object.fromEntries(
      Object.entries(attributed.projects).map(([key, project]) => [
        key,
        { ...project, sessions: projectSessions.get(key) ?? 0 },
      ]),
    ),
    agents: Object.fromEntries(
      Object.entries(attributed.agents).map(([id, agent]) => [
        id,
        { ...agent, sessions: 0, childSessions: 0, ...agentSessions.get(id) },
      ]),
    ),
    outsideSessions,
  };
}
