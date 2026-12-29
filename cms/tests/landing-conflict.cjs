// Use on a disposable, seeded controller only. No change should commit, even
// when the first instruction and the slide program are both valid.
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

async function run() {
  const origin = "http://localhost:37281";
  const { TEST_CONTROLLER_PASSWORD } = process.env;
  assert(TEST_CONTROLLER_PASSWORD, "Set the disposable reviewer password");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + "/casting/landing");
    await page.locator("[autocomplete=username]").fill("reviewer");
    await page.locator("[type=password]").fill(TEST_CONTROLLER_PASSWORD);
    await page.locator("form.auth-card [type=submit]").click();

    const title = page.getByLabel("Screen title");
    const step = page.getByLabel("Title of step 1");
    const before = [await title.inputValue(), await step.inputValue()];
    const change = "Trial " + Date.now();
    await title.fill(change);
    await step.fill(change);
    await page.route("**/api/landing-page", route => {
      if (route.request().method() !== "PUT") return route.continue();
      const data = route.request().postDataJSON();
      assert.equal(data.instructionEdits.length, 1);
      data.instructionEdits.push({ id: "deleted-step", title: "Removed", description: "Removed" });
      return route.continue({ postData: JSON.stringify(data) });
    });
    const response = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/api/landing-page"));
    await page.getByRole("button", { name: "Save casting page" }).click();
    assert.equal((await response).status(), 409);
    await page.getByText(/Casting instructions changed/).waitFor();
    assert.equal(await step.inputValue(), change);
    await page.reload();
    assert.deepEqual([await title.inputValue(), await step.inputValue()], before);
    console.log("Casting page and instructions rolled back together");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
