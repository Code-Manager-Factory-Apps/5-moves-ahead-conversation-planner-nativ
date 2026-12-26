import type {
  CounterpartPatternId,
  PersuasionTacticId,
  TacticDefinition,
  TacticId,
} from "./types.ts";

/**
 * 100% original persuasion and negotiation tactics for user moves.
 */
export const PERSUASION_TACTICS: readonly TacticDefinition[] = [
  {
    id: "anchor",
    name: "Anchor",
    category: "persuasion",
    colorToken: "indigo",
    plainDefinition:
      "Put a clear, well-reasoned number, scope, or standard on the table early so the rest of the talk revolves around a realistic benchmark.",
    whenToUse:
      "Use at the start of a pricing, timeline, or scope discussion before the other person sets a lower or looser baseline.",
    watchOutFor:
      "An anchor without a short rationale sounds arbitrary and triggers immediate pushback instead of discussion.",
  },
  {
    id: "reframe",
    name: "Reframe",
    category: "persuasion",
    colorToken: "teal",
    plainDefinition:
      "Shift attention from a narrow sticking point (like sticker price or effort) to the larger outcome, risk avoided, or total cost of delay.",
    whenToUse:
      "Use when the other person fixates on a single line item and misses what they gain or protect by moving forward.",
    watchOutFor:
      "Do not dismiss their concern as trivial; connect the new frame directly to something they already care about.",
  },
  {
    id: "acknowledge-and-pivot",
    name: "Acknowledge & Pivot",
    category: "persuasion",
    colorToken: "amber",
    plainDefinition:
      "Show you heard their objection clearly without agreeing to surrender your goal, then steer toward a practical question or next option.",
    whenToUse:
      "Use when tension rises or an objection is partially true, and arguing head-on would only harden their stance.",
    watchOutFor:
      "Avoid saying 'but' right after validating; use 'and' or a clean question so the acknowledgment feels genuine.",
  },
  {
    id: "evidence",
    name: "Evidence",
    category: "persuasion",
    colorToken: "emerald",
    plainDefinition:
      "Back up your point with a concrete fact, past result, benchmark, or observable metric rather than opinion or urgency.",
    whenToUse:
      "Use when the other side doubts feasibility, questions your value, or needs proof they can repeat to a stakeholder.",
    watchOutFor:
      "One specific, relevant example beats five vague claims; never overload a tense moment with a wall of data.",
  },
  {
    id: "small-concession",
    name: "Small Concession",
    category: "persuasion",
    colorToken: "sky",
    plainDefinition:
      "Offer a bounded, low-cost adjustment on your side in explicit exchange for a concrete step toward your goal.",
    whenToUse:
      "Use after an impasse when a modest tweak (payment timing, phased start, or reporting cadence) can unlock agreement.",
    watchOutFor:
      "Never give away a concession for free; always pair it with a clear 'if we do X, can we lock in Y?' trade.",
  },
  {
    id: "trial-close",
    name: "Trial Close",
    category: "persuasion",
    colorToken: "violet",
    plainDefinition:
      "Test whether the other person is ready for a small, reversible commitment without forcing a final all-or-nothing decision.",
    whenToUse:
      "Use once objections are addressed and you want to check alignment on next steps, dates, or a pilot scope.",
    watchOutFor:
      "If they hesitate on the trial close, treat it as diagnostic information rather than pushing harder.",
  },
  {
    id: "take-away",
    name: "Take-Away",
    category: "persuasion",
    colorToken: "rose",
    plainDefinition:
      "Calmly explain which deliverable, priority slot, or extra service drops off if budget or constraints stay fixed.",
    whenToUse:
      "Use when the other person wants full scope at a reduced rate or asks for extras without adjusting terms.",
    watchOutFor:
      "Keep your tone matter-of-fact and collaborative—never sound punitive or sarcastic.",
  },
  {
    id: "walk-away",
    name: "Walk-Away",
    category: "persuasion",
    colorToken: "slate",
    plainDefinition:
      "State your minimum boundary clearly and respectfully offer to pause or part ways if that floor cannot be met.",
    whenToUse:
      "Use only when concessions would make the agreement unsustainable and you are genuinely prepared to step back.",
    watchOutFor:
      "Never bluff a walk-away; an empty threat destroys credibility if you later cave.",
  },
  {
    id: "mirror-and-label",
    name: "Mirror & Label",
    category: "persuasion",
    colorToken: "orange",
    plainDefinition:
      "Repeat their key phrase or name the underlying concern ('It sounds like predictability matters most here') so they clarify what is really blocking them.",
    whenToUse:
      "Use when an objection feels vague, guarded, or emotional and you need the real constraint before proposing a fix.",
    watchOutFor:
      "Keep labels tentative ('It seems like...') and leave a pause afterward so they fill in the details.",
  },
  {
    id: "contrast-frame",
    name: "Contrast Frame",
    category: "persuasion",
    colorToken: "cyan",
    plainDefinition:
      "Present two or three clearly structured options side by side so your recommended path looks balanced, transparent, and lower risk.",
    whenToUse:
      "Use when a single take-it-or-leave-it proposal invites a flat 'no' and you want them choosing how to proceed, not whether to.",
    watchOutFor:
      "Make every option genuinely viable for you; a fake decoy option erodes trust fast.",
  },
] as const;

