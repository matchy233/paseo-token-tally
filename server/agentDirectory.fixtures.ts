import type { AgentDirectoryClient } from "./agentDirectory.js";

interface Agent {
  readonly id: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly title?: string;
  readonly mainRepoRoot?: string;
}

export const paseoWith = (...agents: Agent[]): AgentDirectoryClient => ({
  agents: {
    list: async () => ({
      entries: agents.map(({ sessionId, mainRepoRoot, title = null, ...agent }) => ({
        agent: {
          ...agent,
          title,
          provider: "claude",
          labels: {},
          archivedAt: null,
          persistence: { sessionId },
        },
        project: mainRepoRoot ? { checkout: { mainRepoRoot }, workspaceName: "main" } : null,
      })),
      pageInfo: { nextCursor: null, hasMore: false },
    }),
  },
});
