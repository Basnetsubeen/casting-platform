// Use with a freshly migrated, disposable fleet_scope_test on loopback.
// NODE_PATH must include playwright-core. Run from the repository root with Chrome available.
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { createRequire } = require("node:module");
const { chromium } = require("playwright-core");
const backend = createRequire(process.cwd() + "/backend/package.json");
backend("tsx/cjs");
const { buildSync } = backend("esbuild");
const { PrismaClient } = backend("@prisma/client");
const { buildTestApp, bearer } = backend("./test/helpers.ts");
const { registerFleet } = backend("./src/fleet/routes.ts");
const { registerTvRoutes } = backend("./src/tv/routes.ts");
const { MemoryTvStore } = backend("./src/tv/store.ts");
const { displayReport } = backend("./src/tv/delivery.ts");
const { hashToken } = backend("./src/guest-services/token.ts");
const { applyRelease, mark } = backend("./src/fleet/editions.ts");

function bundle(dir, contents) {
  const output = buildSync({
    loader: { ".jpg":"dataurl" },
    stdin: { contents, resolveDir: process.cwd() + "/" + dir, loader: "tsx" },
    bundle: true, write: false, outdir: "out", jsx: "automatic",
    define: { "import.meta.env.VITE_BACKEND_URL": '""', "process.env.NODE_ENV": '"production"' },
  }).outputFiles;
  return {js:output.find(f => f.path.endsWith(".js")).text,css:output.find(f => f.path.endsWith(".css"))?.text};
}

