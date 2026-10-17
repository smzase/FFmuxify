// Test the built EXE's real IPC, disk writes and restart using isolated profiles.
import { chromium, expect } from "@playwright/test";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { get } from "node:http";
import path from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const processes = execFileSync("tasklist", ["/FI", "IMAGENAME eq ffmuxify.exe", "/FO", "CSV", "/NH"], { windowsHide: true, encoding: "utf8" });
assert(!processes.toLowerCase().includes('"ffmuxify.exe"'), "Close FFmuxify before testing; never attach to the user's instance.");
const root = path.resolve(".qa", "groups-" + Date.now());
mkdirSync(root, { recursive: true });
writeFileSync(path.join(root, "app_settings.json"), JSON.stringify({ close_behavior: "exit", theme_mode: "light", window_geometry: [40, 40, 1100, 800] }));
const names = ["1", "111", "2", "LV999的村民", "乱世千金", "夏日口袋", "阿尔玛"];
writeFileSync(path.join(root, "profiles.json"), JSON.stringify(Object.fromEntries(names.map(name => [name, {}]))));
writeFileSync(path.join(root, "profile_order.json"), JSON.stringify(names));
const read = name => JSON.parse(readFileSync(path.join(root, name + ".json"), "utf8"));
const diskState = () => ({ order: read("profile_order"), groups: read("profile_groups"), groupOrder: read("profile_group_order") });
const endpoint = port => new Promise((resolve, reject) => {
  const request = get(`http://127.0.0.1:${port}/json/version`, response => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", chunk => { body += chunk; });
    response.on("end", () => {
      try {
        assert.equal(response.statusCode, 200);
        const data = JSON.parse(body);
        assert(data.webSocketDebuggerUrl);
        resolve(data.webSocketDebuggerUrl);
      } catch (error) { reject(error); }
    });
  });
  request.setTimeout(500, () => request.destroy(new Error("CDP not ready")));
  request.on("error", reject);
});
const freePort = async () => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};
let saved;
for (const phase of ["edit", "restart"]) {
  const port = await freePort();
  const child = spawn(path.resolve("src-tauri/target/release/ffmuxify.exe"), [], {
    windowsHide: true, stdio: "ignore",
    env: { ...process.env, FFMUXIFY_CONFIG_DIR: root, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  });
  let browser;
  try {
    let socket;
    for (let attempt = 0; attempt < 60; attempt++) {
      assert(child.exitCode === null, "Test instance exited before initialization");
      try { socket = await endpoint(port); break; } catch { await delay(150); }
    }
    assert(socket, "WebView2 endpoint unavailable; native verification did not run");
    browser = await chromium.connectOverCDP(socket, { timeout: 10000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent("page");
    page.setDefaultTimeout(10000);
    await expect(page.getByRole("button", { name: "全局设置" })).toBeVisible();
    const native = (cmd, args = {}) => page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
    const loaded = await native("load_state");
    assert.equal(path.resolve(loaded.config_dir), root, "Refuse to operate outside the isolated config directory");
    if (phase === "edit") {
      for (const name of ["乱世千金", "夏日口袋"]) {
        const from = await page.getByRole("button", { name, exact: true }).boundingBox();
        const to = await page.locator(".profile").last().boundingBox();
        await page.mouse.move(from.x + 90, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + 90, to.y + to.height / 2, { steps: 15 });
        await page.mouse.up();
        await expect(page.locator(".profile").last()).toHaveText(name);
      }
      await expect.poll(() => read("profile_order")).toEqual(["1", "111", "2", "LV999的村民", "阿尔玛", "乱世千金", "夏日口袋"]);
      await page.getByRole("button", { name: "1", exact: true }).click();
      await page.getByRole("button", { name: "2", exact: true }).click({ modifiers: ["Shift"] });
      await page.getByRole("button", { name: "新建组", exact: true }).click();
      await page.getByRole("textbox", { name: "组名称" }).fill("测试新建组");
      await page.keyboard.press("Enter");
      await expect(page.locator(".profile-group-list .profile")).toHaveText(["1", "111", "2"]);
      await expect.poll(() => {
        const s = diskState();
        return s.groups[s.groupOrder[0]]?.profile_order;
      }).toEqual(["1", "111", "2"]);
      await page.locator(".profile-group-header").click();
      await expect.poll(() => {
        const s = diskState();
        return s.groups[s.groupOrder[0]]?.collapsed;
      }).toBe(true);
      saved = diskState();
    } else {
      assert.deepEqual(diskState(), saved);
      await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveText(["LV999的村民", "阿尔玛", "乱世千金", "夏日口袋"]);
      await expect(page.locator(".profile-group-header")).toHaveText("测试新建组3");
      await expect(page.locator(".profile-group-header")).toHaveAttribute("aria-expanded", "false");
      await page.locator(".profile-group-header").click();
      await expect(page.locator(".profile-group-list .profile")).toHaveText(["1", "111", "2"]);
      await page.screenshot({ path: path.join(root, "restarted.png"), animations: "disabled" });
    }
    // Use the real frontend close handler, not a direct finish_close shortcut.
    await native("plugin:event|emit", { event: "close-requested", payload: { quit: true } }).catch(() => {});
    await expect.poll(() => child.exitCode, { timeout: 10000 }).not.toBeNull();
    if (phase === "edit") assert.deepEqual(diskState(), saved, "Closing must not overwrite the latest order/groups");
  } finally {
    await browser?.close().catch(() => {});
    if (child.exitCode === null) child.kill();
  }
}
console.log(JSON.stringify({ root, autosave: "passed", closeSnapshot: "passed", restart: "passed" }, null, 2));
