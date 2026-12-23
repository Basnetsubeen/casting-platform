"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { Panel, Table, Text, Tick } from "../gateway/kit";

type Data = {
  survey: { id: string; title: string; questions: string[]; isActive: boolean } | null;
  results: { responses: number; averages: (number | null)[] };
};

export default function SurveyPanel({ token }: { token: string }) {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [title, setTitle] = useState("");
  const [questions, setQuestions] = useState<string[]>([""]);
  const [isActive, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    api<Data>(token, "/api/ops/survey")
      .then(d => {
        if (!live) return;
        setData(d);
        setError("");
        if (d.survey) { setTitle(d.survey.title); setQuestions(d.survey.questions); setActive(d.survey.isActive); }
      })
      .catch(e => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [token, revision]);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await api(token, "/api/ops/survey", { method: "PUT", body: { title: title.trim(), questions: questions.map(q => q.trim()), isActive } });
      setSaved(true);
      refresh(v => v + 1);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const setQ = (i: number, v: string) => setQuestions(qs => qs.map((q, j) => j === i ? v : q));
  const valid = title.trim() && questions.every(q => q.trim());
  if (!data) return <Panel title="Questions"><div className="empty">{error ? <p role="alert">{error}</p> : "Loading survey…"}</div></Panel>;
  return <>
    <Panel title="Questions" note="Up to five, each answered from 1 to 5. Changing them starts a new survey; earlier answers stay with the old one.">
      <form className="cx-pad" onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="form-grid">
          <Text label="Survey title" wide value={title} onChange={v => setTitle(v.slice(0, 80))} />
          {questions.map((q, i) => <div key={i} className="cx-line span-2"><Text label={"Question " + (i + 1)} value={q} onChange={v => setQ(i, v.slice(0, 120))} />
            {questions.length > 1 && <button type="button" className="btn" aria-label={"Remove question " + (i + 1)} onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))}>Remove</button>}</div>)}
          <Tick label="Show the survey to guests" checked={isActive} onChange={setActive} />
        </div>
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="cx-actions">{questions.length < 5 && <button type="button" className="btn" onClick={() => setQuestions(qs => [...qs, ""])}>Add question</button>}<span className="cx-grow" />{saved && <span className="muted" role="status">Saved.</span>}
          <button className="btn btn-primary" disabled={busy || !valid}>Save survey</button></div>
      </form>
    </Panel>
    <Panel title="Answers" note={"Last 30 days · " + data.results.responses + (data.results.responses === 1 ? " response" : " responses")}>
      <Table head={["Question", "Average"]} empty="No survey yet.">{(data.survey?.questions ?? []).map((q, i) => { const a = data.results.averages[i]; return <tr key={i} style={{ cursor: "default" }}><td style={{ whiteSpace: "normal" }}>{q}</td><td>{a == null ? "No answers yet" : <strong>{a.toFixed(1)} of 5</strong>}</td></tr>; })}</Table>
    </Panel>
  </>;
}
