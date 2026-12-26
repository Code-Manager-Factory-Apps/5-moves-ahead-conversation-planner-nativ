/**
 * Strict TypeScript domain models for 5-Moves-Ahead Conversation Planner.
 *
 * All data stays local to the device unless explicitly shared via P2P sync.
 */

export type ConversationTone = "friendly" | "firm" | "formal" | "informal";

export type StakesLevel = "low" | "medium" | "high";

export type SpeakerRole = "me" | "them";

export type BranchLikelihood = "likely" | "neutral" | "unlikely";

export type TacticCategory = "persuasion" | "counterpart";

export type PersuasionTacticId =
  | "anchor"
  | "reframe"
  | "acknowledge-and-pivot"
  | "evidence"
  | "small-concession"
  | "trial-close"
  | "take-away"
  | "walk-away"
  | "mirror-and-label"
  | "contrast-frame";

export type CounterpartPatternId =
  | "cost-pushback"
  | "timing-stall"
  | "authority-defer"
  | "risk-aversion"
  | "scope-stretch"
  | "conditional-interest";

export type TacticId = PersuasionTacticId | CounterpartPatternId;

export type TacticColorToken =
  | "indigo"
  | "teal"
  | "amber"
  | "emerald"
  | "sky"
  | "violet"
  | "rose"
  | "slate"
  | "orange"
  | "cyan";

export interface TacticDefinition {
  id: TacticId;
  name: string;
  category: TacticCategory;
  colorToken: TacticColorToken;
  plainDefinition: string;
  whenToUse: string;
  watchOutFor: string;
}

export interface ExpectedObjection {
  id: string;
  text: string;
  patternHint?: CounterpartPatternId;
}

export interface SetupInput {
  title: string;
  goal: string;
  counterpart: string;
  context: string;
  tone: ConversationTone;
  stakes: StakesLevel;
  stakesNote?: string;
  objections: ExpectedObjection[];
}

export interface DialogueNode {
  id: string;
  parentId: string | null;
  level: number;
  speaker: SpeakerRole;
  /** Concise branch label shown in tree outlines and rehearsal choices. */
  label: string;
  /** Concrete suggested line to say (for "me") or expected response (for "them"). */
  line: string;
  /** One-line explanation of why this move works or what drives the response. */
  reason: string;
  tacticId: TacticId;
  likelihood: BranchLikelihood;
  collapsed?: boolean;
  /** Optional link back to the user's objection that seeded this branch. */
  sourceObjectionId?: string;
  childrenIds: string[];
}

export interface DialogueTree {
  rootId: string;
  nodes: Record<string, DialogueNode>;
}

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

export type PairingStatus = "paired" | "pending" | "unpaired";

export interface PairedDevice {
  id: string;
  displayName: string;
  roomCode: string;
  fingerprint: string;
  pairedAt: string;
  lastSyncedAt: string | null;
  status: PairingStatus;
}

export interface ConversationPlan {
  id: string;
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  isSample?: boolean;
  setup: SetupInput;
  tree: DialogueTree;
  rehearsalHistory: RehearsalRun[];
}
