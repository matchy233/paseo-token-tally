import type { UsageMetric } from "./aggregate.js";
import { type AgentRow, type BreakdownAmount, byAmount } from "./breakdown.js";

export interface AgentLink {
  readonly parentId: string | null;
  readonly childSessions?: number;
}

export interface CollaborationNode {
  readonly agent: AgentRow;
  /** The agent plus everything below it. */
  readonly amount: BreakdownAmount;
  readonly children: readonly CollaborationNode[];
}

export interface CollaborationTree {
  readonly root: CollaborationNode;
  readonly agents: number;
  /** Levels below the root. */
  readonly depth: number;
  /** The most direct children any one agent in the tree has. */
  readonly fanOut: number;
  /** Null under a provider or model filter, or when a machine does not report the count. */
  readonly childSessions: number | null;
}

function childrenByParent(
  rows: readonly AgentRow[],
  links: Readonly<Record<string, AgentLink>>,
): Map<string, AgentRow[]> {
  const children = new Map<string, AgentRow[]>();
  for (const row of rows) {
    const parent = links[row.key]?.parentId;
    if (!parent) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(row);
    else children.set(parent, [row]);
  }
  return children;
}

function sumAmounts(own: BreakdownAmount, children: readonly CollaborationNode[]): BreakdownAmount {
  return children.reduce(
    (sum, child) => ({
      costUsd: sum.costUsd + child.amount.costUsd,
      totalTokens: sum.totalTokens + child.amount.totalTokens,
      costShare: sum.costShare + child.amount.costShare,
      tokenShare: sum.tokenShare + child.amount.tokenShare,
    }),
    {
      costUsd: own.costUsd,
      totalTokens: own.totalTokens,
      costShare: own.costShare,
      tokenShare: own.tokenShare,
    },
  );
}

function grow(
  agent: AgentRow,
  children: ReadonlyMap<string, readonly AgentRow[]>,
  placed: Set<string>,
): CollaborationNode {
  placed.add(agent.key);
  const below = (children.get(agent.key) ?? [])
    .filter((child) => !placed.has(child.key))
    .map((child) => grow(child, children, placed));
  return { agent, amount: sumAmounts(agent, below), children: below };
}

function nodesOf(node: CollaborationNode): CollaborationNode[] {
  return [node, ...node.children.flatMap(nodesOf)];
}

function depthOf(node: CollaborationNode): number {
  return node.children.reduce((deepest, child) => Math.max(deepest, depthOf(child) + 1), 0);
}

function childSessionsOf(
  nodes: readonly CollaborationNode[],
  links: Readonly<Record<string, AgentLink>>,
  known: boolean,
): number | null {
  let total = 0;
  for (const node of nodes) {
    const count = links[node.agent.key]?.childSessions;
    if (!known || count === undefined) return null;
    total += count;
  }
  return total;
}

/**
 * Agents grouped under the agent that started them, from the rows the screen shows. An agent whose
 * parent has no usage in the window starts its own tree; agents that worked alone are left out.
 */
export function collaborationTrees(
  rows: readonly AgentRow[],
  links: Readonly<Record<string, AgentLink>>,
  sessionsKnown: boolean,
): CollaborationTree[] {
  const children = childrenByParent(rows, links);
  const shown = new Set(rows.map((row) => row.key));
  const placed = new Set<string>();
  const roots = rows.filter((row) => !shown.has(links[row.key]?.parentId ?? ""));
  // Agents left over sit on a parent cycle; each leftover starts a tree so none is lost.
  const order = [...roots, ...rows.filter((row) => !roots.includes(row))];
  const trees: CollaborationTree[] = [];
  for (const row of order) {
    if (placed.has(row.key)) continue;
    const root = grow(row, children, placed);
    const nodes = nodesOf(root);
    if (nodes.length < 2) continue;
    trees.push({
      root,
      agents: nodes.length,
      depth: depthOf(root),
      fanOut: Math.max(...nodes.map((node) => node.children.length)),
      childSessions: childSessionsOf(nodes, links, sessionsKnown),
    });
  }
  return trees;
}

function rankNode(node: CollaborationNode, metric: UsageMetric): CollaborationNode {
  const order = byAmount(metric);
  return {
    ...node,
    children: node.children
      .map((child) => rankNode(child, metric))
      .sort((left, right) => order(left.amount, right.amount)),
  };
}

/** Costliest tree first, on the screen's metric; children follow the same order. */
export function rankTrees(
  trees: readonly CollaborationTree[],
  metric: UsageMetric,
): CollaborationTree[] {
  const order = byAmount(metric);
  return trees
    .map((tree) => ({ ...tree, root: rankNode(tree.root, metric) }))
    .sort((left, right) => order(left.root.amount, right.root.amount));
}
