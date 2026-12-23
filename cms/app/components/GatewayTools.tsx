"use client";

import { useState, type FormEvent } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import s from "./gateway.module.css";

type Tables = {
  neighbours: { address: string; mac: string; port: string; active: boolean }[];
  routes: { destination: string; gateway: string | null; port: string; metric: number }[];
};
type Lookup = { name: string; addresses: string[]; ms: number };
const root = "/api/network/gateway/";
const place = (id: string) => id.replace("port", "Port ").replace("vlan", "VLAN ");

/** Checks that run on the gateway and change nothing. */
export default function GatewayTools({ token, ports }: { token: string; ports: { id: string; label: string }[] }) {
  const [busy, work] = useState(""),
    [error, fail] = useState({ tool: "", text: "" }),
    [name, setName] = useState(""),
    [found, setFound] = useState<Lookup>(),
    [tables, setTables] = useState<Tables>(),
    [query, setQuery] = useState(""),
    [portId, setPort] = useState(ports[0]?.id ?? ""),
    [seconds, setSeconds] = useState(15),
    [address, setAddress] = useState(""),
    [saved, setSaved] = useState("");
  async function run(tool: string, action: () => Promise<void>) {
    work(tool);
    fail({ tool: "", text: "" });
    try {
      await action();
    } catch (e) {
      fail({ tool, text: (e as Error).message });
    } finally {
      work("");
    }
  }
  const submit = (tool: string, action: () => Promise<void>) => (e: FormEvent) => {
    e.preventDefault();
    void run(tool, action);
  };
  const lookup = async () => {
    setFound(undefined);
    setFound(await api<Lookup>(token, root + "lookup", { method: "POST", body: { name: name.trim().toLowerCase() } }));
  };
  const read = async () => setTables(await api<Tables>(token, root + "tables"));
  const record = async () => {
    setSaved("");
    const { dataBase64 } = await api<{ dataBase64: string }>(token, root + "capture", {
      method: "POST",
      body: { portId, seconds, ...(address.trim() && { address: address.trim() }) },
    });
    const bytes = Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.tcpdump.pcap" }));
    link.download = `${portId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.pcap`;
    link.click();
    URL.revokeObjectURL(link.href);
    // A recording file starts with 24 bytes that hold no traffic.
    setSaved(bytes.length > 24 ? `Saved ${link.download}. Open it with Wireshark.` : "Nothing passed through this port. The saved file is empty.");
  };
  const problem = (tool: string) => error.tool === tool && <p role="alert" className={s.warn}>{error.text}</p>;
  const heard = tables?.neighbours.filter((n) => [n.address, n.mac, place(n.port)].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <>
      <form onSubmit={submit("lookup", lookup)}>
        <h2>Look up a website name</h2>
        <p>Shows which addresses the gateway gets for a name. No address means a DNS problem or a wrong name.</p>
        <div className={s.row} style={{ alignItems: "flex-end" }}>
          <label>
            Website name
            <input value={name} placeholder="example.com" spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </label>
          <button className={s.primary} disabled={!!busy || !name.trim()}>{busy === "lookup" ? "Looking up…" : "Look up"}</button>
        </div>
        <div role="status">
          {problem("lookup")}
          {found && <p><strong>{found.addresses.length ? found.addresses.join(", ") : "No address found"}</strong> · {found.name} · {found.ms} ms</p>}
        </div>
      </form>

      <section>
        <h2>Connected devices and routes</h2>
        <p>What the gateway sees now. A device appears after it sends traffic.</p>
        <button disabled={!!busy} onClick={() => run("tables", read)}><RefreshCw size={15} />{busy === "tables" ? "Reading…" : tables ? "Read again" : "Show"}</button>
        {problem("tables")}
        {tables && heard && (
          <>
            <h3>Devices ({tables.neighbours.length})</h3>
            {tables.neighbours.length > 8 && (
              <label>Find a device<input type="search" value={query} placeholder="Address, MAC or port" onChange={(e) => setQuery(e.target.value)} /></label>
            )}
            {heard.length ? (
              <div className={s.table} tabIndex={0} role="region" aria-label="Devices"><table>
                <thead><tr><th>Address</th><th>MAC address</th><th>Port</th><th>State</th></tr></thead>
                <tbody>{heard.slice(0, 200).map((n) => <tr key={n.port + n.address}><td>{n.address}</td><td>{n.mac}</td><td>{place(n.port)}</td><td>{n.active ? "Active now" : "Seen earlier"}</td></tr>)}</tbody>
              </table></div>
            ) : <p>No matching devices.</p>}
            {heard.length > 200 && <p>Showing 200 of {heard.length}. Search to narrow the list.</p>}
            <h3>Routes</h3>
            {tables.routes.length ? (
              <div className={s.table} tabIndex={0} role="region" aria-label="Routes"><table>
                <thead><tr><th>Destination</th><th>Next router</th><th>Port</th><th>Order</th></tr></thead>
                <tbody>{tables.routes.map((r, i) => <tr key={i}><td>{r.destination === "default" ? "Internet" : r.destination}</td><td>{r.gateway ?? "Direct"}</td><td>{place(r.port)}</td><td>{r.metric}</td></tr>)}</tbody>
              </table></div>
            ) : <p>No routes. The gateway has no network yet.</p>}
          </>
        )}
      </section>

      <form onSubmit={submit("capture", record)}>
        <h2>Record traffic</h2>
        <p>
          Saves packet headers for Wireshark: which devices talked, when and how much. Pages, website names and
          passwords are not recorded. The file does hold device addresses, so delete it when you finish. Each recording is
          in the audit log.
        </p>
        <div className={s.row} style={{ alignItems: "flex-end" }}>
          <label>
            Port
            <select value={portId} onChange={(e) => setPort(e.target.value)}>
              {ports.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label>
            Length
            <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[5, 15, 30, 60].map((n) => <option key={n} value={n}>{n} seconds</option>)}
            </select>
          </label>
          <label>
            Only this device (optional)
            <input value={address} placeholder="10.10.20.31" spellCheck={false} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <button className={s.primary} disabled={!!busy || !portId}><Download size={15} />{busy === "capture" ? "Recording…" : "Record"}</button>
        </div>
        <div role="status">
          {problem("capture")}
          {saved && <p>{saved}</p>}
        </div>
      </form>
    </>
  );
}
