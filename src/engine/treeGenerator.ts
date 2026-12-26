/**
 * 100% offline deterministic 5-level dialogue tree generator.
 *
 * Converts SetupInput (goal, counterpart, context, tone, stakes, expected objections)
 * into a populated >=5-level DialogueTree with >=2 branches per non-leaf node.
 * Zero external AI APIs, zero network calls, zero randomness.
 */

export type ConversationTone = "friendly" | "firm" | "formal" | "informal";

export type StakesLevel = "low" | "medium" | "high";

export type SpeakerRole = "me" | "them";

export type BranchLikelihood = "likely" | "neutral" | "unlikely";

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
  label: string;
  line: string;
  reason: string;
  tacticId: TacticId;
  likelihood: BranchLikelihood;
  collapsed?: boolean;
  sourceObjectionId?: string;
  childrenIds: string[];
}

export interface DialogueTree {
  rootId: string;
  nodes: Record<string, DialogueNode>;
}

export const PERSUASION_TACTIC_IDS: readonly PersuasionTacticId[] = [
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
] as const;

export const COUNTERPART_PATTERN_IDS: readonly CounterpartPatternId[] = [
  "cost-pushback",
  "timing-stall",
  "authority-defer",
  "risk-aversion",
  "scope-stretch",
  "conditional-interest",
] as const;

export const VALID_TACTIC_IDS: ReadonlySet<string> = new Set<string>([
  ...PERSUASION_TACTIC_IDS,
  ...COUNTERPART_PATTERN_IDS,
]);

export function isValidTacticId(id: string): id is TacticId {
  return VALID_TACTIC_IDS.has(id);
}

interface ToneStyle {
  opener: string;
  acknowledge: string;
  pivot: string;
  closePrefix: string;
  boundaryPrefix: string;
  descriptor: string;
}

const TONE_STYLES: Record<ConversationTone, ToneStyle> = {
  friendly: {
    opener: "I really value working together, and I want to align on",
    acknowledge: "I completely understand why that is top of mind",
    pivot: "and here is how we can make it work smoothly for both of us",
    closePrefix: "Would you feel comfortable if we",
    boundaryPrefix: "To keep things sustainable for both sides, I can only",
    descriptor: "friendly, collaborative",
  },
  firm: {
    opener: "To be direct about our priority today, my goal is to",
    acknowledge: "I hear that constraint clearly",
    pivot: "and the practical path forward without compromising the outcome is",
    closePrefix: "Let's confirm the next step so we can",
    boundaryPrefix: "My clear boundary here is that we need to",
    descriptor: "firm, direct",
  },
  formal: {
    opener: "Thank you for making time to discuss our objective to",
    acknowledge: "That is a fair and important consideration",
    pivot: "and from a structured operational standpoint, we can address it by",
    closePrefix: "If these terms align with your requirements, shall we",
    boundaryPrefix: "Under our current parameters, our minimum requirement is to",
    descriptor: "formal, structured",
  },
  informal: {
    opener: "Thanks for hopping on—basically, what I'm aiming for is to",
    acknowledge: "Totally get where you're coming from on that",
    pivot: "here's a straightforward way we can handle it",
    closePrefix: "How does it sound if we",
    boundaryPrefix: "Realistically, the furthest I can stretch on this is to",
    descriptor: "informal, conversational",
  },
};

const PATTERN_KEYWORDS: Array<{
  pattern: CounterpartPatternId;
  keywords: readonly string[];
}> = [
  {
    pattern: "cost-pushback",
    keywords: [
      "budget",
      "price",
      "cost",
      "expensive",
      "rate",
      "fee",
      "money",
      "afford",
      "discount",
      "cheaper",
      "roi",
      "spend",
    ],
  },
  {
    pattern: "timing-stall",
    keywords: [
      "time",
      "timing",
      "quarter",
      "later",
      "busy",
      "bandwidth",
      "delay",
      "wait",
      "month",
      "year",
      "soon",
      "schedule",
      "next",
    ],
  },
  {
    pattern: "authority-defer",
    keywords: [
      "boss",
      "board",
      "cfo",
      "ceo",
      "legal",
      "procurement",
      "committee",
      "approve",
      "approval",
      "sign-off",
      "manager",
      "partner",
      "team",
    ],
  },
  {
    pattern: "risk-aversion",
    keywords: [
      "risk",
      "worry",
      "concern",
      "fail",
      "unproven",
      "safe",
      "guarantee",
      "precedent",
      "change",
      "disrupt",
      "trust",
      "security",
    ],
  },
  {
    pattern: "scope-stretch",
    keywords: [
      "scope",
      "extra",
      "include",
      "add",
      "more",
      "deliverables",
      "hours",
      "free",
      "bonus",
      "feature",
      "custom",
    ],
  },
  {
    pattern: "conditional-interest",
    keywords: ["if", "provided", "assuming", "depends", "maybe", "consider", "willing"],
  },
];

