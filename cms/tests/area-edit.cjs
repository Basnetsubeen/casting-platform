// Run only against the disposable Controller fixture on localhost:37281.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright-core");

async function test() {
  const origin = "http://localhost:37281";
  const password = process.env.TEST_CONTROLLER_PASSWORD;
  assert(password, "Set the disposable reviewer password");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/gateway/areas");
    await page.locator("[autocomplete=username]").fill("reviewer");
    await page.locator("[type=password]").fill(password);
    await page.locator("form.auth-card [type=submit]").click();

    const name = "Edit " + randomUUID().slice(0, 8);
    const click = label => page.getByRole("button", { name: label, exact: true }).last().click();
    await click("Add an area");
    const drawer = page.locator("dialog[open], [role=dialog]:visible").last();
    const field = drawer.getByLabel("Name", { exact: true });
    await field.fill(name);
    await drawer.getByLabel(/^Access code$/).check();
    await drawer.getByLabel(/Free, after/).uncheck();
    await click("Add area");
    await page.getByText(name, { exact: true }).first().click();
    const updated = name + " updated";
    await field.fill(updated);
    const saving = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/api/wifi/areas/"));
    await click("Save");
    const response = await saving;
    const body = response.request().postDataJSON();
    for (const key of ["createdAt", "passwordNow", "secret", "id"]) assert(!(key in body), key);
    assert.equal(response.status(), 200);
    await page.reload();
    await page.getByText(updated, { exact: true }).first().click();
    assert.equal(await field.inputValue(), updated);
    assert(await drawer.getByLabel(/^Access code$/).isChecked());
    console.log("Service area name and access method survived save and reload");
  } finally {
    await browser.close();
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