/**
 * Common counterpart move patterns used to tag likely responses and objections.
 */
export const COUNTERPART_PATTERNS: readonly TacticDefinition[] = [
  {
    id: "cost-pushback",
    name: "Budget / Cost Pushback",
    category: "counterpart",
    colorToken: "rose",
    plainDefinition:
      "The other side objects to price, fee increase, or resource cost, often citing budget caps or competing priorities.",
    whenToUse:
      "Tag counterpart branches that challenge rate, budget, or total spend.",
    watchOutFor:
      "Cost pushback often masks uncertainty about value or internal approval—probe before discounting.",
  },
  {
    id: "timing-stall",
    name: "Timing / Delay Stall",
    category: "counterpart",
    colorToken: "amber",
    plainDefinition:
      "The other side asks to revisit later, wait for next quarter, or slow down without committing to a concrete date.",
    whenToUse:
      "Tag counterpart branches that postpone action or defer a decision indefinitely.",
    watchOutFor:
      "An open-ended delay usually kills momentum unless you anchor a specific follow-up milestone.",
  },
  {
    id: "authority-defer",
    name: "Authority Deferral",
    category: "counterpart",
    colorToken: "slate",
    plainDefinition:
      "The other side says they need sign-off from finance, leadership, a partner, or a committee before agreeing.",
    whenToUse:
      "Tag counterpart branches where the person in the room cannot or will not decide alone.",
    watchOutFor:
      "Equip them with concise evidence and a clear summary they can carry to the decision-maker.",
  },
  {
    id: "risk-aversion",
    name: "Risk / Change Aversion",
    category: "counterpart",
    colorToken: "orange",
    plainDefinition:
      "The other side worries that changing terms, switching approaches, or committing now could backfire or disrupt current work.",
    whenToUse:
      "Tag counterpart branches driven by fear of disruption, precedent, or accountability.",
    watchOutFor:
      "Reduce perceived downside with a phased trial, clear guardrails, or past proof.",
  },
  {
    id: "scope-stretch",
    name: "Scope / Terms Stretch",
    category: "counterpart",
    colorToken: "indigo",
    plainDefinition:
      "The other side accepts the general idea but tries to fold extra deliverables, faster turnaround, or looser rules into the same terms.",
    whenToUse:
      "Tag counterpart branches that ask for more while keeping their commitment flat.",
    watchOutFor:
      "Unchecked scope stretch erodes your outcome; pair any addition with a trade-off or take-away.",
  },
  {
    id: "conditional-interest",
    name: "Conditional Opening",
    category: "counterpart",
    colorToken: "emerald",
    plainDefinition:
      "The other side signals willingness to move forward if one specific condition, safeguard, or milestone is clarified.",
    whenToUse:
      "Tag counterpart branches where they lean toward yes and name what would close the gap.",
    watchOutFor:
      "Move promptly to a trial close or small concession while momentum is constructive.",
  },
] as const;

export const ALL_TACTICS: readonly TacticDefinition[] = [
  ...PERSUASION_TACTICS,
  ...COUNTERPART_PATTERNS,
];

export const TACTIC_BY_ID: Readonly<Record<TacticId, TacticDefinition>> =
  ALL_TACTICS.reduce(
    (acc, tactic) => {
      acc[tactic.id] = tactic;
      return acc;
    },
    {} as Record<TacticId, TacticDefinition>
  );

export function getTacticById(id: TacticId): TacticDefinition {
  return TACTIC_BY_ID[id];
}

export function isValidTacticId(value: string): value is TacticId {
  return Object.prototype.hasOwnProperty.call(TACTIC_BY_ID, value);
}

export function isPersuasionTacticId(value: string): value is PersuasionTacticId {
  return PERSUASION_TACTICS.some((tactic) => tactic.id === value);
}

export function isCounterpartPatternId(
  value: string
): value is CounterpartPatternId {
  return COUNTERPART_PATTERNS.some((tactic) => tactic.id === value);
}
