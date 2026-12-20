import type { EncodePreset, FfmpegEntry, ParamSet, Profile, Settings, VapourSynthConfig } from "./types";

const LEGACY_HARDWARE = ["CPU", "QSV", "NVENC", "VCN"] as const;
const LEGACY_CODECS = ["X264", "X265", "X266", "AV1"] as const;

export const DEFAULT_VSPIPE_ARGS = '-c y4m -a "src=<src>"';
export const DEFAULT_VS_FFMPEG_INPUT_ARGS = '-f yuv4mpegpipe -i - -i "<src>" -map 0:v:0 -map 1:a:0? -map_chapters 1';

export const defaultVapourSynth = (): VapourSynthConfig => ({
  enabled: false,
  mode: "file",
  vpy_path: "",
  vpy_script: "",
  vspipe_args: DEFAULT_VSPIPE_ARGS,
  ffmpeg_input_args: DEFAULT_VS_FFMPEG_INPUT_ARGS,
  ffmpeg_id: "",
});

export const emptyParams = (enableSub = true): ParamSet => ({
  filter: "",
  crf: "",
  pass1: "",
  pass2: "",
  enable_sub: enableSub,
  enable_2pass: false,
  vapoursynth: defaultVapourSynth(),
});

export const newPreset = (name: string, id = `preset-${crypto.randomUUID()}`, enableSub = true): EncodePreset => ({
  id,
  name,
  ...emptyParams(enableSub),
});

export const defaultPresets = (enableSub = true): EncodePreset[] => [newPreset("配置1", "preset-1", enableSub)];

export function nextPresetName(presets: readonly Pick<EncodePreset, "name">[]): string {
  const existing = new Set(presets.map(preset => preset.name.trim()));
  let index = 1;
  while (existing.has(`配置${index}`)) index++;
  return `配置${index}`;
}

export function duplicateName(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const first = `${base}_复制`;
  if (!taken.has(first)) return first;
  let index = 2;
  while (taken.has(`${base}_复制${index}`)) index++;
  return `${base}_复制${index}`;
}