const FALLBACK_PATTERNS: readonly CounterpartPatternId[] = [
  "cost-pushback",
  "timing-stall",
  "risk-aversion",
  "authority-defer",
  "scope-stretch",
];

function cleanText(raw: string | undefined, fallback: string, maxLen = 110): string {
  const normalized = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 3).trimEnd()}...`;
}

export function classifyObjectionPattern(
  text: string,
  index: number,
  hint?: CounterpartPatternId
): CounterpartPatternId {
  if (hint && COUNTERPART_PATTERN_IDS.includes(hint)) {
    return hint;
  }
  const lower = text.toLowerCase();
  for (const entry of PATTERN_KEYWORDS) {
    if (entry.keywords.some((kw) => lower.includes(kw))) {
      return entry.pattern;
    }
  }
  return FALLBACK_PATTERNS[index % FALLBACK_PATTERNS.length];
}

interface Level3Blueprint {
  labelPrefix: string;
  tactic: PersuasionTacticId;
  likelihood: BranchLikelihood;
  buildLine: (ctx: GenContext, objText: string) => string;
  buildReason: (ctx: GenContext, objText: string) => string;
}

interface Level4Blueprint {
  labelPrefix: string;
  pattern: CounterpartPatternId;
  likelihood: BranchLikelihood;
  buildLine: (ctx: GenContext, objText: string) => string;
  buildReason: (ctx: GenContext, objText: string) => string;
}

interface Level5Blueprint {
  labelPrefix: string;
  tactic: PersuasionTacticId;
  likelihood: BranchLikelihood;
  buildLine: (ctx: GenContext, objText: string) => string;
  buildReason: (ctx: GenContext, objText: string) => string;
}

interface GenContext {
  goal: string;
  counterpart: string;
  context: string;
  tone: ConversationTone;
  toneStyle: ToneStyle;
  stakes: StakesLevel;
}

function getLevel3Blueprints(pattern: CounterpartPatternId): [Level3Blueprint, Level3Blueprint] {
  switch (pattern) {
    case "cost-pushback":
      return [
        {
          labelPrefix: "Reframe around outcome value",
          tactic: "reframe",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} regarding "${obj}", ${c.toneStyle.pivot} focusing on the measurable return toward ${c.goal} for ${c.counterpart}.`,
          buildReason: (c, obj) =>
            `Uses a ${c.toneStyle.descriptor} reframe to shift "${obj}" from upfront cost to ${c.stakes}-stakes outcome value.`,
        },
        {
          labelPrefix: "Offer phased small concession",
          tactic: "small-concession",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} on "${obj}". If we keep ${c.goal} intact, I can phase the initial milestone so ${c.counterpart} sees proof before full commitment.`,
          buildReason: (c) =>
            `Trades a bounded phasing concession in ${c.tone} tone to lower budget friction while protecting ${c.goal}.`,
        },
      ];
    case "timing-stall":
      return [
        {
          labelPrefix: "Acknowledge timing & pilot now",
          tactic: "acknowledge-and-pivot",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} about "${obj}", ${c.toneStyle.pivot} locking in a lightweight kickoff now so ${c.goal} stays on track.`,
          buildReason: (c, obj) =>
            `Validates "${obj}" in a ${c.toneStyle.descriptor} tone while preventing indefinite drift on ${c.goal}.`,
        },
        {
          labelPrefix: "Contrast cost of waiting",
          tactic: "contrast-frame",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `Comparing our two paths on "${obj}": starting a small step this week protects ${c.goal}, whereas waiting adds ${c.stakes}-stakes delay for ${c.counterpart}.`,
          buildReason: (c) =>
            `Uses contrast framing tailored to ${c.context} so inaction feels riskier than a small start.`,
        },
      ];
    case "authority-defer":
      return [
        {
          labelPrefix: "Equip them with brief evidence",
          tactic: "evidence",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} on "${obj}", ${c.toneStyle.pivot} giving ${c.counterpart} a one-page summary of the results backing ${c.goal}.`,
          buildReason: (c) =>
            `Turns ${c.counterpart} into an internal champion with concrete evidence in a ${c.tone} tone.`,
        },
        {
          labelPrefix: "Mirror constraint & co-design",
          tactic: "mirror-and-label",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `It sounds like "${obj}" means decision-makers need clear guardrails before backing ${c.goal}. What specific metric would satisfy them?`,
          buildReason: (c) =>
            `Mirrors the approval hurdle in ${c.tone} tone to uncover the exact decision criterion.`,
        },
      ];
    case "risk-aversion":
      return [
        {
          labelPrefix: "De-risk with precedent evidence",
          tactic: "evidence",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} regarding "${obj}", ${c.toneStyle.pivot} walking through how we mitigated that exact risk in similar ${c.context} situations.`,
          buildReason: (c) =>
            `Reduces ${c.stakes}-stakes uncertainty for ${c.counterpart} using concrete evidence and a ${c.tone} tone.`,
        },
        {
          labelPrefix: "Propose reversible trial close",
          tactic: "trial-close",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `To address "${obj}" directly, ${c.toneStyle.closePrefix} run a 14-day checkpoint toward ${c.goal} with a clear exit criteria?`,
          buildReason: (c) =>
            `Lowers perceived risk with a reversible checkpoint while advancing ${c.goal} in ${c.tone} tone.`,
        },
      ];
    case "scope-stretch":
      return [
        {
          labelPrefix: "Clarify trade-off via take-away",
          tactic: "take-away",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `${c.toneStyle.acknowledge} on "${obj}". Adding extra scope means we would need to trim another deliverable to keep ${c.goal} on schedule for ${c.counterpart}.`,
          buildReason: (c) =>
            `Uses a calm ${c.toneStyle.descriptor} take-away so extra asks carry an explicit trade-off.`,
        },
        {
          labelPrefix: "Present two-option contrast",
          tactic: "contrast-frame",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `Given "${obj}", we can either keep the core package focused on ${c.goal} or add an optional phase-two add-on for ${c.counterpart}.`,
          buildReason: (c) =>
            `Protects core terms on ${c.goal} by separating extras into a clean second option.`,
        },
      ];
    case "conditional-interest":
      return [
        {
          labelPrefix: "Label condition & test close",
          tactic: "trial-close",
          likelihood: "likely",
          buildLine: (c, obj) =>
            `It sounds like if we solve "${obj}", ${c.counterpart} is ready to move forward on ${c.goal}. ${c.toneStyle.closePrefix} confirm the exact condition?`,
          buildReason: (c) =>
            `Isolates the single remaining condition in a ${c.tone} tone to convert interest into commitment.`,
        },
        {
          labelPrefix: "Offer bounded concession for yes",
          tactic: "small-concession",
          likelihood: "unlikely",
          buildLine: (c, obj) =>
            `If ${c.counterpart} can commit to ${c.goal} this week, I can adjust "${obj}" as a one-time accommodation.`,
          buildReason: (c) =>
            `Requires reciprocal commitment toward ${c.goal} before granting any concession.`,
        },
      ];
  }
}

