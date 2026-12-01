export interface AgentInfo {
  readonly id: string;
  readonly title: string | null;
  readonly provider: string;
  readonly cwd: string;
  readonly parentId: string | null;
  readonly archived: boolean;
  readonly projectRoot: string;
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
  };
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
    projectRoot: project.checkout.mainRepoRoot ?? project.checkout.worktreeRoot ?? agent.cwd,
    workspace: project.workspaceName ?? null,
  };
}

/** A failed or unavailable agent listing must never prevent local usage from loading. */
export async function loadAgentDirectory(
  paseo: AgentDirectoryClient | undefined,
): Promise<Map<string, AgentInfo>> {
  const directory = new Map<string, AgentInfo>();
  if (paseo === undefined) return directory;
  let cursor: string | undefined;
  try {
    for (;;) {
      const result = await paseo.agents.list({
        filter: { includeArchived: true, includeInternal: true, includeBackground: true },
        page: { limit: 200, cursor },
      });
      for (const entry of result.entries) {
        const sessionId = entry.agent.persistence?.sessionId;
        if (sessionId !== undefined) directory.set(sessionId, agentInfo(entry));
      }
      if (!result.pageInfo.hasMore || result.pageInfo.nextCursor === null) return directory;
      cursor = result.pageInfo.nextCursor;
    }
  } catch {
    return new Map();
  }
}