export function nextFfmpegName(entries: readonly Pick<FfmpegEntry, "name">[]): string {
  const existing = new Set(entries.map(entry => entry.name.trim()));
  let index = 1;
  while (existing.has(`FFmpeg ${index}`)) index++;
  return `FFmpeg ${index}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function normalizeVapourSynth(raw: unknown): VapourSynthConfig {
  const obj = asRecord(raw);
  if (!obj) return defaultVapourSynth();
  return {
    enabled: obj.enabled === true,
    mode: obj.mode === "inline" ? "inline" : "file",
    vpy_path: stringOr(obj.vpy_path, ""),
    vpy_script: stringOr(obj.vpy_script, ""),
    vspipe_args: typeof obj.vspipe_args === "string" ? obj.vspipe_args : DEFAULT_VSPIPE_ARGS,
    ffmpeg_input_args: typeof obj.ffmpeg_input_args === "string" ? obj.ffmpeg_input_args : DEFAULT_VS_FFMPEG_INPUT_ARGS,
    ffmpeg_id: stringOr(obj.ffmpeg_id, ""),
  };
}

export function normalizeParams(raw: unknown, defaultEnableSub = true): ParamSet {
  const obj = asRecord(raw);
  if (!obj) return emptyParams(defaultEnableSub);
  return {
    filter: stringOr(obj.filter, ""),
    crf: stringOr(obj.crf, ""),
    pass1: stringOr(obj.pass1, ""),
    pass2: stringOr(obj.pass2, ""),
    enable_sub: typeof obj.enable_sub === "boolean" ? obj.enable_sub : defaultEnableSub,
    enable_2pass: obj.enable_2pass === true,
    vapoursynth: normalizeVapourSynth(obj.vapoursynth),
  };
}

function hasParamContent(params: ParamSet): boolean {
  return Boolean(
    params.filter.trim()
    || params.crf.trim()
    || params.pass1.trim()
    || params.pass2.trim()
    || params.vapoursynth.enabled
    || params.vapoursynth.vpy_path.trim()
    || params.vapoursynth.vpy_script.trim(),
  );
}

function paramsContentEqual(a: ParamSet, b: ParamSet): boolean {
  return a.filter === b.filter
    && a.crf === b.crf
    && a.pass1 === b.pass1
    && a.pass2 === b.pass2
    && a.enable_2pass === b.enable_2pass
    && a.vapoursynth.enabled === b.vapoursynth.enabled
    && a.vapoursynth.mode === b.vapoursynth.mode
    && a.vapoursynth.vpy_path === b.vapoursynth.vpy_path
    && a.vapoursynth.vpy_script === b.vapoursynth.vpy_script
    && a.vapoursynth.vspipe_args === b.vapoursynth.vspipe_args
    && a.vapoursynth.ffmpeg_input_args === b.vapoursynth.ffmpeg_input_args
    && a.vapoursynth.ffmpeg_id === b.vapoursynth.ffmpeg_id;
}

export function migrateLegacyMatrix(
  rawMatrix: unknown,
  selectedHw = "CPU",
  selectedCodec = "X264",
  defaultEnableSub = true,
): { presets: EncodePreset[]; selectedId: string } {
  const matrix = asRecord(rawMatrix);
  const presets: EncodePreset[] = [];
  const usedNames = new Set<string>();
  let selectedId = "";
  if (matrix) {
    const hwOrder = [
      ...LEGACY_HARDWARE.filter(hw => Object.prototype.hasOwnProperty.call(matrix, hw)),
      ...Object.keys(matrix).filter(hw => !(LEGACY_HARDWARE as readonly string[]).includes(hw)).sort(),
    ];
    for (const hw of hwOrder) {
      const inner = asRecord(matrix[hw]);
      if (!inner) continue;
      const codecOrder = [
        ...LEGACY_CODECS.filter(codec => Object.prototype.hasOwnProperty.call(inner, codec)),
        ...Object.keys(inner).filter(codec => !(LEGACY_CODECS as readonly string[]).includes(codec)).sort(),
      ];
      for (const codec of codecOrder) {
        const params = normalizeParams(inner[codec], defaultEnableSub);
        if (!hasParamContent(params)) continue;
        const baseName = `${hw} ${codec}`.trim() || "配置";
        let name = baseName;
        let suffix = 2;
        while (usedNames.has(name)) name = `${baseName} (${suffix++})`;
        usedNames.add(name);
        const id = `preset-${presets.length + 1}`;
        presets.push({ id, name, ...params });
        if (!selectedId && hw === selectedHw && codec === selectedCodec) selectedId = id;
      }
    }
  }
  if (presets.length === 0) return { presets: defaultPresets(defaultEnableSub), selectedId: "preset-1" };
  return { presets, selectedId: selectedId || presets[0].id };
}

export function normalizePresetList(raw: unknown, defaultEnableSub = true): EncodePreset[] {
  if (!Array.isArray(raw)) return defaultPresets(defaultEnableSub);
  const presets: EncodePreset[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  for (const item of raw) {
    const obj = asRecord(item);
    if (!obj) continue;
    let id = stringOr(obj.id, "").trim();
    if (!id || usedIds.has(id)) {
      let n = presets.length + 1;
      while (usedIds.has(`preset-${n}`)) n++;
      id = `preset-${n}`;
    }
    usedIds.add(id);
    const rawName = stringOr(obj.name, "").trim();
    let name = rawName || nextPresetName(presets);
    if (usedNames.has(name)) {
      const base = name;
      let suffix = 2;
      while (usedNames.has(`${base} (${suffix})`)) suffix++;
      name = `${base} (${suffix})`;
    }
    usedNames.add(name);
    presets.push({ id, name, ...normalizeParams(obj, defaultEnableSub) });
  }
  return presets.length > 0 ? presets : defaultPresets(defaultEnableSub);
}

function mergeSplitPresets(
  withSub: readonly EncodePreset[],
  selectedWithSub: string,
  noSub: readonly EncodePreset[],
  selectedNoSub: string,
  wasSubMode: boolean,
): { presets: EncodePreset[]; selectedId: string } {
  const activeWithSub = withSub.filter(hasParamContent);
  const activeNoSub = noSub.filter(hasParamContent);
  if (activeWithSub.length === 0 && activeNoSub.length === 0) {
    return { presets: defaultPresets(wasSubMode), selectedId: "preset-1" };
  }

  const withByName = new Map(activeWithSub.map(preset => [preset.name, preset]));
  const noByName = new Map(activeNoSub.map(preset => [preset.name, preset]));
  const merged: EncodePreset[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const dedupedNoSubIds = new Set<string>();
  const withIdMap = new Map<string, string>();
  const noIdMap = new Map<string, string>();

  const allocId = (preferred: string) => {
    let id = preferred.trim();
    if (!id || usedIds.has(id)) {
      let n = merged.length + 1;
      while (usedIds.has(`preset-${n}`)) n++;
      id = `preset-${n}`;
    }
    usedIds.add(id);
    return id;
  };
  const allocName = (preferred: string) => {
    const base = preferred.trim() || nextPresetName(merged);
    let name = base;
    let suffix = 2;
    while (usedNames.has(name)) name = `${base} (${suffix++})`;
    usedNames.add(name);
    return name;
  };

  for (const preset of activeWithSub) {
    const counterpart = noByName.get(preset.name);
    if (counterpart && paramsContentEqual(preset, counterpart)) {
      const id = allocId(preset.id);
      const name = allocName(preset.name);
      merged.push({ ...preset, id, name, enable_sub: wasSubMode });
      withIdMap.set(preset.id, id);
      noIdMap.set(counterpart.id, id);
      dedupedNoSubIds.add(counterpart.id);
    } else {
      const id = allocId(preset.id);
      const name = allocName(counterpart ? `[有字幕]${preset.name}` : preset.name);
      merged.push({ ...preset, id, name, enable_sub: true });
      withIdMap.set(preset.id, id);
    }
  }

  for (const preset of activeNoSub) {
    if (dedupedNoSubIds.has(preset.id)) continue;
    const conflict = withByName.has(preset.name);
    const id = allocId(preset.id);
    const name = allocName(conflict ? `[无字幕]${preset.name}` : preset.name);
    merged.push({ ...preset, id, name, enable_sub: false });
    noIdMap.set(preset.id, id);
  }

  const selectedId = wasSubMode
    ? (withIdMap.get(selectedWithSub) ?? (activeWithSub[0] ? withIdMap.get(activeWithSub[0].id) : undefined) ?? merged[0].id)
    : (noIdMap.get(selectedNoSub) ?? (activeNoSub[0] ? noIdMap.get(activeNoSub[0].id) : undefined) ?? merged[0].id);

  return { presets: merged, selectedId };
}

export function normalizeFfmpegPaths(raw: unknown): FfmpegEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: FfmpegEntry[] = [];
  const usedIds = new Set<string>();
  for (const item of raw) {
    const obj = asRecord(item);
    if (!obj) continue;
    let id = stringOr(obj.id, "").trim();
    if (!id || usedIds.has(id)) {
      let n = entries.length + 1;
      while (usedIds.has(`ffmpeg-${n}`)) n++;
      id = `ffmpeg-${n}`;
    }
    usedIds.add(id);
    const name = stringOr(obj.name, "").trim() || nextFfmpegName(entries);
    entries.push({ id, name, path: stringOr(obj.path, "") });
  }
  return entries;
}

const LEGACY_PROFILE_KEYS = [
  "encode_presets_with_sub", "encode_presets_no_sub",
  "selected_preset_with_sub", "selected_preset_no_sub",
  "param_matrix_with_sub", "param_matrix_no_sub", "param_matrix",
  "selected_hw_with_sub", "selected_hw_no_sub", "selected_hw",
  "selected_codec_with_sub", "selected_codec_no_sub", "selected_codec",
  "params_crf", "params_pass1", "params_pass2", "enable_2pass",
] as const;

function legacyFlatMatrix(raw: Record<string, unknown>): unknown {
  if (raw.params_crf !== undefined || raw.params_pass1 !== undefined || raw.params_pass2 !== undefined || raw.enable_2pass !== undefined) {
    return {
      CPU: {
        X264: {
          crf: raw.params_crf ?? "",
          pass1: raw.params_pass1 ?? "",
          pass2: raw.params_pass2 ?? "",
          enable_2pass: raw.enable_2pass ?? false,
        },
      },
    };
  }
  return undefined;
}

export function normalizeProfile(raw: Record<string, unknown>): Profile {
  const base: Record<string, unknown> = { ...newProfile(), ...raw };
  const wasSubMode = raw.has_subtitle_mode !== false;
  if (Array.isArray(raw.encode_presets)) {
    const presets = normalizePresetList(raw.encode_presets, wasSubMode);
    const wanted = stringOr(raw.selected_preset, "");
    const selected = presets.find(preset => preset.id === wanted) ?? presets[0];
    base.encode_presets = presets;
    base.selected_preset = selected.id;
    base.has_subtitle_mode = selected.enable_sub;
  } else {
    const hasSplitSource = Array.isArray(raw.encode_presets_with_sub)
      || Array.isArray(raw.encode_presets_no_sub)
      || raw.param_matrix_with_sub !== undefined
      || raw.param_matrix_no_sub !== undefined;
    if (hasSplitSource) {
      const readSide = (suffix: "with_sub" | "no_sub", enableSub: boolean) => {
        const presetsKey = `encode_presets_${suffix}`;
        const selectedKey = `selected_preset_${suffix}`;
        if (Array.isArray(raw[presetsKey])) {
          const presets = normalizePresetList(raw[presetsKey], enableSub);
          const wanted = stringOr(raw[selectedKey], "");
          const selectedId = presets.some(preset => preset.id === wanted) ? wanted : presets[0].id;
          return { presets, selectedId };
        }
        const sourceMatrix = raw[`param_matrix_${suffix}`] ?? raw.param_matrix ?? legacyFlatMatrix(raw);
        const selectedHw = stringOr(raw[`selected_hw_${suffix}`] ?? raw.selected_hw, "CPU");
        const selectedCodec = stringOr(raw[`selected_codec_${suffix}`] ?? raw.selected_codec, "X264");
        return migrateLegacyMatrix(sourceMatrix, selectedHw, selectedCodec, enableSub);
      };
      const withSide = readSide("with_sub", true);
      const noSide = readSide("no_sub", false);
      const merged = mergeSplitPresets(withSide.presets, withSide.selectedId, noSide.presets, noSide.selectedId, wasSubMode);
      const selected = merged.presets.find(preset => preset.id === merged.selectedId) ?? merged.presets[0];
      base.encode_presets = merged.presets;
      base.selected_preset = selected.id;
      base.has_subtitle_mode = selected.enable_sub;
    } else {
      const sourceMatrix = raw.param_matrix ?? legacyFlatMatrix(raw);
      const selectedHw = stringOr(raw.selected_hw, "CPU");
      const selectedCodec = stringOr(raw.selected_codec, "X264");
      const migrated = migrateLegacyMatrix(sourceMatrix, selectedHw, selectedCodec, wasSubMode);
      const selected = migrated.presets.find(preset => preset.id === migrated.selectedId) ?? migrated.presets[0];
      base.encode_presets = migrated.presets;
      base.selected_preset = selected.id;
      base.has_subtitle_mode = selected.enable_sub;
    }
  }
  for (const key of LEGACY_PROFILE_KEYS) delete base[key];
  return base as Profile;
}

export function normalizeSettings(raw: unknown): Settings {
  const obj = asRecord(raw) ?? {};
  const merged: Record<string, unknown> = { ...defaultSettings(), ...obj };
  if (Array.isArray(obj.default_encode_presets)) {
    merged.default_encode_presets = normalizePresetList(obj.default_encode_presets);
  } else if (obj.default_params_matrix) {
    merged.default_encode_presets = migrateLegacyMatrix(obj.default_params_matrix).presets;
  } else {
    merged.default_encode_presets = defaultPresets();
  }
  merged.vspipe_path = stringOr(obj.vspipe_path, "");
  merged.ffmpeg_paths = normalizeFfmpegPaths(obj.ffmpeg_paths);
  delete merged.default_params_matrix;
  return merged as unknown as Settings;
}

export function activePresetOf(profile: Profile): EncodePreset {
  const presets = profile.encode_presets?.length ? profile.encode_presets : defaultPresets();
  return presets.find(preset => preset.id === profile.selected_preset) ?? presets[0] ?? defaultPresets()[0];
}

export function newProfile(defaults = defaultPresets()): Profile {
  const normalized = normalizePresetList(structuredClone(defaults));
  const first = normalized[0];
  return {
    has_subtitle_mode: first.enable_sub, source_dir_with_sub: "", output_dir_with_sub: "", source_dir_no_sub: "", output_dir_no_sub: "",
    source_temp: "", sub_dir: "", sub_sc: "<ep>.zh-hans.ass", sub_tc: "<ep>.zh-hant.ass", out_sc: "", out_tc: "", source_no_sub: "", out_no_sub: "",
    last_ep: "01", last_ep_no_sub: "01",
    selected_preset: first.id,
    suffix_enabled_with_sub: false, suffix_enabled_no_sub: false, suffix_with_sub: "[V2]", suffix_no_sub: "[V2]",
    encode_presets: structuredClone(normalized),
    extract_source_dir: "", extract_source_name: "", extract_output_dir: "", extract_output_name: "", extract_ep: "01", extract_chapter_file: "",
    extract_no_subs: false, extract_no_fonts: false, extract_no_chapters: false, extract_keep_only_av: false, extract_remove_names: false,
    subset_sub_dir: "", subset_font_dir: "", subset_ep: "01", subset_sub_sc: "<ep>.zh-hans.ass", subset_sub_tc: "<ep>.zh-hant.ass",
    mux_video_dir: "", mux_video_name: "", mux_subset_dir: "", mux_output_dir: "", mux_output_name: "", mux_ep: "01",
    mux_sub_sc: "<ep>.zh-hans.ass", mux_sub_sc_name: "简体中文&日语", mux_sub_sc_default: true,
    mux_sub_tc: "<ep>.zh-hant.ass", mux_sub_tc_name: "繁體中文&日語", mux_sub_tc_default: false, mux_suffix_enabled: false, mux_suffix: "[V2]",
  };
}

export const defaultSettings = (): Settings => ({
  base_path: "", use_sub_folder: true, folder_name: "ffmpeg smzase", theme_mode: "light",
  font_family: "", use_native_font_rendering: true,
  param_height_filter: 40, param_height_crf: 100, param_height_two_pass: 88,
  mkvmerge_path: "", assfontsubset_path: "", vspipe_path: "", ffmpeg_paths: [],
  auto_ep_encode: true, auto_ep_mux: true, ep_not_shared: true,
  close_behavior: "tray", last_workflow: "encode",
  default_encode_presets: defaultPresets(),
});

export const isEncode = (type: string) => ["SC", "TC", "NO_SUB"].includes(type);
