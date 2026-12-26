/**
 * Rehearsal readiness analytics engine.
 *
 * Computes rehearsal coverage, unrehearsed branches and leaves, maximum level
 * reached, and the riskiest unanswered counterpart objection.
 */

import type {
  DialogueNode,
  DialogueTree,
  SetupInput,
  SpeakerRole,
  StakesLevel,
  TacticId,
} from "./treeGenerator";

export interface RehearsalStep {
  nodeId: string;
  level: number;
  speaker: SpeakerRole;
  tacticId: TacticId;
  chosenAt: string;
}

export interface RehearsalRun {
  id: string;
  planId: string;
  startedAt: string;
  completedAt: string | null;
  maxLevelReached: number;
  steps: RehearsalStep[];
  visitedNodeIds: string[];
}

export interface ReadinessSummary {
  planId: string;
  totalNodes: number;
  rehearsedNodeCount: number;
  coveragePercent: number;
  unrehearsedBranchIds: string[];
  unrehearsedLeafIds: string[];
  riskiestUnansweredObjection: {
    nodeId: string;
    label: string;
    line: string;
  } | null;
  maxLevelReached: number;
}

export interface ReadinessPlanInput {
  id: string;
  setup: Pick<SetupInput, "stakes">;
  tree: DialogueTree;
  rehearsalHistory: RehearsalRun[];
}

const PATTERN_RISK_WEIGHT: Record<string, number> = {
  "cost-pushback": 18,
  "authority-defer": 16,
  "risk-aversion": 15,
  "scope-stretch": 12,
  "timing-stall": 10,
  "conditional-interest": 5,
};

function collectVisitedNodeIds(
  tree: DialogueTree,
  rehearsalHistory: RehearsalRun[]
): Set<string> {
  const visited = new Set<string>();
  for (const run of rehearsalHistory) {
    for (const id of run.visitedNodeIds) {
      if (tree.nodes[id]) {
        visited.add(id);
      }
    }
    for (const step of run.steps) {
      if (tree.nodes[step.nodeId]) {
        visited.add(step.nodeId);
      }
    }
  }
  return visited;
}

function getTreeOrderIds(tree: DialogueTree): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = tree.nodes[tree.rootId] ? [tree.rootId] : [];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = tree.nodes[id];
    if (!node) continue;
    ordered.push(id);
    for (const childId of node.childrenIds) {
      if (tree.nodes[childId]) {
        queue.push(childId);
      }
    }
  }
  return ordered;
}

function countUnrehearsedDescendants(
  tree: DialogueTree,
  startId: string,
  visited: ReadonlySet<string>
): number {
  let count = 0;
  const stack: string[] = [...(tree.nodes[startId]?.childrenIds ?? [])];
  const seen = new Set<string>();

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = tree.nodes[id];
    if (!node) continue;
    if (!visited.has(id)) {
      count += 1;
    }
    for (const childId of node.childrenIds) {
      stack.push(childId);
    }
  }
  return count;
}

function scoreObjectionRisk(
  tree: DialogueTree,
  node: DialogueNode,
  visited: ReadonlySet<string>,
  stakes: StakesLevel
): number {
  let score = 0;

  // Likely objections pose much higher immediate risk than unlikely ones.
  score += node.likelihood === "likely" ? 40 : 10;

  // Earlier objections (e.g. Level 2) block the entire downstream conversation.
  score += Math.max(1, 6 - Math.min(node.level, 5)) * 10;

  // An objection with zero prepared responses is critically exposed.
  if (node.childrenIds.length === 0) {
    score += 35;
  }

  // Pattern-based severity weight.
  score += PATTERN_RISK_WEIGHT[node.tacticId] ?? 8;

  // Stakes amplifier.
  if (stakes === "high") score += 10;
  else if (stakes === "medium") score += 5;

  // More unrehearsed downstream branches increases exposure.
  score += Math.min(20, countUnrehearsedDescendants(tree, node.id, visited));

  return score;
}

function isObjectionAnswered(
  tree: DialogueTree,
  objectionNode: DialogueNode,
  visited: ReadonlySet<string>
): boolean {
  if (!visited.has(objectionNode.id)) {
    return false;
  }
  // An objection is answered when at least one of our ("me") follow-up responses
  // under it has been rehearsed.
  return objectionNode.childrenIds.some((childId) => {
    const child = tree.nodes[childId];
    return child !== undefined && child.speaker === "me" && visited.has(childId);
  });
}

/**
 * Computes rehearsal readiness metrics directly from a tree and rehearsal history.
 */
export function computeTreeReadiness(
  planId: string,
  tree: DialogueTree,
  rehearsalHistory: RehearsalRun[],
  stakes: StakesLevel = "medium"
): ReadinessSummary {
  const orderedIds = getTreeOrderIds(tree);
  const totalNodes = orderedIds.length;
  const visited = collectVisitedNodeIds(tree, rehearsalHistory);

  const unrehearsedBranchIds: string[] = [];
  const unrehearsedLeafIds: string[] = [];
  let maxLevelReached = 0;

  for (const id of orderedIds) {
    const node = tree.nodes[id];
    if (visited.has(id)) {
      if (node.level > maxLevelReached) {
        maxLevelReached = node.level;
      }
    } else {
      unrehearsedBranchIds.push(id);
      if (node.childrenIds.length === 0) {
        unrehearsedLeafIds.push(id);
      }
    }
  }

  const rehearsedNodeCount = visited.size;
  const coveragePercent =
    totalNodes === 0 ? 0 : Math.round((rehearsedNodeCount / totalNodes) * 100);

  let riskiestNode: DialogueNode | null = null;
  let highestRiskScore = -1;

  for (const id of orderedIds) {
    const node = tree.nodes[id];
    if (node.speaker !== "them") continue;
    if (isObjectionAnswered(tree, node, visited)) continue;

    const riskScore = scoreObjectionRisk(tree, node, visited, stakes);
    if (riskScore > highestRiskScore) {
      highestRiskScore = riskScore;
      riskiestNode = node;
    }
  }

  return {
    planId,
    totalNodes,
    rehearsedNodeCount,
    coveragePercent,
    unrehearsedBranchIds,
    unrehearsedLeafIds,
    riskiestUnansweredObjection: riskiestNode
      ? {
          nodeId: riskiestNode.id,
          label: riskiestNode.label,
          line: riskiestNode.line,
        }
      : null,
    maxLevelReached,
  };
}

/**
 * Computes rehearsal readiness summary for a ConversationPlan.
 */
export function computeReadiness(plan: ReadinessPlanInput): ReadinessSummary {
  return computeTreeReadiness(
    plan.id,
    plan.tree,
    plan.rehearsalHistory,
    plan.setup.stakes
  );
}
