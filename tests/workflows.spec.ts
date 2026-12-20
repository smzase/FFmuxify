import { expect, test, type Page } from "@playwright/test";
import { defaultSettings, newProfile } from "../src/state";

async function loaded(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "示例配置", exact: true })).toBeVisible();
}

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const selectors = ["html", "body", ".app-shell", ".sidebar", ".main-content", ".bottom-grid", ".workspace"];
    return selectors.flatMap(selector => {
      const node = document.querySelector(selector) as HTMLElement;
      return node && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) ? [{ selector, height: [node.scrollHeight, node.clientHeight], width: [node.scrollWidth, node.clientWidth] }] : [];
    });
  });
  expect(overflow).toEqual([]);
  const bottomGap = await page.locator(".sidebar").evaluate(node => window.innerHeight - node.getBoundingClientRect().bottom);
  expect(bottomGap).toBe(10);
  for (const element of await page.locator(".workspace input, .workspace button, .workspace textarea").all()) {
    await expect(element).toBeInViewport({ ratio: 1 });
  }
}

test("minimum window fits both workflows and both parameter modes", async ({ page }, info) => {
  await loaded(page);
  await page.setViewportSize({ width: 1100, height: 770 });
  await noOverflow(page);
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Pass 1 参数", { exact: true })).toHaveCount(0);
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveCount(0);
  await page.getByLabel("Pass 1 参数", { exact: true }).fill("-c:v libx264 -preset slow -b:v 4M -an -f null NUL");
  await page.getByLabel("Pass 2 参数", { exact: true }).fill("-c:v libx264 -preset slow -b:v 4M -c:a aac -b:a 192k");
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("encode-two-pass-min.png"), animations: "disabled" });
  await page.getByLabel("启用 VapourSynth", { exact: true }).check();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("encode-two-pass-vs-min.png"), animations: "disabled" });
  await page.getByLabel("启用 VapourSynth", { exact: true }).uncheck();
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("mux-min.png"), animations: "disabled" });
  const actions = await page.locator(".section-actions").evaluateAll(nodes => nodes.map(node => {
    const card = node.closest(".mux-form")!;
    return Math.abs(card.getBoundingClientRect().right - node.getBoundingClientRect().right);
  }));
  expect(actions.every(distance => distance <= 15)).toBeTruthy();
});

test("light and dark layouts match the original panel structure", async ({ page }, info) => {
  await loaded(page);
  await noOverflow(page);
  await expect(page.getByText("Video workflow studio")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /保存/ })).toHaveCount(0);
  await page.getByLabel("CRF / 单次参数", { exact: true }).fill("-c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p");
  await page.screenshot({ path: info.outputPath("encode-light.png"), animations: "disabled" });
  await page.getByRole("button", { name: "切换主题" }).click();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(25, 26, 27)");
  await expect(page.locator(".profile-list")).toHaveCSS("scrollbar-color", "rgb(83, 84, 91) rgba(0, 0, 0, 0)");
  await page.screenshot({ path: info.outputPath("encode-dark.png"), animations: "disabled" });
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("mux-dark.png"), animations: "disabled" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByLabel("混流日志", { exact: true })).toBeVisible();
  await expect(page.getByLabel("子集日志", { exact: true })).toBeVisible();
});

