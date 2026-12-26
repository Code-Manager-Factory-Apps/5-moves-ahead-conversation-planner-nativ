import { useMemo, useState } from "react";
import type { ConversationPlan, DialogueNode, RehearsalRun, RehearsalStep } from "../domain/types.ts";

export type RehearsalMode = "likely" | "unrehearsed-first" | "challenge";

interface Props {
  plan: ConversationPlan;
  onComplete: (run: RehearsalRun) => void;
  onCancel: () => void;
  jumpToNodeId?: string;
}

const modeNames: Record<RehearsalMode, string> = {
  likely: "Likely path",
  "unrehearsed-first": "Unrehearsed first",
  challenge: "Challenge",
};

export function RehearsalView({ plan, onComplete, onCancel, jumpToNodeId }: Props) {
  const [mode, setMode] = useState<RehearsalMode>("likely");
  const startingNode = plan.tree.nodes[jumpToNodeId ?? plan.tree.rootId] ?? plan.tree.nodes[plan.tree.rootId];
  const [currentId, setCurrentId] = useState(startingNode.id);
  const [steps, setSteps] = useState<RehearsalStep[]>([{ nodeId: startingNode.id, level: startingNode.level, speaker: startingNode.speaker, tacticId: startingNode.tacticId, chosenAt: new Date().toISOString() }]);
  const [visited, setVisited] = useState<string[]>([startingNode.id]);
  const [startedAt] = useState(() => new Date().toISOString());

  const current = plan.tree.nodes[currentId];
  const rehearsed = useMemo(() => new Set(plan.rehearsalHistory.flatMap((run) => run.visitedNodeIds)), [plan.rehearsalHistory]);

  function record(node: DialogueNode) {
    setSteps((items) => [...items, { nodeId: node.id, level: node.level, speaker: node.speaker, tacticId: node.tacticId, chosenAt: new Date().toISOString() }]);
    setVisited((items) => items.includes(node.id) ? items : [...items, node.id]);
  }

  function finish() {
    const now = new Date().toISOString();
    onComplete({ id: `run-${Date.now()}`, planId: plan.id, startedAt, completedAt: now, maxLevelReached: Math.max(0, ...steps.map((step) => step.level)), steps, visitedNodeIds: visited });
  }

  function chooseBranch(children: DialogueNode[]) {
    if (!children.length) return;
    const candidates = [...children];
    let chosen: DialogueNode;
    if (mode === "unrehearsed-first") {
      chosen = candidates.find((node) => !rehearsed.has(node.id) && !visited.includes(node.id)) ?? candidates.find((node) => node.likelihood === "likely") ?? candidates[0];
    } else if (mode === "challenge") {
      chosen = candidates.find((node) => node.likelihood === "unlikely") ?? candidates[candidates.length - 1];
    } else {
      chosen = candidates.find((node) => node.likelihood === "likely") ?? candidates[0];
    }
    record(chosen);
    setCurrentId(chosen.id);
  }

  function continueAfterCounterpart() {
    chooseBranch(current.childrenIds.map((id) => plan.tree.nodes[id]).filter((node): node is DialogueNode => Boolean(node)));
  }

  if (!current) return <section><p>This branch is no longer in the plan.</p><button onClick={onCancel}>Return to plan</button></section>;

  const nextNodes = current.childrenIds.map((id) => plan.tree.nodes[id]).filter((node): node is DialogueNode => Boolean(node));
  const isCounterpart = current.speaker === "them";
  const atEnd = nextNodes.length === 0;
  return (
    <section className="rehearsal-view" aria-labelledby="rehearsal-title">
      <header className="rehearsal-header">
        <div><p className="eyebrow">Interactive rehearsal · Level {current.level}</p><h2 id="rehearsal-title">{isCounterpart ? "Counterpart says" : "Your move"}</h2></div>
        <button className="quiet-button" onClick={onCancel}>Exit rehearsal</button>
      </header>
      <div className="mode-picker"><label htmlFor="rehearsal-mode">Counterpart path</label><select id="rehearsal-mode" value={mode} onChange={(event) => setMode(event.target.value as RehearsalMode)}>{Object.entries(modeNames).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></div>
      <article className={`dialogue-card ${isCounterpart ? "counterpart" : "your-move"}`}>
        <span className="node-label">{current.label}</span><p className="dialogue-line">“{current.line}”</p><p className="node-reason">{current.reason}</p><span className="tactic-chip">{current.tacticId.replaceAll("-", " ")}</span>
      </article>
      <p className="rehearsal-guidance">{isCounterpart ? "Choose the response you would use in the conversation." : "The app will play a counterpart response using your chosen path mode."}</p>
      <div className="rehearsal-actions">
        {atEnd ? <button className="primary-button" onClick={finish}>Finish and see readiness</button> : !isCounterpart ? <button className="primary-button" onClick={continueAfterCounterpart}>Hear their response</button> : nextNodes.map((node) => <button className="choice-button" key={node.id} onClick={() => { record(node); setCurrentId(node.id); }}>{node.label}<small>{node.likelihood} · level {node.level}</small></button>)}
      </div>
      <footer className="rehearsal-progress"><span>{visited.length} moves practiced</span><span>Up to level 5 and beyond</span></footer>
    </section>
  );
}
