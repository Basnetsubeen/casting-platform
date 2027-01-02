"use client";

import { usePoll } from "../console/bits";
import { Pick, Text } from "../gateway/kit";
import { languageName, LANGUAGES } from "../wifi/shared";

/** One message in other languages, by two-letter code. Mirrors `words` in backend/src/guest-services/messages.ts. */
export type Words = Record<string, { title: string; body: string }>;
export const complete = (w: Words = {}) => Object.values(w).every((x) => x.title.trim() && x.body.trim());

/** The same message in the languages of the guests. Goes under the title and message it translates. */
export default function OtherLanguages({ value, onChange }: { value: Words | undefined; onChange: (w: Words) => void }) {
  const words = value ?? {}, now = usePoll<{ languages: Record<string, number> }>("/api/ops/guest-groups", 60_000)?.languages ?? {};
  const guests = (l: string) => (now[l] ? ` (${now[l]} ${now[l] === 1 ? "room" : "rooms"} now)` : ""), set = (l: string, patch: Partial<Words[string]>) => onChange({ ...words, [l]: { ...words[l], ...patch } });
  // The languages spoken in the hotel now come first.
  const rest = LANGUAGES.filter((l) => !words[l]).sort((a, b) => (now[b] ?? 0) - (now[a] ?? 0) || languageName(a).localeCompare(languageName(b)));
  return <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">In other languages</legend>
    <p className="cx-hint">A guest whose booking names one of these gets that text. Everyone else gets the one above.</p>
    {Object.entries(words).map(([l, w]) => <div key={l} className="form-grid" role="group" aria-label={languageName(l)} style={{ marginTop: 14 }}>
      <div className="cx-row span-2"><strong className="cx-grow">{languageName(l)}{guests(l)}</strong><button type="button" className="btn btn-sm" aria-label={"Remove " + languageName(l)} onClick={() => { const { [l]: _, ...left } = words; onChange(left); }}>Remove</button></div>
      <Text label="Title" wide value={w.title} onChange={(title) => set(l, { title: title.slice(0, 60) })} />
      <label className="field span-2"><span>Message</span><textarea className="input" lang={l} dir="auto" rows={3} maxLength={500} value={w.body} onChange={(e) => set(l, { body: e.target.value })} /></label></div>)}
    <div style={{ marginTop: 14 }}><Pick label="Add a language" value="" none="Choose" options={rest.map((l) => [l, languageName(l) + guests(l)])} onChange={(l) => { if (l) set(l, { title: "", body: "" }); }} /></div>
  </fieldset>;
}