test("edits save immediately, custom presets support CRUD, drag reorder, duplicate and legacy selectors are gone", async ({ page }) => {
  await loaded(page);
  for (const legacy of ["CPU", "QSV", "NVENC", "VCN", "X264", "X265", "X266", "AV1"]) {
    await expect(page.getByRole("radio", { name: legacy, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole("radio", { name: "有字幕", exact: true })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "无字幕", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("启用字幕", { exact: true })).toBeChecked();

  const subBox = await page.getByLabel("启用字幕", { exact: true }).boundingBox();
  const vsBox = await page.getByLabel("启用 VapourSynth", { exact: true }).boundingBox();
  const passBox = await page.getByLabel("启用 2-Pass Mode", { exact: true }).boundingBox();
  expect(subBox!.x).toBeLessThan(vsBox!.x);
  expect(vsBox!.x).toBeLessThan(passBox!.x);

  await expect(page.getByRole("radio", { name: "配置1", exact: true })).toHaveAttribute("data-state", "on");
  await expect.poll(async () => (await page.locator(".preset-bar .segmented-indicator").boundingBox())?.width ?? 0).toBeGreaterThan(20);
  await page.getByRole("radio", { name: "配置1", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "复制配置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "删除配置" })).toHaveAttribute("data-disabled", "");
  await page.keyboard.press("Escape");

  await page.getByLabel("源视频目录", { exact: true }).fill("D:\\视频\\Source");
  await page.getByLabel("视频滤镜", { exact: true }).fill("setparams=color_primaries=bt709,ass='<sub>'");
  await page.getByLabel("CRF / 单次参数", { exact: true }).fill("-c:v libx264 -crf 19");
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("setparams=color_primaries=bt709,ass='<sub>'");
  await page.getByLabel("Pass 1 参数", { exact: true }).fill("-b:v 4M -f null NUL");

  // Duplicate preset via right-click context menu.
  await page.getByRole("radio", { name: "配置1", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制配置" }).click();
  await expect(page.getByRole("radio", { name: "配置1_复制", exact: true })).toHaveAttribute("data-state", "on");
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("setparams=color_primaries=bt709,ass='<sub>'");
  await expect(page.getByLabel("Pass 1 参数", { exact: true })).toHaveValue("-b:v 4M -f null NUL");
  await page.getByRole("radio", { name: "配置1_复制", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除配置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除配置" }).click();

  // Create preset via '+' with default name "配置2", duplicate check, then accept.
  await page.getByRole("button", { name: "新建参数配置", exact: true }).click();
  const presetInput = page.getByRole("textbox", { name: "参数配置名称" });
  await expect(presetInput).toHaveValue("配置2");
  await presetInput.fill("配置1");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("该参数配置名称已存在");
  await presetInput.fill("配置2");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("radio", { name: "配置2", exact: true })).toHaveAttribute("data-state", "on");
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("");
  await page.getByLabel("启用字幕", { exact: true }).uncheck();
  await expect(page.getByLabel("源视频目录", { exact: true })).toHaveValue("");
  await page.getByLabel("视频滤镜", { exact: true }).fill("scale=1280:-2");

  // Rename preset via right-click context menu.
  await page.getByRole("radio", { name: "配置2", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await page.getByRole("textbox", { name: "参数配置名称" }).fill("高画质 x265");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("radio", { name: "高画质 x265", exact: true })).toHaveAttribute("data-state", "on");

  // Drag-reorder presets horizontally and verify persistence.
  const presetRadios = page.locator('.preset-strip [role="radio"]');
  await expect(presetRadios).toHaveText(["配置1", "高画质 x265"]);
  const firstBox = await presetRadios.first().boundingBox();
  const secondBox = await presetRadios.last().boundingBox();
  await page.mouse.move(firstBox!.x + firstBox!.width / 2, firstBox!.y + firstBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(secondBox!.x + secondBox!.width / 2 + 10, secondBox!.y + secondBox!.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(presetRadios).toHaveText(["高画质 x265", "配置1"]);

  // Switching presets switches subtitle mode and keeps with_sub / no_sub paths independent.
  await page.getByRole("radio", { name: "配置1", exact: true }).click();
  await expect(page.getByLabel("启用字幕", { exact: true })).toBeChecked();
  await expect(page.getByLabel("源视频目录", { exact: true })).toHaveValue("D:\\视频\\Source");
  await page.reload();
  await expect(page.locator('.preset-strip [role="radio"]')).toHaveText(["高画质 x265", "配置1"]);
  await expect(page.getByLabel("源视频目录", { exact: true })).toHaveValue("D:\\视频\\Source");
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("setparams=color_primaries=bt709,ass='<sub>'");
  await expect(page.getByLabel("Pass 1 参数", { exact: true })).toHaveValue("-b:v 4M -f null NUL");
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).uncheck();
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveValue("-c:v libx264 -crf 19");

  await page.getByRole("radio", { name: "高画质 x265", exact: true }).click();
  await expect(page.getByLabel("启用字幕", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("scale=1280:-2");

  // Delete renamed preset via right-click context menu.
  await page.getByRole("radio", { name: "高画质 x265", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除配置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除配置" }).click();
  await expect(page.getByRole("radio", { name: "高画质 x265", exact: true })).toHaveCount(0);
});

test("legacy matrix and split with_sub/no_sub presets merge with conflict prefixes", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("ffmuxify-preview", JSON.stringify({
      settings: {
        theme_mode: "light",
        default_params_matrix: {
          CPU: { X264: { crf: "-c:v libx264 -crf 20" }, X265: { crf: "   " } },
          NVENC: { AV1: { crf: "" } },
        },
      },
      profiles: {
        "旧配置": {
          has_subtitle_mode: true,
          selected_hw_with_sub: "NVENC",
          selected_codec_with_sub: "AV1",
          param_matrix_with_sub: {
            CPU: { X264: { crf: "-c:v libx264 -crf 18" }, X265: { crf: "" } },
            NVENC: { AV1: { crf: "-cq 22" } },
          },
          param_matrix_no_sub: {
            CPU: { X264: { crf: "" } },
          },
        },
        "拆分配置": {
          has_subtitle_mode: false,
          selected_preset_with_sub: "preset-1",
          selected_preset_no_sub: "preset-1",
          encode_presets_with_sub: [
            { id: "preset-1", name: "配置1", crf: "-c:v libx264 -crf 19" },
            { id: "preset-2", name: "仅字幕", crf: "-c:v libx264 -crf 21" },
          ],
          encode_presets_no_sub: [
            { id: "preset-1", name: "配置1", crf: "-c:v libx265 -crf 18" },
            { id: "preset-2", name: "仅无字幕", crf: "-c:v libx265 -crf 17" },
          ],
        },
      },
      profile_order: ["旧配置", "拆分配置"],
      profile_groups: {},
      profile_group_order: [],
      config_dir: "Browser preview",
    }));
  });
  await page.goto("/");
  await expect(page.getByRole("radio", { name: "CPU X264", exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "NVENC AV1", exact: true })).toHaveAttribute("data-state", "on");
  await expect(page.getByRole("radio", { name: "CPU X265", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveValue("-cq 22");

  // Switch to merged split profile: conflicting names get [有字幕] / [无字幕] and auto-toggle 启用字幕.
  await page.getByRole("button", { name: "拆分配置", exact: true }).click();
  await expect(page.locator('.preset-strip [role="radio"]')).toHaveText(["[有字幕]配置1", "仅字幕", "[无字幕]配置1", "仅无字幕"]);
  await expect(page.getByRole("radio", { name: "[无字幕]配置1", exact: true })).toHaveAttribute("data-state", "on");
  await expect(page.getByLabel("启用字幕", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveValue("-c:v libx265 -crf 18");
  await expect(page.getByRole("button", { name: "添加任务", exact: true })).toBeVisible();

  await page.getByRole("radio", { name: "[有字幕]配置1", exact: true }).click();
  await expect(page.getByLabel("启用字幕", { exact: true })).toBeChecked();
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveValue("-c:v libx264 -crf 19");
  await expect(page.getByRole("button", { name: "简繁", exact: true })).toBeVisible();

  const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem("ffmuxify-preview") || "{}"));
  expect(persisted.profiles["旧配置"].param_matrix_with_sub).toBeUndefined();
  expect(persisted.profiles["旧配置"].encode_presets_with_sub).toBeUndefined();
  expect(persisted.profiles["旧配置"].encode_presets).toHaveLength(2);
  expect(persisted.profiles["拆分配置"].encode_presets_with_sub).toBeUndefined();
  expect(persisted.profiles["拆分配置"].encode_presets_no_sub).toBeUndefined();
  expect(persisted.profiles["拆分配置"].encode_presets).toHaveLength(4);
  expect(persisted.settings.default_params_matrix).toBeUndefined();
  expect(persisted.settings.default_encode_presets).toHaveLength(1);
  expect(persisted.settings.default_encode_presets[0].name).toBe("CPU X264");
});

test("default presets in settings populate new profiles and respect draft cancel", async ({ page }) => {
  await loaded(page);
  await page.getByRole("button", { name: "全局设置" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "默认参数", exact: true }).click();
  await dialog.getByLabel("视频滤镜", { exact: true }).fill("discard-filter");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "全局设置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "默认参数", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("视频滤镜", { exact: true })).toHaveValue("");
  await page.getByRole("dialog").getByLabel("视频滤镜", { exact: true }).fill("setparams=color_primaries=bt709,ass='<sub>'");
  await page.getByRole("dialog").getByRole("button", { name: "新建参数配置", exact: true }).click();
  await page.getByRole("textbox", { name: "参数配置名称" }).fill("备用预设");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "全局设置" }).getByRole("radio", { name: "备用预设", exact: true })).toHaveAttribute("data-state", "on");
  await page.getByRole("dialog", { name: "全局设置" }).getByLabel("CRF / 单次参数", { exact: true }).fill("-c:v libx265 -crf 20");
  await page.getByRole("dialog", { name: "全局设置" }).getByRole("button", { name: "确定", exact: true }).click();
  await page.getByRole("button", { name: "新建配置" }).click();
  await page.getByRole("textbox", { name: "配置名称" }).fill("带默认滤镜");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("视频滤镜", { exact: true })).toHaveValue("setparams=color_primaries=bt709,ass='<sub>'");
  await page.getByRole("radio", { name: "备用预设", exact: true }).click();
  await expect(page.getByLabel("CRF / 单次参数", { exact: true })).toHaveValue("-c:v libx265 -crf 20");
});

test("VapourSynth toggle, dialog, inline script, and multiple FFmpeg paths work independently", async ({ page }, info) => {
  await loaded(page);
  // Configure VapourSynth path and two FFmpeg paths in global settings.
  await page.getByRole("button", { name: "全局设置" }).click();
  const settingsDialog = page.getByRole("dialog", { name: "全局设置" });
  await settingsDialog.getByLabel("VapourSynth", { exact: true }).fill("D:/vapoursynth_portable_26H1p/VSPipe.exe");
  await settingsDialog.getByRole("button", { name: "添加路径" }).click();
  await settingsDialog.getByLabel("FFmpeg 名称 1", { exact: true }).fill("自定义 x265");
  await settingsDialog.getByLabel("FFmpeg 路径 1", { exact: true }).fill("D:/ffmpeg/ffmpeg.exe");
  await settingsDialog.getByRole("button", { name: "添加路径" }).click();
  await settingsDialog.getByLabel("FFmpeg 名称 2", { exact: true }).fill("备用 FFmpeg");
  await settingsDialog.getByLabel("FFmpeg 路径 2", { exact: true }).fill("D:/ffmpeg-alt/ffmpeg.exe");
  await settingsDialog.getByLabel("VapourSynth", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("settings-tools-light.png"), animations: "disabled" });
  await settingsDialog.getByRole("button", { name: "确定", exact: true }).click();

  // Verify checkbox appears to the left of 启用 2-Pass Mode.
  const vsBox = await page.getByLabel("启用 VapourSynth", { exact: true }).boundingBox();
  const passBox = await page.getByLabel("启用 2-Pass Mode", { exact: true }).boundingBox();
  expect(vsBox!.x).toBeLessThan(passBox!.x);

  // Enable VS on a no-sub preset; separate presets stay independent.
  await page.getByLabel("启用字幕", { exact: true }).uncheck();
  await page.getByLabel("启用 VapourSynth", { exact: true }).check();
  await page.getByLabel("VPY 脚本", { exact: true }).fill("E:\\anime\\ichijyoma_light.vpy");
  await page.getByRole("combobox", { name: "VapourSynth FFmpeg", exact: true }).click();
  await page.getByRole("option", { name: /自定义 x265/ }).click();
  await page.getByLabel("CRF / 单次参数", { exact: true }).fill("-c:v libx265 -crf 18.0");
  await page.screenshot({ path: info.outputPath("encode-vs-light.png"), animations: "disabled" });

  // Open VS settings dialog, check preview, switch to inline script and save.
  await page.getByRole("button", { name: "参数设置", exact: true }).click();
  const vsDialog = page.getByRole("dialog", { name: "VapourSynth 参数设置" });
  await expect(vsDialog.getByLabel("命令预览")).toContainText("D:/vapoursynth_portable_26H1p/VSPipe.exe");
  await expect(vsDialog.getByLabel("命令预览")).toContainText("D:/ffmpeg/ffmpeg.exe");
  await vsDialog.getByRole("radio", { name: "内联脚本", exact: true }).click();
  await vsDialog.getByLabel("脚本内容", { exact: true }).fill("import vapoursynth as vs\ncore = vs.core\n");
  await expect(vsDialog.getByLabel("命令预览")).toContainText("<临时.vpy>");
  await page.screenshot({ path: info.outputPath("vs-dialog-light.png"), animations: "disabled" });
  await vsDialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(page.getByText("内联脚本（2 行）")).toBeVisible();

  // Check queue tag includes [VS].
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.locator(".queue-item").last()).toContainText("[VS]");

  // New preset starts with VS disabled and 启用字幕 checked.
  await page.getByRole("button", { name: "新建参数配置", exact: true }).click();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("启用字幕", { exact: true })).toBeChecked();
  await expect(page.getByLabel("启用 VapourSynth", { exact: true })).not.toBeChecked();

  // Switch back and reload to confirm persistence.
  await page.getByRole("radio", { name: "配置1", exact: true }).click();
  await page.reload();
  await expect(page.getByLabel("启用字幕", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("启用 VapourSynth", { exact: true })).toBeChecked();
  await expect(page.getByText("内联脚本（2 行）")).toBeVisible();

  // Remove the selected FFmpeg entry in settings and verify warning indicator.
  await page.getByRole("button", { name: "全局设置" }).click();
  const sDialog = page.getByRole("dialog", { name: "全局设置" });
  await sDialog.getByRole("button", { name: "删除 FFmpeg 路径 1" }).click();
  await sDialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "VapourSynth FFmpeg", exact: true })).toContainText("已移除的 FFmpeg");
});

test("profile dialog supports outside close, validation, enter and context actions", async ({ page }) => {
  await loaded(page);
  await page.getByRole("button", { name: "新建配置" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "新建配置" }).click();
  await page.getByRole("textbox", { name: "配置名称" }).fill("示例配置");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("该配置名称已存在");
  await page.getByRole("textbox", { name: "配置名称" }).fill("新的配置");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "新的配置", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("源视频目录", { exact: true }).fill("D:\\CopiedDir");
  await page.getByRole("button", { name: "新的配置", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "重命名" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "复制配置" })).toBeVisible();
  await page.getByRole("menuitem", { name: "复制配置" }).click();
  await expect(page.getByRole("button", { name: "新的配置_复制", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("源视频目录", { exact: true })).toHaveValue("D:\\CopiedDir");
  await page.getByRole("button", { name: "新的配置", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制配置" }).click();
  await expect(page.getByRole("button", { name: "新的配置_复制2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "新的配置_复制2", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除配置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除配置" }).click();
  await page.getByRole("button", { name: "新的配置_复制", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除配置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除配置" }).click();
  await page.getByRole("button", { name: "新的配置", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await page.getByRole("textbox", { name: "配置名称" }).fill("重命名后");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "重命名后", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除配置" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除配置" }).click();
  await expect(page.getByRole("button", { name: "重命名后", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "示例配置", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("profiles support pointer reordering and preserve new items at the bottom", async ({ page }) => {
  await loaded(page);
  for (const name of ["第二配置", "第三配置"]) {
    await page.getByRole("button", { name: "新建配置" }).click();
    await page.getByRole("textbox", { name: "配置名称" }).fill(name);
    await page.keyboard.press("Enter");
  }
  const profiles = page.locator(".profile");
  await expect(profiles).toHaveCount(3);
  await expect(profiles).toHaveText(["示例配置", "第二配置", "第三配置"]);
  const from = await profiles.first().boundingBox(), to = await profiles.last().boundingBox();
  await page.mouse.move(from!.x + 90, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + 90, to!.y + to!.height / 2, { steps: 12 });
  await expect(page.locator(".profile.dragging")).toHaveCount(1);
  await page.mouse.up();
  await expect(profiles).toHaveText(["第二配置", "第三配置", "示例配置"]);
  await page.reload();
  await expect(page.locator(".profile")).toHaveText(["第二配置", "第三配置", "示例配置"]);
  await page.getByRole("button", { name: "新建配置" }).click();
  await page.getByRole("textbox", { name: "配置名称" }).fill("最底部配置");
  await page.keyboard.press("Enter");
  await expect(page.locator(".profile").last()).toHaveText("最底部配置");
  await page.reload();
  await expect(page.locator(".profile").last()).toHaveText("最底部配置");
});

test("profiles can be grouped, collapsed, moved across groups and persisted", async ({ page }) => {
  await loaded(page);
  for (const name of ["第二配置", "第三配置"]) {
    await page.getByRole("button", { name: "新建配置" }).click();
    await page.getByRole("textbox", { name: "配置名称" }).fill(name);
    await page.keyboard.press("Enter");
  }
  const profiles = page.locator(".profile");
  await profiles.nth(0).click();
  await profiles.nth(1).click({ modifiers: ["Control"] });
  await expect(page.getByRole("button", { name: "新建组" })).toBeEnabled();
  await page.getByRole("button", { name: "新建组" }).click();
  await page.getByRole("textbox", { name: "组名称" }).fill("主配置组");
  await page.keyboard.press("Enter");
  await expect(page.locator(".profile-group-header")).toHaveText(/主配置组/);
  await expect(page.locator(".profile-group-list .profile")).toHaveText(["示例配置", "第二配置"]);
  await page.locator(".profile-group-header").click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名组" }).click();
  await page.getByRole("textbox", { name: "组名称" }).fill("重命名组");
  await page.keyboard.press("Enter");
  await expect(page.locator(".profile-group-header")).toHaveText(/重命名组/);
  await page.locator(".profile-group-header").click();
  await expect(page.locator(".profile-group-list .profile")).toHaveCount(0);
  await page.locator(".profile-group-header").click();
  const grouped = page.locator(".profile-group-list .profile").first();
  const root = page.locator(".profile-ungrouped-drop .profile").first();
  const from = await grouped.boundingBox(), to = await root.boundingBox();
  await page.mouse.move(from!.x + 90, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + 90, to!.y + to!.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".profile-group-list .profile")).toHaveCount(1);
  const moved = page.locator(".profile-ungrouped-drop .profile").first();
  const groupHeader = page.locator(".profile-group-header");
  const movedBox = await moved.boundingBox(), headerBox = await groupHeader.boundingBox();
  await page.mouse.move(movedBox!.x + 90, movedBox!.y + movedBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(headerBox!.x + 90, headerBox!.y + headerBox!.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".profile-group-list .profile")).toHaveCount(2);
  await page.reload();
  await expect(page.locator(".profile-group-header")).toHaveText(/重命名组/);
  await expect(page.locator(".profile-group-list .profile")).toHaveCount(2);
  await page.locator(".profile-group-header").click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除组" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除组" }).click();
  await expect(page.locator(".profile-group-header")).toHaveCount(0);
  await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveCount(3);
});

test("groups can be reordered independently", async ({ page }) => {
  await loaded(page);
  for (const name of ["第二配置", "第三配置", "第四配置"]) {
    await page.getByRole("button", { name: "新建配置" }).click();
    await page.getByRole("textbox", { name: "配置名称" }).fill(name);
    await page.keyboard.press("Enter");
  }
  const profiles = page.locator(".profile-ungrouped-drop .profile");
  await profiles.nth(0).click();
  await profiles.nth(1).click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "新建组" }).click();
  await page.getByRole("textbox", { name: "组名称" }).fill("第一组");
  await page.keyboard.press("Enter");
  const remaining = page.locator(".profile-ungrouped-drop .profile");
  await remaining.nth(0).click();
  await remaining.nth(1).click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "新建组" }).click();
  await page.getByRole("textbox", { name: "组名称" }).fill("第二组");
  await page.keyboard.press("Enter");
  const groups = page.locator(".profile-group");
  await expect(groups).toHaveCount(2);
  const from = await groups.first().boundingBox(), to = await groups.last().boundingBox();
  await page.mouse.move(from!.x + 90, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + 90, to!.y + to!.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".profile-group-header")).toHaveText(["第二组2", "第一组2"]);
  await page.reload();
  await expect(page.locator(".profile-group-header")).toHaveText(["第二组2", "第一组2"]);
});

test("settings cancel and outside click discard drafts, apply saves", async ({ page }) => {
  await loaded(page);
  await page.getByRole("button", { name: "全局设置" }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("discard-me");
  await page.mouse.click(10, 10);
  await page.getByRole("button", { name: "全局设置" }).click();
  await expect(page.getByLabel("文件夹名称", { exact: true })).toHaveValue("ffmpeg smzase");
  await page.getByLabel("文件夹名称", { exact: true }).fill("saved-folder");
  await page.getByRole("button", { name: "应用", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("设置已保存");
  await page.getByLabel("文件夹名称", { exact: true }).fill("cancel-me");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "全局设置" }).click();
  await expect(page.getByLabel("文件夹名称", { exact: true })).toHaveValue("saved-folder");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("keep only AV checks and disables removals, unchecks them on uncheck; suffix is opt in", async ({ page }) => {
  await loaded(page);
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await page.getByLabel("仅保留音视频", { exact: true }).check();
  for (const label of ["字幕", "字体", "章节"]) {
    await expect(page.getByRole("checkbox", { name: label, exact: true })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: label, exact: true })).toBeDisabled();
  }
  await expect(page.getByRole("checkbox", { name: "清除轨道名称" })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "字幕", exact: true })).toBeDisabled();
  await page.getByLabel("仅保留音视频", { exact: true }).uncheck();
  for (const label of ["字幕", "字体", "章节"]) {
    await expect(page.getByRole("checkbox", { name: label, exact: true })).toBeEnabled();
    await expect(page.getByRole("checkbox", { name: label, exact: true })).not.toBeChecked();
  }
  await expect(page.getByLabel("混流后缀", { exact: true })).toBeDisabled();
  await page.locator('[aria-label="混流"]').getByRole("button", { name: "加入队列" }).click();
  await expect(page.locator(".queue-item").last()).not.toContainText("[V2]");
  await page.getByLabel("添加后缀", { exact: true }).check();
  await page.locator('[aria-label="混流"]').getByRole("button", { name: "加入队列" }).click();
  await expect(page.locator(".queue-item").last()).toContainText("[V2]");
});

test("batch dialogs adapt buttons to subtitle mode and mux sections have batch buttons", async ({ page }) => {
  await loaded(page);
  await page.getByRole("button", { name: "批量多集" }).click();
  await page.mouse.click(10, 10);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // With subtitles enabled: only 简体 / 繁体 / 简繁 are shown (no 无字幕).
  await page.getByRole("button", { name: "批量多集" }).click();
  const subBatch = page.getByRole("dialog");
  await expect(subBatch.getByRole("button", { name: "简体", exact: true })).toBeVisible();
  await expect(subBatch.getByRole("button", { name: "繁体", exact: true })).toBeVisible();
  await expect(subBatch.getByRole("button", { name: "简繁", exact: true })).toBeVisible();
  await expect(subBatch.getByRole("button", { name: "无字幕", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // With subtitles disabled: only 添加任务 (and 取消) is shown, no 简体/繁体/简繁/无字幕.
  await page.getByLabel("启用字幕", { exact: true }).uncheck();
  await page.getByRole("button", { name: "批量多集" }).click();
  const noSubBatch = page.getByRole("dialog");
  await expect(noSubBatch.getByRole("button", { name: "简体", exact: true })).toHaveCount(0);
  await expect(noSubBatch.getByRole("button", { name: "繁体", exact: true })).toHaveCount(0);
  await expect(noSubBatch.getByRole("button", { name: "简繁", exact: true })).toHaveCount(0);
  await expect(noSubBatch.getByRole("button", { name: "无字幕", exact: true })).toHaveCount(0);
  await noSubBatch.getByLabel("起始集数").fill("03");
  await noSubBatch.getByLabel("结束集数").fill("01");
  await noSubBatch.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.locator(".queue-item")).toHaveCount(3);
  await expect(page.getByLabel("集数", { exact: true })).toHaveValue("04");
  await page.getByLabel("启用字幕", { exact: true }).check();
  await expect(page.getByLabel("集数", { exact: true })).toHaveValue("01");

  // Mux workspace: each section has 批量多集 to the left of 加入队列.
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await expect(page.locator(".queue-item")).toHaveCount(0);
  for (const section of ["提取轨道", "字体子集化", "混流"]) {
    const card = page.getByLabel(section, { exact: true });
    const batchBox = await card.getByRole("button", { name: "批量多集", exact: true }).boundingBox();
    const addBox = await card.getByRole("button", { name: "加入队列", exact: true }).boundingBox();
    expect(batchBox!.x).toBeLessThan(addBox!.x);
  }
  await page.getByLabel("提取轨道", { exact: true }).getByRole("button", { name: "批量多集", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "批量添加提取任务" }).getByLabel("后缀（可选）")).toHaveCount(0);
  await page.getByLabel("起始集数").fill("01");
  await page.getByLabel("结束集数").fill("02");
  await page.getByRole("dialog").getByRole("button", { name: "加入队列", exact: true }).click();
  await expect(page.locator(".queue-item")).toHaveCount(2);
  await expect(page.locator(".queue-item").first()).toContainText("[提取] EP01");

  await page.getByLabel("混流", { exact: true }).getByRole("button", { name: "批量多集", exact: true }).click();
  const muxBatch = page.getByRole("dialog", { name: "批量添加混流任务" });
  await muxBatch.getByLabel("起始集数").fill("05");
  await muxBatch.getByLabel("结束集数").fill("06");
  await muxBatch.getByLabel("后缀（可选）").fill("[V2]");
  await muxBatch.getByRole("button", { name: "加入队列", exact: true }).click();
  await expect(page.locator(".queue-item")).toHaveCount(4);
  await expect(page.locator(".queue-item").last()).toContainText("[混流] EP06 [V2]");

  await page.getByRole("radio", { name: "压制", exact: true }).click();
  await expect(page.locator(".queue-item")).toHaveCount(3);
  await page.locator(".queue-item").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "移除任务" }).click();
  await expect(page.locator(".queue-item")).toHaveCount(2);
});

test("encode and mux controls run independently", async ({ page }) => {
  const settings = defaultSettings();
  await page.addInitScript(initial => {
    const callbacks = new Map<number, (event: { payload: unknown }) => void>();
    const listeners = new Map<string, number[]>();
    const calls: { run: { id: string; type: string }[]; stop: string[] } = { run: [], stop: [] };
    let callbackId = 0;
    Object.assign(window, {
      __mockNative: {
        calls,
        emit: (event: string, payload: unknown) => {
          for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ payload });
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener: (event: string, eventId: number) => {
          listeners.set(event, (listeners.get(event) ?? []).filter(id => id !== eventId));
        },
      },
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: { payload: unknown }) => void) => {
          const id = ++callbackId;
          callbacks.set(id, callback);
          return id;
        },
        invoke: async (command: string, args: { event?: string; handler?: number; task?: { id: string; type: string }; workflow?: string } = {}) => {
          if (command === "load_state") return initial;
          if (command === "plugin:event|listen") {
            listeners.set(args.event!, [...(listeners.get(args.event!) ?? []), args.handler!]);
            return args.handler;
          }
          if (command === "run_task") {
            calls.run.push({ id: args.task!.id, type: args.task!.type });
            return args.task!.id;
          }
          if (command === "stop_task") { calls.stop.push(args.workflow!); return true; }
          return undefined;
        },
      },
    });
  }, { settings, profiles: { "示例配置": newProfile() }, config_dir: "Test" });
  const native = () => page.evaluate(() => (window as typeof window & { __mockNative: {
    calls: { run: { id: string; type: string }[]; stop: string[] };
    emit: (event: string, payload: unknown) => void;
  } }).__mockNative.calls);

  await loaded(page);
  await page.getByRole("button", { name: "简繁" }).click();
  await page.getByRole("button", { name: "开始压制" }).click();
  await expect.poll(async () => (await native()).run.length).toBe(1);
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await expect(page.locator(".queue-panel").getByRole("button", { name: "开始", exact: true })).toBeDisabled();
  for (const button of await page.locator(".section-actions").getByRole("button", { name: "开始", exact: true }).all()) await expect(button).toBeEnabled();
  await page.getByLabel("提取轨道").getByRole("button", { name: "加入队列" }).click();
  await page.locator(".queue-panel").getByRole("button", { name: "开始", exact: true }).click();
  await expect.poll(async () => (await native()).run.length).toBe(2);
  await expect(page.locator(".queue-panel").getByRole("button", { name: "停止", exact: true })).toBeVisible();
  await page.locator(".queue-panel").getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认终止" }).click();
  await expect.poll(async () => (await native()).stop).toEqual(["mux"]);
  const muxTask = (await native()).run[1];
  await page.evaluate(id => (window as typeof window & { __mockNative: { emit: (event: string, payload: unknown) => void } }).__mockNative.emit("task-finished", { id, success: false, stopped: true, duration: "1s" }), muxTask.id);
  await page.getByLabel("混流").getByRole("button", { name: "开始", exact: true }).click();
  await expect.poll(async () => (await native()).run.length).toBe(3);
  await page.getByRole("radio", { name: "压制", exact: true }).click();
  await expect(page.getByRole("button", { name: "强制终止" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "开始压制" })).toBeDisabled();
  const encodeTask = (await native()).run[0];
  await page.evaluate(id => (window as typeof window & { __mockNative: { emit: (event: string, payload: unknown) => void } }).__mockNative.emit("task-finished", { id, success: true, stopped: false, duration: "1s" }), encodeTask.id);
  await expect.poll(async () => (await native()).run.length).toBe(4);
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await expect(page.locator(".queue-panel").getByRole("button", { name: "停止", exact: true })).toBeVisible();
  await expect.poll(async () => (await native()).stop).toEqual(["mux"]);
});

test("close_behavior exit minimizes to tray while tasks are running, and exits when idle", async ({ page }) => {
  const settings = { ...defaultSettings(), close_behavior: "exit" as const };
  await page.addInitScript(initial => {
    const callbacks = new Map<number, (event: { payload: unknown }) => void>();
    const listeners = new Map<string, number[]>();
    const calls: { run: { id: string; type: string }[]; finishClose: boolean[] } = { run: [], finishClose: [] };
    let callbackId = 0;
    Object.assign(window, {
      __mockClose: {
        calls,
        emit: (event: string, payload: unknown) => {
          for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ payload });
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener: (event: string, eventId: number) => {
          listeners.set(event, (listeners.get(event) ?? []).filter(id => id !== eventId));
        },
      },
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: { payload: unknown }) => void) => {
          const id = ++callbackId;
          callbacks.set(id, callback);
          return id;
        },
        invoke: async (command: string, args: { event?: string; handler?: number; task?: { id: string; type: string }; exit?: boolean } = {}) => {
          if (command === "load_state") return initial;
          if (command === "plugin:event|listen") {
            listeners.set(args.event!, [...(listeners.get(args.event!) ?? []), args.handler!]);
            return args.handler;
          }
          if (command === "run_task") {
            calls.run.push({ id: args.task!.id, type: args.task!.type });
            return args.task!.id;
          }
          if (command === "finish_close") { calls.finishClose.push(Boolean(args.exit)); }
          return undefined;
        },
      },
    });
  }, { settings, profiles: { "示例配置": newProfile() }, config_dir: "Test" });

  type MockClose = { calls: { run: { id: string; type: string }[]; finishClose: boolean[] }; emit: (event: string, payload: unknown) => void };
  const closeMock = () => page.evaluate(() => (window as typeof window & { __mockClose: MockClose }).__mockClose.calls);

  await loaded(page);
  await page.getByRole("button", { name: "简体", exact: true }).click();
  await page.getByRole("button", { name: "开始压制", exact: true }).click();
  await expect.poll(async () => (await closeMock()).run.length).toBe(1);

  // Window close while busy -> minimize to tray (exit: false) without confirm dialog.
  await page.evaluate(() => (window as typeof window & { __mockClose: MockClose }).__mockClose.emit("close-requested", { quit: false }));
  await expect.poll(async () => (await closeMock()).finishClose).toEqual([false]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Tray explicit quit while busy -> still asks for confirmation.
  await page.evaluate(() => (window as typeof window & { __mockClose: MockClose }).__mockClose.emit("close-requested", { quit: true }));
  await expect(page.getByRole("dialog", { name: "退出程序" })).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // After task finishes -> window close exits directly (exit: true).
  const runningId = (await closeMock()).run[0].id;
  await page.evaluate(id => (window as typeof window & { __mockClose: MockClose }).__mockClose.emit("task-finished", { id, success: true, stopped: false, duration: "1s" }), runningId);
  await expect(page.getByRole("button", { name: "强制终止" })).toBeDisabled();
  await page.evaluate(() => (window as typeof window & { __mockClose: MockClose }).__mockClose.emit("close-requested", { quit: false }));
  await expect.poll(async () => (await closeMock()).finishClose).toEqual([false, true]);
});

