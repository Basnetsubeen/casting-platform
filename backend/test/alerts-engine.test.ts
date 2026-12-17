import { describe, expect, it } from "vitest";
import { AlertEngine, type Condition, type OpenAlert } from "../src/alerts/engine";

const t0 = new Date("2026-12-14T10:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);
const cond = (key: string, reading?: string): Condition => ({ key, kind: "k", severity: "critical", title: "t", detail: "d", page: "p", reading });
const res = (conditions: Condition[] = [], skipped: string[] = []) => ({ conditions, skipped });
const open = (key: string): OpenAlert => ({ id: "a1", key, openedAt: t0, clearedAt: null });

describe("AlertEngine", () => {
  it("a condition opens on its second reading with openedAt from the first", () => {
    const e = new AlertEngine();
    expect(e.step(res([cond("channel-down:a", "r1")]), [], t0)).toEqual([]);
    const a = e.step(res([cond("channel-down:a", "r2")]), [], at(30));
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ type: "open", openedAt: t0 });
  });

  it("a probe condition with an unchanged reading does not count twice", () => {
    const e = new AlertEngine();
    e.step(res([cond("channel-down:a", "r1")]), [], t0);
    expect(e.step(res([cond("channel-down:a", "r1")]), [], at(30))).toEqual([]);
    expect(e.step(res([cond("channel-down:a", "r2")]), [], at(60))[0]).toMatchObject({ type: "open", openedAt: t0 });
  });

  it("an open alert clears after two absent readings", () => {
    const e = new AlertEngine();
    expect(e.step(res(), [open("k")], t0)).toEqual([]);
    expect(e.step(res(), [open("k")], at(30))).toEqual([{ type: "clear", id: "a1", at: at(30) }]);
  });

  it("a skipped prefix neither counts nor clears", () => {
    const e = new AlertEngine();
    for (let i = 0; i < 3; i++) expect(e.step(res([], ["channel-"]), [open("channel-down:a")], at(i * 30))).toEqual([]);
  });

  it("holds a large missing lineup without masking similar channel IDs", () => {
    const engine = new AlertEngine();
    const skipped = Array.from({length:10000}, (_,i) => "signal:" + i + ":");
    const active = skipped.map(prefix => open(prefix + "down"));
    active.push({...open("signal:10000:down"),id:"other"});
    expect(engine.step(res([],skipped),active,t0)).toEqual([]);
    expect(engine.step(res([],skipped),active,at(30))).toEqual([{type:"clear",id:"other",at:at(30)}]);
  });

  it("a key returning within 10 minutes reopens the cleared alert", () => {
    const e = new AlertEngine();
    const cleared = (min: number): OpenAlert => ({ id: "old", key: "k", openedAt: t0, clearedAt: new Date(t0.getTime() - min * 60_000) });
    e.step(res([cond("k")]), [cleared(9)], t0);
    expect(e.step(res([cond("k")]), [cleared(9)], at(0.001))[0]).toMatchObject({ type: "reopen", id: "old" });
    const f = new AlertEngine();
    f.step(res([cond("k")]), [cleared(11)], t0);
    expect(f.step(res([cond("k")]), [cleared(11)], at(0.001))[0]).toMatchObject({ type: "open" });
  });

  it("an open alert seen again is refreshed, not reopened", () => {
    const e = new AlertEngine();
    for (let i = 0; i < 3; i++) {
      expect(e.step(res([cond("k")]), [open("k")], at(i * 30))).toMatchObject([{ type: "refresh", id: "a1" }]);
    }
  });

  it("after a restart an open alert with no present condition clears after two steps", () => {
    const e = new AlertEngine();
    e.step(res(), [open("k")], t0);
    expect(e.step(res(), [open("k")], at(30))).toMatchObject([{ type: "clear", id: "a1" }]);
  });
});
