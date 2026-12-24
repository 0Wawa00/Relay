import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const profile = mkdtempSync(join(tmpdir(), "relay-group-ui-"));
const app = await electron.launch({
  executablePath: resolve(
    process.argv[2] || "build/Relay.app/Contents/MacOS/Relay",
  ),
  args: [`--user-data-dir=${profile}`],
  timeout: 15000,
});

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const see = (text) =>
    page.getByText(text, { exact: true }).first().waitFor({ state: "visible" });

  await see("本机已连接");
  await see("创建你的第一个协作群聊");
  assert.equal(await page.getByText("副本整理").count(), 0);

  // Verify roles modal shows 6 built-in roles
  await page.getByRole("button", { name: /角色与提示词/ }).click();
  await see("角色与系统提示词");
  await see("开发者");
  await see("代码评审者");
  await page.getByRole("button", { name: "关闭" }).click();

  // Seed an agent via real IPC and create a group through the UI modal
  const savedAgent = await page.evaluate(() =>
    window.relay.saveAgent({
      name: "Smoke API",
      kind: "openai_compat",
      endpoint: "http://127.0.0.1:9/v1",
      model: "gpt-test",
    }),
  );
  assert.ok(savedAgent.agent?.id);

  // Open Agents modal to confirm connected tab lists it
  await page.getByRole("button", { name: /Agent 连接/ }).first().click();
  await see("Agent 连接与检测");
  await see("Smoke API");
  await page.getByRole("button", { name: "关闭" }).click();

  // Create group via modal
  await page.getByRole("button", { name: "新建群聊" }).first().click();
  await see("创建协作群聊");
  await page.getByPlaceholder("例如：Bug 修复小组").fill("UI E2E 群聊");
  await page.getByRole("button", { name: "创建群聊" }).click();
  await see("UI E2E 群聊");
  await see("编辑成员");

  // Responsive breakpoint check (no horizontal overflow)
  for (const width of [1340, 1000, 760]) {
    await page.setViewportSize({ width, height: 820 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    assert.equal(overflow, false, `horizontal overflow at width ${width}`);
  }

  // Delete group via UI modal and verify welcome screen returns
  await page.getByRole("button", { name: "删除" }).click();
  await see("删除协作群聊");
  await page.getByRole("button", { name: "确认删除" }).click();
  await see("创建你的第一个协作群聊");

  assert.deepEqual(errors, []);
  console.log("group-chat UI, roles, agents, modal, delete and breakpoint checks passed");
} finally {
  await app.close();
}
