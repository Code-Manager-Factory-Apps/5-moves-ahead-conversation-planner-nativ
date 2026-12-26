import { describe, expect, it } from "vitest";
import {
  type ConversationTone,
  type SetupInput,
  generateDialogueTree,
  isValidTacticId,
} from "../treeGenerator";
import {
  addChildBranch,
  pruneBranch,
  renameNode,
  setNodeLikelihood,
  toggleCollapseNode,
  updateNode,
  validateTreeInvariants,
} from "../treeOperations";
import { type RehearsalRun, computeReadiness, computeTreeReadiness } from "../readiness";

const SAMPLE_SETUP: SetupInput = {
  title: "Annual Retainer Renewal — Scope & Rate Reset",
  goal: "Renew the quarterly product advisory retainer with a 15% rate increase",
  counterpart: "VP of Operations",
  context: "Six months of on-time delivery and two shipped launches",
  tone: "firm",
  stakes: "high",
  stakesNote: "Represents 35% of Q2 consulting revenue",
  objections: [
    {
      id: "obj-1",
      text: "Our Q2 budget is tight and a 15% rate increase is too expensive",
    },
    {
      id: "obj-2",
      text: "We may need to delay the renewal until next quarter",
    },
    {
      id: "obj-3",
      text: "The CFO needs to approve any vendor rate adjustments first",
    },
  ],
};

describe("generateDialogueTree", () => {
  it("builds a populated 5-level tree (1->3->6->12->24 = 46 nodes) for 3 objections", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);
    const allNodes = Object.values(tree.nodes);

    expect(allNodes).toHaveLength(46);

    const byLevel: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const node of allNodes) {
      byLevel[node.level] = (byLevel[node.level] ?? 0) + 1;
    }

    expect(byLevel).toEqual({ 1: 1, 2: 3, 3: 6, 4: 12, 5: 24 });
    expect(validateTreeInvariants(tree)).toEqual({ valid: true, errors: [] });
  });

  it("ensures >=2 branches per non-leaf node and alternating speakers", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);

    for (const node of Object.values(tree.nodes)) {
      if (node.level < 5) {
        expect(node.childrenIds.length).toBeGreaterThanOrEqual(2);
      } else {
        expect(node.childrenIds).toHaveLength(0);
      }

      const expectedSpeaker = node.level % 2 === 1 ? "me" : "them";
      expect(node.speaker).toBe(expectedSpeaker);
    }
  });

  it("has zero empty/placeholder nodes and tags every node with valid tactic, reason, and user input/tone", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);
    const userTokens = [
      "retainer",
      "15%",
      "vp of operations",
      "six months",
      "budget",
      "delay",
      "cfo",
      "firm",
    ];

    for (const node of Object.values(tree.nodes)) {
      expect(node.label.trim().length).toBeGreaterThan(0);
      expect(node.line.trim().length).toBeGreaterThan(0);
      expect(node.reason.trim().length).toBeGreaterThan(0);
      expect(isValidTacticId(node.tacticId)).toBe(true);

      const combined = `${node.label} ${node.line} ${node.reason}`.toLowerCase();
      expect(combined).not.toContain("lorem");
      expect(combined).not.toContain("placeholder");
      expect(combined).not.toContain("todo");

      const referencesInputOrTone = userTokens.some((token) => combined.includes(token));
      expect(referencesInputOrTone).toBe(true);
    }
  });

  it("is 100% deterministic and adapts phrasing across all four tones", () => {
    const treeA = generateDialogueTree(SAMPLE_SETUP);
    const treeB = generateDialogueTree(SAMPLE_SETUP);
    expect(treeA).toEqual(treeB);

    const tones: ConversationTone[] = ["friendly", "firm", "formal", "informal"];
    const rootLines = new Set(
      tones.map((tone) => generateDialogueTree({ ...SAMPLE_SETUP, tone }).nodes["node-1"].line)
    );
    expect(rootLines.size).toBe(4);
  });

  it("handles 1 objection by synthesizing a complementary branch to keep >=2 branches", () => {
    const tree = generateDialogueTree({
      ...SAMPLE_SETUP,
      objections: [{ id: "only-1", text: "Budget is frozen this month" }],
    });

    expect(tree.nodes[tree.rootId].childrenIds.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(tree.nodes)).toHaveLength(31); // 1 -> 2 -> 4 -> 8 -> 16
    expect(validateTreeInvariants(tree).valid).toBe(true);
  });
});

