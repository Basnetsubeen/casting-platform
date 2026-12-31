// Requires playwright-core on NODE_PATH, a fresh Fleet storage state and reviewer password
// for a disposable controller and Fleet with the harboursuites hotel (room 101).
// The only requests altered here are read responses inside this browser.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

async function inventory(page, open) {
  const main = page.locator(".cx-main");
  let partial = false;
  await page.route("**/casting-api/api/fleet/hotels/harboursuites", async route => {
    const response = await route.fetch();
    const json = await response.json();
    const hotel = json.hotel ?? json;
    if (partial) delete hotel.inventory.controls;
    else delete hotel.inventory.rooms[0].status;
    await route.fulfill({ response, json });
  });
  for (const missingArray of [false, true]) {
    partial = missingArray;
    await page.goto("about:blank");
    await open("/fleet#casting");
    await main.getByRole("button", { name: /Harbour Suites/ }).first().click();
    if (partial) {
      await main.getByText(/incomplete inventory/).waitFor();
    } else {
      await main.getByRole("row").filter({ hasText: "Room 101" }).getByText("Unknown").waitFor();
    }
  }
}

async function usage(page, open) {
  const main = page.locator(".cx-main");
  await open("/gateway/usage");
  await main.getByText(/in this range, kept/).waitFor();
  const gate = Promise.withResolvers();
  let count = 0;
  await page.route("**/casting-api/api/wifi/usage?*", async route => {
    const old = ++count === 1;
    if (old) await gate.promise;
    const code = old ? "Earlier range" : "Current range";
    await route.fulfill({ json: {
      days: [], topDevices: [], codes: [{ codeId: "demo", code, bytesDown: 1024, bytesUp: 0 }],
    } });
  });
  const from = main.getByLabel("From", { exact: true });
  const date = new Date(await from.inputValue());
  function earlier() {
    date.setUTCDate(date.getUTCDate() - 1);
    return from.fill(date.toISOString().slice(0, 10));
  }
  const [first] = await Promise.all([page.waitForRequest("**/casting-api/api/wifi/usage?*"), earlier()]);
  try {
    await earlier();
    await main.getByText("Current range").waitFor();
  } finally {
    gate.resolve();
  }
  const response = await first.response();
  assert(response);
  await response.finished();
  // Let the late fetch and subsequent React render run.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  assert(await main.getByText("Current range").isVisible());
  assert.equal(await main.getByText("Earlier range").count(), 0);
}

async function run() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const [port, storageState, check] of [
      [37282, process.env.TEST_FLEET_STATE, inventory],
      [37281, undefined, usage],
    ]) {
      if (check === inventory) assert(storageState, "Set TEST_FLEET_STATE to a private test session path");
      const origin = "http://localhost:" + port;
      const context = await browser.newContext({ storageState, serviceWorkers: "block" });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.name));
      if (check === usage) {
        const password = process.env.TEST_CONTROLLER_PASSWORD;
        assert(password, "Set TEST_CONTROLLER_PASSWORD for the disposable controller");
        await page.goto(origin + "/review");
        await page.locator("[autocomplete=username]").fill("reviewer");
        await page.locator("[type=password]").fill(password);
        await page.locator("form.auth-card [type=submit]").click();
        await page.locator(".cx-main").waitFor();
      }
      await check(page, path => page.goto(origin + path));
      assert.deepEqual(errors, []);
      console.log("PASS", check.name);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
