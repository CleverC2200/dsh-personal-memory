import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("../../dsh-gea-plugin/node_modules/@playwright/test");
const url = process.env.MEMORY_UI_URL;
const output = process.env.MEMORY_UI_OUTPUT;
if (!url || !output) throw Error("MEMORY_UI_URL and MEMORY_UI_OUTPUT required");

test("recent results stay collapsed, refresh safely, distinguish outcomes, and reset with identity", async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    let activity = [
      { recall: { status: "matched", injectedCount: 1, candidateCount: 5 }, generation: "created" },
      { recall: { status: "partial", injectedCount: 2 }, generation: "partial" },
      { recall: { status: "partial", injectedCount: 0 } },
      { recall: { status: "empty", injectedCount: 0 }, generation: "no_candidate" },
      { recall: { status: "skipped", injectedCount: 0 }, generation: "disabled" },
      { recall: { status: "unavailable", injectedCount: 0 }, generation: "failed" },
      { generation: "completed" },
      { generation: "unknown" },
      { generation: "applied_cleanup" },
      { generation: "invalidated" },
    ].map((entry) => ({ at: "2026-12-14T10:00:00.000Z", ...entry }));
    await page.route("**/api/gea-proof/memory/list", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (activity !== undefined) body.value.activity = activity;
      else delete body.value.activity;
      await route.fulfill({ response, json: body });
    });
    await page.goto(url);
    const details = page.locator(".gea-memory-activity");
    await details.waitFor();
    assert.equal(await details.getAttribute("open"), null);
    assert.equal(await details.getByText("已新增记忆。", { exact: false }).isVisible(), false);
    await details.locator("summary").click();
    await details.getByText("查询：已找到相关记忆，召回 5 条，提供给模型 1 条。", { exact: true }).waitFor();
    await details.getByText("查询：本轮查询部分完成或受限，提供给模型 2 条。", { exact: true }).waitFor();
    await details.getByText("查询：本轮查询部分完成或受限，提供给模型 0 条。", { exact: true }).waitFor();
    await details.getByText("查询：本轮已查询，未找到相关记忆。", { exact: true }).waitFor();
    await details.getByText("查询：本轮未查询个人记忆。", { exact: true }).waitFor();
    await details.getByText("查询：本轮查询未能完成。", { exact: true }).waitFor();
    await details.getByText("写入：保存失败。请重新表达需要记住的信息。", { exact: true }).waitFor();
    await details.getByText("写入：已处理，旧版回执未说明是否新增或更新。", { exact: true }).waitFor();
    await details.getByText("写入：保存结果待确认，目前无法确认是否已保存。", { exact: true }).waitFor();
    await details.getByText("写入：新内容已生效，旧版清理待确认。", { exact: true }).waitFor();
    assert.equal(await details.getByRole("button", { name: /重试|重放|重新表达/ }).count(), 0);
    await page.screenshot({ animations: "disabled", path: join(output, "activity-1280.png") });
    activity = [{
      at: "2026-12-14T10:01:00.000Z",
      generation: "updated",
      content: "不得展示的原始正文",
      operationId: "不得展示的操作编号",
    }];
    await details.getByRole("button", { name: "刷新结果" }).click();
    await details.getByText("写入：已更新记忆。", { exact: true }).waitFor();
    assert.equal(await page.getByText(/不得展示/).count(), 0);
    activity = [];
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("memory-fixture-identity", { detail: "synthetic-bob" })));
    await details.getByText("本机暂无最近结果。", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await details.getAttribute("open"), null);
    assert.equal(await details.getByText("写入：已更新记忆。", { exact: true }).count(), 0);
    await details.locator("summary").click();
    await details.getByText("本机暂无最近结果。", { exact: true }).waitFor();
    await page.setViewportSize({ width: 960, height: 720 });
    await page.screenshot({ animations: "disabled", path: join(output, "activity-empty-960.png") });
    activity = undefined;
    await page.reload();
    await page.locator(".gea-memory-toggle").getByText(/^已开启$|^已关闭$/).waitFor();
    await details.waitFor({ state: "hidden" });
    console.log(JSON.stringify({
      defaultCollapsed: true,
      statusesDistinct: true,
      manualRefresh: true,
      rawContentHidden: true,
      identityCleared: true,
      oldHostCompatible: true,
      dimensions: ["1280x720", "960x720"],
    }));
  } finally {
    await browser.close();
  }
});