test("only editable text and logs can be selected; default context menu is prevented", async ({ page }) => {
  await loaded(page);
  await expect(page.getByText("右键可删除或重命名")).toHaveCount(0);
  await expect(page.locator(".sidebar")).toHaveCSS("user-select", "none");
  await expect(page.getByLabel("源视频目录", { exact: true })).toHaveCSS("user-select", "text");
  await expect(page.getByLabel("压制日志", { exact: true })).toHaveCSS("user-select", "text");
  expect(await page.locator(".main-content").evaluate(node => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    node.dispatchEvent(event); return event.defaultPrevented;
  })).toBeTruthy();
});

test("queue supports pointer reordering, keyboard reordering and drag cancellation", async ({ page }) => {
  await loaded(page);
  await page.getByLabel("启用字幕", { exact: true }).uncheck();
  await page.getByRole("button", { name: "批量多集" }).click();
  await page.getByLabel("起始集数").fill("01");
  await page.getByLabel("结束集数").fill("03");
  await page.getByRole("dialog").getByRole("button", { name: "添加任务", exact: true }).click();
  const rows = page.locator(".queue-item");
  await expect(rows).toHaveCount(3);
  const from = await rows.first().boundingBox(), to = await rows.last().boundingBox();
  await page.mouse.move(from!.x + 90, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + 90, to!.y + to!.height / 2, { steps: 12 });
  await expect(page.locator(".queue-item.dragging")).toHaveCount(1);
  await page.mouse.up();
  await expect(rows.last()).toContainText("EP01");
  const grip = rows.last().getByRole("button", { name: /调整任务位置/ });
  await grip.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".queue-item.dragging")).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => page.locator(".queue-item.dragging").evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m42)).toBeLessThan(0);
  await page.keyboard.press("Space");
  await expect(rows.nth(1)).toContainText("EP01");
  await rows.first().getByRole("button", { name: /调整任务位置/ }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(rows.first()).toContainText("EP02");
});

