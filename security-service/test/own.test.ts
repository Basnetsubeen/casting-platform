import { describe, expect, test } from "vitest";
import { engineSays, ownRules, ownSchema, problemWith } from "../src/own.js";

const own = (rule: string, more = {}) => ({ id: 1, name: "Old camera login", action: "watch", rule, ...more });
const GOOD = 'alert http any any -> $HOME_NET any (msg:"x; y"; content:"/cgi\\;bin"; http.uri; reference:cve,2020-1; classtype:web-application-attack; sid:5; rev:2; metadata:a b;)';

describe("the hotel's own signatures", () => {
  test("keeps what it looks for and writes the rest itself", () => {
    const text = ownRules(ownSchema.parse([own(GOOD), own("drop tcp any any -> any 23 (flow:to_server;)", { id: 2, action: "block" })]));
    expect(text).toBe('alert http any any -> $HOME_NET any (msg:"Old camera login"; content:"/cgi\\;bin"; http.uri; sid:1100001; rev:1; metadata:signature_severity Major;)\n'
      + 'drop tcp any any -> any 23 (msg:"Old camera login"; flow:to_server; sid:1100002; rev:1; metadata:signature_severity Major;)\n');
  });
  test("refuses anything that does more than match", () => {
    for (const bad of ["lua:x.lua;", "filestore;", "dataset:isset,x,load /etc/passwd;", " BYPASS ;", 'replace:"x";', "iprep:any,x,>,1;", "noalert;"])
      expect(problemWith(`alert tcp any any -> any 80 (${bad})`)).toContain("can’t be used");
    for (const bad of ["pass tcp any any -> any 80 (flow:to_server;)", "alert tcp any any -> any 80", 'alert tcp any any -> any 80 (content:"a;)', "alert tcp any any -> any 80 (flow:to_server;)\nalert tcp any any -> any 81 (flow:to_server;)", "alert tcp any any -> any 80 (flow:to_server)"])
      expect(problemWith(bad)).toContain("one line");
    expect(ownSchema.safeParse([own(GOOD, { name: 'a"; sid:1' })]).success).toBe(false);
    expect(ownSchema.safeParse([own(GOOD), own(GOOD)]).success).toBe(false);
  });
  test("a forbidden word inside quotes is only text", () => {
    expect(problemWith('alert tcp any any -> any 80 (content:"lua:x\\;";)')).toBeNull();
  });
  test("names the signature the engine refused, and why", () => {
    const said = 'E: detect-parse: unknown rule keyword \'colour\'.\nE: detect: error parsing signature "alert tcp" from file /x/own.rules at line 1\nE: detect: Loading signatures failed.\n';
    expect(engineSays(said, ownSchema.parse([own(GOOD)]))).toBe("“Old camera login” was refused by the inspection engine: unknown rule keyword 'colour'.");
  });
});
