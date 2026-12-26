import { useState } from "react";
import type { TacticId } from "../domain/types.ts";
import { ALL_TACTICS, getTacticById } from "../domain/tactics.ts";

interface Props { initialTactic?: TacticId; onClose?: () => void; embedded?: boolean }
export function TacticLibraryView({ initialTactic, onClose, embedded = false }: Props) {
  const [active, setActive] = useState<TacticId>(initialTactic ?? "anchor");
  const selected = getTacticById(active);
  return <section className={`tactic-library ${embedded ? "embedded" : ""}`} aria-label="Tactic library">
    <header><div><span className="eyebrow">FIELD GUIDE</span><h2>Tactic library</h2></div>{onClose && <button className="icon-button" onClick={onClose} aria-label="Close tactic library">×</button>}</header>
    <p className="library-intro">Clear, practical moves for a more prepared conversation.</p>
    <div className="tactic-browser"><nav className="tactic-list" aria-label="Tactics">{ALL_TACTICS.map(t => <button key={t.id} onClick={() => setActive(t.id)} className={active === t.id ? "active" : ""}><i className={`tactic-swatch ${t.colorToken}`}/><span>{t.name}</span><b>›</b></button>)}</nav>
      <article className="tactic-detail"><span className="eyebrow">{selected.category === "persuasion" ? "YOUR MOVE" : "COUNTERPART PATTERN"}</span><h3>{selected.name}</h3><p>{selected.plainDefinition}</p><h4>When to use it</h4><p>{selected.whenToUse}</p><h4>Keep in mind</h4><p>{selected.watchOutFor}</p></article></div>
  </section>;
}
