#![recursion_limit = "256"]
mod fonts;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::{fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}, thread, time::Instant};
use tauri::{menu::MenuBuilder, tray::{TrayIconBuilder, TrayIconEvent, MouseButton, MouseButtonState}, AppHandle, Emitter, Manager, Theme, WindowEvent};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri_plugin_dialog::DialogExt;

struct TaskRunner {
    pids: Mutex<Vec<u32>>,
    running: AtomicBool,
    stop_requested: AtomicBool,
}
impl TaskRunner {
    const fn new() -> Self {
        Self { pids: Mutex::new(Vec::new()), running: AtomicBool::new(false), stop_requested: AtomicBool::new(false) }
    }
}
struct CommandStep {
    producer: Option<String>,
    command: String,
    display: String,
}
impl CommandStep {
    fn single(command: String) -> Self {
        Self { producer: None, display: command.clone(), command }
    }
    fn piped(producer: String, command: String) -> Self {
        let display = format!("{producer} | {command}");
        Self { producer: Some(producer), command, display }
    }
}
static ENCODE_RUNNER: TaskRunner = TaskRunner::new();
static MUX_RUNNER: TaskRunner = TaskRunner::new();
fn runner_for(kind: &str) -> &'static TaskRunner {
    if ["NO_SUB", "SC", "TC"].contains(&kind) { &ENCODE_RUNNER } else { &MUX_RUNNER }
}
struct StartupWindow {
    ready: AtomicBool,
    maximized: bool,
}
const LEGACY_HARDWARE: [&str; 4] = ["CPU", "QSV", "NVENC", "VCN"];
const LEGACY_CODECS: [&str; 4] = ["X264", "X265", "X266", "AV1"];
const DEFAULT_VSPIPE_ARGS: &str = r#"-c y4m -a "src=<src>""#;
const DEFAULT_VS_FFMPEG_INPUT_ARGS: &str = r#"-f yuv4mpegpipe -i - -i "<src>" -map 0:v:0 -map 1:a:0? -map_chapters 1"#;
const LEGACY_PROFILE_KEYS: [&str; 17] = [
    "encode_presets_with_sub", "encode_presets_no_sub",
    "selected_preset_with_sub", "selected_preset_no_sub",
    "param_matrix_with_sub", "param_matrix_no_sub", "param_matrix",
    "selected_hw_with_sub", "selected_hw_no_sub", "selected_hw",
    "selected_codec_with_sub", "selected_codec_no_sub", "selected_codec",
    "params_crf", "params_pass1", "params_pass2", "enable_2pass",
];
static TEMP_VPY_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn default_vapoursynth() -> Value {
    json!({
        "enabled": false,
        "mode": "file",
        "vpy_path": "",
        "vpy_script": "",
        "vspipe_args": DEFAULT_VSPIPE_ARGS,
        "ffmpeg_input_args": DEFAULT_VS_FFMPEG_INPUT_ARGS,
        "ffmpeg_id": ""
    })
}
fn empty_params(enable_sub: bool) -> Value {
    json!({"filter":"","crf":"","pass1":"","pass2":"","enable_sub":enable_sub,"enable_2pass":false,"vapoursynth":default_vapoursynth()})
}
fn default_presets(enable_sub: bool) -> Vec<Value> {
    let mut preset = empty_params(enable_sub);
    if let Some(obj) = preset.as_object_mut() {
        obj.insert("id".into(), json!("preset-1"));
        obj.insert("name".into(), json!("配置1"));
    }
    vec![preset]
}
fn normalize_vapoursynth(raw: Option<&Value>) -> Value {
    let Some(obj) = raw.and_then(Value::as_object) else { return default_vapoursynth(); };
    let mode = if obj.get("mode").and_then(Value::as_str) == Some("inline") { "inline" } else { "file" };
    json!({
        "enabled": obj.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        "mode": mode,
        "vpy_path": obj.get("vpy_path").and_then(Value::as_str).unwrap_or(""),
        "vpy_script": obj.get("vpy_script").and_then(Value::as_str).unwrap_or(""),
        "vspipe_args": obj.get("vspipe_args").and_then(Value::as_str).unwrap_or(DEFAULT_VSPIPE_ARGS),
        "ffmpeg_input_args": obj.get("ffmpeg_input_args").and_then(Value::as_str).unwrap_or(DEFAULT_VS_FFMPEG_INPUT_ARGS),
        "ffmpeg_id": obj.get("ffmpeg_id").and_then(Value::as_str).unwrap_or("")
    })
}
fn normalize_params(raw: Option<&Value>, default_enable_sub: bool) -> Value {
    let Some(obj) = raw.and_then(Value::as_object) else { return empty_params(default_enable_sub); };
    json!({
        "filter": obj.get("filter").and_then(Value::as_str).unwrap_or(""),
        "crf": obj.get("crf").and_then(Value::as_str).unwrap_or(""),
        "pass1": obj.get("pass1").and_then(Value::as_str).unwrap_or(""),
        "pass2": obj.get("pass2").and_then(Value::as_str).unwrap_or(""),
        "enable_sub": obj.get("enable_sub").and_then(Value::as_bool).unwrap_or(default_enable_sub),
        "enable_2pass": obj.get("enable_2pass").and_then(Value::as_bool).unwrap_or(false),
        "vapoursynth": normalize_vapoursynth(obj.get("vapoursynth"))
    })
}
fn has_param_content(params: &Value) -> bool {
    let has_text = |key: &str| !params.get(key).and_then(Value::as_str).unwrap_or("").trim().is_empty();
    let vs = params.get("vapoursynth");
    let vs_active = vs.and_then(|v| v.get("enabled")).and_then(Value::as_bool).unwrap_or(false)
        || !vs.and_then(|v| v.get("vpy_path")).and_then(Value::as_str).unwrap_or("").trim().is_empty()
        || !vs.and_then(|v| v.get("vpy_script")).and_then(Value::as_str).unwrap_or("").trim().is_empty();
    has_text("filter") || has_text("crf") || has_text("pass1") || has_text("pass2") || vs_active
}
fn params_content_equal(a: &Value, b: &Value) -> bool {
    let same_key = |k: &str| a.get(k) == b.get(k);
    same_key("filter") && same_key("crf") && same_key("pass1") && same_key("pass2") && same_key("enable_2pass") && same_key("vapoursynth")
}
fn next_numbered_name(prefix: &str, used: &std::collections::HashSet<String>) -> String {
    let mut index = 1usize;
    loop {
        let candidate = format!("{prefix}{index}");
        if !used.contains(&candidate) { return candidate; }
        index += 1;
    }
}
fn migrate_legacy_matrix(raw_matrix: Option<&Value>, selected_hw: &str, selected_codec: &str, default_enable_sub: bool) -> (Vec<Value>, String) {
    let mut presets = Vec::new();
    let mut used_names = std::collections::HashSet::new();
    let mut selected_id = String::new();
    if let Some(matrix) = raw_matrix.and_then(Value::as_object) {
        let mut hw_order: Vec<String> = LEGACY_HARDWARE.iter().filter(|hw| matrix.contains_key(**hw)).map(|hw| (*hw).to_string()).collect();
        let mut extra_hw: Vec<String> = matrix.keys().filter(|hw| !LEGACY_HARDWARE.contains(&hw.as_str())).cloned().collect();
        extra_hw.sort();
        hw_order.extend(extra_hw);
        for hw in hw_order {
            let Some(inner) = matrix.get(&hw).and_then(Value::as_object) else { continue; };
            let mut codec_order: Vec<String> = LEGACY_CODECS.iter().filter(|c| inner.contains_key(**c)).map(|c| (*c).to_string()).collect();
            let mut extra_codecs: Vec<String> = inner.keys().filter(|c| !LEGACY_CODECS.contains(&c.as_str())).cloned().collect();
            extra_codecs.sort();
            codec_order.extend(extra_codecs);
            for codec in codec_order {
                let mut params = normalize_params(inner.get(&codec), default_enable_sub);
                if !has_param_content(&params) { continue; }
                let base_name = format!("{hw} {codec}").trim().to_string();
                let base_name = if base_name.is_empty() { "配置".to_string() } else { base_name };
                let mut name = base_name.clone();
                let mut suffix = 2usize;
                while used_names.contains(&name) {
                    name = format!("{base_name} ({suffix})");
                    suffix += 1;
                }
                used_names.insert(name.clone());
                let id = format!("preset-{}", presets.len() + 1);
                if let Some(obj) = params.as_object_mut() {
                    obj.insert("id".into(), json!(id));
                    obj.insert("name".into(), json!(name));
                }
                if selected_id.is_empty() && hw == selected_hw && codec == selected_codec {
                    selected_id = id;
                }
                presets.push(params);
            }
        }
    }
    if presets.is_empty() {
        return (default_presets(default_enable_sub), "preset-1".to_string());
    }
    if selected_id.is_empty() {
        selected_id = presets[0].get("id").and_then(Value::as_str).unwrap_or("preset-1").to_string();
    }
    (presets, selected_id)
}
fn normalize_preset_list(raw: Option<&Value>, default_enable_sub: bool) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else { return default_presets(default_enable_sub); };
    let mut presets = Vec::new();
    let mut used_ids = std::collections::HashSet::new();
    let mut used_names = std::collections::HashSet::new();
    for item in items {
        let Some(obj) = item.as_object() else { continue; };
        let mut id = obj.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if id.is_empty() || used_ids.contains(&id) {
            let mut n = presets.len() + 1;
            while used_ids.contains(&format!("preset-{n}")) { n += 1; }
            id = format!("preset-{n}");
        }
        used_ids.insert(id.clone());
        let raw_name = obj.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let mut name = if raw_name.is_empty() { next_numbered_name("配置", &used_names) } else { raw_name };
        if used_names.contains(&name) {
            let base = name.clone();
            let mut suffix = 2usize;
            while used_names.contains(&format!("{base} ({suffix})")) { suffix += 1; }
            name = format!("{base} ({suffix})");
        }
        used_names.insert(name.clone());
        let mut params = normalize_params(Some(item), default_enable_sub);
        if let Some(map) = params.as_object_mut() {
            map.insert("id".into(), json!(id));
            map.insert("name".into(), json!(name));
        }
        presets.push(params);
    }
    if presets.is_empty() { default_presets(default_enable_sub) } else { presets }
}
fn merge_split_presets(with_sub: &[Value], selected_with_sub: &str, no_sub: &[Value], selected_no_sub: &str, was_sub_mode: bool) -> (Vec<Value>, String) {
    let active_with: Vec<&Value> = with_sub.iter().filter(|p| has_param_content(p)).collect();
    let active_no: Vec<&Value> = no_sub.iter().filter(|p| has_param_content(p)).collect();
    if active_with.is_empty() && active_no.is_empty() {
        return (default_presets(was_sub_mode), "preset-1".to_string());
    }
    let with_by_name: std::collections::HashMap<String, &Value> = active_with.iter()
        .filter_map(|p| p.get("name").and_then(Value::as_str).map(|n| (n.to_string(), *p)))
        .collect();
    let no_by_name: std::collections::HashMap<String, &Value> = active_no.iter()
        .filter_map(|p| p.get("name").and_then(Value::as_str).map(|n| (n.to_string(), *p)))
        .collect();

    let mut merged = Vec::new();
    let mut used_ids = std::collections::HashSet::new();
    let mut used_names = std::collections::HashSet::new();
    let mut deduped_no_ids = std::collections::HashSet::new();
    let mut with_id_map = std::collections::HashMap::new();
    let mut no_id_map = std::collections::HashMap::new();

    let mut alloc_id = |preferred: &str, count: usize| -> String {
        let mut id = preferred.trim().to_string();
        if id.is_empty() || used_ids.contains(&id) {
            let mut n = count + 1;
            while used_ids.contains(&format!("preset-{n}")) { n += 1; }
            id = format!("preset-{n}");
        }
        used_ids.insert(id.clone());
        id
    };
    let mut alloc_name = |preferred: &str| -> String {
        let base = preferred.trim();
        let base = if base.is_empty() { next_numbered_name("配置", &used_names) } else { base.to_string() };
        let mut name = base.clone();
        let mut suffix = 2usize;
        while used_names.contains(&name) {
            name = format!("{base} ({suffix})");
            suffix += 1;
        }
        used_names.insert(name.clone());
        name
    };

    for preset in &active_with {
        let orig_id = preset.get("id").and_then(Value::as_str).unwrap_or("");
        let orig_name = preset.get("name").and_then(Value::as_str).unwrap_or("");
        let id = alloc_id(orig_id, merged.len());
        let mut item = (*preset).clone();
        if let Some(counterpart) = no_by_name.get(orig_name) {
            if params_content_equal(preset, counterpart) {
                let name = alloc_name(orig_name);
                if let Some(map) = item.as_object_mut() {
                    map.insert("id".into(), json!(id));
                    map.insert("name".into(), json!(name));
                    map.insert("enable_sub".into(), json!(was_sub_mode));
                }
                let no_orig_id = counterpart.get("id").and_then(Value::as_str).unwrap_or("");
                with_id_map.insert(orig_id.to_string(), id.clone());
                no_id_map.insert(no_orig_id.to_string(), id);
                deduped_no_ids.insert(no_orig_id.to_string());
            } else {
                let name = alloc_name(&format!("[有字幕]{orig_name}"));
                if let Some(map) = item.as_object_mut() {
                    map.insert("id".into(), json!(id));
                    map.insert("name".into(), json!(name));
                    map.insert("enable_sub".into(), json!(true));
                }
                with_id_map.insert(orig_id.to_string(), id);
            }
        } else {
            let name = alloc_name(orig_name);
            if let Some(map) = item.as_object_mut() {
                map.insert("id".into(), json!(id));
                map.insert("name".into(), json!(name));
                map.insert("enable_sub".into(), json!(true));
            }
            with_id_map.insert(orig_id.to_string(), id);
        }
        merged.push(item);
    }

    for preset in &active_no {
        let orig_id = preset.get("id").and_then(Value::as_str).unwrap_or("");
        if deduped_no_ids.contains(orig_id) { continue; }
        let orig_name = preset.get("name").and_then(Value::as_str).unwrap_or("");
        let id = alloc_id(orig_id, merged.len());
        let name = if with_by_name.contains_key(orig_name) {
            alloc_name(&format!("[无字幕]{orig_name}"))
        } else {
            alloc_name(orig_name)
        };
        let mut item = (*preset).clone();
        if let Some(map) = item.as_object_mut() {
            map.insert("id".into(), json!(id));
            map.insert("name".into(), json!(name));
            map.insert("enable_sub".into(), json!(false));
        }
        no_id_map.insert(orig_id.to_string(), id);
        merged.push(item);
    }

    let fallback_id = merged[0].get("id").and_then(Value::as_str).unwrap_or("preset-1").to_string();
    let selected_id = if was_sub_mode {
        with_id_map.get(selected_with_sub).cloned()
            .or_else(|| active_with.first().and_then(|p| p.get("id").and_then(Value::as_str)).and_then(|id| with_id_map.get(id)).cloned())
            .unwrap_or(fallback_id)
    } else {
        no_id_map.get(selected_no_sub).cloned()
            .or_else(|| active_no.first().and_then(|p| p.get("id").and_then(Value::as_str)).and_then(|id| no_id_map.get(id)).cloned())
            .unwrap_or(fallback_id)
    };
    (merged, selected_id)
}
fn normalize_ffmpeg_paths(raw: Option<&Value>) -> Value {
    let Some(items) = raw.and_then(Value::as_array) else { return json!([]); };
    let mut entries = Vec::new();
    let mut used_ids = std::collections::HashSet::new();
    let mut used_names = std::collections::HashSet::new();
    for item in items {
        let Some(obj) = item.as_object() else { continue; };
        let mut id = obj.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if id.is_empty() || used_ids.contains(&id) {
            let mut n = entries.len() + 1;
            while used_ids.contains(&format!("ffmpeg-{n}")) { n += 1; }
            id = format!("ffmpeg-{n}");
        }
        used_ids.insert(id.clone());
        let raw_name = obj.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let name = if raw_name.is_empty() { next_numbered_name("FFmpeg ", &used_names) } else { raw_name };
        used_names.insert(name.clone());
        let path = obj.get("path").and_then(Value::as_str).unwrap_or("");
        entries.push(json!({"id": id, "name": name, "path": path}));
    }
    Value::Array(entries)
}
fn default_profile() -> Value {
    let presets = default_presets(true);
    json!({
      "has_subtitle_mode":true,"source_dir_with_sub":"","output_dir_with_sub":"","source_dir_no_sub":"","output_dir_no_sub":"","source_temp":"","sub_dir":"","sub_sc":"","sub_tc":"","out_sc":"","out_tc":"","source_no_sub":"","out_no_sub":"","last_ep":"01","last_ep_no_sub":"01","selected_preset":"preset-1","encode_presets":presets,
      "extract_source_dir":"","extract_source_name":"","extract_output_dir":"","extract_output_name":"","extract_ep":"01","extract_chapter_file":"","extract_no_subs":false,"extract_no_fonts":false,"extract_no_chapters":false,"extract_keep_only_av":false,"extract_remove_names":false,
      "subset_sub_dir":"","subset_font_dir":"","subset_ep":"01","subset_sub_sc":"<ep>.zh-hans.ass","subset_sub_tc":"<ep>.zh-hant.ass","mux_video_dir":"","mux_video_name":"","mux_subset_dir":"","mux_output_dir":"","mux_output_name":"","mux_ep":"01","mux_sub_sc":"<ep>.zh-hans.ass","mux_sub_sc_name":"简体中文&日语","mux_sub_sc_default":true,"mux_sub_tc":"<ep>.zh-hant.ass","mux_sub_tc_name":"繁體中文&日語","mux_sub_tc_default":false,"mux_suffix":"[V2]"
    })
}
fn default_settings() -> Value {
    json!({"base_path":"","use_sub_folder":true,"folder_name":"ffmpeg smzase","theme_mode":"light","font_family":"","use_native_font_rendering":true,"param_height_filter":40,"param_height_crf":100,"param_height_two_pass":88,"mkvmerge_path":"","assfontsubset_path":"","vspipe_path":"","ffmpeg_paths":[],"auto_ep_encode":true,"auto_ep_mux":true,"ep_not_shared":true,"close_behavior":"tray","last_workflow":"encode","default_encode_presets":default_presets(true)})
}
fn normalize_settings(raw: Value) -> Value {
    let has_new_presets = raw.get("default_encode_presets").map(Value::is_array).unwrap_or(false);
    let legacy_matrix = raw.get("default_params_matrix").cloned();
    let mut settings = merge_defaults(default_settings(), raw);
    let presets = if has_new_presets {
        normalize_preset_list(settings.get("default_encode_presets"), true)
    } else if let Some(matrix) = legacy_matrix.as_ref() {
        migrate_legacy_matrix(Some(matrix), "CPU", "X264", true).0
    } else {
        default_presets(true)
    };
    settings["default_encode_presets"] = Value::Array(presets);
    if settings.get("vspipe_path").and_then(Value::as_str).is_none() {
        settings["vspipe_path"] = json!("");
    }
    settings["ffmpeg_paths"] = normalize_ffmpeg_paths(settings.get("ffmpeg_paths"));
    if let Some(obj) = settings.as_object_mut() {
        obj.remove("default_params_matrix");
    }
    settings
}
fn legacy_source_matrix(profile: &Value, suffix: &str) -> Option<Value> {
    if let Some(matrix) = profile.get(&format!("param_matrix_{suffix}")).filter(|v| v.is_object()) {
        return Some(matrix.clone());
    }
    if let Some(matrix) = profile.get("param_matrix").filter(|v| v.is_object()) {
        return Some(matrix.clone());
    }
    if profile.get("params_crf").is_some()
        || profile.get("params_pass1").is_some()
        || profile.get("params_pass2").is_some()
        || profile.get("enable_2pass").is_some()
    {
        return Some(json!({
            "CPU": {
                "X264": {
                    "crf": profile.get("params_crf").cloned().unwrap_or(json!("")),
                    "pass1": profile.get("params_pass1").cloned().unwrap_or(json!("")),
                    "pass2": profile.get("params_pass2").cloned().unwrap_or(json!("")),
                    "enable_2pass": profile.get("enable_2pass").cloned().unwrap_or(json!(false))
                }
            }
        }));
    }
    None
}
fn merge_profile_defaults(profile: &mut Value) {
    let defaults = default_profile();
    let was_sub_mode = profile.get("has_subtitle_mode").and_then(Value::as_bool).unwrap_or(true);
    if profile.get("encode_presets").map(Value::is_array).unwrap_or(false) {
        let presets = normalize_preset_list(profile.get("encode_presets"), was_sub_mode);
        let wanted = profile.get("selected_preset").and_then(Value::as_str).unwrap_or("");
        let selected_preset = presets.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(wanted)).unwrap_or(&presets[0]);
        let selected_id = selected_preset.get("id").and_then(Value::as_str).unwrap_or("preset-1").to_string();
        let enable_sub = selected_preset.get("enable_sub").and_then(Value::as_bool).unwrap_or(was_sub_mode);
        profile["encode_presets"] = Value::Array(presets);
        profile["selected_preset"] = json!(selected_id);
        profile["has_subtitle_mode"] = json!(enable_sub);
    } else {
        let has_split_source = profile.get("encode_presets_with_sub").map(Value::is_array).unwrap_or(false)
            || profile.get("encode_presets_no_sub").map(Value::is_array).unwrap_or(false)
            || profile.get("param_matrix_with_sub").is_some()
            || profile.get("param_matrix_no_sub").is_some();
        let (presets, selected_id) = if has_split_source {
            let read_side = |suffix: &str, enable_sub: bool| -> (Vec<Value>, String) {
                let presets_key = format!("encode_presets_{suffix}");
                let selected_key = format!("selected_preset_{suffix}");
                if profile.get(&presets_key).map(Value::is_array).unwrap_or(false) {
                    let list = normalize_preset_list(profile.get(&presets_key), enable_sub);
                    let wanted = profile.get(&selected_key).and_then(Value::as_str).unwrap_or("");
                    let sel = if list.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(wanted)) {
                        wanted.to_string()
                    } else {
                        list[0].get("id").and_then(Value::as_str).unwrap_or("preset-1").to_string()
                    };
                    (list, sel)
                } else {
                    let hw = profile.get(&format!("selected_hw_{suffix}")).or_else(|| profile.get("selected_hw")).and_then(Value::as_str).unwrap_or("CPU").to_string();
                    let codec = profile.get(&format!("selected_codec_{suffix}")).or_else(|| profile.get("selected_codec")).and_then(Value::as_str).unwrap_or("X264").to_string();
                    let source_matrix = legacy_source_matrix(profile, suffix);
                    migrate_legacy_matrix(source_matrix.as_ref(), &hw, &codec, enable_sub)
                }
            };
            let (with_list, with_sel) = read_side("with_sub", true);
            let (no_list, no_sel) = read_side("no_sub", false);
            merge_split_presets(&with_list, &with_sel, &no_list, &no_sel, was_sub_mode)
        } else {
            let hw = profile.get("selected_hw").and_then(Value::as_str).unwrap_or("CPU").to_string();
            let codec = profile.get("selected_codec").and_then(Value::as_str).unwrap_or("X264").to_string();
            let source_matrix = legacy_source_matrix(profile, "with_sub");
            migrate_legacy_matrix(source_matrix.as_ref(), &hw, &codec, was_sub_mode)
        };
        let enable_sub = presets.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(&selected_id))
            .and_then(|p| p.get("enable_sub")).and_then(Value::as_bool).unwrap_or(was_sub_mode);
        profile["encode_presets"] = Value::Array(presets);
        profile["selected_preset"] = json!(selected_id);
        profile["has_subtitle_mode"] = json!(enable_sub);
    }
    for suffix in ["with_sub", "no_sub"] {
        let enabled = format!("suffix_enabled_{suffix}");
        let text = format!("suffix_{suffix}");
        if profile.get(&enabled).is_none() { profile[&enabled] = json!(false); }
        if profile.get(&text).is_none() { profile[&text] = json!("[V2]"); }
    }
    if profile.get("last_ep_no_sub").is_none() { profile["last_ep_no_sub"] = profile.get("last_ep").cloned().unwrap_or(json!("01")); }
    if profile.get("mux_suffix_enabled").is_none() { profile["mux_suffix_enabled"] = json!(false); }
    if let (Some(target), Some(source)) = (profile.as_object_mut(), defaults.as_object()) {
        for (key, value) in source { target.entry(key.clone()).or_insert_with(|| value.clone()); }
        for legacy_key in LEGACY_PROFILE_KEYS { target.remove(legacy_key); }
    }
    if s(profile, "source_dir_with_sub").is_empty() { profile["source_dir_with_sub"] = profile.get("source_dir").cloned().unwrap_or(json!("")); }
    if s(profile, "source_dir_no_sub").is_empty() { profile["source_dir_no_sub"] = profile.get("source_dir").cloned().unwrap_or(json!("")); }
    if s(profile, "output_dir_with_sub").is_empty() { profile["output_dir_with_sub"] = profile.get("output_dir").cloned().unwrap_or(json!("")); }
    if s(profile, "output_dir_no_sub").is_empty() { profile["output_dir_no_sub"] = profile.get("output_dir").cloned().unwrap_or(json!("")); }
}
fn normalize_profiles(mut profiles: Value) -> Value {
    if let Some(items) = profiles.as_object_mut() { for profile in items.values_mut() { merge_profile_defaults(profile); } }
    profiles
}
fn documents_dir() -> PathBuf { std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("." )).join("Documents") }
fn config_override() -> Option<PathBuf> { std::env::var_os("FFMUXIFY_CONFIG_DIR").filter(|value| !value.is_empty()).map(PathBuf::from) }
fn startup_dir() -> PathBuf { config_override().unwrap_or_else(|| documents_dir().join("ffmpeg smzase")) }
fn config_dir(settings: &Value) -> PathBuf { if let Some(path) = config_override() { return path; } let base = settings.get("base_path").and_then(Value::as_str).filter(|x| !x.is_empty()).map(PathBuf::from).unwrap_or_else(documents_dir); if settings.get("use_sub_folder").and_then(Value::as_bool).unwrap_or(true) { base.join(settings.get("folder_name").and_then(Value::as_str).unwrap_or("ffmpeg smzase")) } else { base } }
fn read_json(path: &Path, fallback: Value) -> Value { fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(fallback) }
fn merge_defaults(mut defaults: Value, loaded: Value) -> Value { if let (Value::Object(dst), Value::Object(src)) = (&mut defaults, loaded) { for (k,v) in src { dst.insert(k,v); } } defaults }
fn normalize_profile_order(profiles: &Value, stored: Value) -> Vec<String> {
    let names = profiles.as_object().map(|items| items.keys().cloned().collect::<Vec<_>>()).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut order = stored.as_array().into_iter().flatten().filter_map(Value::as_str)
        .filter(|name| names.iter().any(|item| item == name) && seen.insert((*name).to_string()))
        .map(str::to_string).collect::<Vec<_>>();
    for name in names { if seen.insert(name.clone()) { order.push(name); } }
    order
}
fn normalize_profile_groups(profiles: &Value, stored: Value, stored_order: Value) -> (Value, Vec<String>) {
    let names = profiles.as_object().map(|items| items.keys().cloned().collect::<std::collections::HashSet<_>>()).unwrap_or_default();
    let source = stored.as_object().cloned().unwrap_or_default();
    let mut ids = stored_order.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>();
    for id in source.keys() { if !ids.iter().any(|item| item == id) { ids.push(id.clone()); } }
    let mut seen_ids = std::collections::HashSet::new();
    ids.retain(|id| seen_ids.insert(id.clone()) && source.contains_key(id));
    let mut used = std::collections::HashSet::new();
    let mut groups = Map::new();
    for id in &ids {
        let raw = source.get(id).and_then(Value::as_object);
        let name = raw.and_then(|value| value.get("name")).and_then(Value::as_str).filter(|value| !value.trim().is_empty()).unwrap_or("未命名组");
        let collapsed = raw.and_then(|value| value.get("collapsed")).and_then(Value::as_bool).unwrap_or(false);
        let members = raw.and_then(|value| value.get("profile_order")).and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).filter(|name| names.contains(*name) && used.insert((*name).to_string())).map(str::to_string).collect::<Vec<_>>()).unwrap_or_default();
        groups.insert(id.clone(), json!({"id": id, "name": name, "collapsed": collapsed, "profile_order": members}));
    }
    (Value::Object(groups), ids)
}

