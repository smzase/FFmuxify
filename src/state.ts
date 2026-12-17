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

export const emptyParams = (): ParamSet => ({
  filter: "",
  crf: "",
  pass1: "",
  pass2: "",
  enable_2pass: false,
  vapoursynth: defaultVapourSynth(),
});

export const newPreset = (name: string, id = `preset-${crypto.randomUUID()}`): EncodePreset => ({
  id,
  name,
  ...emptyParams(),
});

export const defaultPresets = (): EncodePreset[] => [newPreset("配置1", "preset-1")];

export function nextPresetName(presets: readonly Pick<EncodePreset, "name">[]): string {
  const existing = new Set(presets.map(preset => preset.name.trim()));
  let index = 1;
  while (existing.has(`配置${index}`)) index++;
  return `配置${index}`;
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

export function normalizeParams(raw: unknown): ParamSet {
  const obj = asRecord(raw);
  if (!obj) return emptyParams();
  return {
    filter: stringOr(obj.filter, ""),
    crf: stringOr(obj.crf, ""),
    pass1: stringOr(obj.pass1, ""),
    pass2: stringOr(obj.pass2, ""),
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

export function migrateLegacyMatrix(
  rawMatrix: unknown,
  selectedHw = "CPU",
  selectedCodec = "X264",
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
        const params = normalizeParams(inner[codec]);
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
  if (presets.length === 0) return { presets: defaultPresets(), selectedId: "preset-1" };
  return { presets, selectedId: selectedId || presets[0].id };
}

export function normalizePresetList(raw: unknown): EncodePreset[] {
  if (!Array.isArray(raw)) return defaultPresets();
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
      let suffix = 2;
      while (usedNames.has(`${name} (${suffix})`)) suffix++;
      name = `${name} (${suffix})`;
    }
    usedNames.add(name);
    presets.push({ id, name, ...normalizeParams(obj) });
  }
  return presets.length > 0 ? presets : defaultPresets();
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
  "param_matrix_with_sub", "param_matrix_no_sub", "param_matrix",
  "selected_hw_with_sub", "selected_hw_no_sub", "selected_hw",
  "selected_codec_with_sub", "selected_codec_no_sub", "selected_codec",
  "params_crf", "params_pass1", "params_pass2", "enable_2pass",
] as const;

export function normalizeProfile(raw: Record<string, unknown>): Profile {
  const base: Record<string, unknown> = { ...newProfile(), ...raw };
  for (const suffix of ["with_sub", "no_sub"] as const) {
    const presetsKey = `encode_presets_${suffix}`;
    const selectedKey = `selected_preset_${suffix}`;
    if (Array.isArray(raw[presetsKey])) {
      const presets = normalizePresetList(raw[presetsKey]);
      const wanted = stringOr(raw[selectedKey], "");
      base[presetsKey] = presets;
      base[selectedKey] = presets.some(preset => preset.id === wanted) ? wanted : presets[0].id;
    } else {
      let sourceMatrix = raw[`param_matrix_${suffix}`] ?? raw.param_matrix;
      if (!sourceMatrix && (raw.params_crf !== undefined || raw.params_pass1 !== undefined || raw.params_pass2 !== undefined || raw.enable_2pass !== undefined)) {
        sourceMatrix = {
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
      const selectedHw = stringOr(raw[`selected_hw_${suffix}`] ?? raw.selected_hw, "CPU");
      const selectedCodec = stringOr(raw[`selected_codec_${suffix}`] ?? raw.selected_codec, "X264");
      const migrated = migrateLegacyMatrix(sourceMatrix, selectedHw, selectedCodec);
      base[presetsKey] = migrated.presets;
      base[selectedKey] = migrated.selectedId;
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

export function activePresetOf(profile: Profile, mode: "with_sub" | "no_sub"): EncodePreset {
  const presets = mode === "no_sub" ? profile.encode_presets_no_sub : profile.encode_presets_with_sub;
  const selectedId = mode === "no_sub" ? profile.selected_preset_no_sub : profile.selected_preset_with_sub;
  return presets.find(preset => preset.id === selectedId) ?? presets[0] ?? defaultPresets()[0];
}

export function newProfile(defaults = defaultPresets()): Profile {
  const normalized = normalizePresetList(structuredClone(defaults));
  const firstId = normalized[0].id;
  return {
    has_subtitle_mode: true, source_dir_with_sub: "", output_dir_with_sub: "", source_dir_no_sub: "", output_dir_no_sub: "",
    source_temp: "", sub_dir: "", sub_sc: "<ep>.zh-hans.ass", sub_tc: "<ep>.zh-hant.ass", out_sc: "", out_tc: "", source_no_sub: "", out_no_sub: "",
    last_ep: "01", last_ep_no_sub: "01",
    selected_preset_with_sub: firstId, selected_preset_no_sub: firstId,
    suffix_enabled_with_sub: false, suffix_enabled_no_sub: false, suffix_with_sub: "[V2]", suffix_no_sub: "[V2]",
    encode_presets_with_sub: structuredClone(normalized), encode_presets_no_sub: structuredClone(normalized),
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
