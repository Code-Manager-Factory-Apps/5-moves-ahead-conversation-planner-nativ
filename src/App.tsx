import { useEffect, useMemo, useState } from "react";
import type { ConversationPlan, DialogueNode, SetupInput } from "./domain/types.ts";
import { SAMPLE_SCENARIO_PLAN } from "./domain/sampleScenario.ts";
import { TACTIC_BY_ID } from "./domain/tactics.ts";
import { AppShell } from "./components/AppShell.tsx";
import { PlanList } from "./components/PlanList.tsx";
import { SetupForm } from "./components/SetupForm.tsx";

const STORAGE_KEY = "five-moves-ahead.plans.v1";
const readPlans = (): ConversationPlan[] => {
  try { const raw = localStorage.getItem(STORAGE_KEY); return raw ? JSON.parse(raw) as ConversationPlan[] : [SAMPLE_SCENARIO_PLAN]; }
  catch { return [SAMPLE_SCENARIO_PLAN]; }
};
const id = () => globalThis.crypto?.randomUUID?.() ?? `plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function buildTree(input: SetupInput): ConversationPlan {
  const nodes: Record<string, DialogueNode> = {};
  let serial = 0;
  const make = (parentId: string | null, level: number, speaker: "me" | "them", label: string, line: string, reason: string, tacticId: DialogueNode["tacticId"], sourceObjectionId?: string): DialogueNode => {
    const nodeId = `n-${++serial}`;
    const node: DialogueNode = { id: nodeId, parentId, level, speaker, label, line, reason, tacticId, likelihood: "likely", ...(sourceObjectionId ? { sourceObjectionId } : {}), childrenIds: [] };
    nodes[nodeId] = node; return node;
  };
  const root = make(null, 1, "me", "Open with the outcome you want", `I’d like to discuss ${input.goal}. Given ${input.context || "what we have been working through"}, can we find a practical path that works for both of us?`, "States your goal plainly and invites a useful conversation in the tone you chose.", "anchor");
  const objections = input.objections.length ? input.objections : [{ id: id(), text: "I need more time to think this through." }];
  objections.forEach((objection, index) => {
    const them = make(root.id, 2, "them", objection.text, `“${objection.text}”`, "Keeps the branch grounded in an objection you entered.", index % 2 ? "risk-aversion" : "cost-pushback", objection.id);
    root.childrenIds.push(them.id);
    const responses = [
      ["Acknowledge, then clarify", `I hear that ${objection.text.toLowerCase()} What part matters most to resolve first?`, "Shows you heard the concern and finds its practical constraint.", "acknowledge-and-pivot"],
      ["Offer a concrete option", `Would it help if we considered a smaller first step toward ${input.goal}?`, "Makes progress easier to evaluate without asking for an immediate all-or-nothing decision.", "contrast-frame"],
    ] as const;
    responses.forEach(([label, line, reason, tactic], responseIndex) => {
      const me = make(them.id, 3, "me", label, line, reason, tactic);
      them.childrenIds.push(me.id);
      ["Ask for specifics", "Name a next step"].forEach((leafLabel, leafIndex) => {
        const reply = make(me.id, 4, "them", leafLabel, leafIndex ? "That sounds workable. What would you suggest we do next?" : "I’d need to understand the timing and what that would involve.", "Surfaces a concrete condition so you can respond to what is actually needed.", leafIndex ? "conditional-interest" : "timing-stall");
        me.childrenIds.push(reply.id);
        const finish = make(reply.id, 5, "me", responseIndex ? "Check the fit" : "Agree a clear follow-up", responseIndex ? `If we can address that, would ${input.goal} feel workable?` : "Let’s agree who will do what next, and when we will check in.", "Turns the conversation into a specific, low-pressure next step.", responseIndex ? "trial-close" : "evidence");
        reply.childrenIds.push(finish.id);
      });
    });
  });
  const stamp = new Date().toISOString();
  return { id: id(), schemaVersion: 1, createdAt: stamp, updatedAt: stamp, setup: input, tree: { rootId: root.id, nodes }, rehearsalHistory: [] };
}

export default function App() {
  const [plans, setPlans] = useState<ConversationPlan[]>(readPlans);
  const [activeId, setActiveId] = useState(plans[0]?.id ?? "");
  const [view, setView] = useState<"plans" | "setup" | "workspace">("plans");
  const active = plans.find((plan) => plan.id === activeId) ?? null;
  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(plans)); }, [plans]);
  const levelCount = useMemo(() => active ? Math.max(...Object.values(active.tree.nodes).map((node) => node.level)) : 0, [active]);
  const save = (plan: ConversationPlan) => { setPlans((current) => [plan, ...current]); setActiveId(plan.id); setView("workspace"); };
  const open = (plan: ConversationPlan) => { setActiveId(plan.id); setView("workspace"); };
  const duplicate = (plan: ConversationPlan) => { const copy = { ...plan, id: id(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), isSample: false, setup: { ...plan.setup, title: `${plan.setup.title} — copy` }, tree: { rootId: plan.tree.rootId, nodes: Object.fromEntries(Object.entries(plan.tree.nodes).map(([key, node]) => [key, { ...node, childrenIds: [...node.childrenIds] }])) }, rehearsalHistory: [] }; setPlans((current) => [copy, ...current]); };
  const remove = (plan: ConversationPlan) => { setPlans((current) => current.filter((entry) => entry.id !== plan.id)); if (activeId === plan.id) { setActiveId(""); setView("plans"); } };
  const sample = () => { const copy = { ...SAMPLE_SCENARIO_PLAN, id: id(), setup: { ...SAMPLE_SCENARIO_PLAN.setup }, rehearsalHistory: [], isSample: false }; setPlans((current) => [copy, ...current]); setActiveId(copy.id); setView("workspace"); };
  return <AppShell activeView={view} onNavigate={setView}>
    {view === "plans" && <PlanList plans={plans} activeId={activeId} onOpen={open} onCreate={() => setView("setup")} onDuplicate={duplicate} onDelete={remove} onSample={sample} />}
    {view === "setup" && <SetupForm onCancel={() => setView("plans")} onSubmit={(input) => save(buildTree(input))} />}
    {view === "workspace" && active && <section className="workspace">
      <header className="workspace-head"><div><span className="eyebrow">YOUR CONVERSATION MAP</span><h1>{active.setup.title}</h1><p>{active.setup.counterpart || "Conversation plan"} · {active.setup.stakes} stakes</p></div><button className="button button-primary" onClick={() => setView("setup")}>＋ New plan</button></header>
      <div className="workspace-grid"><aside className="workspace-summary"><span className="summary-icon">↗</span><h2>Five moves ahead</h2><p>{active.setup.goal}</p><dl><div><dt>Moves mapped</dt><dd>{levelCount} levels</dd></div><div><dt>Expected objections</dt><dd>{active.setup.objections.length}</dd></div><div><dt>Conversation tone</dt><dd>{active.setup.tone}</dd></div></dl><div className="notice compact"><span>ⓘ</span><p>Suggestions come from the tactic library and what you entered. They do not predict how a person will behave.</p></div></aside>
      <section className="tree-panel"><div className="panel-heading"><div><span className="eyebrow">BRANCHING PLAN</span><h2>Start with your opening</h2></div><span className="level-pill">{levelCount} levels</span></div><div className="tree-list">{Object.values(active.tree.nodes).filter((node) => node.level <= 2).map((node) => <article className={`tree-card level-${node.level}`} key={node.id}><div className="tree-card-top"><span className="speaker-label">{node.speaker === "me" ? "YOUR MOVE" : "POSSIBLE RESPONSE"}</span><span className="tactic-tag">{TACTIC_BY_ID[node.tacticId].name}</span></div><h3>{node.label}</h3><p className="node-line">{node.line}</p><p className="node-reason">{node.reason}</p>{node.childrenIds.length > 0 && <span className="branch-count">{node.childrenIds.length} paths continue ↓</span>}</article>)}</div><div className="tree-footer">Showing the opening and first responses · {Object.keys(active.tree.nodes).length} moves prepared</div></section></div>
    </section>}
  </AppShell>;
}