#[tauri::command]
fn load_state() -> Value {
    let initial_path = startup_dir().join("app_settings.json");
    let raw_initial = read_json(&initial_path, read_json(Path::new("app_settings.json"), json!({})));
    let locator = merge_defaults(default_settings(), raw_initial.clone());
    let dir = config_dir(&locator); let _ = fs::create_dir_all(&dir);
    let raw_merged = merge_defaults(raw_initial, read_json(&dir.join("app_settings.json"), json!({})));
    let settings = normalize_settings(raw_merged);
    let profiles = normalize_profiles(read_json(&dir.join("profiles.json"), json!({})));
    let order = normalize_profile_order(&profiles, read_json(&dir.join("profile_order.json"), json!([])));
    let (groups, group_order) = normalize_profile_groups(&profiles, read_json(&dir.join("profile_groups.json"), json!({})), read_json(&dir.join("profile_group_order.json"), json!([])));
    json!({"settings":settings,"profiles":profiles,"profile_order":order,"profile_groups":groups,"profile_group_order":group_order,"config_dir":dir.to_string_lossy()})
}

#[tauri::command]
fn save_state(settings: Value, profiles: Value, profile_order: Option<Vec<String>>, profile_groups: Option<Value>, profile_group_order: Option<Vec<String>>) -> Result<Value, String> {
    let dir = config_dir(&settings); fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stored_order = profile_order.map(|items| json!(items)).unwrap_or_else(|| read_json(&dir.join("profile_order.json"), json!([])));
    let order = normalize_profile_order(&profiles, stored_order);
    let stored_groups = profile_groups.unwrap_or_else(|| read_json(&dir.join("profile_groups.json"), json!({})));
    let stored_group_order = profile_group_order.map(|items| json!(items)).unwrap_or_else(|| read_json(&dir.join("profile_group_order.json"), json!([])));
    let (groups, group_order) = normalize_profile_groups(&profiles, stored_groups, stored_group_order);
    fs::write(dir.join("app_settings.json"), serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::write(dir.join("profiles.json"), serde_json::to_string_pretty(&profiles).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::write(dir.join("profile_order.json"), serde_json::to_string_pretty(&order).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::write(dir.join("profile_groups.json"), serde_json::to_string_pretty(&groups).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::write(dir.join("profile_group_order.json"), serde_json::to_string_pretty(&group_order).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    // Keep the startup locator in the legacy default directory when storage moves.
    let initial = startup_dir();
    if initial != dir {
        fs::create_dir_all(&initial).map_err(|e| e.to_string())?;
        fs::write(initial.join("app_settings.json"), serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    Ok(json!({"settings":settings,"profiles":profiles,"profile_order":order,"profile_groups":groups,"profile_group_order":group_order,"config_dir":dir.to_string_lossy()}))
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> { app.dialog().file().blocking_pick_folder().map(|p| p.to_string()) }
#[tauri::command]
async fn pick_file(app: AppHandle) -> Option<String> { app.dialog().file().blocking_pick_file().map(|p| p.to_string()) }

fn s(profile: &Value, key: &str) -> String { profile.get(key).and_then(Value::as_str).unwrap_or("").to_string() }
fn b(profile: &Value, key: &str, default: bool) -> bool { profile.get(key).and_then(Value::as_bool).unwrap_or(default) }
fn replace_ep(input: &str, ep: &str) -> String { input.replace("<ep>", ep) }
fn resolve_file(directory: &str, template: &str, ep: &str) -> Option<String> {
    if directory.is_empty() || template.is_empty() { return None; }
    let name = replace_ep(template, ep); let dir = Path::new(directory);
    if !name.contains('*') && !name.contains("<hash>") { let p = dir.join(name); return p.exists().then(|| p.to_string_lossy().into_owned()); }
    let mut pattern = regex::escape(&name).replace("<hash>", r"(?:\[[^\]]+\])+").replace("\\*", ".*");
    pattern = format!("^(?i:{pattern})$"); let re = Regex::new(&pattern).ok()?;
    fs::read_dir(dir).ok()?.filter_map(Result::ok).find_map(|entry| { let f = entry.file_name().to_string_lossy().into_owned(); re.is_match(&f).then(|| entry.path().to_string_lossy().into_owned()) })
}
fn param_set(profile: &Value, task_type: &str) -> Value {
    let default_sub = task_type != "NO_SUB";
    if let Some(presets) = profile.get("encode_presets").and_then(Value::as_array) {
        let wanted = profile.get("selected_preset").and_then(Value::as_str).unwrap_or("");
        let found = presets.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(wanted)).or_else(|| presets.first());
        return normalize_params(found, default_sub);
    }
    let suffix = if task_type == "NO_SUB" { "no_sub" } else { "with_sub" };
    if let Some(presets) = profile.get(&format!("encode_presets_{suffix}")).and_then(Value::as_array) {
        let wanted = profile.get(&format!("selected_preset_{suffix}")).and_then(Value::as_str).unwrap_or("");
        let found = presets.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(wanted)).or_else(|| presets.first());
        return normalize_params(found, default_sub);
    }
    let hw = profile.get(&format!("selected_hw_{suffix}")).or_else(|| profile.get("selected_hw")).and_then(Value::as_str).unwrap_or("CPU");
    let codec = profile.get(&format!("selected_codec_{suffix}")).or_else(|| profile.get("selected_codec")).and_then(Value::as_str).unwrap_or("X264");
    let legacy = legacy_source_matrix(profile, suffix);
    let cell = legacy.as_ref().and_then(|m| m.get(hw)).and_then(|m| m.get(codec));
    normalize_params(cell, default_sub)
}
fn param_text(params: &Value, key: &str) -> String { params.get(key).and_then(Value::as_str).unwrap_or("").replace(['\n','\r'], " ").trim().to_string() }
fn pass_params(params: &str, pass: usize, passlog: &str) -> String {
    let has_pass = Regex::new(&format!(r"(?:^|\s)-pass(?:\s+|=){pass}(?:\s|$)")).unwrap().is_match(params);
    let has_log = Regex::new(r"(?:^|\s)-passlogfile(?:\s|=)").unwrap().is_match(params);
    format!("{}{}{}", if has_log { String::new() } else { format!("-passlogfile \"{passlog}\" ") }, if has_pass { String::new() } else { format!("-pass {pass} ") }, params)
}
fn escape_sub_for_filter(name: &str) -> String {
    // Inside FFmpeg filtergraph single quotes, a literal apostrophe requires two-level escaping.
    name.replace('\'', r"'\\\''")
}
fn replace_sub_placeholder(input: &str, sub_name: &str) -> String {
    let escaped = escape_sub_for_filter(sub_name);
    let mut result = String::with_capacity(input.len() + escaped.len());
    let mut rest = input;
    let mut in_single = false;
    while let Some(pos) = rest.find("<sub>") {
        let prefix = &rest[..pos];
        let mut chars = prefix.chars();
        while let Some(ch) = chars.next() {
            if !in_single && ch == '\\' {
                let _ = chars.next();
            } else if ch == '\'' {
                in_single = !in_single;
            }
        }
        result.push_str(prefix);
        if in_single {
            result.push_str(&escaped);
        } else {
            result.push('\'');
            result.push_str(&escaped);
            result.push('\'');
        }
        rest = &rest[pos + "<sub>".len()..];
    }
    result.push_str(rest);
    result
}
fn append_default_sub_filter(chain: &str, sub_name: &str) -> String {
    let sub_part = format!("subtitles='{}'", escape_sub_for_filter(sub_name));
    let trimmed = chain.trim().trim_end_matches(',').trim_end();
    if trimmed.is_empty() {
        sub_part
    } else {
        format!("{trimmed},{sub_part}")
    }
}
fn find_closing_quote(input: &str) -> Option<usize> {
    let bytes = input.as_bytes();
    if bytes.first() != Some(&b'"') { return None; }
    let mut i = 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'"' {
            i += 2;
            continue;
        }
        if bytes[i] == b'"' { return Some(i); }
        i += 1;
    }
    None
}
fn build_encode_filter(raw_filter: &str, ep: &str, sub_name: Option<&str>) -> Result<String, String> {
    build_encode_filter_with_options(raw_filter, ep, sub_name, true)
}
fn build_encode_filter_with_options(raw_filter: &str, ep: &str, sub_name: Option<&str>, auto_append_sub: bool) -> Result<String, String> {
    let filter = replace_ep(raw_filter.trim(), ep);
    if filter.is_empty() {
        return Ok(if auto_append_sub {
            sub_name.map(|name| format!(" -vf \"subtitles='{}'\"", escape_sub_for_filter(name))).unwrap_or_default()
        } else {
            String::new()
        });
    }
    let has_sub_placeholder = filter.contains("<sub>");
    if sub_name.is_none() && has_sub_placeholder {
        return Err("无字幕模式不支持 <sub> 占位符，请调整视频滤镜".into());
    }
    let explicit_re = Regex::new(r"^(?P<flag>-(?:vf|filter:v(?::\d+)?|filter_complex|lavfi))\s+(?P<rest>.+)$").unwrap();
    if let Some(caps) = explicit_re.captures(&filter) {
        let flag = &caps["flag"];
        let rest = caps["rest"].trim();
        let is_complex = flag == "-filter_complex" || flag == "-lavfi";
        if let Some(name) = sub_name {
            if has_sub_placeholder {
                return Ok(format!(" {}", replace_sub_placeholder(&filter, name)));
            }
            if is_complex || !auto_append_sub {
                return Ok(format!(" {filter}"));
            }
            if rest.starts_with('"') {
                if let Some(end) = find_closing_quote(rest) {
                    let merged = append_default_sub_filter(&rest[1..end], name);
                    return Ok(format!(" {flag} \"{merged}\"{}", &rest[end + 1..]));
                }
                let merged = append_default_sub_filter(&rest[1..], name);
                return Ok(format!(" {flag} \"{merged}\""));
            }
            let split = rest.find(char::is_whitespace).unwrap_or(rest.len());
            let merged = append_default_sub_filter(&rest[..split], name);
            return Ok(format!(" {flag} \"{merged}\"{}", &rest[split..]));
        }
        return Ok(format!(" {filter}"));
    }
    let chain = match sub_name {
        Some(name) if has_sub_placeholder => replace_sub_placeholder(&filter, name),
        Some(name) if auto_append_sub => append_default_sub_filter(&filter, name),
        _ => filter,
    };
    Ok(format!(" -vf {}", quote(chain)))
}
fn replace_vs_placeholders(input: &str, src: &str, ep: &str, sub_name: Option<&str>, sub_path: Option<&str>) -> Result<String, String> {
    let flat = input.replace(['\n', '\r'], " ");
    let trimmed = flat.trim();
    if trimmed.contains("<sub>") && sub_name.is_none() {
        return Err("无字幕模式不支持 <sub> 占位符，请调整 VapourSynth 参数".into());
    }
    if trimmed.contains("<sub_path>") && sub_path.is_none() {
        return Err("无字幕模式不支持 <sub_path> 占位符，请调整 VapourSynth 参数".into());
    }
    let mut out = trimmed.replace("<src>", src).replace("<ep>", ep);
    if let Some(name) = sub_name { out = out.replace("<sub>", name); }
    if let Some(path) = sub_path { out = out.replace("<sub_path>", path); }
    Ok(out)
}
fn write_temp_vpy(work: &str, task_id: &str, script: &str) -> Result<String, String> {
    let base_dir = if !work.is_empty() && Path::new(work).is_dir() {
        PathBuf::from(work)
    } else {
        std::env::temp_dir()
    };
    let safe_id: String = task_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect();
    let seq = TEMP_VPY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let name = format!(".ffmuxify-vs-{}-{}-{seq}.vpy", if safe_id.is_empty() { "task" } else { &safe_id }, stamp);
    let path = base_dir.join(name);
    fs::write(&path, script.as_bytes()).map_err(|e| format!("无法写入临时 VapourSynth 脚本: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}
fn resolve_vs_ffmpeg(profile: &Value) -> Result<String, String> {
    if b(profile, "vs_ffmpeg_missing", false) {
        return Err("所选 FFmpeg 路径配置已不存在，请在 VapourSynth 设置中重新选择".into());
    }
    let custom = s(profile, "vs_ffmpeg_path");
    let trimmed = custom.trim();
    if trimmed.is_empty() {
        return Ok("ffmpeg".to_string());
    }
    let label = s(profile, "vs_ffmpeg_name");
    let display = if label.trim().is_empty() { "ffmpeg.exe".to_string() } else { format!("FFmpeg ({})", label.trim()) };
    require_tool(trimmed, &display)?;
    Ok(quote(trimmed))
}
fn encode_commands(task: &Value) -> Result<(Vec<CommandStep>, String, String, Vec<String>), String> {
    let profile = task.get("profile").ok_or("missing profile")?; let ep = task.get("ep").and_then(Value::as_str).unwrap_or("01"); let kind = task.get("type").and_then(Value::as_str).unwrap_or("NO_SUB"); let suffix = task.get("suffix").and_then(Value::as_str).unwrap_or("").to_string(); let task_id = task.get("id").and_then(Value::as_str).unwrap_or("task");
    let (src_dir, out_dir, src_t, out_t, sub) = match kind { "NO_SUB" => (s(profile,"source_dir_no_sub"),s(profile,"output_dir_no_sub"),s(profile,"source_no_sub"),s(profile,"out_no_sub"),None), "SC" => (s(profile,"source_dir_with_sub"),s(profile,"output_dir_with_sub"),s(profile,"source_temp"),s(profile,"out_sc"),Some((s(profile,"sub_dir"),s(profile,"sub_sc")))), _ => (s(profile,"source_dir_with_sub"),s(profile,"output_dir_with_sub"),s(profile,"source_temp"),s(profile,"out_tc"),Some((s(profile,"sub_dir"),s(profile,"sub_tc")))) };
    let src = resolve_file(&src_dir, &src_t, ep).ok_or_else(|| format!("❌ 文件缺失: {}", replace_ep(&src_t,ep)))?; let sub_file = sub.as_ref().and_then(|(dir,t)| resolve_file(dir,t,ep)); if kind != "NO_SUB" && sub_file.is_none() { return Err(format!("❌ 字幕文件缺失: {}", replace_ep(&sub.as_ref().unwrap().1,ep))); }
    let mut output_name = replace_ep(&out_t,ep); if !suffix.is_empty() { let p = Path::new(&output_name); let stem = p.file_stem().and_then(|x|x.to_str()).unwrap_or(&output_name); let ext = p.extension().and_then(|x|x.to_str()).map(|x| format!(".{x}")).unwrap_or_default(); output_name = format!("{stem}{suffix}{ext}"); } if output_name.is_empty() { output_name = format!("output_{ep}.mp4"); }
    let output = Path::new(&out_dir).join(output_name).to_string_lossy().into_owned(); let params = param_set(profile,kind); let two = b(&params,"enable_2pass",false); let (p1,p2,crf) = (param_text(&params,"pass1"),param_text(&params,"pass2"),param_text(&params,"crf")); let work = sub.as_ref().map(|x| x.0.clone()).unwrap_or_else(|| out_dir.clone()); let passlog = Path::new(&work).join("ffmpeg2pass").to_string_lossy().into_owned();
    let sub_name = sub_file.as_ref().and_then(|p| Path::new(p).file_name()).map(|n| n.to_string_lossy().into_owned());
    let vs = normalize_vapoursynth(params.get("vapoursynth"));
    let mut temps = if two { vec![format!("{passlog}-0.log"),format!("{passlog}-0.log.mbtree")] } else { vec![] };
    let mut commands = Vec::new();
    if b(&vs, "enabled", false) {
        let vspipe = s(profile, "vspipe_path");
        require_tool(vspipe.trim(), "VapourSynth (VSPipe.exe)")?;
        let ffmpeg_bin = resolve_vs_ffmpeg(profile)?;
        let raw_vs_args = vs.get("vspipe_args").and_then(Value::as_str).unwrap_or(DEFAULT_VSPIPE_ARGS);
        let raw_ff_in = vs.get("ffmpeg_input_args").and_then(Value::as_str).unwrap_or(DEFAULT_VS_FFMPEG_INPUT_ARGS);
        let vs_handles_sub = raw_vs_args.contains("<sub>") || raw_vs_args.contains("<sub_path>") || raw_ff_in.contains("<sub>") || raw_ff_in.contains("<sub_path>");
        let vs_args = replace_vs_placeholders(raw_vs_args, &src, ep, sub_name.as_deref(), sub_file.as_deref())?;
        let ff_in = replace_vs_placeholders(raw_ff_in, &src, ep, sub_name.as_deref(), sub_file.as_deref())?;
        let filter = build_encode_filter_with_options(&param_text(&params, "filter"), ep, sub_name.as_deref(), !vs_handles_sub)?;
        let vpy_target = if vs.get("mode").and_then(Value::as_str) == Some("inline") {
            let script = vs.get("vpy_script").and_then(Value::as_str).unwrap_or("");
            if script.trim().is_empty() { return Err("请先填写 VapourSynth 脚本内容".into()); }
            let temp_path = write_temp_vpy(&work, task_id, script)?;
            temps.push(temp_path.clone());
            temp_path
        } else {
            let raw_vpy = vs.get("vpy_path").and_then(Value::as_str).unwrap_or("").trim();
            if raw_vpy.is_empty() { return Err("请先选择 VapourSynth (.vpy) 脚本文件".into()); }
            let resolved_vpy = replace_ep(raw_vpy, ep);
            let candidate = Path::new(&resolved_vpy);
            let full = if candidate.is_absolute() { candidate.to_path_buf() } else { Path::new(&work).join(candidate) };
            if !full.is_file() { return Err(format!("❌ VapourSynth 脚本不存在: {resolved_vpy}")); }
            resolved_vpy
        };
        let vspipe_part = if vs_args.is_empty() {
            format!("{} {} -", quote(vspipe.trim()), quote(&vpy_target))
        } else {
            format!("{} {vs_args} {} -", quote(vspipe.trim()), quote(&vpy_target))
        };
        let ff_prefix = if ff_in.is_empty() {
            format!("{ffmpeg_bin} -y")
        } else {
            format!("{ffmpeg_bin} -y {ff_in}")
        };
        if two {
            let a = pass_params(&p1, 1, &passlog);
            let b2 = pass_params(&p2, 2, &passlog);
            commands.push(CommandStep::piped(vspipe_part.clone(), format!("{ff_prefix}{filter} {a}")));
            commands.push(CommandStep::piped(vspipe_part, format!("{ff_prefix}{filter} {b2} \"{output}\"")));
        } else {
            commands.push(CommandStep::piped(vspipe_part, format!("{ff_prefix}{filter} {crf} \"{output}\"")));
        }
    } else {
        let filter = build_encode_filter(&param_text(&params, "filter"), ep, sub_name.as_deref())?;
        if two { let a = pass_params(&p1, 1, &passlog); let b2 = pass_params(&p2, 2, &passlog); commands.push(CommandStep::single(format!("ffmpeg -y -i \"{src}\"{filter} {a}"))); commands.push(CommandStep::single(format!("ffmpeg -y -i \"{src}\"{filter} {b2} \"{output}\""))); } else { commands.push(CommandStep::single(format!("ffmpeg -y -i \"{src}\"{filter} {crf} \"{output}\""))); }
    }
    Ok((commands,work,output,temps))
}
fn quote(value: impl AsRef<str>) -> String { format!("\"{}\"", value.as_ref().replace('"', "\\\"")) }
fn require_tool(path: &str, label: &str) -> Result<(), String> {
    if path.is_empty() || !Path::new(path).exists() { Err(format!("请先在设置中配置 {label} 路径")) } else { Ok(()) }
}
fn mux_commands(task: &Value) -> Result<(String, String), String> {
    let profile = task.get("profile").ok_or("missing profile")?;
    let ep = task.get("ep").and_then(Value::as_str).unwrap_or("01");
    match task.get("type").and_then(Value::as_str).unwrap_or("mux") {
        "extract" => {
            let mkvmerge = s(profile, "mkvmerge_path"); require_tool(&mkvmerge, "mkvmerge.exe")?;
            let source_dir = s(profile, "extract_source_dir");
            let source = resolve_file(&source_dir, &s(profile, "extract_source_name"), ep).ok_or_else(|| format!("源文件不存在: {}", replace_ep(&s(profile, "extract_source_name"), ep)))?;
            let output_dir = s(profile, "extract_output_dir");
            if output_dir.is_empty() { return Err("请配置输出目录".into()); }
            let output = Path::new(&output_dir).join(replace_ep(&s(profile, "extract_output_name"), ep));
            let mut args = vec!["-o".into(), quote(output.to_string_lossy())];
            if b(profile, "extract_keep_only_av", false) { args.extend(["--no-subtitles".into(), "--no-attachments".into(), "--no-chapters".into()]); }
            else {
                if b(profile, "extract_no_subs", false) { args.push("--no-subtitles".into()); }
                if b(profile, "extract_no_fonts", false) { args.push("--no-attachments".into()); }
                if b(profile, "extract_no_chapters", false) { args.push("--no-chapters".into()); }
            }
            if b(profile, "extract_remove_names", false) { args.extend(["--track-name".into(), "0:".into(), "--track-name".into(), "1:".into()]); }
            args.extend(["(".into(), quote(&source), ")".into()]);
            let chapter = replace_ep(&s(profile, "extract_chapter_file"), ep);
            if !chapter.is_empty() && Path::new(&chapter).exists() { args.extend(["--chapter-language".into(), "zh".into(), "--chapter-charset".into(), "UTF-8".into(), "--chapters".into(), quote(chapter)]); }
            args.extend(["--track-order".into(), "0:0,0:1".into()]);
            Ok((format!("{} {}", quote(mkvmerge), args.join(" ")), source_dir))
        }
        "subset" => {
            let executable = s(profile, "assfontsubset_path"); require_tool(&executable, "AssFontSubset.Console.exe")?;
            let subtitle_dir = replace_ep(&s(profile, "subset_sub_dir"), ep);
            let font_dir = s(profile, "subset_font_dir");
            if subtitle_dir.is_empty() || font_dir.is_empty() { return Err("请配置字幕目录和字体目录".into()); }
            let files: Vec<String> = fs::read_dir(&subtitle_dir).map_err(|e| e.to_string())?.filter_map(Result::ok).map(|x| x.path()).filter(|x| x.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("ass")).unwrap_or(false)).map(|x| quote(x.to_string_lossy())).collect();
            if files.is_empty() { return Err("未找到 .ass 文件".into()); }
            Ok((format!("{} {} --fonts {}", quote(executable), files.join(" "), quote(font_dir)), subtitle_dir))
        }
        _ => {
            let mkvmerge = s(profile, "mkvmerge_path"); require_tool(&mkvmerge, "mkvmerge.exe")?;
            let video_dir = s(profile, "mux_video_dir");
            let video = Path::new(&video_dir).join(replace_ep(&s(profile, "mux_video_name"), ep));
            if !video.exists() { return Err(format!("视频文件不存在: {}", video.to_string_lossy())); }
            let output_dir = s(profile, "mux_output_dir");
            if video_dir.is_empty() || s(profile, "mux_video_name").is_empty() || output_dir.is_empty() {
                return Err("请配置视频目录、视频名和输出目录".into());
            }
            let mut output_name = replace_ep(&s(profile, "mux_output_name"), ep);
            let suffix = task.get("suffix").and_then(Value::as_str).unwrap_or("");
            if !suffix.is_empty() { let path = Path::new(&output_name); output_name = format!("{}{}{}", path.file_stem().unwrap_or_default().to_string_lossy(), suffix, path.extension().map(|x| format!(".{}", x.to_string_lossy())).unwrap_or_default()); }
            let output = Path::new(&output_dir).join(output_name);
            let subset_dir = replace_ep(&s(profile, "mux_subset_dir"), ep);
            let nested = Path::new(&subset_dir).join("output");
            let base = PathBuf::from(&subset_dir);
            let already_output = base.file_name().map(|name| name.to_string_lossy().eq_ignore_ascii_case("output")).unwrap_or(false);
            let actual = if !already_output && nested.is_dir() { nested } else { base };
            let mut args = vec!["-o".into(), quote(output.to_string_lossy()), quote(video.to_string_lossy())];
            let mut order = vec!["0:0".to_string(), "0:1".to_string()];
            let mut index = 1;
            for (template, name_key, language, default_key) in [(s(profile,"mux_sub_sc"),"mux_sub_sc_name","zh-Hans","mux_sub_sc_default"),(s(profile,"mux_sub_tc"),"mux_sub_tc_name","zh-Hant","mux_sub_tc_default")] {
                let subtitle = actual.join(replace_ep(&template, ep));
                if !subset_dir.is_empty() && !template.is_empty() && subtitle.is_file() {
                    let default = if b(profile, default_key, false) { "yes" } else { "no" };
                    args.extend(["--language".into(), format!("0:{language}"), "--track-name".into(), format!("0:{}", quote(s(profile, name_key))), "--default-track".into(), format!("0:{default}"), "(".into(), quote(subtitle.to_string_lossy()), ")".into()]);
                    order.push(format!("{index}:0")); index += 1;
                }
            }
            if !subset_dir.is_empty() && actual.is_dir() {
                for font in fs::read_dir(&actual).into_iter().flatten().filter_map(Result::ok).map(|x| x.path()).filter(|x| x.extension().and_then(|e| e.to_str()).map(|e| ["ttf","otf","ttc"].contains(&e.to_ascii_lowercase().as_str())).unwrap_or(false)) {
                    let filename = font.file_name().unwrap_or_default().to_string_lossy();
                    let mime = if font.extension().and_then(|e|e.to_str()).map(|e|e.eq_ignore_ascii_case("otf")).unwrap_or(false) { "application/vnd.ms-opentype" } else { "application/x-truetype-font" };
                    args.extend(["--attachment-name".into(), quote(filename), "--attachment-mime-type".into(), mime.into(), "--attach-file".into(), quote(font.to_string_lossy())]);
                }
            }
            args.extend(["--track-order".into(), order.join(",")]);
            Ok((format!("{} {}", quote(mkvmerge), args.join(" ")), video_dir))
        }
    }
}
fn emit(app: &AppHandle, event: &str, payload: Value) { let _ = app.emit(event, payload); }
fn timestamp_seconds(value: &str) -> Option<f64> {
    let parts: Vec<_> = value.split(':').collect();
    if parts.len() != 3 { return None; }
    Some(parts[0].parse::<f64>().ok()? * 3600.0 + parts[1].parse::<f64>().ok()? * 60.0 + parts[2].parse::<f64>().ok()?)
}
fn read_output(mut reader: impl BufRead, mut on_line: impl FnMut(String)) -> std::io::Result<()> {
    // FFmpeg's live status uses carriage returns without newlines.
    let mut pending = Vec::new();
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() { break; }
        for byte in buffer {
            if *byte == b'\r' || *byte == b'\n' {
                if !pending.is_empty() {
                    on_line(String::from_utf8_lossy(&pending).into_owned());
                    pending.clear();
                }
            } else { pending.push(*byte); }
        }
        let consumed = buffer.len();
        reader.consume(consumed);
    }
    if !pending.is_empty() { on_line(String::from_utf8_lossy(&pending).into_owned()); }
    Ok(())
}
fn shell_command(command: &str, redirect_stderr: bool) -> Command {
    let mut builder = Command::new("cmd");
    builder.args(["/D", "/S", "/C"]);
    let arg = if redirect_stderr { format!("\"{command} 2>&1\"") } else { format!("\"{command}\"") };
    // cmd.exe has different escaping rules from the C runtime used by Command::arg.
    #[cfg(windows)]
    { builder.raw_arg(&arg).creation_flags(0x08000000); }
    #[cfg(not(windows))]
    builder.arg(&arg);
    // Keep embedded Python (e.g. VapourSynth VSPipe) stderr in UTF-8 instead of the system code page.
    builder.env("PYTHONIOENCODING", "utf-8");
    builder
}
fn kill_pid(pid: u32) {
    let mut command = Command::new("taskkill");
    command.args(["/F", "/T", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let _ = command.status();
}
fn execute_step(runner: &TaskRunner, step: &CommandStep, work_dir: &str, on_log: Arc<dyn Fn(String) + Send + Sync>, mut on_primary: impl FnMut(String)) -> bool {
    if runner.stop_requested.load(Ordering::SeqCst) { return false; }
    let mut producer_child = None;
    let mut producer_err_reader = None;
    let consumer_stdin = if let Some(producer_cmd) = &step.producer {
        let mut p_builder = shell_command(producer_cmd, false);
        p_builder.current_dir(work_dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut producer = match p_builder.spawn() {
            Ok(child) => child,
            Err(e) => { on_log(format!("🔴 [系统异常] 无法启动 VapourSynth 进程: {e}")); return false; }
        };
        if let Ok(mut lock) = runner.pids.lock() { lock.push(producer.id()); }
        if runner.stop_requested.load(Ordering::SeqCst) {
            kill_pid(producer.id());
            let _ = producer.wait();
            if let Ok(mut lock) = runner.pids.lock() { lock.clear(); }
            return false;
        }
        let Some(producer_stdout) = producer.stdout.take() else {
            kill_pid(producer.id());
            let _ = producer.wait();
            if let Ok(mut lock) = runner.pids.lock() { lock.clear(); }
            on_log("🔴 [系统异常] 无法建立 VapourSynth 输出管道".into());
            return false;
        };
        let producer_stderr = producer.stderr.take();
        let err_cb = Arc::clone(&on_log);
        producer_err_reader = Some(thread::spawn(move || {
            if let Some(stderr) = producer_stderr {
                let _ = read_output(BufReader::new(stderr), |line| err_cb(line));
            }
        }));
        producer_child = Some(producer);
        Stdio::from(producer_stdout)
    } else {
        Stdio::null()
    };

    let spawned = {
        let mut builder = shell_command(&step.command, true);
        builder.current_dir(work_dir).stdin(consumer_stdin).stdout(Stdio::piped()).stderr(Stdio::piped());
        builder.spawn()
    };
    let mut consumer = match spawned {
        Ok(child) => child,
        Err(e) => {
            if let Some(mut producer) = producer_child {
                kill_pid(producer.id());
                let _ = producer.wait();
            }
            if let Some(reader) = producer_err_reader { let _ = reader.join(); }
            if let Ok(mut lock) = runner.pids.lock() { lock.clear(); }
            on_log(format!("🔴 [系统异常] 无法启动进程: {e}"));
            return false;
        }
    };
    if let Ok(mut lock) = runner.pids.lock() { lock.push(consumer.id()); }
    if runner.stop_requested.load(Ordering::SeqCst) { stop_runner(runner); }

    let stdout = consumer.stdout.take();
    let stderr = consumer.stderr.take();
    let err_cb = Arc::clone(&on_log);
    let error_reader = thread::spawn(move || {
        if let Some(stderr) = stderr {
            let _ = read_output(BufReader::new(stderr), |line| err_cb(line));
        }
    });
    if let Some(out) = stdout {
        let _ = read_output(BufReader::new(out), |line| on_primary(line));
    }
    let consumer_status = consumer.wait().ok();
    let consumer_ok = consumer_status.map(|status| status.success()).unwrap_or(false);
    let (producer_status, producer_ok) = if let Some(mut producer) = producer_child {
        if (!consumer_ok || runner.stop_requested.load(Ordering::SeqCst)) && producer.try_wait().ok().flatten().is_none() {
            kill_pid(producer.id());
        }
        let status = producer.wait().ok();
        let ok = status.map(|s| s.success()).unwrap_or(false);
        (Some(status), ok)
    } else {
        (None, true)
    };
    if let Ok(mut lock) = runner.pids.lock() { lock.clear(); }
    let _ = error_reader.join();
    if let Some(reader) = producer_err_reader { let _ = reader.join(); }

    let stopped = runner.stop_requested.load(Ordering::SeqCst);
    if !stopped {
        if !producer_ok {
            if let Some(status) = producer_status {
                if consumer_ok {
                    on_log(format!("⚠️ VapourSynth (VSPipe) 进程异常退出: {status:?}（FFmpeg 已提前结束，输出文件可能不完整，请勿直接使用）"));
                } else {
                    on_log(format!("VapourSynth (VSPipe) 进程异常退出: {status:?}"));
                }
            }
        }
        if !consumer_ok {
            on_log(format!("进程异常退出: {consumer_status:?}"));
        }
    }
    producer_ok && consumer_ok && !stopped
}
fn execute(app: &AppHandle, runner: &'static TaskRunner, id: &str, step: &CommandStep, work_dir: &str, pass: usize, steps: usize) -> bool {
    if runner.stop_requested.load(Ordering::SeqCst) { return false; }
    emit(app, "task-output", json!({"id":id,"line": format!("Working Directory: {work_dir}")}));
    if steps > 1 { emit(app, "task-output", json!({"id":id,"line": format!("正在执行 Step {pass}/{steps}: Pass {pass}")})); }
    emit(app, "task-output", json!({"id":id,"line": format!("Executing: {}", step.display)}));
    let log_app = app.clone();
    let log_id = id.to_string();
    let on_log: Arc<dyn Fn(String) + Send + Sync> = Arc::new(move |line| emit(&log_app, "task-output", json!({"id":log_id,"line":line})));
    let duration_re = Regex::new(r"Duration: (\d+:\d+:\d+\.\d+)").expect("duration regex");
    let time_re = Regex::new(r"time=\s*(\d+:\d+:\d+\.\d+)").expect("progress regex");
    let mut duration = None;
    execute_step(runner, step, work_dir, on_log, |line| {
        if duration.is_none() { duration = duration_re.captures(&line).and_then(|c| timestamp_seconds(&c[1])); }
        let progress = time_re.captures(&line).and_then(|c| timestamp_seconds(&c[1])).zip(duration).map(|(current, total)| (current / total).clamp(0.0, 1.0));
        emit(app, "task-output", json!({"id":id,"line": line, "progress": progress, "pass": if steps > 1 { pass } else { 2 }}));
    })
}
#[tauri::command]
fn run_task(app: AppHandle, task: Value) -> Result<String, String> {
    let kind = task.get("type").and_then(Value::as_str).unwrap_or("");
    let runner = runner_for(kind);
    if runner.running.load(Ordering::SeqCst) { return Err("当前工作区已有任务正在运行".into()); }
    let (commands, work, output, temps) = if ["NO_SUB", "SC", "TC"].contains(&kind) {
        let x = encode_commands(&task)?; (x.0, x.1, Some(x.2), x.3)
    } else {
        let x = mux_commands(&task)?; (vec![CommandStep::single(x.0)], x.1, None, vec![])
    };
    let id = task.get("id").and_then(Value::as_str).unwrap_or("task").to_string();
    let event_id = id.clone();
    if runner.running.swap(true, Ordering::SeqCst) {
        for temp in temps { let _ = fs::remove_file(temp); }
        return Err("当前工作区已有任务正在运行".into());
    }
    runner.stop_requested.store(false, Ordering::SeqCst);
    thread::spawn(move || {
        let started = Instant::now();
        let mut success = true;
        let previous_output = output.as_ref().and_then(|path| fs::metadata(path).ok()).map(|meta| (meta.len(), meta.modified().ok()));
        for (index, command) in commands.iter().enumerate() { if !execute(&app, runner, &event_id, command, &work, index + 1, commands.len()) { success = false; break; } }
        for temp in temps { let _ = fs::remove_file(temp); }
        let stopped = runner.stop_requested.load(Ordering::SeqCst);
        if stopped {
            if let Some(path) = &output {
                let current = fs::metadata(path).ok().map(|meta| (meta.len(), meta.modified().ok()));
                if current.is_some() && current != previous_output {
                    if fs::remove_file(path).is_ok() { emit(&app, "task-output", json!({"id":event_id,"line":format!("已删除未完成文件: {path}")})); }
                }
            }
        }
        runner.running.store(false, Ordering::SeqCst);
        emit(&app, "task-finished", json!({"id":event_id,"success": success && !stopped,"stopped":stopped, "output_file": output, "duration": format!("{}s", started.elapsed().as_secs())}));
    });
    Ok(id)
}

fn stop_runner(runner: &TaskRunner) -> bool {
    if !runner.running.load(Ordering::SeqCst) { return false; }
    runner.stop_requested.store(true, Ordering::SeqCst);
    let pids = runner.pids.lock().map(|lock| lock.clone()).unwrap_or_default();
    for pid in &pids { kill_pid(*pid); }
    !pids.is_empty() || runner.running.load(Ordering::SeqCst)
}

#[tauri::command]
fn stop_task(workflow: String) -> bool {
    match workflow.as_str() {
        "encode" => stop_runner(&ENCODE_RUNNER),
        "mux" => stop_runner(&MUX_RUNNER),
        _ => false,
    }
}

#[tauri::command]
fn set_theme(window: tauri::WebviewWindow, dark: bool) -> Result<(), String> {
    window.set_theme(Some(if dark { Theme::Dark } else { Theme::Light })).map_err(|error| error.to_string())?;
    let background = if dark { tauri::window::Color(25, 26, 27, 255) } else { tauri::window::Color(250, 250, 250, 255) };
    window.set_background_color(Some(background)).map_err(|error| error.to_string())
}

#[tauri::command]
fn frontend_ready(window: tauri::WebviewWindow, startup: tauri::State<'_, StartupWindow>) -> Result<(), String> {
    // A repeated readiness signal must not reopen a window hidden to the tray.
    if startup.ready.load(Ordering::SeqCst) { return Ok(()); }
    // Windows can reveal a hidden window when maximizing it. Defer this until the UI is ready.
    if startup.maximized { window.maximize().map_err(|error| error.to_string())?; }
    window.show().map_err(|error| error.to_string())?;
    startup.ready.store(true, Ordering::SeqCst);
    window.set_focus().map_err(|error| error.to_string())
}

fn restore_main_window(app: &AppHandle) {
    // Tray clicks and a second launch must not reveal the uninitialized webview.
    if !app.try_state::<StartupWindow>().map(|startup| startup.ready.load(Ordering::SeqCst)).unwrap_or(false) { return; }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
async fn finish_close(
    app: AppHandle,
    window: tauri::WebviewWindow,
    exit: bool,
    settings: Option<Value>,
    profiles: Option<Value>,
    profile_order: Option<Vec<String>>,
    profile_groups: Option<Value>,
    profile_group_order: Option<Vec<String>>,
) -> Result<(), String> {
    let mut saved = match (settings, profiles) {
        (Some(settings), Some(profiles)) => json!({
            "settings": settings,
            "profiles": profiles,
            "profile_order": profile_order.unwrap_or_default(),
            "profile_groups": profile_groups.unwrap_or_else(|| json!({})),
            "profile_group_order": profile_group_order.unwrap_or_default(),
        }),
        _ => load_state(),
    };
    let maximized = window.is_maximized().unwrap_or(false);
    saved["settings"]["window_maximized"] = json!(maximized);
    if !maximized && !window.is_minimized().unwrap_or(false) {
        if let (Ok(position), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) {
            let position = position.to_logical::<f64>(scale);
            let size = size.to_logical::<f64>(scale);
            saved["settings"]["window_geometry"] = json!([position.x, position.y, size.width, size.height]);
        }
    }
    let order = saved["profile_order"].as_array().map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>());
    let group_order = saved["profile_group_order"].as_array().map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>());
    save_state(saved["settings"].clone(), saved["profiles"].clone(), order, Some(saved["profile_groups"].clone()), group_order)?;
    if exit {
        if ENCODE_RUNNER.running.load(Ordering::SeqCst) || MUX_RUNNER.running.load(Ordering::SeqCst) {
            stop_runner(&ENCODE_RUNNER);
            stop_runner(&MUX_RUNNER);
            tauri::async_runtime::spawn_blocking(|| {
                while ENCODE_RUNNER.running.load(Ordering::SeqCst) || MUX_RUNNER.running.load(Ordering::SeqCst) { thread::sleep(std::time::Duration::from_millis(25)); }
            }).await.map_err(|error| error.to_string())?;
        }
        app.exit(0);
    } else { window.hide().map_err(|error| error.to_string())?; }
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            restore_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let settings = load_state();
            app.manage(StartupWindow {
                ready: AtomicBool::new(false),
                maximized: settings["settings"]["window_maximized"].as_bool() == Some(true),
            });
            if let Some(window) = app.get_webview_window("main") {
                let dark = settings["settings"]["theme_mode"].as_str() == Some("dark");
                let _ = set_theme(window.clone(), dark);
                if let Some(geometry) = settings["settings"]["window_geometry"].as_array().filter(|value| value.len() == 4) {
                    let width = geometry[2].as_f64().unwrap_or(1300.0).max(1100.0);
                    let height = geometry[3].as_f64().unwrap_or(950.0).max(800.0);
                    let _ = window.set_size(tauri::LogicalSize::new(width, height));
                    let x = geometry[0].as_f64().unwrap_or(0.0);
                    let y = geometry[1].as_f64().unwrap_or(0.0);
                    // Recenter windows whose saved display is no longer connected.
                    let visible = window.available_monitors().unwrap_or_default().iter().any(|monitor| {
                        let p = monitor.position().to_logical::<f64>(monitor.scale_factor());
                        let s = monitor.size().to_logical::<f64>(monitor.scale_factor());
                        x + width > p.x && x < p.x + s.width && y >= p.y && y + 40.0 < p.y + s.height
                    });
                    if visible { let _ = window.set_position(tauri::LogicalPosition::new(x, y)); }
                    else { let _ = window.center(); }
                }
            }
            let menu = MenuBuilder::new(app).text("show", "显示主窗口").separator().text("quit", "退出").build()?;
            let mut tray = TrayIconBuilder::new().menu(&menu).show_menu_on_left_click(false).tooltip("FFmuxify").on_tray_icon_event(|tray, event| {
                if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. }) {
                    restore_main_window(tray.app_handle());
                }
            });
            if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
            tray.build(app)?;
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => restore_main_window(app),
            "quit" => {
                if !app.state::<StartupWindow>().ready.load(Ordering::SeqCst) { app.exit(0); return; }
                restore_main_window(app);
                emit(app, "close-requested", json!({"quit":true}));
            },
            _ => {}
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("close-requested", json!({"quit":false}));
            }
        })
        .invoke_handler(tauri::generate_handler![load_state,save_state,pick_folder,pick_file,run_task,stop_task,set_theme,frontend_ready,finish_close,fonts::list_fonts])
        .run(tauri::generate_context!())
        .expect("error while running FFmuxify");
}
#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("ffmuxify-{label}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn resolves_episode_hash_and_star_templates() {
        let dir = temp_dir("resolve");
        let file = dir.join("Show - 03 [1080p][ABC123].mkv");
        fs::write(&file, b"").unwrap();
        let hash = resolve_file(dir.to_str().unwrap(), "Show - <ep> <hash>.mkv", "03");
        let star = resolve_file(dir.to_str().unwrap(), "Show - <ep> *.mkv", "03");
        assert_eq!(hash.as_deref(), file.to_str());
        assert_eq!(star.as_deref(), file.to_str());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn builds_two_pass_encode_commands_with_presets_and_legacy_fallback() {
        let dir = temp_dir("encode");
        let source = dir.join("source-01.mkv");
        fs::write(&source, b"").unwrap();
        let mut profile = default_profile();
        profile["source_dir_no_sub"] = json!(dir.to_string_lossy());
        profile["output_dir_no_sub"] = json!(dir.to_string_lossy());
        profile["source_no_sub"] = json!("source-<ep>.mkv");
        profile["out_no_sub"] = json!("result-<ep>.mp4");
        profile["encode_presets"][0]["crf"] = json!("-c:v libx264 -crf 18");
        profile["encode_presets"][0]["pass1"] = json!("-c:v libx264 -f null NUL");
        profile["encode_presets"][0]["pass2"] = json!("-c:v libx264 -b:v 4M");
        profile["encode_presets"][0]["enable_2pass"] = json!(true);
        let task = json!({"type":"NO_SUB","ep":"01","profile":profile,"suffix":""});
        let (commands, _, output, _) = encode_commands(&task).unwrap();
        assert_eq!(commands.len(), 2);
        assert!(commands[0].display.contains("-pass 1"));
        assert!(commands[1].display.contains("-pass 2"));
        assert!(commands[0].producer.is_none());
        assert!(output.ends_with("result-01.mp4"));

        // Direct legacy snapshot without encode_presets_* still works.
        let legacy = json!({
            "source_dir_no_sub": dir.to_string_lossy(),
            "output_dir_no_sub": dir.to_string_lossy(),
            "source_no_sub": "source-<ep>.mkv",
            "out_no_sub": "legacy-<ep>.mp4",
            "selected_hw_no_sub": "NVENC",
            "selected_codec_no_sub": "X265",
            "param_matrix_no_sub": {"NVENC":{"X265":{"crf":"-c:v hevc_nvenc -cq 20","enable_2pass":false}}}
        });
        let (legacy_cmds, _, _, _) = encode_commands(&json!({"type":"NO_SUB","ep":"01","profile":legacy,"suffix":""})).unwrap();
        assert_eq!(legacy_cmds.len(), 1);
        assert!(legacy_cmds[0].display.contains("-c:v hevc_nvenc -cq 20"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn detects_pass_and_passlog_options_independently() {
        let first = pass_params("-passlogfile \"custom log\" -b:v 4M -f null NUL", 1, "fallback");
        assert!(first.starts_with("-pass 1 "));
        assert!(!first.contains("fallback"));
        let second = pass_params("-pass=2 -b:v 4M", 2, "default log");
        assert!(second.contains("-passlogfile \"default log\""));
        assert!(!second.contains("-pass 2"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_shell_preserves_quoted_arguments_and_sets_utf8_python_env() {
        let output = shell_command(r#"echo "folder with spaces\source.mkv""#, true).output().unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), r#""folder with spaces\source.mkv""#);

        let env_out = shell_command("echo %PYTHONIOENCODING%", true).output().unwrap();
        assert!(env_out.status.success());
        assert_eq!(String::from_utf8_lossy(&env_out.stdout).trim(), "utf-8");
    }

    #[cfg(windows)]
    #[test]
    fn execute_step_tracks_both_pipeline_exit_codes_and_stops_stalled_producer() {
        let dir = temp_dir("pipe-exec");
        let work = dir.to_str().unwrap();

        // 1. Both succeed, stdin pipe transfers producer stdout to consumer.
        let runner = TaskRunner::new();
        runner.running.store(true, Ordering::SeqCst);
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let mut primary = Vec::new();
        let cb_logs = Arc::clone(&logs);
        let ok = execute_step(
            &runner,
            &CommandStep::piped("echo hello-pipe".into(), "findstr /C:\"hello-pipe\"".into()),
            work,
            Arc::new(move |line| cb_logs.lock().unwrap().push(line)),
            |line| primary.push(line),
        );
        assert!(ok);
        assert_eq!(primary, ["hello-pipe"]);

        // 2. Producer fails mid-stream (exit 1) while consumer reads piped output and exits 0 -> overall failure.
        let runner = TaskRunner::new();
        runner.running.store(true, Ordering::SeqCst);
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let cb_logs = Arc::clone(&logs);
        let ok = execute_step(
            &runner,
            &CommandStep::piped("(echo partial-frame & echo boom 1>&2 & exit /b 3)".into(), "findstr /C:\"partial-frame\"".into()),
            work,
            Arc::new(move |line| cb_logs.lock().unwrap().push(line)),
            |_| {},
        );
        assert!(!ok, "producer failure must fail step even when consumer exits 0");
        let collected = logs.lock().unwrap().join("\n");
        assert!(collected.contains("boom"), "expected producer stderr in logs, got: {collected}");
        assert!(collected.contains("VSPipe"), "expected VSPipe warning in logs, got: {collected}");

        // 3. Consumer exits non-zero immediately while producer would otherwise wait 10s -> producer is terminated promptly.
        let runner = TaskRunner::new();
        runner.running.store(true, Ordering::SeqCst);
        let started = Instant::now();
        let ok = execute_step(
            &runner,
            &CommandStep::piped("ping -n 11 127.0.0.1 >nul".into(), "exit /b 1".into()),
            work,
            Arc::new(|_| {}),
            |_| {},
        );
        assert!(!ok);
        assert!(started.elapsed().as_secs() < 5, "stalled producer should be killed promptly, took {:?}", started.elapsed());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn live_output_handles_cr_lf_unicode_and_invalid_bytes() {
        let bytes = b"frame=1 time=00:00:01.00\rframe=2 time=00:00:02.00\r\n\xe4\xb8\xad\xe6\x96\x87\nbad\xff\nlast";
        let mut lines = Vec::new();
        read_output(BufReader::with_capacity(2, bytes.as_slice()), |line| lines.push(line)).unwrap();
        assert_eq!(lines, ["frame=1 time=00:00:01.00", "frame=2 time=00:00:02.00", "中文", "bad\u{fffd}", "last"]);
    }

    #[test]
    fn legacy_migration_keeps_non_empty_presets_and_removes_blank_matrix() {
        let mut profile = json!({
            "selected_hw": "NVENC",
            "selected_codec": "AV1",
            "last_ep": "07",
            "param_matrix": {
                "CPU": {
                    "X264": {"crf": "-c:v libx264 -crf 19"},
                    "X265": {"crf": "   ", "pass1": "", "pass2": "", "filter": "", "enable_2pass": true}
                },
                "NVENC": {
                    "AV1": {"crf": "-cq 20"}
                },
                "QSV": {
                    "X264": {}
                }
            }
        });
        merge_profile_defaults(&mut profile);
        assert_eq!(profile["last_ep_no_sub"], "07");
        assert_eq!(profile["mux_suffix_enabled"], false);
        for key in LEGACY_PROFILE_KEYS {
            assert!(profile.get(key).is_none(), "legacy key {key} should be removed");
        }
        let merged = profile["encode_presets"].as_array().unwrap();
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0]["name"], "CPU X264");
        assert_eq!(merged[0]["crf"], "-c:v libx264 -crf 19");
        assert_eq!(merged[0]["filter"], "");
        assert_eq!(merged[0]["enable_sub"], true);
        assert_eq!(merged[0]["vapoursynth"]["enabled"], false);
        assert_eq!(merged[1]["name"], "NVENC AV1");
        assert_eq!(merged[1]["crf"], "-cq 20");
        assert_eq!(profile["selected_preset"], merged[1]["id"]);

        // Merging previous split encode_presets_with_sub and encode_presets_no_sub:
        // conflicting names get [有字幕] / [无字幕], non-conflicting names stay intact, identical copies deduplicate, blanks drop.
        let mut split = json!({
            "has_subtitle_mode": false,
            "selected_preset_with_sub": "preset-1",
            "selected_preset_no_sub": "preset-2",
            "encode_presets_with_sub": [
                {"id": "preset-1", "name": "配置1", "crf": "-c:v libx264 -crf 19"},
                {"id": "preset-2", "name": "共用配置", "crf": "-c:v libx265 -crf 20"},
                {"id": "preset-3", "name": "B站硬字幕", "crf": "-c:v libx264 -crf 21"}
            ],
            "encode_presets_no_sub": [
                {"id": "preset-1", "name": "配置1", "crf": "-c:v libx265 -crf 18"},
                {"id": "preset-2", "name": "VS压制", "crf": "-c:v libx265 -crf 17"},
                {"id": "preset-3", "name": "共用配置", "crf": "-c:v libx265 -crf 20"}
            ]
        });
        merge_profile_defaults(&mut split);
        assert!(split.get("encode_presets_with_sub").is_none());
        assert!(split.get("encode_presets_no_sub").is_none());
        let list = split["encode_presets"].as_array().unwrap();
        let names: Vec<&str> = list.iter().filter_map(|p| p["name"].as_str()).collect();
        assert_eq!(names, ["[有字幕]配置1", "共用配置", "B站硬字幕", "[无字幕]配置1", "VS压制"]);
        assert_eq!(list[0]["enable_sub"], true);
        assert_eq!(list[1]["enable_sub"], false);
        assert_eq!(list[2]["enable_sub"], true);
        assert_eq!(list[3]["enable_sub"], false);
        assert_eq!(list[4]["enable_sub"], false);
        assert_eq!(split["selected_preset"], list[4]["id"]);
        assert_eq!(split["has_subtitle_mode"], false);

        // One side populated, other side blank -> no prefix added.
        let mut one_side = json!({
            "has_subtitle_mode": true,
            "encode_presets_with_sub": [{"id": "preset-1", "name": "配置1", "crf": "-crf 19"}],
            "encode_presets_no_sub": [{"id": "preset-1", "name": "配置1", "crf": ""}]
        });
        merge_profile_defaults(&mut one_side);
        let one_list = one_side["encode_presets"].as_array().unwrap();
        assert_eq!(one_list.len(), 1);
        assert_eq!(one_list[0]["name"], "配置1");
        assert_eq!(one_list[0]["enable_sub"], true);

        // All-blank legacy matrix collapses to a single default "配置1".
        let mut blank = json!({
            "param_matrix_with_sub": {"CPU": {"X264": {"crf": "", "pass1": "  "}}},
            "param_matrix_no_sub": {}
        });
        merge_profile_defaults(&mut blank);
        assert_eq!(blank["encode_presets"].as_array().unwrap().len(), 1);
        assert_eq!(blank["encode_presets"][0]["name"], "配置1");

        // Ultra-legacy flat params_crf migrates into CPU X264.
        let mut flat = json!({"params_crf": "-c:v libx264 -crf 21", "enable_2pass": false});
        merge_profile_defaults(&mut flat);
        assert_eq!(flat["encode_presets"][0]["name"], "CPU X264");
        assert_eq!(flat["encode_presets"][0]["crf"], "-c:v libx264 -crf 21");

        // Legacy settings default_params_matrix migrates non-empty entries and drops old key.
        let settings = normalize_settings(json!({
            "default_params_matrix": {
                "CPU": {"X265": {"crf": "-c:v libx265 -crf 18"}, "X264": {"crf": ""}}
            }
        }));
        assert!(settings.get("default_params_matrix").is_none());
        let defaults = settings["default_encode_presets"].as_array().unwrap();
        assert_eq!(defaults.len(), 1);
        assert_eq!(defaults[0]["name"], "CPU X265");
        assert_eq!(defaults[0]["crf"], "-c:v libx265 -crf 18");
    }

    #[test]
    fn builds_custom_video_filters_for_subtitle_and_no_sub_modes() {
        assert_eq!(build_encode_filter("", "01", Some("01.zh-hans.ass")).unwrap(), " -vf \"subtitles='01.zh-hans.ass'\"");
        assert_eq!(build_encode_filter("", "01", None).unwrap(), "");
        assert_eq!(
            build_encode_filter("setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,ass='<sub>'", "01", Some("01.zh-hans.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,ass='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("setparams=color_primaries=bt709,ass=<sub>", "01", Some("01.zh-hans.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709,ass='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("setparams=color_primaries=bt709", "01", Some("01.zh-hans.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709,subtitles='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("setparams=color_primaries=bt709,", "01", Some("01.zh-hans.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709,subtitles='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("scale=1920:1080", "01", None).unwrap(),
            " -vf \"scale=1920:1080\""
        );
        assert!(build_encode_filter("setparams=color_primaries=bt709,ass='<sub>'", "01", None).is_err());
        assert_eq!(
            build_encode_filter("-vf \"setparams=color_primaries=bt709,ass='<sub>'\"", "01", Some("01.zh-hant.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709,ass='01.zh-hant.ass'\""
        );
        assert_eq!(
            build_encode_filter("-vf \"setparams=color_primaries=bt709\"", "01", Some("01.zh-hans.ass")).unwrap(),
            " -vf \"setparams=color_primaries=bt709,subtitles='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("-filter:v scale=1280:-2", "01", Some("01.zh-hans.ass")).unwrap(),
            " -filter:v \"scale=1280:-2,subtitles='01.zh-hans.ass'\""
        );
        assert_eq!(
            build_encode_filter("-filter_complex \"[0:v]setparams=color_primaries=bt709,ass='<sub>'[v]\"", "01", Some("01.zh-hans.ass")).unwrap(),
            " -filter_complex \"[0:v]setparams=color_primaries=bt709,ass='01.zh-hans.ass'[v]\""
        );
        assert_eq!(
            build_encode_filter("-vf \"scale=1280:-2\"", "01", None).unwrap(),
            " -vf \"scale=1280:-2\""
        );
        assert_eq!(
            build_encode_filter("lut3d='ep<ep>.cube',ass='<sub>'", "03", Some("[Fansub] Show's, 03.ass")).unwrap(),
            r#" -vf "lut3d='ep03.cube',ass='[Fansub] Show'\\\''s, 03.ass'""#
        );

        let dir = temp_dir("encode-filter");
        fs::write(dir.join("source-02.mkv"), b"").unwrap();
        fs::write(dir.join("02.zh-hans.ass"), b"").unwrap();
        fs::write(dir.join("02.zh-hant.ass"), b"").unwrap();
        let mut profile = default_profile();
        profile["source_dir_with_sub"] = json!(dir.to_string_lossy());
        profile["sub_dir"] = json!(dir.to_string_lossy());
        profile["output_dir_with_sub"] = json!(dir.to_string_lossy());
        profile["source_temp"] = json!("source-<ep>.mkv");
        profile["sub_sc"] = json!("<ep>.zh-hans.ass");
        profile["sub_tc"] = json!("<ep>.zh-hant.ass");
        profile["out_sc"] = json!("out-<ep>-sc.mp4");
        profile["out_tc"] = json!("out-<ep>-tc.mp4");
        profile["encode_presets"][0] = json!({
            "id": "preset-1",
            "name": "配置1",
            "filter": "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,ass='<sub>'",
            "crf": "-c:v libx264 -crf 18",
            "pass1": "-c:v libx264 -b:v 4M -an -f null NUL",
            "pass2": "-c:v libx264 -b:v 4M",
            "enable_sub": true,
            "enable_2pass": true,
            "vapoursynth": default_vapoursynth()
        });
        let (sc_cmds, _, _, _) = encode_commands(&json!({"type":"SC","ep":"02","profile":profile,"suffix":""})).unwrap();
        assert_eq!(sc_cmds.len(), 2);
        for cmd in &sc_cmds {
            assert!(cmd.display.contains("-vf \"setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,ass='02.zh-hans.ass'\""));
        }
        let (tc_cmds, _, _, _) = encode_commands(&json!({"type":"TC","ep":"02","profile":profile,"suffix":""})).unwrap();
        assert!(tc_cmds[0].display.contains("ass='02.zh-hant.ass'"));
        assert!(tc_cmds[1].display.contains("ass='02.zh-hant.ass'"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn builds_vapoursynth_encode_commands_for_file_inline_and_subtitles() {
        let dir = temp_dir("vs");
        let vspipe = dir.join("VSPipe.exe");
        let ffmpeg = dir.join("ffmpeg-custom.exe");
        let source = dir.join("input-01.mkv");
        let vpy = dir.join("script-01.vpy");
        let sub = dir.join("01.zh-hans.ass");
        for path in [&vspipe, &ffmpeg, &source, &vpy, &sub] { fs::write(path, b"").unwrap(); }

        let mut profile = default_profile();
        profile["vspipe_path"] = json!(vspipe.to_string_lossy());
        profile["vs_ffmpeg_path"] = json!(ffmpeg.to_string_lossy());
        profile["vs_ffmpeg_name"] = json!("自定义 FFmpeg");
        profile["source_dir_no_sub"] = json!(dir.to_string_lossy());
        profile["output_dir_no_sub"] = json!(dir.to_string_lossy());
        profile["source_no_sub"] = json!("input-<ep>.mkv");
        profile["out_no_sub"] = json!("output-<ep>.mkv");
        profile["encode_presets"][0] = json!({
            "id": "preset-1",
            "name": "VS x265",
            "filter": "",
            "crf": "-c:v libx265 -crf 18",
            "pass1": "-c:v libx265 -b:v 4M -an -f null NUL",
            "pass2": "-c:v libx265 -b:v 4M -c:a copy",
            "enable_sub": false,
            "enable_2pass": false,
            "vapoursynth": {
                "enabled": true,
                "mode": "file",
                "vpy_path": dir.join("script-<ep>.vpy").to_string_lossy(),
                "vpy_script": "",
                "vspipe_args": DEFAULT_VSPIPE_ARGS,
                "ffmpeg_input_args": DEFAULT_VS_FFMPEG_INPUT_ARGS,
                "ffmpeg_id": "ff-1"
            }
        });
        let (cmds, _, output, temps) = encode_commands(&json!({"id":"t1","type":"NO_SUB","ep":"01","profile":profile,"suffix":""})).unwrap();
        assert_eq!(cmds.len(), 1);
        assert!(temps.is_empty());
        assert_eq!(
            cmds[0].display,
            format!(
                "\"{}\" -c y4m -a \"src={}\" \"{}\" - | \"{}\" -y -f yuv4mpegpipe -i - -i \"{}\" -map 0:v:0 -map 1:a:0? -map_chapters 1 -c:v libx265 -crf 18 \"{}\"",
                vspipe.to_string_lossy(),
                source.to_string_lossy(),
                vpy.to_string_lossy(),
                ffmpeg.to_string_lossy(),
                source.to_string_lossy(),
                output
            )
        );
        assert!(cmds[0].producer.as_deref().unwrap().contains("VSPipe.exe"));
        assert!(cmds[0].command.contains("ffmpeg-custom.exe"));

        // Missing selected ffmpeg entry is rejected cleanly.
        let mut bad_ff = profile.clone();
        bad_ff["vs_ffmpeg_missing"] = json!(true);
        assert!(encode_commands(&json!({"id":"t2","type":"NO_SUB","ep":"01","profile":bad_ff,"suffix":""})).is_err());

        // Missing vspipe path is rejected cleanly.
        let mut bad_vs = profile.clone();
        bad_vs["vspipe_path"] = json!("");
        assert!(encode_commands(&json!({"id":"t3","type":"NO_SUB","ep":"01","profile":bad_vs,"suffix":""})).is_err());

        // Inline script mode creates a temp .vpy and tracks it in temps for cleanup.
        let mut inline = profile.clone();
        inline["vs_ffmpeg_path"] = json!("");
        inline["encode_presets"][0]["enable_2pass"] = json!(true);
        inline["encode_presets"][0]["vapoursynth"]["mode"] = json!("inline");
        inline["encode_presets"][0]["vapoursynth"]["vpy_script"] = json!("import vapoursynth as vs\ncore = vs.core\n");
        let (inline_cmds, _, _, inline_temps) = encode_commands(&json!({"id":"t4","type":"NO_SUB","ep":"01","profile":inline,"suffix":""})).unwrap();
        assert_eq!(inline_cmds.len(), 2);
        let temp_vpy = inline_temps.iter().find(|p| p.ends_with(".vpy")).expect("temp vpy tracked");
        assert!(Path::new(temp_vpy).is_file());
        assert_eq!(fs::read_to_string(temp_vpy).unwrap(), "import vapoursynth as vs\ncore = vs.core\n");
        assert!(inline_cmds[0].display.contains("| ffmpeg -y "));
        assert!(inline_cmds[0].display.contains(temp_vpy));
        assert!(inline_cmds[1].display.contains(temp_vpy));

        // <sub> in NO_SUB vspipe_args is rejected.
        let mut bad_sub = profile.clone();
        bad_sub["encode_presets"][0]["vapoursynth"]["vspipe_args"] = json!("-c y4m -a \"sub=<sub_path>\"");
        assert!(encode_commands(&json!({"id":"t5","type":"NO_SUB","ep":"01","profile":bad_sub,"suffix":""})).is_err());

        // Subtitle mode: auto-appends subtitles when vspipe_args doesn't reference <sub>/<sub_path>.
        profile["source_dir_with_sub"] = json!(dir.to_string_lossy());
        profile["sub_dir"] = json!(dir.to_string_lossy());
        profile["output_dir_with_sub"] = json!(dir.to_string_lossy());
        profile["source_temp"] = json!("input-<ep>.mkv");
        profile["sub_sc"] = json!("<ep>.zh-hans.ass");
        profile["out_sc"] = json!("out-<ep>-sc.mkv");
        profile["encode_presets"][0] = json!({
            "id": "preset-1",
            "name": "配置1",
            "filter": "setparams=color_primaries=bt709",
            "crf": "-c:v libx265 -crf 18",
            "pass1": "",
            "pass2": "",
            "enable_sub": true,
            "enable_2pass": false,
            "vapoursynth": {
                "enabled": true,
                "mode": "file",
                "vpy_path": "script-<ep>.vpy",
                "vpy_script": "",
                "vspipe_args": DEFAULT_VSPIPE_ARGS,
                "ffmpeg_input_args": DEFAULT_VS_FFMPEG_INPUT_ARGS,
                "ffmpeg_id": ""
            }
        });
        let (sc_auto, _, _, _) = encode_commands(&json!({"id":"t6","type":"SC","ep":"01","profile":profile,"suffix":""})).unwrap();
        assert!(sc_auto[0].display.contains("-vf \"setparams=color_primaries=bt709,subtitles='01.zh-hans.ass'\""));

        // Subtitle mode: skips auto-appending subtitles when vspipe_args passes <sub_path>.
        profile["encode_presets"][0]["vapoursynth"]["vspipe_args"] = json!("-c y4m -a \"src=<src>\" -a \"sub=<sub_path>\"");
        let (sc_vs_sub, _, _, _) = encode_commands(&json!({"id":"t7","type":"SC","ep":"01","profile":profile,"suffix":""})).unwrap();
        assert!(sc_vs_sub[0].display.contains(&format!("-a \"sub={}\"", sub.to_string_lossy())));
        assert!(sc_vs_sub[0].display.contains("-vf \"setparams=color_primaries=bt709\""));
        assert!(!sc_vs_sub[0].display.contains("subtitles="));

        profile["encode_presets"][0]["filter"] = json!("");
        let (sc_vs_sub_empty, _, _, _) = encode_commands(&json!({"id":"t8","type":"SC","ep":"01","profile":profile,"suffix":""})).unwrap();
        assert!(!sc_vs_sub_empty[0].display.contains("-vf"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn normalizes_profile_groups_without_duplicate_members() {
        let profiles = json!({"A": {}, "B": {}, "C": {}});
        let stored = json!({
            "g1": {"id": "g1", "name": "主组", "collapsed": true, "profile_order": ["A", "B"]},
            "g2": {"id": "g2", "name": "次组", "profile_order": ["B", "C", "missing"]}
        });
        let (groups, order) = normalize_profile_groups(&profiles, stored, json!(["g2", "g1", "missing-group"]));
        assert_eq!(order, ["g2", "g1"]);
        assert_eq!(groups["g2"]["profile_order"], json!(["B", "C"]));
        assert_eq!(groups["g1"]["profile_order"], json!(["A"]));
        assert_eq!(groups["g1"]["collapsed"], true);
    }

    #[test]
    fn extraction_and_mux_keep_legacy_options_without_blank_subtitle_inputs() {
        let dir = temp_dir("mux");
        let tool = dir.join("mkvmerge.exe");
        fs::write(&tool, b"").unwrap();
        fs::write(dir.join("source-01.mkv"), b"").unwrap();
        fs::write(dir.join("chapter-01.txt"), b"").unwrap();
        let profile = json!({
            "mkvmerge_path":tool.to_string_lossy(),
            "extract_source_dir":dir.to_string_lossy(),"extract_source_name":"source-<ep>.mkv",
            "extract_output_dir":dir.to_string_lossy(),"extract_output_name":"result-<ep>.mkv",
            "extract_keep_only_av":true,"extract_remove_names":true,
            "extract_chapter_file":dir.join("chapter-<ep>.txt").to_string_lossy(),
            "mux_video_dir":dir.to_string_lossy(),"mux_video_name":"source-<ep>.mkv",
            "mux_output_dir":dir.to_string_lossy(),"mux_output_name":"result-<ep>.mkv",
            "mux_subset_dir":dir.to_string_lossy(),"mux_sub_sc":"","mux_sub_tc":""
        });
        let (extract, _) = mux_commands(&json!({"profile":profile,"type":"extract","ep":"01"})).unwrap();
        for option in ["--no-subtitles", "--no-attachments", "--no-chapters", "--track-name 0:", "--chapters", "--track-order 0:0,0:1"] {
            assert!(extract.contains(option), "missing {option}");
        }
        let (mux, _) = mux_commands(&json!({"profile":profile,"type":"mux","ep":"01","suffix":"[V2]"})).unwrap();
        assert!(mux.contains("result-01[V2].mkv"));
        assert!(!mux.contains("--language"));
        fs::remove_dir_all(dir).unwrap();
    }
}
