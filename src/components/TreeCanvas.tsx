import { useMemo, useRef, useState } from "react";
import type { DialogueNode, DialogueTree, TacticId } from "../domain/types.ts";
import { TreeNodeCard } from "./TreeNodeCard.tsx";

interface Props { tree: DialogueTree; selectedId?: string; onSelect: (node: DialogueNode) => void; onToggle: (node: DialogueNode) => void; onTactic: (id: TacticId) => void }
const CARD_W = 270, CARD_H = 205, STEP_X = 330, STEP_Y = 232;

export function TreeCanvas({ tree, selectedId, onSelect, onToggle, onTactic }: Props) {
  const [level, setLevel] = useState(0);
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => {
    const result: DialogueNode[] = [];
    const walk = (id: string) => {
      const node = tree.nodes[id]; if (!node) return;
      result.push(node);
      if (!node.collapsed) node.childrenIds.forEach(walk);
    };
    walk(tree.rootId);
    return result;
  }, [tree]);
  const levels = useMemo(() => Array.from({ length: Math.max(1, ...visible.map(n => n.level)) }, (_, i) => visible.filter(n => n.level === i + 1)), [visible]);
  const shown = level ? visible.filter(n => n.level === level) : visible;
  const positions = new Map<string, { x: number; y: number }>();
  levels.forEach((nodes, i) => nodes.forEach((node, j) => positions.set(node.id, { x: i * STEP_X + 18, y: j * STEP_Y + 18 })));
  const width = Math.max(900, levels.length * STEP_X + 40), height = Math.max(500, ...levels.map(n => n.length * STEP_Y + 40));
  const fit = () => { if (viewport.current) setZoom(Math.min(1, (viewport.current.clientWidth - 24) / width)); };
  return <section className="tree-area" aria-label="Interactive dialogue tree">
    <div className="tree-toolbar"><div><span className="eyebrow">YOUR CONVERSATION MAP</span><h2>Five moves ahead</h2><p>{visible.length} branches · {levels.length} levels · grounded in your plan</p></div>
      <div className="zoom-tools"><button onClick={() => setZoom(v => Math.max(.5, v - .1))} aria-label="Zoom out">−</button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(v => Math.min(1.3, v + .1))} aria-label="Zoom in">+</button><button onClick={fit}>Fit</button></div>
    </div>
    <nav className="level-nav" aria-label="Navigate tree level"><button className={!level ? "active" : ""} onClick={() => setLevel(0)}>All levels</button>{levels.map((nodes, i) => <button key={i} className={level === i + 1 ? "active" : ""} onClick={() => setLevel(i + 1)}>Move {i + 1}<small>{nodes.length}</small></button>)}</nav>
    <div className="tree-viewport" ref={viewport}>
      <div className="tree-surface" style={{ width, height, transform: `scale(${zoom})`, transformOrigin: "top left" }}>
        <svg className="tree-links" width={width} height={height} aria-hidden="true">{visible.map(node => {
          if (!node.parentId || (level && node.level !== level)) return null;
          const a = positions.get(node.parentId), b = positions.get(node.id); if (!a || !b) return null;
          const x1 = a.x + CARD_W, y1 = a.y + CARD_H / 2, x2 = b.x, y2 = b.y + CARD_H / 2;
          return <path key={node.id} d={`M ${x1} ${y1} C ${x1 + 34} ${y1}, ${x2 - 34} ${y2}, ${x2} ${y2}`} className={`link ${node.likelihood}`} />;
        })}</svg>
        {shown.map(node => { const p = positions.get(node.id)!; return <div key={node.id} className="tree-node-position" style={{ left: p.x, top: p.y }}><TreeNodeCard node={node} selected={selectedId === node.id} onSelect={onSelect} onToggle={onToggle} onTactic={onTactic} /></div>; })}
      </div>
    </div>
    <div className="tree-legend"><span><i className="dot likely"/> Likely route</span><span><i className="dot unlikely"/> Less likely route</span><span>↕ Choose a move above to edit its line and branches</span></div>
  </section>;
}
