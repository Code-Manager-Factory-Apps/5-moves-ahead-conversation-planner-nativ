import assert from "node:assert/strict";
import { test } from "vitest";
import { SAMPLE_SCENARIO_PLAN } from "../sampleScenario.ts";
import {
  ALL_TACTICS,
  COUNTERPART_PATTERNS,
  PERSUASION_TACTICS,
  TACTIC_BY_ID,
  getTacticById,
  isCounterpartPatternId,
  isPersuasionTacticId,
  isValidTacticId,
} from "../tactics.ts";
import type {
  CounterpartPatternId,
  DialogueNode,
  PersuasionTacticId,
} from "../types.ts";

const REQUIRED_PERSUASION_IDS: readonly PersuasionTacticId[] = [
  "anchor",
  "reframe",
  "acknowledge-and-pivot",
  "evidence",
  "small-concession",
  "trial-close",
  "take-away",
  "walk-away",
  "mirror-and-label",
  "contrast-frame",
];

const REQUIRED_COUNTERPART_IDS: readonly CounterpartPatternId[] = [
  "cost-pushback",
  "timing-stall",
  "authority-defer",
  "risk-aversion",
  "scope-stretch",
  "conditional-interest",
];

const PLACEHOLDER_PATTERN = /\b(lorem|ipsum|placeholder|tbd|todo|fixme|dummy)\b/i;

test("tactic library includes all required persuasion tactics and counterpart patterns", () => {
  for (const id of REQUIRED_PERSUASION_IDS) {
    assert.ok(isValidTacticId(id), `Expected persuasion tactic ${id} to exist`);
    assert.ok(
      isPersuasionTacticId(id),
      `Expected ${id} to be categorized as persuasion`
    );
    assert.equal(getTacticById(id).category, "persuasion");
  }

  for (const id of REQUIRED_COUNTERPART_IDS) {
    assert.ok(isValidTacticId(id), `Expected counterpart pattern ${id} to exist`);
    assert.ok(
      isCounterpartPatternId(id),
      `Expected ${id} to be categorized as counterpart`
    );
    assert.equal(getTacticById(id).category, "counterpart");
  }

  assert.equal(PERSUASION_TACTICS.length, REQUIRED_PERSUASION_IDS.length);
  assert.equal(COUNTERPART_PATTERNS.length, REQUIRED_COUNTERPART_IDS.length);
  assert.equal(
    ALL_TACTICS.length,
    PERSUASION_TACTICS.length + COUNTERPART_PATTERNS.length
  );
  assert.equal(Object.keys(TACTIC_BY_ID).length, ALL_TACTICS.length);
  assert.equal(isValidTacticId("not-a-real-tactic"), false);
});

test("every tactic has plain definition, when-to-use guidance, and watch-out note", () => {
  for (const tactic of ALL_TACTICS) {
    assert.ok(tactic.name.trim().length > 2, `${tactic.id} missing name`);
    assert.ok(
      tactic.plainDefinition.trim().length >= 20,
      `${tactic.id} plainDefinition too short`
    );
    assert.ok(
      tactic.whenToUse.trim().length >= 15,
      `${tactic.id} whenToUse too short`
    );
    assert.ok(
      tactic.watchOutFor.trim().length >= 15,
      `${tactic.id} watchOutFor too short`
    );
    assert.equal(
      PLACEHOLDER_PATTERN.test(
        `${tactic.name} ${tactic.plainDefinition} ${tactic.whenToUse} ${tactic.watchOutFor}`
      ),
      false,
      `${tactic.id} contains placeholder text`
    );
  }
});

test("sample scenario has valid setup, 5+ levels, >=2 branches per non-leaf node, and zero placeholder copy", () => {
  const { setup, tree } = SAMPLE_SCENARIO_PLAN;

  assert.equal(SAMPLE_SCENARIO_PLAN.schemaVersion, 1);
  assert.equal(SAMPLE_SCENARIO_PLAN.isSample, true);
  assert.ok(setup.title.trim().length > 5);
  assert.ok(setup.goal.trim().length > 15);
  assert.ok(setup.counterpart.trim().length > 5);
  assert.ok(setup.context.trim().length > 20);
  assert.equal(setup.objections.length, 3);

  const objectionIds = new Set(setup.objections.map((o) => o.id));
  const root = tree.nodes[tree.rootId];
  assert.ok(root, "Root node must exist");
  assert.equal(root.parentId, null);
  assert.equal(root.level, 1);
  assert.equal(root.speaker, "me");

  const visited = new Set<string>();
  let maxDepth = 0;
  let leafCount = 0;

  function visit(node: DialogueNode): void {
    assert.equal(visited.has(node.id), false, `Cycle detected at ${node.id}`);
    visited.add(node.id);

    maxDepth = Math.max(maxDepth, node.level);

    // Concrete line, one-line reason, and valid tacticId matching speaker
    assert.ok(node.label.trim().length >= 4, `${node.id} label too short`);
    assert.ok(node.line.trim().length >= 20, `${node.id} line too short`);
    assert.ok(node.reason.trim().length >= 15, `${node.id} reason too short`);
    assert.equal(
      node.reason.includes("\n"),
      false,
      `${node.id} reason must be one-line`
    );
    assert.ok(isValidTacticId(node.tacticId), `${node.id} invalid tacticId`);

    const tactic = getTacticById(node.tacticId);
    const expectedCategory = node.speaker === "me" ? "persuasion" : "counterpart";
    assert.equal(
      tactic.category,
      expectedCategory,
      `${node.id} tactic ${node.tacticId} does not match speaker ${node.speaker}`
    );

    if (node.sourceObjectionId !== undefined) {
      assert.ok(
        objectionIds.has(node.sourceObjectionId),
        `${node.id} references unknown objection ${node.sourceObjectionId}`
      );
    }

    assert.equal(
      PLACEHOLDER_PATTERN.test(`${node.label} ${node.line} ${node.reason}`),
      false,
      `${node.id} contains placeholder text`
    );

    if (node.childrenIds.length === 0) {
      leafCount += 1;
      assert.ok(
        node.level >= 5,
        `Leaf ${node.id} reached only level ${node.level}, expected >= 5`
      );
      return;
    }

    assert.ok(
      node.childrenIds.length >= 2,
      `Non-leaf node ${node.id} has only ${node.childrenIds.length} branch(es), expected >= 2`
    );

    for (const childId of node.childrenIds) {
      const child = tree.nodes[childId];
      assert.ok(child, `Missing child ${childId} referenced by ${node.id}`);
      assert.equal(child.parentId, node.id);
      assert.equal(child.level, node.level + 1);
      assert.notEqual(
        child.speaker,
        node.speaker,
        `${child.id} should alternate speaker from ${node.id}`
      );
      visit(child);
    }
  }

  visit(root);

  assert.equal(
    visited.size,
    Object.keys(tree.nodes).length,
    "Tree contains unreachable orphan nodes"
  );
  assert.ok(maxDepth >= 5, `Expected depth >= 5, got ${maxDepth}`);
  assert.equal(visited.size, 46);
  assert.equal(leafCount, 24);
});
