import * as NodePath from "node:path";

import type { AgentInfo } from "../agentDirectory.js";
import type { ProjectInfo } from "./projectRoots.js";

export interface AttributionSession {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

export interface SessionAttribution {
  readonly agent: string | null;
  readonly project: string | null;
}

export interface AgentAttribution {
  readonly title: string | null;
  readonly provider: string;
  readonly project: string | null;
  readonly workspace: string | null;
  readonly parentId: string | null;
  readonly archived: boolean;
}

export interface AttributionResult {
  readonly sessions: Map<string, SessionAttribution>;
  readonly projects: Record<
    string,
    { name: string; root: string | null; remote: string | null }
  >;
  readonly agents: Record<string, AgentAttribution>;
}

function containsPath(root: string, cwd: string): boolean {
  const relative = NodePath.relative(root, cwd);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative))
  );
}

function longestProjectRoot(cwd: string, directory: ReadonlyMap<string, AgentInfo>): string | null {
  let longest: string | null = null;
  for (const info of new Set(directory.values())) {
    if (
      containsPath(info.projectRoot, cwd) &&
      (longest === null || info.projectRoot.length > longest.length)
    ) {
      longest = info.projectRoot;
    }
  }
  return longest;
}

function findAgent(
  session: AttributionSession,
  sessions: ReadonlyMap<string, AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
): AgentInfo | null {
  const visited = new Set<string>();
  let sessionId = session.sessionId;
  let parentId = session.parentSessionId;
  for (let hops = 0; hops < 32; hops += 1) {
    if (visited.has(sessionId)) return null;
    visited.add(sessionId);
    const agent = directory.get(sessionId);
    if (agent !== undefined) return agent;
    if (parentId === undefined) return null;
    sessionId = parentId;
    parentId = sessions.get(sessionId)?.parentSessionId;
  }
  return null;
}

function findProject(
  session: AttributionSession,
  agent: AgentInfo | null,
  directory: ReadonlyMap<string, AgentInfo>,
  projectOf: (cwd: string) => ProjectInfo | null,
): ProjectInfo | null {
  if (agent !== null) return projectOf(agent.projectRoot);
  if (!session.cwd) return null;
  return projectOf(longestProjectRoot(session.cwd, directory) ?? session.cwd);
}

function recordAttribution(
  session: AttributionSession,
  inputSessions: ReadonlyMap<string, AttributionSession>,
  directory: ReadonlyMap<string, AgentInfo>,
  projectOf: (cwd: string) => ProjectInfo | null,
  sessions: Map<string, SessionAttribution>,
  projects: Map<string, { name: string; root: string | null; remote: string | null }>,
  agents: Map<string, AgentAttribution>,
): void {
  const agent = findAgent(session, inputSessions, directory);
  const project = findProject(session, agent, directory, projectOf);
  sessions.set(session.sessionId, { agent: agent?.id ?? null, project: project?.key ?? null });
  if (project !== null) {
    projects.set(project.key, { name: project.name, root: project.root, remote: project.remote });
  }
  if (agent !== null) {
    agents.set(agent.id, {
      title: agent.title,
      provider: agent.provider,
      project: project?.key ?? null,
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
  const projects = new Map<string, { name: string; root: string | null; remote: string | null }>();
  const agents = new Map<string, AgentAttribution>();
  for (const session of inputSessions.values()) {
    recordAttribution(session, inputSessions, directory, projectOf, sessions, projects, agents);
  }
  return { sessions, projects: Object.fromEntries(projects), agents: Object.fromEntries(agents) };
}
