import { expect, it } from "vitest";
import { readGuide, readPids, Tables } from "../src/tables.js";

const load = (...lines: string[]) => { const t = new Tables(); for (const l of lines) t.table(l); return t; };
const PAT = '<PAT tsid="32" version="0" current_next="1"><PROGRAM number="0" pid="16"/><PROGRAM number="1" pid="4096"/><PROGRAM number="2" pid="4097"/><PROGRAM number="3" pid="4098"/></PAT>';
const PMT = '<PMT program="1" version="0" current_next="1" pcrpid="256"><ES pid="256" streamtype="0x1b" streamtype_txt="H.264"></ES><ES pid="257" streamtype="0x06" streamtype_txt="private"><DESC id="0x52" length="1" value="01"></DESC><DESC id="0x6a" length="1" value="00"></DESC></ES></PMT>';
const RADIO = '<PMT program="3" version="0" current_next="1" pcrpid="300"><DESC id="0x09" length="4" value="x"><CA_DESC sysid="0x500" pid="700"/></DESC><ES pid="300" streamtype="0x03" streamtype_txt="MPEG-1"></ES></PMT>';
const SDT = '<SDT tid="66" tsid="32" version="0" current_next="1" onid="4112"><SERVICE sid="1" eit_schedule="1" eit_pf="1" running="4" free_CA="0"><DESC id="0x48" length="20" value="01"><SERVICE_DESC type="0x19" provider="Net" service="Food &amp; Home"/></DESC></SERVICE><SERVICE sid="3" eit_schedule="0" eit_pf="0" running="4" free_CA="0"><DESC id="0x48" length="2" value="01"><SERVICE_DESC type="0x1" provider="Net" service="Jazz"/></DESC></SERVICE></SDT>';
const NIT = '<NIT tid="64" networkid="4112" version="1" current_next="1"><DESC id="0x40" length="3" value="41"><NETWORK_NAME_DESC networkname="Coast"/></DESC><TS tsid="32" onid="4112"><DESC id="0x83" length="8" value="0001fc070003fcc8"></DESC><DESC id="0x5a" length="11" value="00"><TERRESTRIAL_DESC frequency="177500000" bandwidth="7" priority="HP"/></DESC></TS><TS tsid="33" onid="4112"><DESC id="0x43" length="11" value="00"><SATELLITE_DESC s2="1" frequency="11727000V" pos="19.2E" symbolrate="22500000"/></DESC></TS></NIT>';

it("names, sorts and describes the services on an input", () => {
  const v = load(PAT, PMT, RADIO, SDT, NIT).view();
  expect(v).toMatchObject({ networkId: 4112, streamId: 32, networkName: "Coast" });
  expect(v.services.map((s) => [s.sid, s.name, s.kind, s.number, s.scrambled])).toEqual([[1, "Food & Home", "TV", 7, false], [3, "Jazz", "RADIO", 200, true], [2, "Service 2", "DATA", null, false]]);
  expect(v.services[0]).toMatchObject({ video: "h264", audio: ["AC-3"], pids: [256, 257], pmtPid: 4096 });
  expect(v.others).toEqual([{ system: "DVBT", frequency: 177_500, bandwidth: 7 }, { system: "DVBS2", frequency: 11_727_000, polarisation: "V", symbolRate: 22_500_000 }]);
});

it("drops a service that left the input", () => {
  const t = load(PAT, PMT, SDT);
  t.table('<PAT tsid="32" version="1" current_next="1"><PROGRAM number="2" pid="4097"/></PAT>');
  expect(t.view().services.map((s) => s.sid)).toEqual([2]);
});

it("reads packet counters", () => {
  expect(readPids('<PIDS>\n<PID pid="256" packn="748" ccerr="2" tserr="1" scramble="5" Bps="28012" seen="4045" />\n</PIDS>').get(256))
    .toEqual({ packets: 748, continuity: 2, transport: 1, scrambled: 5, bytes: 28012, seenMs: 4.045 });
});

it("reads programmes and skips padding", () => {
  const event = (start: number, inner: string) => `<EVENT id="1" start_time="${start}" start_time_dec="x" duration="1800" duration_dec="00:30:00" running="4" free_CA="0">${inner}</EVENT>`;
  const xml = `<EIT tableid="0x50" type="actual_schedule" service_id="1">${event(1_798_000_000, '<DESC id="0x4d" length="9" value="00"><SHORT_EVENT_DESC lang="eng" event_name="News &quot;Now&quot;" text="Short"/></DESC><DESC id="0x55" length="4" value="00"><PARENTAL_RATING_DESC country_code="AUS" rating="12" rating_txt="x"/></DESC>')}${event(1_798_001_800, "")}${event(0, '<SHORT_EVENT_DESC lang="eng" event_name="Never" text=""/>')}</EIT>`;
  expect(readGuide(xml)).toEqual([{ startsAt: new Date(1_798_000_000_000).toISOString(), endsAt: new Date(1_798_001_800_000).toISOString(), title: 'News "Now"', description: "Short", age: 15 }]);
});
