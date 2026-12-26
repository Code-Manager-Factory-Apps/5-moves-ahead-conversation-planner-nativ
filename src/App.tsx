import { useEffect, useMemo, useState } from "react";
import { SAMPLE_SCENARIO_PLAN } from "./domain/sampleScenario.ts";
import type { ConversationPlan, RehearsalRun } from "./domain/types.ts";
import { computeReadiness } from "./engine/readiness.ts";
import { ReadinessSummary } from "./components/ReadinessSummary.tsx";
import { RehearsalView } from "./components/RehearsalView.tsx";

const PLAN_KEY = "five-moves-ahead.plan.v1";

function loadPlan(): ConversationPlan {
  try {
    const raw = localStorage.getItem(PLAN_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as ConversationPlan;
      if (saved?.tree?.nodes && Array.isArray(saved.rehearsalHistory)) return saved;
    }
  } catch { /* Start from the built-in worked scenario if local data is unreadable. */ }
  return structuredClone(SAMPLE_SCENARIO_PLAN);
}

export default function App() {
  const [plan, setPlan] = useState<ConversationPlan>(loadPlan);
  const [showSummary, setShowSummary] = useState(false);
  const [practiceNodeId, setPracticeNodeId] = useState<string | undefined>();
  const summary = useMemo(() => computeReadiness(plan), [plan]);

  useEffect(() => {
    localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
  }, [plan]);

  function completeRun(run: RehearsalRun) {
    setPlan((current) => ({ ...current, updatedAt: new Date().toISOString(), rehearsalHistory: [...current.rehearsalHistory, run] }));
    setPracticeNodeId(undefined);
    setShowSummary(true);
  }

  function startFocusedPractice(nodeId?: string) {
    setPracticeNodeId(nodeId);
    setShowSummary(false);
  }

  const latestRun = plan.rehearsalHistory.at(-1);
  return <main className="app-shell">
    <style>{styles}</style>
    <header className="app-topbar"><a className="brand-mark" href="#home" aria-label="Five Moves Ahead home"><span>5</span></a><div className="plan-title"><span className="eyebrow">Conversation plan</span><h1>{plan.setup.title}</h1></div><span className="privacy-tag">On this device</span></header>
    <div className="app-content">
      <section className="plan-context"><div><span className="eyebrow">Your outcome</span><p>{plan.setup.goal}</p></div><span className="plan-tone">{plan.setup.tone} · {plan.setup.stakes} stakes</span></section>
      {showSummary ? <ReadinessSummary plan={plan} summary={summary} onPracticeBranch={startFocusedPractice} onRehearseAgain={() => startFocusedPractice()} /> : <RehearsalView plan={plan} onComplete={completeRun} onCancel={() => plan.rehearsalHistory.length ? setShowSummary(true) : setShowSummary(true)} jumpToNodeId={practiceNodeId} />}
      {latestRun && <p className="history-note">{plan.rehearsalHistory.length} rehearsal {plan.rehearsalHistory.length === 1 ? "run" : "runs"} saved · Last run {new Date(latestRun.completedAt ?? latestRun.startedAt).toLocaleString()}</p>}
    </div>
    <footer className="app-footer">Practice is based on your plan and its branches; it does not predict how a person will respond.</footer>
  </main>;
}

