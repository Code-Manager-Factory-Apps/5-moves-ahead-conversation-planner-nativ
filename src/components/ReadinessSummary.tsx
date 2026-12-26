import type { ConversationPlan, ReadinessSummary as ReadinessData } from "../domain/types.ts";

interface Props {
  plan: ConversationPlan;
  summary: ReadinessData;
  onPracticeBranch: (nodeId: string) => void;
  onRehearseAgain: () => void;
}

export function ReadinessSummary({ plan, summary, onPracticeBranch, onRehearseAgain }: Props) {
  const branches = summary.unrehearsedBranchIds.map((id) => plan.tree.nodes[id]).filter(Boolean);
  const risky = summary.riskiestUnansweredObjection;
  return (
    <section className="readiness-summary" aria-labelledby="readiness-title">
      <header className="summary-heading"><div><p className="eyebrow">Rehearsal complete</p><h2 id="readiness-title">Readiness summary</h2><p>Your practice history is saved with this plan.</p></div><button className="primary-button" onClick={onRehearseAgain}>Run another rehearsal</button></header>
      <div className="coverage-card"><div><span className="metric-label">Branch coverage</span><strong>{summary.coveragePercent}%</strong></div><div className="coverage-track" role="progressbar" aria-label="Branch coverage" aria-valuenow={summary.coveragePercent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${summary.coveragePercent}%` }} /></div><p>{summary.rehearsedNodeCount} of {summary.totalNodes} branches practiced · deepest level {summary.maxLevelReached}</p></div>
      {risky && <article className="risk-card"><div><span className="risk-label">Riskiest unanswered objection</span><h3>{risky.label}</h3><p>“{risky.line}”</p></div><button className="risk-action" onClick={() => onPracticeBranch(risky.nodeId)}>Practice this objection <span aria-hidden="true">→</span></button></article>}
      <section className="unrehearsed-list"><div className="list-heading"><div><h3>Unrehearsed branches</h3><p>Choose any branch to jump into a focused practice run.</p></div><span className="count-pill">{branches.length}</span></div>
        {branches.length ? <ul>{branches.map((node) => <li key={node.id}><button className="branch-link" onClick={() => onPracticeBranch(node.id)}><span><strong>{node.label}</strong><small>Level {node.level} · {node.speaker === "them" ? "Counterpart" : "Your move"} · {node.likelihood}</small></span><span aria-hidden="true">Practice →</span></button></li>)}</ul> : <p className="all-rehearsed">Every branch has been practiced.</p>}
      </section>
    </section>
  );
}
