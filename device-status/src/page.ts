import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { locateBody } from "./app.js";
import { Refused, type Monitor } from "./monitor.js";
import { ROLES } from "./roles.js";

/** The fixed address in network-config-service. */
export const ADDRESS = "10.254.254.1";

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Device status</title><style>
:root{color-scheme:light dark;--bg:#f5f5f3;--card:#fff;--ink:#1d1f21;--soft:#5c6166;--line:#dcdcd8}
@media(prefers-color-scheme:dark){:root{--bg:#141517;--card:#1e2023;--ink:#f0f0ee;--soft:#a5abb1;--line:#35383c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px;display:grid;gap:16px}section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px}
h1{font-size:24px;margin:0}h2{font-size:17px;margin:0 0 8px}p{margin:4px 0}.soft{color:var(--soft);font-size:14px}.top{display:flex;gap:16px;align-items:center}
.lamp{width:28px;height:28px;border-radius:50%;flex:none;border:1px solid var(--line)}ul{list-style:none;margin:0;padding:0}li{padding:10px 0;border-top:1px solid var(--line)}li:first-child{border-top:0}
button,a.button{min-height:44px;padding:0 16px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none}
.row{display:flex;flex-wrap:wrap;gap:8px}</style></head><body><main>
<section><div class="top"><div class="lamp" id="lamp" aria-hidden="true"></div><div><h1 id="state" role="status">Loading…</h1><p class="soft" id="meaning"></p></div></div></section>
<section id="problems" hidden><h2>What to do</h2><ul id="problem-list"></ul></section>
<section><h2>Ports</h2><ul id="ports"></ul></section>
<section><h2>Tools</h2><div class="row"><button id="test">Test the internet</button><button id="find">Find this device</button><a class="button" href="/report.json" download="device-report.json">Download report</a><a class="button" id="console">Open the staff console</a></div><ul id="steps"></ul><p class="soft" id="note" role="status"></p></section>
<section><h2>Recent changes</h2><ul id="history"></ul></section>
</main><script src="/page.js"></script></body></html>`;

const SCRIPT = `const COLOURS={green:"#1f9d55",white:"#fff",blue:"#2f6fed",amber:"#e08600",red:"#d92d20",purple:"#b0127b",off:"transparent"},ROLES=${JSON.stringify(ROLES)};
const $=(id)=>document.getElementById(id);
const item=(title,...rest)=>{const li=document.createElement("li"),b=document.createElement("strong");b.textContent=title;li.append(b);for(const t of rest.filter(Boolean)){const p=document.createElement("p");p.className="soft";p.textContent=t;li.append(p)}return li};
async function load(){try{const s=await(await fetch("/status.json",{cache:"no-store"})).json();
$("lamp").style.background=COLOURS[s.light.colour];$("state").textContent=s.light.label;$("meaning").textContent=s.light.meaning;
$("problems").hidden=!s.problems.length;$("problem-list").replaceChildren(...s.problems.map(p=>item(p.what,p.fix)));
$("ports").replaceChildren(...s.ports.filter(p=>p.light!=="absent").map(p=>item("Port "+p.id.replace("port","")+" · "+(ROLES[p.role]||p.role),p.text+(p.devices?" · "+p.devices+(p.devices===1?" device":" devices"):""),p.neighbour&&[p.neighbour.device,p.neighbour.port].filter(Boolean).join(", socket "))));
$("history").replaceChildren(...s.history.slice(0,15).map(h=>item(h.text,new Date(h.at).toLocaleString())))}
catch{$("state").textContent="No answer from the device";$("lamp").style.background="transparent";$("meaning").textContent="Check the cable and that the device has power."}}
const post=async(url,body)=>{const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error((await r.json()).message);return r.json()};
$("console").href="http://"+location.hostname+":3000/management";
$("find").onclick=()=>post("/locate",{minutes:5}).then(()=>{$("note").textContent="The status light blinks blue for five minutes.";load()},e=>{$("note").textContent=e.message});
$("test").onclick=async()=>{$("test").disabled=true;$("note").textContent="Testing…";try{$("steps").replaceChildren(...(await post("/test",{})).map(s=>item((s.ok?"✓ ":"✗ ")+s.name,s.detail)));$("note").textContent=""}catch(e){$("note").textContent=e.message}$("test").disabled=false};
load();setInterval(load,5000);`;

/**
 * For a laptop plugged into the management port. It works when the apps, the internet and the staff console don't.
 * It shows no guest data and changes no setting, so it needs no sign-in.
 */
export function buildPage(monitor: Monitor, arrivedAt = (req: FastifyRequest) => req.socket.localAddress?.replace(/^::ffff:/, "")): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 1024 });
  // The firewall already limits this to the management port and the staff network. A web page open in the same browser is the remaining risk.
  app.addHook("onRequest", async (req, reply) => {
    const { host, origin } = req.headers;
    if (arrivedAt(req) !== ADDRESS || host !== ADDRESS || (origin && origin !== "http://" + ADDRESS)) return reply.code(403).send({ message: `Open http://${ADDRESS}` });
    reply.headers({ "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'" });
  });
  app.setErrorHandler((error: Error, _req, reply) => reply.code(error instanceof Refused ? 409 : 400).send({ message: error instanceof Refused ? error.message : "That didn’t work. Try again." }));
  const report = () => ({ ...monitor.status(), history: monitor.history() });
  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(HTML));
  app.get("/page.js", async (_req, reply) => reply.type("text/javascript; charset=utf-8").send(SCRIPT));
  app.get("/status.json", async () => report());
  app.get("/report.json", async (_req, reply) => reply.header("content-disposition", 'attachment; filename="device-report.json"').send(report()));
  app.post("/locate", async (req) => { await monitor.locate(locateBody.parse(req.body).minutes); return { ok: true }; });
  app.post("/test", async () => monitor.test());
  return app;
}