test("text fields have working edit menus and undo preserves controlled state", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await loaded(page);
  const input = page.getByLabel("CRF / 单次参数", { exact: true });
  await input.fill("");
  await input.pressSequentially("test parameters");
  await input.press("Control+a");
  await input.click({ button: "right" });
  for (const name of ["剪切", "复制", "粘贴", "撤销", "全选"]) await expect(page.getByRole("menuitem", { name: new RegExp(name) })).toBeVisible();
  await page.getByRole("menuitem", { name: /复制/ }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("test parameters");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /全选/ }).click();
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /剪切/ }).click();
  await expect(input).toHaveValue("");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /撤销/ }).click();
  await expect(input).toHaveValue("test parameters");
  await input.press("Control+End");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: /粘贴/ }).click();
  await expect(input).toHaveValue("test parameterstest parameters");
  await page.reload();
  await expect(input).toHaveValue("test parameterstest parameters");
  await page.getByLabel("压制日志", { exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "清空日志" })).toBeVisible();
});

test("per-task logs expand while running, collapse on completion, and massive subset logs open context menu without freezing", async ({ page }, info) => {
  const settings = defaultSettings();
  await page.addInitScript(initial => {
    const callbacks = new Map<number, (event: { payload: unknown }) => void>();
    const listeners = new Map<string, number[]>();
    const calls: { run: { id: string; type: string }[] } = { run: [] };
    let callbackId = 0;
    Object.assign(window, {
      __mockLogs: {
        calls,
        emit: (event: string, payload: unknown) => {
          for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ payload });
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener: (event: string, eventId: number) => {
          listeners.set(event, (listeners.get(event) ?? []).filter(id => id !== eventId));
        },
      },
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: { payload: unknown }) => void) => {
          const id = ++callbackId;
          callbacks.set(id, callback);
          return id;
        },
        invoke: async (command: string, args: { event?: string; handler?: number; task?: { id: string; type: string } } = {}) => {
          if (command === "load_state") return initial;
          if (command === "plugin:event|listen") {
            listeners.set(args.event!, [...(listeners.get(args.event!) ?? []), args.handler!]);
            return args.handler;
          }
          if (command === "run_task") {
            calls.run.push({ id: args.task!.id, type: args.task!.type });
            return args.task!.id;
          }
          return undefined;
        },
      },
    });
  }, { settings, profiles: { "示例配置": newProfile() }, config_dir: "Test" });

  type MockLogs = { calls: { run: { id: string; type: string }[] }; emit: (event: string, payload: unknown) => void };
  const logMock = () => page.evaluate(() => (window as typeof window & { __mockLogs: MockLogs }).__mockLogs.calls);

  await loaded(page);
  await page.getByRole("button", { name: "简繁", exact: true }).click();
  await page.getByRole("button", { name: "开始压制", exact: true }).click();
  await expect.poll(async () => (await logMock()).run.length).toBe(1);
  const firstId = (await logMock()).run[0].id;

  // Running task log is expanded automatically and streams output.
  const encodeLog = page.getByLabel("压制日志", { exact: true });
  const firstHeader = encodeLog.locator(".task-log-header").first();
  await expect(firstHeader).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(id => {
    const mock = (window as typeof window & { __mockLogs: MockLogs }).__mockLogs;
    mock.emit("task-output", { id, line: "Working Directory: D:\\anime" });
    mock.emit("task-output", { id, line: "Executing: ffmpeg -y -i input.mkv output.mp4" });
  }, firstId);
  await expect(encodeLog.locator(".task-log-body").first()).toContainText("Executing: ffmpeg");

  // Completing task automatically collapses its log and starts task 2 expanded.
  await page.evaluate(id => {
    (window as typeof window & { __mockLogs: MockLogs }).__mockLogs.emit("task-finished", { id, success: true, stopped: false, duration: "12s" });
  }, firstId);
  await expect(firstHeader).toHaveAttribute("aria-expanded", "false");
  await expect(firstHeader).toContainText("完成 12s");
  await expect.poll(async () => (await logMock()).run.length).toBe(2);
  const secondHeader = encodeLog.locator(".task-log-header").nth(1);
  await expect(secondHeader).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: info.outputPath("encode-task-logs.png"), animations: "disabled" });

  // Clicking collapsed task header expands it and shows its stored lines.
  await firstHeader.click();
  await expect(firstHeader).toHaveAttribute("aria-expanded", "true");
  await expect(encodeLog.locator(".task-log-body").first()).toContainText("完成，用时 12s");
  await firstHeader.click();
  await expect(firstHeader).toHaveAttribute("aria-expanded", "false");

  // Stress test subset log with 5,000 lines and verify right-click context menu responds quickly without freezing.
  await page.getByRole("radio", { name: "封装", exact: true }).click();
  await page.getByLabel("字体子集化", { exact: true }).getByRole("button", { name: "开始", exact: true }).click();
  await expect.poll(async () => (await logMock()).run.length).toBe(3);
  const subsetId = (await logMock()).run[2].id;
  await page.evaluate(id => {
    const mock = (window as typeof window & { __mockLogs: MockLogs }).__mockLogs;
    for (let i = 1; i <= 5000; i++) {
      mock.emit("task-output", { id, line: `[Subset] Glyph ${i}: 方正兰亭黑_GBK -> subset_${String(i).padStart(4, "0")}.ttf` });
    }
  }, subsetId);

  const subsetLog = page.getByLabel("子集日志", { exact: true });
  await expect(subsetLog.locator(".task-log-header").first()).toContainText("5000 行");
  const startMs = Date.now();
  await subsetLog.locator(".task-log-body").first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "复制任务日志" })).toBeVisible();
  expect(Date.now() - startMs).toBeLessThan(1500);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: info.outputPath("mux-task-logs.png"), animations: "disabled" });

  await page.evaluate(id => {
    (window as typeof window & { __mockLogs: MockLogs }).__mockLogs.emit("task-finished", { id, success: true, stopped: false, duration: "4s" });
  }, subsetId);
  await expect(subsetLog.locator(".task-log-header").first()).toHaveAttribute("aria-expanded", "false");
});