function getLevel4Blueprints(
  l3Tactic: PersuasionTacticId
): [Level4Blueprint, Level4Blueprint] {
  return [
    {
      labelPrefix: "Cautious conditional opening",
      pattern: "conditional-interest",
      likelihood: "likely",
      buildLine: (c, obj) =>
        `That makes sense in principle for ${c.counterpart}, provided "${obj}" is documented clearly before we finalize ${c.goal}.`,
      buildReason: (c) =>
        `Counterpart signals openness after our ${l3Tactic} move, testing whether we can formalize terms in ${c.tone} tone.`,
    },
    {
      labelPrefix: "Secondary pushback on terms",
      pattern: l3Tactic === "evidence" ? "authority-defer" : "risk-aversion",
      likelihood: "unlikely",
      buildLine: (c, obj) =>
        `Even with that explanation on "${obj}", ${c.counterpart} still faces ${c.stakes}-stakes pressure around ${c.context} if ${c.goal} slips.`,
      buildReason: (c) =>
        `Counterpart voices a second-order concern tied to ${c.context}, requiring a steady ${c.tone} close or boundary.`,
    },
  ];
}

function getLevel5Blueprints(
  l4Pattern: CounterpartPatternId
): [Level5Blueprint, Level5Blueprint] {
  if (l4Pattern === "conditional-interest") {
    return [
      {
        labelPrefix: "Lock next step with trial close",
        tactic: "trial-close",
        likelihood: "likely",
        buildLine: (c, obj) =>
          `${c.toneStyle.closePrefix} put the agreed resolution for "${obj}" in writing today so ${c.counterpart} and I can launch ${c.goal}?`,
        buildReason: (c) =>
          `Converts conditional interest into a concrete, dated next step for ${c.goal} in ${c.tone} tone.`,
      },
      {
        labelPrefix: "Reinforce with measurable evidence",
        tactic: "evidence",
        likelihood: "unlikely",
        buildLine: (c, obj) =>
          `To give ${c.counterpart} full confidence on "${obj}", I will include a milestone scorecard tied directly to ${c.goal} in our ${c.context} plan.`,
        buildReason: (c) =>
          `Backs up the agreement with verifiable metrics so ${c.stakes}-stakes doubts do not resurface.`,
      },
    ];
  }
  return [
    {
      labelPrefix: "Bridge with bounded concession",
      tactic: "small-concession",
      likelihood: "likely",
      buildLine: (c, obj) =>
        `To resolve "${obj}" cleanly, I can include a 30-day review checkpoint for ${c.counterpart} as long as we start ${c.goal} on schedule.`,
      buildReason: (c) =>
        `Offers a low-cost safeguard in ${c.tone} tone to close the remaining gap on ${c.goal}.`,
    },
    {
      labelPrefix: "Hold respectful walk-away boundary",
      tactic: "walk-away",
      likelihood: "unlikely",
      buildLine: (c, obj) =>
        `${c.toneStyle.boundaryPrefix} protect ${c.goal} despite "${obj}". If that does not fit ${c.counterpart} right now, we can pause respectfully and revisit later.`,
      buildReason: (c) =>
        `Preserves leverage and ${c.stakes}-stakes integrity in ${c.tone} tone when minimum terms are at risk.`,
    },
  ];
}