async function run() {
  const connection = new URL(process.env.FLEET_SCOPE_TEST_URL);
  assert.equal(connection.hostname, "127.0.0.1");
  assert.equal(connection.pathname, "/fleet_scope_test");
  assert.equal(process.env.DISPOSABLE_SCREEN_TEST, "1");
  const db = new PrismaClient({ datasourceUrl: connection.href });
  const browser = await chromium.launch({ channel: "chrome" });
  const screens = [0, 1].map(() => randomBytes(32).toString("hex"));
  const store = new MemoryTvStore();
  const { app, tokenFor } = await buildTestApp(a => {
    a.decorate("tv", store);
    registerTvRoutes(a, db);
    registerFleet(a, db);
  });
  try {
    assert.equal(await db.fleetHotel.count(), 0);
    assert.equal(await db.room.count(), 0);
    const theme = { colors: { primary:"#111111", secondary:"#222222", tertiary:"#333333", quaternary:"#444444", text:"#ffffff" },
      font:"modern", tileStyle:"rounded" };
    const t = await store.createTheme("Light", theme, theme);
    const config = {themeId:t.id,showWelcome:true,showClock:true,showWeather:false,showAnnouncements:false,
      tiles:[{id:"t1",type:"cast",label:"Cast",icon:"cast",items:"all"}]};
    const cls = await store.createClass("Suite", config, config);
    await store.setDefault(cls.id);
    await db.room.create({ data: { roomNumber:"101", pairingCode:"1234", pairingCodeUntil:new Date(),
      chromecastIp:"192.0.2.1", tvs:{ create:screens.map((token, i) =>
        ({label:"TV " + i, pairedAt:new Date(), tokenHash:hashToken(token)})) } } });
    const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
    const root = "/api/fleet/hotels/bulk";
    const hotels = ["pilot", "waiting"];
    async function report() {
      const rooms = await db.room.findMany({ include:{publication:true,tvs:true} });
      return {configuration:{channels:[],publishing:rooms.map(mark),displays:displayReport(rooms,Date.now())}};
    }
    for (const id of hotels) await db.fleetHotel.create({data:{id, name:id,region:"Test",keyHash:randomUUID(),
      inventory:await report(),healthScore:97,received:new Date(),captured:new Date()}});
    async function heartbeat() {
      await db.fleetHotel.update({where:{id:"pilot"},data:{received:new Date(),captured:new Date(),inventory:await report()}});
    }
    async function post(path, payload, expected) {
      const response = await app.inject({url:root+path,method:"POST",headers,payload});
      assert.equal(response.statusCode, expected, path + " returned " + response.statusCode);
      return response.json();
    }
    const {id} = await post("/preview",{title:"Morning",targets:hotels.map(id => ({id,rooms:null})),
      changes:{landing:{title:"Good morning",subtitle:"Reception",color:"#007475",font:"modern",shape:"pill",
        clock:true,weather:false,art:"skyline"}}},200);
    await post("/submit/"+id,{confirmed:true,first:["pilot"]},202);
    async function apply(batchId) {
      const task = await db.fleetTask.findFirstOrThrow({where:{batchId,hotelId:"pilot"}});
      await applyRelease(db, "pilot", task.id, task.payload);
      // Advance the observation window without waiting ten minutes in a test.
      await db.fleetTask.update({where:{id:task.id},data:{slot:null,finished:new Date(Date.now()-660000)}});
      await heartbeat();
    }
    await apply(id);
    const tv = bundle("tv-landing", `
      import { createRoot } from "react-dom/client";
      import { TvHomeView } from "./src/views/TvHomeView";
      fetch("/api/tv/home?room=101").then(r => r.json()).then(home =>
        createRoot(document.getElementById("root")).render(<TvHomeView home={home} landing={{hotelName:"Hotel"}}
          roomNumber="101" guestExperience={null} tv={null} />));
    `);
    const panel = bundle("cms", `
      import { createRoot } from "react-dom/client";
      import { ScreenDelivery } from "./app/fleet/ScreenDelivery";
      const call = path => fetch("/api/fleet/hotels" + path).then(r => r.json());
      createRoot(document.getElementById("root")).render(<ScreenDelivery call={call} hotel="pilot" batch="${id}"/>);
    `);
    const errors = [];
    async function open(script, token) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      page.on("pageerror", e => errors.push(e.message.slice(0,100)));
      await page.route("**/*", async route => {
        const req = route.request(), u = new URL(req.url());
        if (u.origin !== "http://localhost:37281") return route.abort();
        if (u.pathname === "/") return route.fulfill({contentType:"text/html",body:'<div id="root"></div>'});
        if (!u.pathname.startsWith(token ? "/api/tv/" : root + "/history/")) return route.abort();
        const res = await app.inject({url:u.pathname+u.search,method:req.method(),
          headers:token ? req.headers() : headers, payload:req.postData() || undefined});
        await route.fulfill({status:res.statusCode,contentType:"application/json",body:res.body});
      });
      await page.goto("http://localhost:37281/");
      if (token) await page.evaluate(value => localStorage.setItem("roomTvToken", value), token);
      if (script.css) await page.addStyleTag({content:script.css});
      await page.addScriptTag({content:script.js});
      return page;
    }
    async function display(token, headline) {
      const page = await open(tv, token);
      await page.getByRole("heading",{name:headline,exact:true}).waitFor();
      const reply = await page.waitForResponse(r => r.url().endsWith("/landing-receipt"));
      assert.equal(reply.status(),204);
      await page.close();
      await heartbeat();
    }
    await display(screens[0],"Good morning");
    const fleet = await open(panel);
    const click = name => fleet.getByRole("button",{name}).click();
    await click("Check TV delivery");
    await fleet.getByText("TV offline").waitFor();
    await post("/continue/"+id,{confirmed:true},409);
    console.log("PASS one TV offline blocks release");
    await display(screens[1],"Good morning");
    await click("Refresh");
    await fleet.getByText("1 / 1 rooms confirmed").waitFor();
    await post("/continue/"+id,{confirmed:true},202);
    console.log("PASS both TVs rendered the revision before release");
    const undo = await post("/rollback/"+id,{hotels:["pilot"]},200);
    await post("/submit/"+undo.id,{confirmed:true},202);
    await apply(undo.id);
    assert.equal((await report()).configuration.displays[0].confirmed,0);
    for (const token of screens) await display(token,"Hotel");
    assert.equal((await report()).configuration.displays[0].confirmed,2);
    assert.deepEqual(errors,[]);
    console.log("PASS both TVs rendered the restored hotel default");
  } finally {
    await browser.close();
    await app.close();
    await db.$disconnect();
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