test("parameter heights can be resized and persist immediately", async ({ page }) => {
  await loaded(page);
  const filter = page.getByLabel("视频滤镜", { exact: true });
  const filterInitial = await filter.boundingBox();
  await page.mouse.move(filterInitial!.x + filterInitial!.width - 4, filterInitial!.y + filterInitial!.height - 4);
  await page.mouse.down();
  await page.mouse.move(filterInitial!.x + filterInitial!.width - 4, filterInitial!.y + filterInitial!.height + 40, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await filter.boundingBox())!.height).toBeGreaterThan(filterInitial!.height + 25);
  const filterResized = (await filter.boundingBox())!.height;
  const crf = page.getByLabel("CRF / 单次参数", { exact: true });
  const initial = await crf.boundingBox();
  await page.mouse.move(initial!.x + initial!.width - 4, initial!.y + initial!.height - 4);
  await page.mouse.down();
  await page.mouse.move(initial!.x + initial!.width - 4, initial!.y + initial!.height + 32, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await crf.boundingBox())!.height).toBeGreaterThan(initial!.height + 20);
  const resized = (await crf.boundingBox())!.height;
  await page.reload();
  await expect.poll(async () => (await page.getByLabel("视频滤镜", { exact: true }).boundingBox())!.height).toBeCloseTo(filterResized, 0);
  await expect.poll(async () => (await page.getByLabel("CRF / 单次参数", { exact: true }).boundingBox())!.height).toBeCloseTo(resized, 0);
  await expect(page.getByLabel("集数", { exact: true }).first()).toHaveAttribute("autocomplete", "new-password");
  await expect(page.getByLabel("集数", { exact: true }).first()).toHaveAttribute("name", "episode-with_sub");
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  const pass1 = page.getByLabel("Pass 1 参数", { exact: true });
  const pass2 = page.getByLabel("Pass 2 参数", { exact: true });
  const passInitial = await pass1.boundingBox();
  await page.mouse.move(passInitial!.x + passInitial!.width - 4, passInitial!.y + passInitial!.height - 4);
  await page.mouse.down();
  await page.mouse.move(passInitial!.x + passInitial!.width - 4, passInitial!.y + passInitial!.height + 24, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await pass1.boundingBox())!.height).toBeGreaterThan(passInitial!.height + 15);
  await expect.poll(async () => (await pass2.boundingBox())!.height).toBeCloseTo((await pass1.boundingBox())!.height, 0);
  const passResized = (await pass1.boundingBox())!.height;
  await page.reload();
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  await expect.poll(async () => (await page.getByLabel("Pass 1 参数", { exact: true }).boundingBox())!.height).toBeCloseTo(passResized, 0);
});

