/**
 * Pure immutable tree mutation operations for DialogueTree.
 *
 * Every operation returns a new DialogueTree and preserves structural
 * invariants (valid root, parent/child symmetry, accurate levels, no orphans,
 * no cycles, non-empty text fields, and valid tactic IDs).
 */

import {
  type BranchLikelihood,
  type DialogueNode,
  type DialogueTree,
  type SpeakerRole,
  type TacticId,
  isValidTacticId,
} from "./treeGenerator";

export interface NodeEditPatch {
  label?: string;
  line?: string;
  reason?: string;
  tacticId?: TacticId;
  likelihood?: BranchLikelihood;
  collapsed?: boolean;
}

export interface NewBranchInput {
  id?: string;
  label: string;
  line: string;
  reason: string;
  tacticId: TacticId;
  speaker?: SpeakerRole;
  likelihood?: BranchLikelihood;
  sourceObjectionId?: string;
}

export interface TreeInvariantResult {
  valid: boolean;
  errors: string[];
}

function requireNode(tree: DialogueTree, nodeId: string): DialogueNode {
  const node = tree.nodes[nodeId];
  if (!node) {
    throw new Error(`Node "${nodeId}" does not exist in dialogue tree.`);
  }
  return node;
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Field "${fieldName}" must not be empty.`);
  }
  return trimmed;
}

function cloneNodes(nodes: Record<string, DialogueNode>): Record<string, DialogueNode> {
  const copy: Record<string, DialogueNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    copy[id] = {
      ...node,
      childrenIds: [...node.childrenIds],
    };
  }
  return copy;
}

/**
 * Updates editable fields on an existing node without mutating the input tree.
 */
export function updateNode(
  tree: DialogueTree,
  nodeId: string,
  patch: NodeEditPatch
): DialogueTree {
  const existing = requireNode(tree, nodeId);

  if (patch.tacticId !== undefined && !isValidTacticId(patch.tacticId)) {
    throw new Error(`Invalid tacticId "${patch.tacticId}".`);
  }

  const nextLabel =
    patch.label !== undefined ? requireNonEmpty(patch.label, "label") : existing.label;
  const nextLine =
    patch.line !== undefined ? requireNonEmpty(patch.line, "line") : existing.line;
  const nextReason =
    patch.reason !== undefined ? requireNonEmpty(patch.reason, "reason") : existing.reason;

  const nodes = cloneNodes(tree.nodes);
  nodes[nodeId] = {
    ...nodes[nodeId],
    label: nextLabel,
    line: nextLine,
    reason: nextReason,
    tacticId: patch.tacticId ?? existing.tacticId,
    likelihood: patch.likelihood ?? existing.likelihood,
    collapsed: patch.collapsed !== undefined ? patch.collapsed : existing.collapsed,
  };

  return {
    rootId: tree.rootId,
    nodes,
  };
}

/**
 * Renames a branch label while preserving all other fields and invariants.
 */
export function renameNode(tree: DialogueTree, nodeId: string, label: string): DialogueTree {
  return updateNode(tree, nodeId, { label });
}

/**
 * Marks a branch as "likely" or "unlikely".
 */
export function setNodeLikelihood(
  tree: DialogueTree,
  nodeId: string,
  likelihood: BranchLikelihood
): DialogueTree {
  return updateNode(tree, nodeId, { likelihood });
}

/**
 * Toggles or explicitly sets the collapsed state of a node.
 */
export function toggleCollapseNode(
  tree: DialogueTree,
  nodeId: string,
  collapsed?: boolean
): DialogueTree {
  const existing = requireNode(tree, nodeId);
  const nextCollapsed = collapsed !== undefined ? collapsed : !existing.collapsed;
  return updateNode(tree, nodeId, { collapsed: nextCollapsed });
}

/**
 * Adds a new child branch under `parentId`, automatically computing level and
 * alternating speaker when omitted.
 */
export function addChildBranch(
  tree: DialogueTree,
  parentId: string,
  input: NewBranchInput
): DialogueTree {
  const parent = requireNode(tree, parentId);
  const label = requireNonEmpty(input.label, "label");
  const line = requireNonEmpty(input.line, "line");
  const reason = requireNonEmpty(input.reason, "reason");

  if (!isValidTacticId(input.tacticId)) {
    throw new Error(`Invalid tacticId "${input.tacticId}".`);
  }

  let newId = input.id?.trim();
  if (newId) {
    if (tree.nodes[newId]) {
      throw new Error(`Node ID "${newId}" already exists in dialogue tree.`);
    }
  } else {
    let idx = parent.childrenIds.length + 1;
    do {
      newId = `${parentId}-b${idx}`;
      idx += 1;
    } while (tree.nodes[newId]);
  }

  const speaker: SpeakerRole = input.speaker ?? (parent.speaker === "me" ? "them" : "me");
  const newNode: DialogueNode = {
    id: newId,
    parentId,
    level: parent.level + 1,
    speaker,
    label,
    line,
    reason,
    tacticId: input.tacticId,
    likelihood: input.likelihood ?? "likely",
    collapsed: false,
    ...(input.sourceObjectionId ? { sourceObjectionId: input.sourceObjectionId } : {}),
    childrenIds: [],
  };

  const nodes = cloneNodes(tree.nodes);
  nodes[parentId].childrenIds.push(newId);
  nodes[newId] = newNode;

  return {
    rootId: tree.rootId,
    nodes,
  };
}

/**
 * Prunes `nodeId` and its entire subtree, removing it from its parent's childrenIds.
 * Throws if attempting to prune the root node.
 */
export function pruneBranch(tree: DialogueTree, nodeId: string): DialogueTree {
  if (nodeId === tree.rootId) {
    throw new Error("Cannot prune the root node.");
  }
  const target = requireNode(tree, nodeId);
  const nodes = cloneNodes(tree.nodes);

  // Collect target and all descendants via iterative stack to avoid recursion limits.
  const toDelete = new Set<string>();
  const stack: string[] = [nodeId];
  while (stack.length > 0) {
    const currentId = stack.pop()!;
    if (toDelete.has(currentId)) continue;
    toDelete.add(currentId);
    const current = nodes[currentId];
    if (current) {
      for (const childId of current.childrenIds) {
        stack.push(childId);
      }
    }
  }

  for (const id of toDelete) {
    delete nodes[id];
  }

  if (target.parentId && nodes[target.parentId]) {
    nodes[target.parentId].childrenIds = nodes[target.parentId].childrenIds.filter(
      (cid) => cid !== nodeId
    );
  }

  return {
    rootId: tree.rootId,
    nodes,
  };
}

export const deleteBranch = pruneBranch;

/**
 * Verifies all structural and content invariants of a DialogueTree.
 */
export function validateTreeInvariants(tree: DialogueTree): TreeInvariantResult {
  const errors: string[] = [];
  const root = tree.nodes[tree.rootId];

  if (!root) {
    errors.push(`Root node "${tree.rootId}" is missing.`);
    return { valid: false, errors };
  }
  if (root.parentId !== null) {
    errors.push(`Root node "${tree.rootId}" must have parentId === null.`);
  }
  if (root.level !== 1) {
    errors.push(`Root node "${tree.rootId}" must have level === 1.`);
  }

  const visited = new Set<string>();
  const queue: string[] = [tree.rootId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) {
      errors.push(`Cycle detected at node "${currentId}".`);
      continue;
    }
    visited.add(currentId);

    const node = tree.nodes[currentId];
    if (!node) {
      errors.push(`Referenced node "${currentId}" is missing.`);
      continue;
    }

    if (!node.label.trim()) errors.push(`Node "${currentId}" has empty label.`);
    if (!node.line.trim()) errors.push(`Node "${currentId}" has empty line.`);
    if (!node.reason.trim()) errors.push(`Node "${currentId}" has empty reason.`);
    if (!isValidTacticId(node.tacticId)) {
      errors.push(`Node "${currentId}" has invalid tacticId "${node.tacticId}".`);
    }

    for (const childId of node.childrenIds) {
      const child = tree.nodes[childId];
      if (!child) {
        errors.push(`Node "${currentId}" references missing child "${childId}".`);
        continue;
      }
      if (child.parentId !== currentId) {
        errors.push(
          `Child "${childId}" has parentId "${child.parentId}", expected "${currentId}".`
        );
      }
      if (child.level !== node.level + 1) {
        errors.push(
          `Child "${childId}" has level ${child.level}, expected ${node.level + 1}.`
        );
      }
      queue.push(childId);
    }
  }

  for (const id of Object.keys(tree.nodes)) {
    if (!visited.has(id)) {
      errors.push(`Orphaned node "${id}" is not reachable from root.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
