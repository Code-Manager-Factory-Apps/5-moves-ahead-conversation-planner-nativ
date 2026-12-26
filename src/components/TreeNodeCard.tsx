import type { DialogueNode } from "../domain/types.ts";
import { getTacticById } from "../domain/tactics.ts";

interface Props {
  node: DialogueNode;
  selected?: boolean;
  onSelect: (node: DialogueNode) => void;
  onToggle: (node: DialogueNode) => void;
  onTactic: (id: DialogueNode["tacticId"]) => void;
}

export function TreeNodeCard({ node, selected, onSelect, onToggle, onTactic }: Props) {
  const tactic = getTacticById(node.tacticId);
  return (
    <article className={`tree-card ${node.likelihood} ${selected ? "selected" : ""}`} aria-label={`Level ${node.level}, ${node.speaker === "me" ? "your move" : "their response"}: ${node.label}`}>
      <button className="card-main" onClick={() => onSelect(node)}>
        <span className="card-meta"><span>MOVE {node.level}</span><span>{node.speaker === "me" ? "YOUR LINE" : "THEIR RESPONSE"}</span></span>
        <strong>{node.label}</strong>
        <span className="card-line">“{node.line}”</span>
        <span className="card-reason">{node.reason}</span>
      </button>
      <div className="card-foot">
        <button className={`tactic-pill ${tactic.colorToken}`} onClick={() => onTactic(node.tacticId)} aria-label={`Learn about ${tactic.name}`}>{tactic.name}<span aria-hidden="true"> ↗</span></button>
        <span className={`likelihood ${node.likelihood}`}>{node.likelihood}</span>
        {node.childrenIds.length > 0 && <button className="collapse-btn" onClick={() => onToggle(node)} aria-label={`${node.collapsed ? "Expand" : "Collapse"} ${node.label}`}>{node.collapsed ? "+" : "−"} <small>{node.childrenIds.length}</small></button>}
      </div>
    </article>
  );
}
