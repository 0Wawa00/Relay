import { _electron as electron } from "playwright-core";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const profile = mkdtempSync(join(tmpdir(), "relay-check-"));
const executablePath = resolve(
  process.argv[2] || "build/Relay.app/Contents/MacOS/Relay",
);
const launch = () =>
  electron.launch({
    executablePath,
    args: ["--user-data-dir=" + profile],
    timeout: 20000,
  });
const app = await launch();
const page = await app.firstWindow();
page.setDefaultTimeout(5000);
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const see = (text) => page.getByText(text, { exact: true }).first().waitFor();
const shot = (name) => page.screenshot({ path: "build/" + name + ".png" });
const resize = async (width, height) => {
  await app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0].setSize(...size),
    [width, height],
  );
  await page.waitForFunction((w) => innerWidth === w, width);
};
try {
  page.on("pageerror", (e) => console.error(e));
  await see("本机已连接");
  await shot("new");
  await click("填入示例");
  await click("开始接力");
  await see("待验收");
  await shot("workspace");
  await click("版本差异");
  await see("完整内容 · A2");
  await page.getByLabel("查看版本").selectOption("0");
  await see("完整内容 · A1");
  await click("回到最新版本 A2");
  await click("协作动态");
  await page.getByLabel("添加笔记").fill("重启后保留的笔记");
  await click("保存笔记");
  await see("重启后保留的笔记");
  await click("暂停");
  await see("已暂停");
  await click("恢复");
  await see("待验收");
  await click("检查报告");
  await click("登记阻塞");
  await page.getByLabel("交接内容").fill("核对有效性标记");
  await click("确认");
  await see("有阻塞");
  await click("退回");
  await page.getByLabel("交接内容").fill("请修改格式");
  await click("确认");
  await see("已退回");
  await click("提交新版");
  await page.getByLabel("交接内容").fill('{"valid":true}\n');
  await click("确认");
  await see("有阻塞");
  await click("检查报告");
  await click("填写复核依据");
  await page.getByLabel("交接内容").fill("检查了 valid 字段");
  await click("确认");
  await see("待验收");
  await click("验收 A3");
  await click("确认");
  await see("已完成");
  const dest = join(profile, "export.json");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, dest);
  await click("导出 A3");
  await see("副本已导出");
  assert.equal(readFileSync(dest, "utf8"), '{"valid":true}\n');
  await click("新建任务");
  await page.getByRole("button", { name: /只审一次/ }).click();
  const input = join(profile, "invalid.py");
  writeFileSync(input, "if True:");
  await page.locator("input[type=file]").setInputFiles(input);
  await page.waitForFunction(
    () =>
      document.querySelector('input[aria-label="文件名"]').value ===
      "invalid.py",
  );
  await click("开始审查");
  await see("有阻塞");
  assert.equal(readFileSync(input, "utf8"), "if True:");
  assert.ok(await page.getByRole("button", { name: "验收 A1" }).isDisabled());
  await click("检查报告");
  for (const w of [1081, 1080, 811, 810, 390]) {
    await resize(w, 800);
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector(".center").scrollWidth <=
            document.querySelector(".center").clientWidth,
      ),
    );
  }
  await shot("mobile");
  await click("打开任务");
  await see("最近任务");
  await page.keyboard.press("Escape");
  await click("任务详情");
  await see("工作流程");
  await page.keyboard.press("Escape");
  console.log(
    "review, revision, acceptance, export, import and breakpoint checks passed",
  );
} catch (e) {
  await shot("failure");
  console.error((await page.locator("body").innerText()).slice(-650));
  throw e;
} finally {
  await app.close();
}
const again = await launch();
try {
  const restored = await again.firstWindow();
  await restored.locator(".badge.blocked").waitFor({ timeout: 6000 });
  await restored
    .getByRole("button", { name: "整理导出配置" })
    .click({ timeout: 5000 });
  await restored
    .getByText("重启后保留的笔记", { exact: true })
    .waitFor({ timeout: 5000 });
  await restored
    .getByRole("button", { name: "删除本地任务" })
    .click({ timeout: 5000 });
  await restored
    .getByRole("button", { name: "确认", exact: true })
    .click({ timeout: 5000 });
  await restored.getByText("已删除本地任务").waitFor({ timeout: 5000 });
  console.log("SQLite restore and removal ok");
} finally {
  await again.close();
}