const styles = `
*{box-sizing:border-box}body{margin:0;background:#f4f5f8;color:#182132;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.app-shell{min-height:100vh}.app-topbar{height:82px;padding:0 clamp(20px,5vw,76px);display:flex;align-items:center;gap:15px;background:#fff;border-bottom:1px solid #e6e9ef}.brand-mark{width:39px;height:39px;border-radius:13px;background:#293b79;color:white;display:grid;place-items:center;text-decoration:none;font-weight:800;font-size:21px}.plan-title{min-width:0}.plan-title h1{font-size:16px;margin:2px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.eyebrow{text-transform:uppercase;letter-spacing:.11em;font-size:10px;font-weight:750;color:#788398;margin:0}.privacy-tag{margin-left:auto;font-size:12px;color:#537b68;background:#eaf5ee;border-radius:999px;padding:8px 12px}.app-content{max-width:880px;padding:35px 22px 24px;margin:auto}.plan-context{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;padding:18px 21px;margin-bottom:26px;background:#fff;border:1px solid #e8eaf0;border-radius:15px}.plan-context p{margin:6px 0 0;font-size:14px;line-height:1.55}.plan-tone{font-size:12px;text-transform:capitalize;color:#69758a;white-space:nowrap}.rehearsal-view,.readiness-summary{background:#fff;border:1px solid #e7eaf0;border-radius:19px;padding:clamp(20px,4vw,36px);box-shadow:0 12px 32px #2837590a}.rehearsal-header,.summary-heading,.list-heading{display:flex;justify-content:space-between;align-items:center;gap:15px}.rehearsal-header h2,.summary-heading h2{font-size:26px;letter-spacing:-.03em;margin:6px 0}.quiet-button{background:transparent;border:0;color:#6b7485;padding:10px;cursor:pointer}.mode-picker{display:flex;align-items:center;gap:10px;margin:19px 0 16px;font-size:12px;color:#69758a}.mode-picker select{border:1px solid #dfe3eb;border-radius:9px;padding:8px 11px;background:white;color:#26344d}.dialogue-card{border:1px solid #e4e8f0;border-left:4px solid #6475bb;background:#f8f9fc;padding:22px;border-radius:12px}.dialogue-card.counterpart{border-left-color:#d58b53;background:#fffaf6}.node-label{font-size:12px;font-weight:700;color:#56627a}.dialogue-line{font-size:19px;line-height:1.58;margin:12px 0 15px;color:#1c2739}.node-reason{font-size:13px;line-height:1.5;color:#6b7588}.tactic-chip{display:inline-block;text-transform:capitalize;font-size:11px;font-weight:650;color:#4f5f93;background:#e9edfb;border-radius:999px;padding:6px 10px}.rehearsal-guidance{font-size:13px;color:#707a8b;margin:18px 0 11px}.rehearsal-actions{display:grid;gap:10px}.primary-button,.choice-button{font:inherit;cursor:pointer;border-radius:10px;padding:12px 16px}.primary-button{background:#293b79;border:1px solid #293b79;color:white;font-weight:700}.choice-button{display:flex;flex-direction:column;align-items:flex-start;gap:5px;text-align:left;background:white;border:1px solid #dfe4ee;color:#27334b;font-weight:650}.choice-button:hover,.branch-link:hover{border-color:#7c8bc3;background:#f7f8fd}.choice-button small{color:#7b8495;font-weight:500;text-transform:capitalize}.rehearsal-progress{display:flex;justify-content:space-between;border-top:1px solid #edf0f4;margin-top:22px;padding-top:15px;color:#7a8495;font-size:11px}.summary-heading{margin-bottom:23px}.summary-heading>div>p:last-child{font-size:13px;color:#6f798b;margin:6px 0}.coverage-card{background:#f7f8fc;border-radius:13px;padding:18px 19px;margin-bottom:15px}.coverage-card>div:first-child{display:flex;justify-content:space-between;align-items:center}.metric-label{font-size:13px;color:#657086;font-weight:650}.coverage-card strong{font-size:27px;color:#293b79}.coverage-track{height:8px;border-radius:99px;background:#e1e5ef;margin:11px 0 8px;overflow:hidden}.coverage-track span{height:100%;display:block;background:#6377bc;border-radius:99px;transition:width .25s}.coverage-card p{font-size:11px;color:#7a8495;margin:0}.risk-card{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:18px 19px;border:1px solid #f1d6be;border-radius:13px;background:#fff9f3;margin-bottom:25px}.risk-label{font-size:10px;text-transform:uppercase;letter-spacing:.1em;color:#a55d2e;font-weight:750}.risk-card h3{margin:6px 0;font-size:16px}.risk-card p{margin:0;font-size:12px;line-height:1.5;color:#6f6259}.risk-action{border:0;background:#a95e32;color:white;font:inherit;font-size:12px;font-weight:700;padding:10px 12px;border-radius:9px;white-space:nowrap;cursor:pointer}.unrehearsed-list h3{font-size:16px;margin:0}.unrehearsed-list .list-heading p{font-size:12px;color:#788294;margin:5px 0 0}.count-pill{background:#eef0f6;color:#5a6680;font-size:11px;font-weight:700;padding:5px 9px;border-radius:999px}.unrehearsed-list ul{list-style:none;padding:0;margin:13px 0 0;border-top:1px solid #edf0f4}.unrehearsed-list li{border-bottom:1px solid #edf0f4}.branch-link{width:100%;display:flex;justify-content:space-between;align-items:center;gap:14px;text-align:left;background:white;border:1px solid transparent;border-radius:8px;color:#28334a;padding:12px 8px;cursor:pointer;font:inherit}.branch-link strong{display:block;font-size:12px}.branch-link small{display:block;font-size:10px;color:#80899a;text-transform:capitalize;margin-top:4px}.branch-link>span:last-child{color:#5064a0;font-size:11px;font-weight:700;white-space:nowrap}.all-rehearsed{font-size:13px;color:#578067;background:#edf7ef;padding:14px;border-radius:9px}.history-note{text-align:center;color:#818a99;font-size:11px;margin:17px}.app-footer{max-width:880px;margin:0 auto;padding:10px 22px 24px;color:#8991a0;font-size:11px;text-align:center}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}@media(max-width:600px){.app-topbar{height:70px;padding:0 16px}.privacy-tag{font-size:10px;padding:7px 9px}.app-content{padding:18px 13px}.plan-context{align-items:flex-start;flex-direction:column;gap:9px;padding:15px}.rehearsal-view,.readiness-summary{padding:20px 16px;border-radius:15px}.rehearsal-header h2,.summary-heading h2{font-size:22px}.summary-heading{align-items:flex-start;flex-direction:column}.summary-heading .primary-button{width:100%}.risk-card{align-items:flex-start;flex-direction:column}.risk-action{width:100%}.rehearsal-progress{font-size:10px}}
`;
