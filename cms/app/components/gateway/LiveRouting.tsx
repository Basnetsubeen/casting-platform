import { RouteSimulation } from "./RouteSimulation";
import { RoutingHealth } from "./RoutingHealth";
import { useState } from "react";
import { api } from "../../lib/api";
import { networksOf, type Plan } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { GATEWAY, useGateway } from "./GatewayProvider";
import { Num, Panel, Pick, Text } from "./kit";

type Profile = NonNullable<Plan["dynamic"]>;
type Extra = NonNullable<Profile["additional"]>[number];
const split = (value: string) => value.split(/[,\s]+/).filter(Boolean);
function Slots({
  count,
  name,
  slots,
  change,
}: {
  count: number;
  name: string;
  slots?: number[];
  change: (v: number[]) => void;
}) {
  const options = Array.from({ length: count }, (_, i) => i + 1);
  const selected = slots ?? options;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginBlock: 12 }}>
      <strong>{name.toUpperCase()} peers</strong>
      {options.map((n) => (
        <label key={n}>
          <input
            type="checkbox"
            aria-label={name.toUpperCase() + " peer " + n}
            checked={selected.includes(n)}
            onChange={(e) => change(e.target.checked ? [...selected, n].sort() : selected.filter((i) => i !== n))}
          />{" "}
          Peer {n}
        </label>
      ))}
    </div>
  );
}
export function LiveRouting({ plan }: { plan: Plan }) {
  const { token } = useCmsAuth();
  const { dirty, state, locked, update } = useGateway();
  const current = plan.dynamic;
  const [protocol, choose] = useState(current?.protocol ?? "bgp"),
    [link, setLink] = useState(current?.link ?? "");
  const [forwardFrom, forward] = useState<string[]>(current?.forwardFrom ?? []);
  const [local, setLocal] = useState(current?.local ?? 64512),
    [remote, setRemote] = useState(current?.remote ?? 64513);
  const [peer, setPeer] = useState(current?.peer ?? ""),
    [area, setArea] = useState(current?.area ?? "0.0.0.0");
  const [imports, setImports] = useState(current?.imports.join(", ") ?? ""),
    [out, advertise] = useState<string[]>(current?.exports ?? []);
  const [secure, enable] = useState(current ? !!current.peers : true);
  const [keys, setKeys] = useState<{ endpoint: string; publicKey: string; remote?: number }[]>(
    current?.peers ?? [{ endpoint: peer, publicKey: "" }],
  );
  const [slots, assign] = useState(current?.slots);
  const [interval, setIntervalMs] = useState<100 | 200 | "adaptive">(
    current?.bfdAdaptive ? "adaptive" : (current?.bfdIntervalMs ?? 200),
  );
  const [bfd, enableBfd] = useState(current?.bfd ?? false);
  const [fast, accelerate] = useState(current?.fast ?? false);
  const [extra, configure] = useState(
    (current?.additional ?? []).map(({ imports, ...p }) => ({ ...p, imports: imports.join(", ") })),
  );
  const [rules, exchange] = useState(current?.redistribute ?? []);
  const additional = extra.map((row) => ({ ...row, imports: split(row.imports) }));
  const enabled = [{ protocol, slots, imports: split(imports) }, ...additional];
  function share(from: string, to: string, prefix: string, allow: boolean) {
    const other = rules.filter((r) => r.from !== from || r.to !== to);
    const before = rules.find((r) => r.from === from && r.to === to)?.prefixes ?? [];
    const prefixes = allow ? [...before, prefix] : before.filter((n) => n !== prefix);
    exchange(prefixes.length ? [...other, { from, to, prefixes }] : other);
  }
  function add(next: string) {
    const defaults: Extra = {
      protocol: next,
      imports: [],
      slots: [keys.length],
      ...(next === "ospf"
        ? { area: "0.0.0.0" }
        : next === "bgp"
          ? { local: 64512, remote: 64513, exports: [] }
          : next === "eigrp"
            ? { local: 90 }
            : {}),
    };
    configure([...extra, { ...defaults, imports: "" }]);
  }
  const [identity, setIdentity] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, show] = useState<{ key: string; candidate?: string; error?: string }>();
  const lans = networksOf(plan).filter((n) => n.role === "LAN" && !n.settings.off);
  const transit = lans.filter((n) => !n.settings.pool || n.settings.dhcp === false);
  const profile = {
    protocol,
    link,
    peer,
    ...(secure
      ? {
          ...(bfd
            ? {
                bfd,
                ...(interval === "adaptive"
                  ? { bfdIntervalMs: 100 as const, bfdAdaptive: true }
                  : interval === 100 || current?.bfdIntervalMs
                    ? { bfdIntervalMs: interval }
                    : {}),
              }
            : {}),
          ...(fast ? { fast } : {}),
          ...(slots ? { slots } : {}),
          ...(additional.length ? { additional } : {}),
          ...(rules.length ? { redistribute: rules } : {}),
          peers: keys.map((k, i) => ({
            endpoint: i ? k.endpoint : peer,
            publicKey: k.publicKey,
            ...(i && protocol === "bgp" && (!slots || slots.includes(i + 1)) ? { remote: k.remote ?? remote } : {}),
          })),
        }
      : {}),
    imports: imports.split(/[,\s]+/).filter(Boolean),
    ...(protocol === "bgp"
      ? { local, remote, exports: out }
      : protocol === "ospf"
        ? { area }
        : protocol === "eigrp"
          ? { local }
          : {}),
  };
  const key = JSON.stringify([state?.base, profile, forwardFrom]);
  const review = async () => {
    setBusy(true);
    try {
      const { candidate } = await api<{ candidate: string }>(token!, GATEWAY + "/routing-preview", {
        method: "POST",
        body: { profile },
      });
      show({ key, candidate });
    } catch (e) {
      show({ key, error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="Dynamic routing"
      note="Use a dedicated transit LAN. Check the first approved prefix for every protocol before confirming. Unconfirmed changes revert automatically."
    >
      <div className="cx-pad">
        {current && (
          <div className="fl-actions">
            <strong>
              {[current, ...(current.additional ?? [])].map((n) => n.protocol.toUpperCase()).join(" + ")} ·{" "}
              {current.link} · {state?.routing}
            </strong>
            <button
              className="btn"
              disabled={locked}
              onClick={() =>
                update((d) => {
                  delete d.dynamic;
                })
              }
            >
              Stage removal
            </button>
          </div>
        )}
        <RoutingHealth state={state} />
        {dirty || state?.pending ? (
          <p>Finish reviewing the current gateway change first.</p>
        ) : !transit.length ? (
          <p>Configure a private LAN without a DHCP pool to use as a transit link.</p>
        ) : (
          <>
            <div className="form-grid">
              <Pick
                label="Protocol"
                value={protocol}
                options={
                  [
                    ["bgp", "External BGP"],
                    ["ospf", "OSPFv2"],
                    ["rip", "RIPv2"],
                    ["eigrp", "EIGRP"],
                  ].filter(([name]) => !extra.some((row) => row.protocol === name)) as [string, string][]
                }
                onChange={(next) => {
                  choose(next);
                  exchange(rules.filter((r) => r.from !== protocol && r.to !== protocol));
                }}
              />
              <Pick
                label="Transit network"
                value={link}
                none="Select network"
                options={transit.map((n) => [n.id, n.name + " · " + n.subnet])}
                onChange={(v) => {
                  setLink(v);
                  advertise([]);
                  configure(extra.map((row) => (row.protocol === "bgp" ? { ...row, exports: [] } : row)));
                  forward([]);
                }}
              />
              {["bgp", "eigrp"].includes(protocol) && (
                <Num
                  label="Local AS"
                  value={local}
                  min={1}
                  max={protocol === "bgp" ? 4294967294 : 65535}
                  onChange={setLocal}
                />
              )}
              {protocol === "ospf" && <Text label="Area" value={area} onChange={setArea} />}
              <Text label="Peer IPv4 address" value={peer} onChange={setPeer} />
              <div className="span-2">
                <label>
                  <input
                    type="checkbox"
                    checked={secure}
                    disabled={!!current?.peers || !!extra.length || !!rules.length || fast || bfd}
                    onChange={(e) => enable(e.target.checked)}
                  />{" "}
                  Authenticate peers with WireGuard
                </label>
                {!secure ? (
                  <p role="alert">Unauthenticated routing. Use only on an isolated trusted circuit.</p>
                ) : (
                  <>
                    <p>
                      Use the primary address above. Each peer needs a different public key. BGP prefers the first
                      healthy path.
                    </p>
                    <button
                      className="btn"
                      type="button"
                      disabled={locked || busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          setIdentity(
                            (
                              await api<{ publicKey: string }>(token!, GATEWAY + "/live-routing-key", {
                                method: "POST",
                                body: {},
                              })
                            ).publicKey,
                          );
                        } catch (e) {
                          setIdentity((e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Get gateway public key
                    </button>{" "}
                    <code style={{ overflowWrap: "anywhere" }}>{identity}</code>
                    {keys.map((k, i) => {
                      const set = (v: Partial<typeof k>) =>
                        setKeys(keys.map((row, j) => (i === j ? { ...row, ...v } : row)));
                      return (
                        <fieldset key={i} style={{ minWidth: 0, marginBlock: 12 }}>
                          <legend>
                            Peer {i + 1} · UDP {53101 + i} · 10.254.250.{4 * i + 1} → 10.254.250.{4 * i + 2}/30
                          </legend>
                          {i > 0 && (
                            <Text
                              label="Additional peer IPv4"
                              value={k.endpoint}
                              onChange={(endpoint) => set({ endpoint })}
                            />
                          )}
                          {i > 0 && protocol === "bgp" && (!slots || slots.includes(i + 1)) && (
                            <Num
                              label="Additional peer AS"
                              min={1}
                              max={4294967294}
                              value={k.remote ?? remote}
                              onChange={(remote) => set({ remote })}
                            />
                          )}
                          <Text
                            label="WireGuard public key"
                            value={k.publicKey}
                            onChange={(publicKey) => set({ publicKey: publicKey.trim() })}
                          />
                          {i > 0 && (
                            <button
                              type="button"
                              className="btn"
                              disabled={i !== keys.length - 1 || enabled.some((row) => row.slots?.includes(i + 1))}
                              onClick={() => setKeys(keys.filter((_, j) => j !== i))}
                            >
                              Remove peer
                            </button>
                          )}
                        </fieldset>
                      );
                    })}
                    <button
                      type="button"
                      className="btn"
                      disabled={keys.length >= 8}
                      onClick={() => setKeys([...keys, { endpoint: "", publicKey: "" }])}
                    >
                      Add peer
                    </button>
                  </>
                )}
              </div>
              <Text
                label="Exact imports · first verifies connectivity"
                value={imports}
                onChange={setImports}
                placeholder="172.20.0.0/16, 172.21.0.0/16"
              />
              {secure && (
                <div className="span-2">
                  <Slots name={protocol} count={keys.length} slots={slots} change={assign} />
                  <label>
                    <input type="checkbox" checked={fast} onChange={(e) => accelerate(e.target.checked)} /> Fast
                    failover
                  </label>
                  <p>
                    Match timers on both routers. BGP uses 1 and 3 seconds, OSPF uses 1 and 4 seconds, and RIP uses 5,
                    20 and 15 seconds. EIGRP keeps its native timers.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={bfd}
                      disabled={!bfd && !enabled.some((row) => ["bgp", "ospf"].includes(row.protocol))}
                      onChange={(e) => enableBfd(e.target.checked)}
                    />{" "}
                    BFD failure detection
                  </label>
                  {bfd && (
                    <label>
                      BFD interval
                      <select
                        value={interval}
                        onChange={(e) =>
                          setIntervalMs(
                            e.target.value === "adaptive" ? "adaptive" : e.target.value === "100" ? 100 : 200,
                          )
                        }
                      >
                        <option value={200}>200 ms · Standard</option>
                        <option value={100}>100 ms · Rapid</option>
                        <option value="adaptive">100–200 ms · Adaptive per tunnel</option>
                      </select>
                    </label>
                  )}
                  <p>
                    Match both ends of each BGP and OSPF tunnel. Every required session must be up to confirm.{" "}
                    {bfd &&
                      interval === "adaptive" &&
                      "Allow ping inside each tunnel. After confirmation, sustained loss or jitter changes that tunnel from 100 ms × 3 to 200 ms × 4. Detection can take up to 800 ms. Stable links return to 100 ms × 3."}
                    {bfd &&
                      interval === 100 &&
                      "Test peak load before confirming. Short timers can cause false failures on busy links."}
                  </p>
                  <h3>Concurrent protocols</h3>
                  <p>
                    Choose a distinct set of imports per protocol. The first prefix in each list must be reachable to
                    confirm a trial.
                  </p>
                  {extra.map((row, i) => {
                    const set = (values: Partial<typeof row>) =>
                      configure(extra.map((r, j) => (i === j ? { ...r, ...values } : r)));
                    const name = row.protocol.toUpperCase();
                    return (
                      <fieldset key={i} style={{ marginBlock: 12, minWidth: 0 }}>
                        <legend>{name}</legend>
                        <Slots name={name} count={keys.length} slots={row.slots} change={(slots) => set({ slots })} />
                        {row.protocol === "ospf" && (
                          <Text label="OSPF area" value={row.area ?? ""} onChange={(area) => set({ area })} />
                        )}
                        {row.local !== undefined && (
                          <Num
                            label={name + " local AS"}
                            value={row.local}
                            min={1}
                            onChange={(local) => set({ local })}
                          />
                        )}
                        {row.protocol === "bgp" && (
                          <>
                            <Num
                              label="BGP remote AS"
                              value={row.remote}
                              min={1}
                              onChange={(remote) => set({ remote })}
                            />
                            {lans
                              .filter((n) => n.id !== link)
                              .map((n) => (
                                <label key={n.id}>
                                  <input
                                    type="checkbox"
                                    checked={row.exports?.includes(n.id) ?? false}
                                    onChange={(e) =>
                                      set({
                                        exports: e.target.checked
                                          ? [...(row.exports ?? []), n.id]
                                          : row.exports?.filter((id) => id !== n.id),
                                      })
                                    }
                                  />{" "}
                                  Advertise {n.subnet}
                                </label>
                              ))}
                          </>
                        )}
                        <Text
                          label={name + " imports"}
                          value={row.imports}
                          onChange={(imports) => set({ imports })}
                        />
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            configure(extra.filter((_, j) => j !== i));
                            exchange(rules.filter((r) => r.from !== row.protocol && r.to !== row.protocol));
                          }}
                        >
                          Remove {name}
                        </button>
                      </fieldset>
                    );
                  })}
                  {["bgp", "ospf", "rip", "eigrp"]
                    .filter((p) => !enabled.some((s) => s.protocol === p))
                    .map((p) => (
                      <button type="button" className="btn" key={p} onClick={() => add(p)}>
                        Add {p.toUpperCase()}
                      </button>
                    ))}
                  {extra.length > 0 && (
                    <>
                      <h3>Route redistribution</h3>
                      <p>
                        Sharing is off by default. Select exact prefixes to advertise to a different set of peers.
                        EIGRP is available as a source only.
                      </p>
                      {enabled.map((source) =>
                        enabled
                          .filter((dest) => dest.protocol !== source.protocol && dest.protocol !== "eigrp")
                          .map((dest) => {
                            const overlap = keys.some(
                              (_, i) =>
                                (source.slots?.includes(i + 1) ?? true) && (dest.slots?.includes(i + 1) ?? true),
                            );
                            return (
                              <div key={source.protocol + dest.protocol} style={{ marginBlock: 12 }}>
                                <strong>
                                  {source.protocol.toUpperCase()} → {dest.protocol.toUpperCase()}
                                </strong>
                                {overlap
                                  ? " · Separate the peer assignments first"
                                  : source.imports.map((n) => (
                                      <label key={n} style={{ marginLeft: 14, display: "inline-block" }}>
                                        <input
                                          type="checkbox"
                                          aria-label={source.protocol + " to " + dest.protocol + " " + n}
                                          checked={rules.some(
                                            (r) =>
                                              r.from === source.protocol &&
                                              r.to === dest.protocol &&
                                              r.prefixes.includes(n),
                                          )}
                                          onChange={(e) => share(source.protocol, dest.protocol, n, e.target.checked)}
                                        />{" "}
                                        {n}
                                      </label>
                                    ))}
                              </div>
                            );
                          }),
                      )}
                      {!!rules.length && (
                        <div>
                          <h4>Selected exports</h4>
                          {rules.map((rule) => (
                            <p key={rule.from + rule.to}>
                              {rule.from.toUpperCase()} → {rule.to.toUpperCase()} · {rule.prefixes.join(", ")}
                            </p>
                          ))}
                          <button type="button" className="btn" onClick={() => exchange([])}>
                            Clear all redistribution
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  <RouteSimulation
                    profile={profile}
                    sources={enabled}
                    endpoints={keys.map((k, i) => (i ? k.endpoint : peer))}
                    base={state?.base}
                  />
                </div>
              )}
              <div className="span-2">
                Extend LAN firewall rules to approved routes
                {lans
                  .filter((n) => n.id !== link)
                  .map((n) => (
                    <label key={n.id} className="field">
                      <input
                        type="checkbox"
                        checked={forwardFrom.includes(n.id)}
                        onChange={(e) =>
                          forward(e.target.checked ? [...forwardFrom, n.id] : forwardFrom.filter((id) => id !== n.id))
                        }
                      />
                      {n.name} · {n.subnet}
                    </label>
                  ))}
              </div>
              {protocol === "bgp" && (
                <>
                  <Num label="Peer AS" value={remote} onChange={setRemote} />
                  <div className="span-2">
                    Advertise private networks · none by default
                    {lans
                      .filter((n) => n.id !== link)
                      .map((n) => (
                        <label className="field" key={n.id}>
                          <input
                            type="checkbox"
                            checked={out.includes(n.id)}
                            onChange={(e) =>
                              advertise(e.target.checked ? [...out, n.id] : out.filter((id) => id !== n.id))
                            }
                          />
                          {n.name} · {n.subnet}
                        </label>
                      ))}
                  </div>
                </>
              )}
            </div>
            <button
              type="button"
              className="btn"
              disabled={!link || !peer || !profile.imports.length || busy}
              onClick={() => void review()}
            >
              Validate and preview
            </button>
            {result?.key === key &&
              (result.error ? (
                <p role="alert">{result.error}</p>
              ) : (
                <>
                  <p>
                    Review peer authentication, route filtering, firewall permissions and daemon support before use.
                  </p>
                  <pre style={{ overflow: "auto" }}>{result.candidate}</pre>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={locked}
                    onClick={() =>
                      update((d) => {
                        d.dynamic = { ...profile, forwardFrom };
                      })
                    }
                  >
                    Stage for gateway review
                  </button>
                  <a
                    className="btn"
                    download={extra.length ? "aurora-routing-review.txt" : "aurora-" + protocol + ".conf"}
                    href={"data:text/plain;charset=utf-8," + encodeURIComponent(result.candidate!)}
                  >
                    Download candidate
                  </a>
                </>
              ))}
          </>
        )}
      </div>
    </Panel>
  );
}