/**
 * Generates a deterministic, populated 5-level dialogue tree from SetupInput.
 * For 3 objections, produces 1 -> 3 -> 6 -> 12 -> 24 = 46 nodes.
 */
export function generateDialogueTree(setup: SetupInput): DialogueTree {
  const goal = cleanText(setup.goal, "reach a mutually beneficial agreement", 90);
  const counterpart = cleanText(setup.counterpart, "your counterpart", 60);
  const context = cleanText(setup.context, "the upcoming discussion", 80);
  const tone: ConversationTone = setup.tone;
  const stakes: StakesLevel = setup.stakes;
  const toneStyle = TONE_STYLES[tone];

  const ctx: GenContext = {
    goal,
    counterpart,
    context,
    tone,
    toneStyle,
    stakes,
  };

  // Ensure at least 2 Level-2 branches even if user provides 0 or 1 objection.
  const rawObjections = setup.objections.filter((o) => o.text.trim().length > 0);
  const effectiveObjections: ExpectedObjection[] =
    rawObjections.length >= 2
      ? rawObjections
      : rawObjections.length === 1
        ? [
            rawObjections[0],
            {
              id: `${rawObjections[0].id}-comp`,
              text: `We need more time to align internally before committing to ${goal}`,
              patternHint: "timing-stall",
            },
          ]
        : [
            {
              id: "obj-default-1",
              text: `The cost or effort for ${goal} feels higher than expected`,
              patternHint: "cost-pushback",
            },
            {
              id: "obj-default-2",
              text: `The timing for ${context} does not fit our current schedule`,
              patternHint: "timing-stall",
            },
          ];

  const nodes: Record<string, DialogueNode> = {};
  const rootId = "node-1";

  const stakesClause = setup.stakesNote?.trim()
    ? ` (${cleanText(setup.stakesNote, "", 50)})`
    : "";

  const rootNode: DialogueNode = {
    id: rootId,
    parentId: null,
    level: 1,
    speaker: "me",
    label: `Open with ${tone} anchor on ${cleanText(goal, goal, 36)}`,
    line: `${toneStyle.opener} ${goal} with ${counterpart}, given ${context}.`,
    reason: `Sets a clear ${toneStyle.descriptor} anchor around ${goal} for ${stakes}-stakes${stakesClause} alignment.`,
    tacticId: stakes === "high" && tone === "formal" ? "contrast-frame" : "anchor",
    likelihood: "likely",
    collapsed: false,
    childrenIds: [],
  };
  nodes[rootId] = rootNode;

  effectiveObjections.forEach((obj, objIdx) => {
    const objText = cleanText(obj.text, "We have reservations about moving forward", 95);
    const pattern = classifyObjectionPattern(objText, objIdx, obj.patternHint);
    const l2Id = `node-2-${objIdx + 1}`;

    const l2Node: DialogueNode = {
      id: l2Id,
      parentId: rootId,
      level: 2,
      speaker: "them",
      label: `Objection ${objIdx + 1}: ${cleanText(objText, objText, 42)}`,
      line: `${counterpart} pushes back: "${objText}" (${tone} context: ${context}).`,
      reason: `Anticipates ${counterpart}'s ${pattern} pushback against ${goal} under ${stakes} stakes.`,
      tacticId: pattern,
      likelihood: objIdx < 2 ? "likely" : "unlikely",
      collapsed: false,
      sourceObjectionId: obj.id,
      childrenIds: [],
    };
    nodes[l2Id] = l2Node;
    rootNode.childrenIds.push(l2Id);

    const l3Blueprints = getLevel3Blueprints(pattern);
    l3Blueprints.forEach((l3Bp, l3Idx) => {
      const l3Id = `${l2Id}-${l3Idx + 1}`;
      const l3Node: DialogueNode = {
        id: l3Id,
        parentId: l2Id,
        level: 3,
        speaker: "me",
        label: l3Bp.labelPrefix,
        line: l3Bp.buildLine(ctx, objText),
        reason: l3Bp.buildReason(ctx, objText),
        tacticId: l3Bp.tactic,
        likelihood: l3Bp.likelihood,
        collapsed: false,
        sourceObjectionId: obj.id,
        childrenIds: [],
      };
      nodes[l3Id] = l3Node;
      l2Node.childrenIds.push(l3Id);

      const l4Blueprints = getLevel4Blueprints(l3Bp.tactic);
      l4Blueprints.forEach((l4Bp, l4Idx) => {
        const l4Id = `${l3Id}-${l4Idx + 1}`;
        const l4Node: DialogueNode = {
          id: l4Id,
          parentId: l3Id,
          level: 4,
          speaker: "them",
          label: l4Bp.labelPrefix,
          line: l4Bp.buildLine(ctx, objText),
          reason: l4Bp.buildReason(ctx, objText),
          tacticId: l4Bp.pattern,
          likelihood: l4Bp.likelihood,
          collapsed: false,
          sourceObjectionId: obj.id,
          childrenIds: [],
        };
        nodes[l4Id] = l4Node;
        l3Node.childrenIds.push(l4Id);

        const l5Blueprints = getLevel5Blueprints(l4Bp.pattern);
        l5Blueprints.forEach((l5Bp, l5Idx) => {
          const l5Id = `${l4Id}-${l5Idx + 1}`;
          const l5Node: DialogueNode = {
            id: l5Id,
            parentId: l4Id,
            level: 5,
            speaker: "me",
            label: l5Bp.labelPrefix,
            line: l5Bp.buildLine(ctx, objText),
            reason: l5Bp.buildReason(ctx, objText),
            tacticId: l5Bp.tactic,
            likelihood: l5Bp.likelihood,
            collapsed: false,
            sourceObjectionId: obj.id,
            childrenIds: [],
          };
          nodes[l5Id] = l5Node;
          l4Node.childrenIds.push(l5Id);
        });
      });
    });
  });

  return {
    rootId,
    nodes,
  };
}
