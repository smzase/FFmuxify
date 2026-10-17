import { expect, test, type Page } from "@playwright/test";
import { defaultSettings, newProfile } from "../src/state";

async function desktopPersistence(page: Page) {
  const names = ["1", "111", "2", "LV999的村民", "乱世千金", "夏日口袋", "阿尔玛"];
  const initial = { settings: { ...defaultSettings(), close_behavior: "exit" }, profiles: Object.fromEntries(names.map(name => [name, newProfile()])), profile_order: names, profile_groups: {}, profile_group_order: [], config_dir: "Isolated IPC mock" };
  await page.route("**/src/main.tsx", async route => {
    const response = await route.fetch();
    const bootstrap = `
      import { mockIPC } from "/node_modules/@tauri-apps/api/mocks.js";
      // Model Tauri's actual argument names, not the frontend's snapshot shape.
      let saved = JSON.parse(localStorage.getItem("desktop-state") || "null") || ${JSON.stringify(initial)};
      mockIPC(async (cmd, args) => {
        if (cmd === "load_state") return structuredClone(saved);
        if (cmd === "save_state" || cmd === "finish_close") {
          localStorage.setItem(cmd + "-args", JSON.stringify(args));
          saved = {
            ...saved, settings: args.settings, profiles: args.profiles,
            profile_order: args.profileOrder ?? saved.profile_order,
            profile_groups: args.profileGroups ?? saved.profile_groups,
            profile_group_order: args.profileGroupOrder ?? saved.profile_group_order,
          };
          localStorage.setItem("desktop-state", JSON.stringify(saved));
        }
      }, { shouldMockEvents: true });
    `;
    await route.fulfill({ response, body: bootstrap + await response.text() });
  });
  await page.goto("/");
  await expect(page.locator(".profile")).toHaveCount(names.length);
}

test("desktop autosave and close preserve groups and non-alphabetical order through IPC", async ({ page }) => {
  await desktopPersistence(page);
  for (const name of ["乱世千金", "夏日口袋"]) {
    const from = await page.getByRole("button", { name, exact: true }).boundingBox();
    const to = await page.locator(".profile").last().boundingBox();
    await page.mouse.move(from!.x + 90, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + 90, to!.y + to!.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator(".profile").last()).toHaveText(name);
  }
  await page.getByRole("button", { name: "1", exact: true }).click();
  await page.getByRole("button", { name: "2", exact: true }).click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "新建组", exact: true }).click();
  await page.getByRole("textbox", { name: "组名称" }).fill("测试新建组");
  await page.keyboard.press("Enter");
  await expect(page.locator(".profile-group-header")).toHaveText("测试新建组3");
  await page.locator(".profile-group-header").click();
  await expect.poll(() => page.evaluate(() => {
    const args = JSON.parse(localStorage.getItem("save_state-args") || "{}");
    return args.profileGroups?.[args.profileGroupOrder?.[0]]?.collapsed;
  })).toBe(true);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("save_state-args")!));
  expect(before.profileOrder).toEqual(["1", "111", "2", "LV999的村民", "阿尔玛", "乱世千金", "夏日口袋"]);
  expect(before.profileGroups[before.profileGroupOrder[0]].profile_order).toEqual(["1", "111", "2"]);
  expect(before).not.toHaveProperty("profile_order");
  // Exercise the same close-requested listener as window close/tray quit.
  await page.evaluate(async () => {
    // @ts-expect-error Vite serves the installed Tauri event module in the test browser.
    const { emit } = await import("/node_modules/@tauri-apps/api/event.js");
    await emit("close-requested", { quit: true });
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("finish_close-args") || "null"))).toEqual({ ...before, exit: true });
  await page.reload();
  await expect(page.locator(".profile-group-header")).toHaveText("测试新建组3");
  await expect(page.locator(".profile-group-header")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveText(["LV999的村民", "阿尔玛", "乱世千金", "夏日口袋"]);
  await page.locator(".profile-group-header").click();
  await expect(page.locator(".profile-group-list .profile")).toHaveText(["1", "111", "2"]);
});
