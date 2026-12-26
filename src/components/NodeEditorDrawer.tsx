import { useEffect, useState } from "react";
import type { BranchLikelihood, DialogueNode, DialogueTree, TacticId } from "../domain/types.ts";
import { ALL_TACTICS } from "../domain/tactics.ts";
import { addChildBranch, pruneBranch, updateNode } from "../engine/treeOperations.ts";

interface Props { node: DialogueNode | null; tree: DialogueTree; onChange: (tree: DialogueTree) => void; onClose: () => void }
export function NodeEditorDrawer({ node, tree, onChange, onClose }: Props) {
  const [label, setLabel] = useState(""), [line, setLine] = useState(""), [reason, setReason] = useState(""), [tacticId, setTacticId] = useState<TacticId>("reframe"), [likelihood, setLikelihood] = useState<BranchLikelihood>("likely");
  const [adding, setAdding] = useState(false), [newLabel, setNewLabel] = useState(""), [newLine, setNewLine] = useState(""), [newReason, setNewReason] = useState("");
  useEffect(() => { if (!node) return; setLabel(node.label); setLine(node.line); setReason(node.reason); setTacticId(node.tacticId); setLikelihood(node.likelihood); setAdding(false); }, [node]);
  if (!node) return null;
  const save = () => { try { onChange(updateNode(tree, node.id, { label, line, reason, tacticId, likelihood })); } catch (error) { window.alert(error instanceof Error ? error.message : "Could not save this move."); } };
  const add = () => { try { onChange(addChildBranch(tree, node.id, { label: newLabel, line: newLine, reason: newReason, tacticId: node.speaker === "me" ? "conditional-interest" : "acknowledge-and-pivot" })); setAdding(false); setNewLabel(""); setNewLine(""); setNewReason(""); } catch (error) { window.alert(error instanceof Error ? error.message : "Could not add this branch."); } };
  const remove = () => { if (node.parentId && window.confirm("Delete this branch and all of its descendants?")) { onChange(pruneBranch(tree, node.id)); onClose(); } };
  return <><button className="drawer-scrim" aria-label="Close editor" onClick={onClose}/><aside className="editor-drawer" aria-label="Edit dialogue move"><header><div><span className="eyebrow">MOVE {node.level} · {node.speaker === "me" ? "YOUR LINE" : "THEIR RESPONSE"}</span><h2>Edit branch</h2></div><button className="icon-button" onClick={onClose} aria-label="Close">×</button></header>
    <label>Branch name<input value={label} onChange={e => setLabel(e.target.value)} onBlur={save} /></label>
    <label>Suggested line<textarea rows={4} value={line} onChange={e => setLine(e.target.value)} onBlur={save}/></label>
    <label>Why this works<textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} onBlur={save}/></label>
    <label>Tactic<select value={tacticId} onChange={e => { setTacticId(e.target.value as TacticId); try { onChange(updateNode(tree, node.id, { tacticId: e.target.value as TacticId })); } catch { /* selection is constrained to known tactics */ } }}>{ALL_TACTICS.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
    <div className="field-label">Likelihood</div><div className="choice-row">{(["likely", "neutral", "unlikely"] as const).map(value => <button key={value} className={likelihood === value ? "chosen" : ""} onClick={() => { setLikelihood(value); onChange(updateNode(tree, node.id, { likelihood: value })); }}>{value}</button>)}</div>
    <div className="drawer-actions"><button className="secondary" onClick={() => setAdding(v => !v)}>{adding ? "Cancel branch" : "+ Add child branch"}</button>{node.parentId && <button className="danger" onClick={remove}>Delete branch</button>}</div>
    {adding && <div className="add-branch"><h3>New response branch</h3><label>Branch name<input value={newLabel} onChange={e => setNewLabel(e.target.value)}/></label><label>Line<textarea rows={3} value={newLine} onChange={e => setNewLine(e.target.value)}/></label><label>Reason<input value={newReason} onChange={e => setNewReason(e.target.value)}/></label><button className="primary" disabled={!newLabel.trim() || !newLine.trim() || !newReason.trim()} onClick={add}>Add branch</button></div>}
    <p className="autosave-note">Changes save to this device as you edit.</p>
  </aside></>;
}
