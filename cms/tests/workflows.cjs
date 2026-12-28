// Local smoke checks. Use a simulated hotel with the default six-port plan.
// Requires Chrome and playwright-core on NODE_PATH. All mutations after sign-in are blocked.
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
const origin = "http://localhost:3000";

async function check(page) {
  const { ADMIN_USERNAME, ADMIN_PASSWORD } = process.env;
  assert.ok(ADMIN_USERNAME && ADMIN_PASSWORD, "Set local test administrator credentials");
  const errors = [];
  page.on("pageerror", error => errors.push(error.name));
  await page.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  const go = route => page.goto(origin + route);
  await go("/casting/live");
  await page.locator("[autocomplete=username]").fill(ADMIN_USERNAME);
  await page.locator("[type=password]").fill(ADMIN_PASSWORD);
  await page.locator("[type=submit]").click();
  await page.locator(".wf-lens").waitFor();
  let session = "first";
  await page.route(origin + "/casting-api/**", async route => {
    const req = route.request();
    if (req.method() !== "GET") return route.abort();
    const url = new URL(req.url()).pathname;
    if (url.endsWith("/api/dm/casting/live")) {
      const now = Date.now();
      const base = { room:"302", live:true, app:{ name:"Stream", since:now }, group:null, volume:null, wifi:-80, loudest:100 };
      return route.fulfill({json:{ at:now, devices:[
        { ...base, id:"a", name:"Bedroom", checkoutPending:true, checkoutOverdue:true },
        { ...base, id:"b", name:"Study", live:false, status:"offline" },
        { ...base, id:"c", name:"Lounge" },
      ]}});
    }
    if (url.endsWith("/api/network/gateway")) {
      const res = await route.fetch();
      const state = await res.json();
      assert.ok(state.simulation, "Use a simulated gateway");
      const wan = state.config.ports.find(p => p.role === "WAN");
      const guest = state.config.ports.find(p => p.role === "HOTSPOT");
      const rule = { from:guest.portId, to:wan.portId, protocol:"any" };
      state.config.rules = [{ ...rule, name:"First", action:"accept" }, { ...rule, name:"Second", action:"drop" }];
      return route.fulfill({json:state});
    }
    if (url.endsWith("/api/wifi/sessions")) {
      const row = { label:"Tablet", mac:"02:00:00:00:00:01", ip:"192.0.2.1", area:"Pool", planName:"Standard",
        startedAt:new Date().toISOString(), expiresAt:new Date(Date.now()+3600000).toISOString(),
        downKbps:500, upKbps:500, bytesUp:0, bytesDown:0, now:null,
        limit:{ dataMb:10, usedBytes:9200000, reason:null, downKbps:500, upKbps:500 } };
      return route.fulfill({json:[{ ...row, id:session }]});
    }
    if (url.endsWith("/api/admin/iptv/channels")) {
      const res = await route.fetch(), lineup = await res.json();
      lineup.probeStale = true;
      return route.fulfill({json:lineup});
    }
    return route.continue();
  });
  const lens = text => page.locator(".wf-options button").filter({hasText:text}).click();
  const clear = () => page.locator(".wf-find button").click();
  await page.reload();
  await lens("Casting");
  const rooms = page.locator(".wall-room");
  assert.equal(await rooms.count(), 1);
  assert.match(await rooms.innerText(), /Lounge/);
  await lens("Checkout");
  assert.match(await rooms.innerText(), /Cleanup overdue/);
  await rooms.click();
  await page.getByText(/Checkout cleanup is overdue/).waitFor();
  assert.equal(await page.getByText("Stop casting").count(), 0);
  await page.keyboard.press("Escape");
  await lens("Unreachable");
  assert.match(await rooms.innerText(), /Offline/);
  await clear();
  await page.locator(".wf-find input").fill("302 lounge");
  assert.equal(await rooms.count(), 1);
  console.log("Casting status, room search and checkout passed");

  await go("/security/policies");
  await page.getByText("Second",{exact:true}).first().waitFor();
  await lens("Block");
  const row = page.locator("tr").filter({hasText:"Second"}).first();
  assert.equal(await row.locator("td").first().innerText(), "2");
  assert.ok(await row.getByLabel("Move Second up").isDisabled());
  await row.locator(".cx-open").click();
  await page.locator('input[value="Second"]').waitFor();
  await page.keyboard.press("Escape");
  await clear();
  assert.ok(await row.getByLabel("Move Second up").isEnabled());
  console.log("Rule positions, filtered edit and reorder guard passed");

  await go("/iptv/channels");
  await lens("Unchecked");
  await page.getByText("Last known reading").first().waitFor();
  const table = page.locator(".wf-iptv .table-wrap").first();
  await lens("Radio");
  await table.getByText("Radio", {exact:true}).first().waitFor();
  await table.getByText("Edit", {exact:true}).first().click();
  await page.waitForFunction(() => document.activeElement.matches('form input[type="number"]'));
  console.log("Stale channel checks, radio filter and editor focus passed");

  await go("/gateway/devices");
  const box = page.getByLabel("Choose Tablet");
  await box.check();
  await page.getByRole("button",{name:/90% of data/}).click();
  assert.ok(await box.isChecked());
  session = "replacement";
  await page.waitForFunction(() => !document.querySelector(".cx-picked"), null, {timeout:12000});
  assert.equal(await box.isChecked(), false);
  assert.deepEqual(errors, []);
  console.log("Replacement session on the same MAC was not selected");
}

(async () => {
  const browser = await chromium.launch({ channel:"chrome", headless:true });
  try {
    const page = await browser.newPage({ serviceWorkers:"block" });
    page.setDefaultTimeout(7000);
    await check(page);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
