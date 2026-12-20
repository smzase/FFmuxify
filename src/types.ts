export type TaskType = "NO_SUB" | "SC" | "TC";
export type VpyMode = "file" | "inline";

export interface VapourSynthConfig {
  enabled: boolean;
  mode: VpyMode;
  vpy_path: string;
  vpy_script: string;
  vspipe_args: string;
  ffmpeg_input_args: string;
  ffmpeg_id: string;
}

export interface ParamSet {
  filter: string;
  crf: string;
  pass1: string;
  pass2: string;
  enable_sub: boolean;
  enable_2pass: boolean;
  vapoursynth: VapourSynthConfig;
}

export interface EncodePreset extends ParamSet {
  id: string;
  name: string;
}

export interface FfmpegEntry {
  id: string;
  name: string;
  path: string;
}

export interface Profile {
  has_subtitle_mode: boolean;
  source_dir_with_sub: string; output_dir_with_sub: string; source_dir_no_sub: string; output_dir_no_sub: string;
  source_temp: string; sub_dir: string; sub_sc: string; sub_tc: string; out_sc: string; out_tc: string;
  source_no_sub: string; out_no_sub: string; last_ep: string; last_ep_no_sub: string;
  selected_preset: string;
  encode_presets: EncodePreset[];
  extract_source_dir: string; extract_source_name: string; extract_output_dir: string; extract_output_name: string; extract_ep: string; extract_chapter_file: string;
  extract_no_subs: boolean; extract_no_fonts: boolean; extract_no_chapters: boolean; extract_keep_only_av: boolean; extract_remove_names: boolean;
  subset_sub_dir: string; subset_font_dir: string; subset_ep: string; subset_sub_sc: string; subset_sub_tc: string;
  mux_video_dir: string; mux_video_name: string; mux_subset_dir: string; mux_output_dir: string; mux_output_name: string; mux_ep: string;
  mux_sub_sc: string; mux_sub_sc_name: string; mux_sub_sc_default: boolean; mux_sub_tc: string; mux_sub_tc_name: string; mux_sub_tc_default: boolean; mux_suffix: string;
  mux_suffix_enabled: boolean;
  suffix_enabled_with_sub: boolean; suffix_enabled_no_sub: boolean; suffix_with_sub: string; suffix_no_sub: string;
  [key: string]: unknown;
}
export interface Settings {
  base_path: string; use_sub_folder: boolean; folder_name: string;
  theme_mode: "light" | "dark"; font_family: string; use_native_font_rendering: boolean;
  param_height_filter: number; param_height_crf: number; param_height_two_pass: number;
  mkvmerge_path: string; assfontsubset_path: string; vspipe_path: string; ffmpeg_paths: FfmpegEntry[];
  auto_ep_encode: boolean; auto_ep_mux: boolean; ep_not_shared: boolean;
  close_behavior: "tray" | "exit"; last_workflow: "encode" | "mux";
  default_encode_presets: EncodePreset[];
}
export interface SystemFont { family: string; display_name: string; aliases: string[] }
export interface ProfileGroup { id: string; name: string; collapsed: boolean; profile_order: string[] }
export interface AppState {
  settings: Settings;
  profiles: Record<string, Profile>;
  /** Global compatibility order. Grouped profiles are kept here as a flattened fallback. */
  profile_order: string[];
  profile_groups: Record<string, ProfileGroup>;
  profile_group_order: string[];
  config_dir: string;
}
export interface QueueTask { id: string; type: TaskType | "extract" | "subset" | "mux"; ep: string; profileName: string; profile: Profile; suffix?: string; description: string; status: "pending" | "running" | "done" | "error"; progress: number; pass: number; }
export type LogBucket = "encode" | "mux" | "subset";
export interface TaskLogEntry {
  id: string;
  bucket: LogBucket;
  title: string;
  status: "running" | "done" | "error" | "stopped";
  duration?: string;
  lines: string[];
  expanded: boolean;
}
