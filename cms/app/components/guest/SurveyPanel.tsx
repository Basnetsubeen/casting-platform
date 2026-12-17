"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";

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
  return <section>
    <h2>Guest survey</h2>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading survey…</p>}
    {data && <>
      <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <p><input className="input" aria-label="Survey title" placeholder="Survey title" maxLength={80} value={title} onChange={e => setTitle(e.target.value)} /></p>
        {questions.map((q, i) => <p key={i} style={{ display: "flex", gap: 8 }}>
          <input className="input" style={{ flex: 1 }} aria-label={"Question " + (i + 1)} placeholder={"Question " + (i + 1)} maxLength={120} value={q} onChange={e => setQ(i, e.target.value)} />
          {questions.length > 1 && <button type="button" className="btn" aria-label={"Remove question " + (i + 1)} onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))}>Remove</button>}
        </p>)}
        {questions.length < 5 && <p><button type="button" className="btn" onClick={() => setQuestions(qs => [...qs, ""])}>Add question</button></p>}
        <p><label><input type="checkbox" checked={isActive} onChange={e => setActive(e.target.checked)} /> Survey is on</label></p>
        <p>Changing the questions starts a new survey; earlier answers stay with the old one.</p>
        <button className="btn" disabled={busy || !valid}>Save survey</button>
        {saved && <span role="status"> Saved.</span>}
      </form>
      <h3>Results</h3>
      {!data.survey ? <p>No survey yet.</p> : <>
        <p>{data.results.responses} {data.results.responses === 1 ? "response" : "responses"} (last 30 days)</p>
        <ul>{data.survey.questions.map((q, i) => {
          const a = data.results.averages[i];
          return <li key={i}>{q}: {a == null ? "No answers yet" : "Average " + a.toFixed(1) + " / 5"}</li>;
        })}</ul>
      </>}
    </>}
  </section>;
}