test("sidebar scrolls cleanly without overlap when groups expand", async ({ page }, info) => {
  const ungrouped = Array.from({ length: 12 }, (_, i) => `未分组配置-${i + 1}`);
  const groupA = Array.from({ length: 8 }, (_, i) => `组A配置-${i + 1}`);
  const groupB = ["组B配置-1", "组B配置-2"];
  const all = [...ungrouped, ...groupA, ...groupB];
  await page.addInitScript(seed => {
    localStorage.setItem("ffmuxify-preview", JSON.stringify(seed));
  }, {
    settings: defaultSettings(),
    profiles: Object.fromEntries(all.map(name => [name, newProfile()])),
    profile_order: all,
    profile_groups: {
      "g-a": { id: "g-a", name: "杂", collapsed: false, profile_order: groupA },
      "g-b": { id: "g-b", name: "不用", collapsed: true, profile_order: groupB },
    },
    profile_group_order: ["g-a", "g-b"],
    config_dir: "Browser preview",
  });
  await page.setViewportSize({ width: 1100, height: 770 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "未分组配置-1", exact: true })).toBeVisible();
  const scrollMetrics = await page.locator(".profile-list").evaluate(node => ({
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight + 100);
  const lastUngroupedBox = await page.locator(".profile-ungrouped-drop .profile").last().boundingBox();
  const firstGroupHeaderBox = await page.locator(".profile-group-header").first().boundingBox();
  expect(lastUngroupedBox!.y + lastUngroupedBox!.height).toBeLessThanOrEqual(firstGroupHeaderBox!.y + 1);
  await page.screenshot({ path: info.outputPath("sidebar-expanded-scroll.png"), animations: "disabled" });
});

test("dragging profiles works across expanded, collapsed, empty ungrouped zones and Escape cancels", async ({ page }) => {
  await page.addInitScript(seed => {
    localStorage.setItem("ffmuxify-preview", JSON.stringify(seed));
  }, {
    settings: defaultSettings(),
    profiles: Object.fromEntries(["未分组A", "组1甲", "组1乙", "组2丙", "组2丁"].map(name => [name, newProfile()])),
    profile_order: ["未分组A", "组1甲", "组1乙", "组2丙", "组2丁"],
    profile_groups: {
      g1: { id: "g1", name: "展开组", collapsed: false, profile_order: ["组1甲", "组1乙"] },
      g2: { id: "g2", name: "折叠组", collapsed: true, profile_order: ["组2丙", "组2丁"] },
    },
    profile_group_order: ["g1", "g2"],
    config_dir: "Browser preview",
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "未分组A", exact: true })).toBeVisible();

  // Drag ungrouped profile into collapsed group header
  const ungroupedA = await page.getByRole("button", { name: "未分组A", exact: true }).boundingBox();
  const collapsedHeader = await page.getByRole("button", { name: "折叠组", exact: true }).boundingBox();
  await page.mouse.move(ungroupedA!.x + 80, ungroupedA!.y + ungroupedA!.height / 2);
  await page.mouse.down();
  await page.mouse.move(collapsedHeader!.x + 80, collapsedHeader!.y + collapsedHeader!.height / 2, { steps: 14 });
  await expect(page.locator(".profile-drag-overlay")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "折叠组", exact: true })).toHaveText("折叠组3");

  // Drag a profile out of expanded group into the empty ungrouped drop zone
  const memberBox = await page.getByRole("button", { name: "组1甲", exact: true }).boundingBox();
  const dropZoneBox = await page.locator(".profile-ungrouped-drop").boundingBox();
  await page.mouse.move(memberBox!.x + 80, memberBox!.y + memberBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(memberBox!.x + 80, memberBox!.y + memberBox!.height / 2 - 12, { steps: 4 });
  await expect(page.getByText("拖到此处移出分组")).toBeVisible();
  await page.mouse.move(dropZoneBox!.x + 80, dropZoneBox!.y + 12, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveText(["组1甲"]);
  await expect(page.locator(".profile-group-list .profile")).toHaveText(["组1乙"]);

  // Drag profile into expanded group, then press Escape to cancel cleanly
  const outBox = await page.getByRole("button", { name: "组1甲", exact: true }).boundingBox();
  const targetMemberBox = await page.getByRole("button", { name: "组1乙", exact: true }).boundingBox();
  await page.mouse.move(outBox!.x + 80, outBox!.y + outBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetMemberBox!.x + 80, targetMemberBox!.y + targetMemberBox!.height / 2, { steps: 14 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator(".profile-ungrouped-drop .profile")).toHaveText(["组1甲"]);
  await expect(page.locator(".profile-group-list .profile")).toHaveText(["组1乙"]);

  // Reorder two expanded groups cleanly
  await page.getByRole("button", { name: "折叠组", exact: true }).click();
  const g1Header = await page.getByRole("button", { name: "展开组", exact: true }).boundingBox();
  const g2Header = await page.getByRole("button", { name: "折叠组", exact: true }).boundingBox();
  await page.mouse.move(g1Header!.x + 80, g1Header!.y + g1Header!.height / 2);
  await page.mouse.down();
  await page.mouse.move(g2Header!.x + 80, g2Header!.y + g2Header!.height / 2, { steps: 16 });
  await page.mouse.up();
  await expect(page.locator(".profile-group-header")).toHaveText(["折叠组3", "展开组1"]);
});

test("settings keep their height and dialogs animate with compact parameter fields", async ({ page }, info) => {
  await loaded(page);
  const filterFontSize = await page.getByLabel("视频滤镜", { exact: true }).evaluate(node => getComputedStyle(node).fontSize);
  const crfFontSize = await page.getByLabel("CRF / 单次参数", { exact: true }).evaluate(node => getComputedStyle(node).fontSize);
  expect(filterFontSize).toBe(crfFontSize);
  expect((await page.getByLabel("CRF / 单次参数", { exact: true }).boundingBox())!.height).toBeCloseTo(100, 2);
  await page.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  expect((await page.getByLabel("Pass 1 参数", { exact: true }).boundingBox())!.height).toBeCloseTo(88, 2);
  await page.getByRole("button", { name: "全局设置" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("animation-name", "enter");
  await expect(page.getByText("深色模式", { exact: true })).toHaveCount(0);
  const height = await dialog.evaluate(node => node.clientHeight);
  await page.getByRole("button", { name: "默认参数", exact: true }).click();
  await dialog.getByLabel("启用 2-Pass Mode", { exact: true }).check();
  expect(await dialog.evaluate(node => node.clientHeight)).toBe(height);
  await page.screenshot({ path: info.outputPath("settings-fixed-height.png"), animations: "disabled" });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator('.dialog-content[data-state="closed"]')).toHaveCount(1);
  await expect(dialog).toHaveCount(0);
});