describe("treeOperations", () => {
  it("edits, renames, collapses, and updates likelihood without mutating the source tree", () => {
    const original = generateDialogueTree(SAMPLE_SETUP);
    const targetId = "node-2-1";
    const snapshot = JSON.stringify(original);

    const edited = updateNode(original, targetId, {
      line: "Adjusted counterpart pushback on Q2 budget",
      reason: "Grounded in updated CFO guidance",
      tacticId: "cost-pushback",
    });
    expect(edited.nodes[targetId].line).toBe("Adjusted counterpart pushback on Q2 budget");
    expect(JSON.stringify(original)).toBe(snapshot);

    const renamed = renameNode(edited, targetId, "Budget Freeze Pushback");
    expect(renamed.nodes[targetId].label).toBe("Budget Freeze Pushback");

    const unlikely = setNodeLikelihood(renamed, targetId, "unlikely");
    expect(unlikely.nodes[targetId].likelihood).toBe("unlikely");

    const collapsed = toggleCollapseNode(unlikely, targetId);
    expect(collapsed.nodes[targetId].collapsed).toBe(true);
    const expanded = toggleCollapseNode(collapsed, targetId, false);
    expect(expanded.nodes[targetId].collapsed).toBe(false);

    expect(validateTreeInvariants(expanded)).toEqual({ valid: true, errors: [] });
  });

  it("adds a child branch and prunes a subtree while keeping tree invariants intact", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);

    const withAdded = addChildBranch(tree, "node-2-1", {
      label: "Offer annual prepay discount",
      line: "If you prefer annual billing, I can hold the current rate.",
      reason: "Exchanges upfront cash flow for rate stability.",
      tacticId: "small-concession",
      likelihood: "unlikely",
    });

    expect(Object.keys(withAdded.nodes)).toHaveLength(47);
    expect(withAdded.nodes["node-2-1"].childrenIds).toHaveLength(3);
    expect(validateTreeInvariants(withAdded)).toEqual({ valid: true, errors: [] });

    // Prune node-2-3 (1 + 2 + 4 + 8 = 15 nodes)
    const pruned = pruneBranch(withAdded, "node-2-3");
    expect(Object.keys(pruned.nodes)).toHaveLength(32);
    expect(pruned.nodes[pruned.rootId].childrenIds).not.toContain("node-2-3");
    expect(pruned.nodes["node-2-3"]).toBeUndefined();
    expect(pruned.nodes["node-2-3-1-1-1"]).toBeUndefined();
    expect(validateTreeInvariants(pruned)).toEqual({ valid: true, errors: [] });
  });

  it("rejects invalid mutations (pruning root, empty text, invalid tactic)", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);

    expect(() => pruneBranch(tree, tree.rootId)).toThrow();
    expect(() => renameNode(tree, "node-2-1", "   ")).toThrow();
    expect(() =>
      addChildBranch(tree, "node-2-1", {
        label: "Bad tactic",
        line: "Some line",
        reason: "Some reason",
        tacticId: "not-a-tactic" as never,
      })
    ).toThrow();
    expect(() => updateNode(tree, "missing-node", { label: "Nope" })).toThrow();
  });
});

describe("readiness", () => {
  it("reports 0% coverage, all 46 unrehearsed branches, and riskiest unanswered objection when unrehearsed", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);
    const summary = computeReadiness({
      id: "plan-1",
      setup: { stakes: SAMPLE_SETUP.stakes },
      tree,
      rehearsalHistory: [],
    });

    expect(summary.planId).toBe("plan-1");
    expect(summary.totalNodes).toBe(46);
    expect(summary.rehearsedNodeCount).toBe(0);
    expect(summary.coveragePercent).toBe(0);
    expect(summary.maxLevelReached).toBe(0);
    expect(summary.unrehearsedBranchIds).toHaveLength(46);
    expect(summary.unrehearsedLeafIds).toHaveLength(24);
    expect(summary.riskiestUnansweredObjection).not.toBeNull();
    expect(summary.riskiestUnansweredObjection?.nodeId).toBe("node-2-1");
  });

  it("updates coverage, unrehearsed branches, and shifts riskiest objection after partial rehearsal", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);
    const visitedPath = [
      "node-1",
      "node-2-1",
      "node-2-1-1",
      "node-2-1-1-1",
      "node-2-1-1-1-1",
    ];
    const run: RehearsalRun = {
      id: "run-1",
      planId: "plan-1",
      startedAt: "2026-12-26T10:00:00.000Z",
      completedAt: "2026-12-26T10:05:00.000Z",
      maxLevelReached: 5,
      steps: visitedPath.map((nodeId) => ({
        nodeId,
        level: tree.nodes[nodeId].level,
        speaker: tree.nodes[nodeId].speaker,
        tacticId: tree.nodes[nodeId].tacticId,
        chosenAt: "2026-12-26T10:01:00.000Z",
      })),
      visitedNodeIds: visitedPath,
    };

    const summary = computeTreeReadiness("plan-1", tree, [run], "high");

    expect(summary.rehearsedNodeCount).toBe(5);
    expect(summary.coveragePercent).toBe(Math.round((5 / 46) * 100));
    expect(summary.maxLevelReached).toBe(5);
    expect(summary.unrehearsedBranchIds).toHaveLength(41);
    expect(summary.unrehearsedLeafIds).toHaveLength(23);
    // node-2-1 is now answered; riskiest unanswered should shift to another objection
    expect(summary.riskiestUnansweredObjection).not.toBeNull();
    expect(summary.riskiestUnansweredObjection?.nodeId).not.toBe("node-2-1");
  });

  it("returns null for riskiestUnansweredObjection when all counterpart objections have rehearsed responses", () => {
    const tree = generateDialogueTree(SAMPLE_SETUP);
    const allIds = Object.keys(tree.nodes);
    const fullRun: RehearsalRun = {
      id: "run-full",
      planId: "plan-1",
      startedAt: "2026-12-26T10:00:00.000Z",
      completedAt: "2026-12-26T10:20:00.000Z",
      maxLevelReached: 5,
      steps: [],
      visitedNodeIds: allIds,
    };

    const summary = computeTreeReadiness("plan-1", tree, [fullRun], "medium");
    expect(summary.coveragePercent).toBe(100);
    expect(summary.unrehearsedBranchIds).toHaveLength(0);
    expect(summary.unrehearsedLeafIds).toHaveLength(0);
    expect(summary.riskiestUnansweredObjection).toBeNull();
  });
});
