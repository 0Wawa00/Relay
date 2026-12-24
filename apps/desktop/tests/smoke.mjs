import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const profile = mkdtempSync(join(tmpdir(), "relay-ui-"));
const started = performance.now();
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
  page.on("pageerror", (e) => console.error(e.message));
  console.log(await page.locator("body").innerText());
  const status = await page.evaluate(() => window.relay.status());
  assert.equal(status.mode, "local");
  assert.equal(status.transport, "unix-socket");
  assert.match(status.runtime, /^node-/);
  console.log(
    "ready ms",
    Math.round(performance.now() - started),
    status.runtime,
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].close(),
  );
  assert.equal(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isVisible(),
    ),
    false,
  );
  await app.evaluate(({ app }) => {
    app.emit("activate");
  });
  assert.equal(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isVisible(),
    ),
    true,
  );
  assert.deepEqual(await page.evaluate(() => window.relay.status()), status);
  console.log("reopen ok");
} finally {
  await app.close();
}
