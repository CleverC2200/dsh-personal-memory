import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("../../dsh-gea-plugin/node_modules/@playwright/test");
const url = process.env.MEMORY_UI_URL;
const output = process.env.MEMORY_UI_OUTPUT;
if (!url || !output) throw Error("MEMORY_UI_URL and MEMORY_UI_OUTPUT required");
test("new account completes the four-step guide, reconciles a lost response and edits through real Core settings", async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const modal = page.getByRole("dialog", { name: "GEA 个性化设置" });
    const action = (name) => modal.getByRole("button", { name, exact: true }).first().click();
    const shot = async (name) => {
      const { width, height } = await modal.boundingBox();
      assert.ok(width <= 600 && height <= 604);
      assert.equal(
        await modal.locator(".mg-body").evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
      );
      await modal.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
    };
    await page.goto(url + "#home");
    await modal.waitFor();
    await action("稍后设置");
    await modal.waitFor({ state: "hidden" });
    await page.reload();
    await page.getByRole("button", { name: "继续个性化设置" }).click();
    await modal.waitFor();
    for (const name of [
      "浙江省区",
      "江苏省区",
      "河南省区",
      "湖北省区",
      "湖南省区",
      "广西省区",
      "海南省区",
      "汤圆",
      "面点",
    ])
      await action(name);
    await shot("scope");
    await action("华东大区");
    await action("取消");
    assert.equal(await modal.locator("[aria-pressed=true]").count(), 9);
    await action("下一步");
    await action("详细展开");
    await action("表格对比");
    assert.doesNotMatch(await modal.innerText(), /浙江省区/);
    await shot("expression");
    await action("下一步");
    await action("先看异常再看原因");
    await action("对比上期");
    await modal.locator("summary").click();
    await modal.locator("textarea").fill("先分析前三个分仓");
    await shot("habits");
    await action("下一步");
    await shot("confirmation");
    assert.match(await modal.innerText(), /先分析前三个分仓/);
    await action("修改");
    await action("水饺");
    await action("取消修改");
    assert.doesNotMatch(await modal.innerText(), /水饺/);
    await page.setViewportSize({ width: 390, height: 640 });
    await shot("confirmation-narrow");
    let writes = 0;
    await page.route("**/memory/profile-save", async (route) => {
      ++writes;
      if (writes === 1) {
        await route.fetch();
        await route.abort();
      } else await route.continue();
    });
    await action("确认并开始问数");
    await modal.waitFor({ state: "hidden" });
    assert.equal(writes, 1);
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/memory/profile")),
      page.reload(),
    ]);
    assert.equal(await modal.count(), 0);
    await page.setViewportSize({ width: 1152, height: 760 });
    await page.goto(url);
    await page.reload();
    await page.getByRole("button", { name: "修改设置" }).click();
    assert.equal(await modal.locator("[aria-pressed=true]").count(), 9);
    await action("水饺");
    await action("下一步");
    await action("下一步");
    await action("下一步");
    await action("确认保存");
    await modal.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "修改设置" }).click();
    assert.equal(await modal.locator("[aria-pressed=true]").count(), 10);
    await action("面点");
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("memory-fixture-identity", { detail: null })),
    );
    await modal.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
