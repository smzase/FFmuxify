import { useState } from "react";
import { ListPlus, Play, Plus } from "lucide-react";
import { api } from "../api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Card, CardContent } from "./ui/card";
import { Check, Field, Parameters, VapourSynthBar } from "./fields";
import { ManagedPresetBar, VapourSynthDialog } from "./dialogs";
import type { EncodePreset, FfmpegEntry, Profile, QueueTask, TaskType, VapourSynthConfig } from "../types";
import { activePresetOf, defaultPresets, normalizeVapourSynth } from "../state";

type ParamHeightKey = "param_height_filter" | "param_height_crf" | "param_height_two_pass";
type WorkspaceProps = { profile: Profile; update: (patch: Partial<Profile>) => void; browse: (key: keyof Profile, file?: boolean) => void; paramHeights: { filter: number; crf: number; twoPass: number }; onParamHeightChange: (key: ParamHeightKey, height: number) => void };

function joinSamplePath(dir: string, name: string, fallback: string): string {
  const cleanName = name.trim() || fallback;
  const cleanDir = dir.trim().replace(/[\\/]+$/, "");
  return cleanDir ? `${cleanDir}\\${cleanName}` : cleanName;
}

export function EncodeWorkspace({ profile: p, update, browse, paramHeights, onParamHeightChange, vspipePath, ffmpegPaths, onNotice, add, batch }: WorkspaceProps & {
  vspipePath: string; ffmpegPaths: readonly FfmpegEntry[]; onNotice: (message: string) => void;
  add: (kind: TaskType | "BOTH", ep: string, suffix: string) => void; batch: (subEnabled: boolean) => void;
}) {
  const [vsDialogOpen, setVsDialogOpen] = useState(false);
  const presets = p.encode_presets?.length ? p.encode_presets : defaultPresets();
  const param = activePresetOf(p);
  const subEnabled = param.enable_sub;
  const mode = subEnabled ? "with_sub" : "no_sub";
  const vs = normalizeVapourSynth(param.vapoursynth);
  const episodeKey = subEnabled ? "last_ep" : "last_ep_no_sub";
  const suffixEnabled = Boolean(p["suffix_enabled_" + mode]);
  const suffix = String(p["suffix_" + mode] ?? "[V2]");
  const setParam = (patch: Partial<EncodePreset>) => update({
    encode_presets: presets.map(preset => preset.id === param.id ? { ...preset, ...patch } : preset),
    ...(patch.enable_sub !== undefined ? { has_subtitle_mode: patch.enable_sub } : {}),
  });
  const setVs = (patch: Partial<VapourSynthConfig>) => setParam({ vapoursynth: { ...vs, ...patch } });
  const browseVpy = async () => {
    try {
      const picked = await api.pickFile();
      if (picked) setVs({ vpy_path: picked });
    } catch (error) { onNotice(String(error)); }
  };
  const ep = String(p[episodeKey] ?? "").trim() || "01";
  const sampleSrc = subEnabled
    ? joinSamplePath(p.source_dir_with_sub, p.source_temp.replace(/<ep>/g, ep), `source_${ep}.mkv`)
    : joinSamplePath(p.source_dir_no_sub, p.source_no_sub.replace(/<ep>/g, ep), `source_${ep}.mkv`);
  const sampleSubName = (p.sub_sc || `${ep}.zh-hans.ass`).replace(/<ep>/g, ep);
  const sampleSubPath = joinSamplePath(p.sub_dir, sampleSubName, `${ep}.zh-hans.ass`);
  const sampleOutput = subEnabled
    ? joinSamplePath(p.output_dir_with_sub, p.out_sc.replace(/<ep>/g, ep), `output_${ep}.mp4`)
    : joinSamplePath(p.output_dir_no_sub, p.out_no_sub.replace(/<ep>/g, ep), `output_${ep}.mkv`);
  const folder = (label: string, key: keyof Profile) => <Field label={label} value={String(p[key])} onChange={value => update({ [key]: value })} onBrowse={() => browse(key)} />;
  return <div className="workspace encode-workspace">
    <Card><CardContent className={"encode-settings" + (vs.enabled ? " vs-enabled" : "")}>
      {folder("源视频目录", subEnabled ? "source_dir_with_sub" : "source_dir_no_sub")}
      {!subEnabled && <Field label="源视频文件" value={p.source_no_sub} onChange={value => update({ source_no_sub: value })} placeholder="Title - S01E<ep>.mkv" />}
      {subEnabled && folder("字幕目录", "sub_dir")}
      {folder("输出目录", subEnabled ? "output_dir_with_sub" : "output_dir_no_sub")}
      {subEnabled ? <>
        <Field label="源视频文件" value={p.source_temp} onChange={value => update({ source_temp: value })} placeholder="Title - S01E<ep>.mkv" />
        <div className="encode-template-row"><Field label="简体字幕" value={p.sub_sc} onChange={value => update({ sub_sc: value })} /><Field label="输出名称" value={p.out_sc} onChange={value => update({ out_sc: value })} placeholder="Title - S01E<ep> - [CHS_JP].mp4" /></div>
        <div className="encode-template-row"><Field label="繁体字幕" value={p.sub_tc} onChange={value => update({ sub_tc: value })} /><Field label="输出名称" value={p.out_tc} onChange={value => update({ out_tc: value })} placeholder="Title - S01E<ep> - [CHT_JP].mp4" /></div>
      </> : <Field label="输出名称" value={p.out_no_sub} onChange={value => update({ out_no_sub: value })} placeholder="Title - S01E<ep>.mp4" />}
      <div className="params-head">
        <ManagedPresetBar
          presets={presets}
          value={param.id}
          onSelect={id => {
            const picked = presets.find(preset => preset.id === id) ?? param;
            update({ selected_preset: id, has_subtitle_mode: picked.enable_sub });
          }}
          onPresetsChange={(next, nextSelected) => {
            const picked = next.find(preset => preset.id === nextSelected) ?? next[0];
            update({ encode_presets: next, selected_preset: nextSelected, has_subtitle_mode: picked?.enable_sub ?? true });
          }}
        />
        <span className="grow" />
        <div className="params-toggles">
          <Check label="启用字幕" checked={subEnabled} onChange={enable_sub => setParam({ enable_sub })} />
          <Check label="启用 VapourSynth" checked={vs.enabled} onChange={enabled => setVs({ enabled })} />
          <Check label="启用 2-Pass Mode" checked={param.enable_2pass} onChange={value => setParam({ enable_2pass: value })} />
        </div>
      </div>
      {vs.enabled && <VapourSynthBar
        value={vs}
        ffmpegPaths={ffmpegPaths}
        onChange={setVs}
        onBrowseVpy={() => void browseVpy()}
        onOpenSettings={() => setVsDialogOpen(true)}
      />}
      <Parameters value={param} height={param.enable_2pass ? paramHeights.twoPass : paramHeights.crf} onHeightChange={height => onParamHeightChange(param.enable_2pass ? "param_height_two_pass" : "param_height_crf", height)} filterHeight={paramHeights.filter} onFilterHeightChange={height => onParamHeightChange("param_height_filter", height)} onChange={setParam} filterPlaceholder={subEnabled ? "留空默认 subtitles='<sub>'，示例：setparams=...,ass='<sub>'" : "留空不启用，示例：scale=1920:1080 或 -vf \"...\""} />
    </CardContent></Card>
    {vsDialogOpen && <VapourSynthDialog
      value={vs}
      vspipePath={vspipePath}
      ffmpegPaths={ffmpegPaths}
      hasSubtitleMode={subEnabled}
      sample={{ src: sampleSrc, ep, subName: sampleSubName, subPath: sampleSubPath, output: sampleOutput, filter: param.filter, crf: param.crf, pass1: param.pass1, pass2: param.pass2, enable2Pass: param.enable_2pass }}
      close={() => setVsDialogOpen(false)}
      submit={next => { setParam({ vapoursynth: next }); setVsDialogOpen(false); }}
      onError={onNotice}
    />}
    <Card><CardContent className="encode-controls">
        <Field label="集数" className="episode-field" name={`episode-${mode}`} autoComplete="new-password" value={p[episodeKey]} onChange={value => update({ [episodeKey]: value })} />
      <Button variant="outline" onClick={() => batch(subEnabled)}><ListPlus size={16} />批量多集</Button>
      <Check label="添加后缀" checked={suffixEnabled} onChange={value => update({ ["suffix_enabled_" + mode]: value })} />
      <Input className="suffix-input" aria-label="压制后缀" value={suffix} disabled={!suffixEnabled} onChange={event => update({ ["suffix_" + mode]: event.target.value })} />
      <span className="grow" />
      {subEnabled ? <>
        <Button variant="outline" onClick={() => add("SC", p[episodeKey], suffixEnabled ? suffix : "")}><Plus size={16} />简体</Button>
        <Button variant="outline" onClick={() => add("TC", p[episodeKey], suffixEnabled ? suffix : "")}><Plus size={16} />繁体</Button>
        <Button onClick={() => add("BOTH", p[episodeKey], suffixEnabled ? suffix : "")}><Plus size={16} />简繁</Button>
      </> : <Button onClick={() => add("NO_SUB", p[episodeKey], suffixEnabled ? suffix : "")}><Plus size={16} />添加任务</Button>}
    </CardContent></Card>
  </div>;
}

export function MuxWorkspace({ profile: p, update, browse, add, start, batch, running }: WorkspaceProps & {
  add: (type: QueueTask["type"], ep: string, suffix?: string) => void;
  start: (type: QueueTask["type"], ep: string, suffix?: string) => void;
  batch: (type: "extract" | "subset" | "mux") => void;
  running: boolean;
}) {
  const field = (label: string, key: keyof Profile, folder = false, placeholder = "") => <Field label={label} value={String(p[key])} onChange={value => update({ [key]: value })} onBrowse={folder ? () => browse(key) : undefined} compact placeholder={placeholder} />;
  const actions = (type: "extract" | "subset" | "mux") => {
    const ep = String(p[type + "_ep"]);
    const suffix = type === "mux" && p.mux_suffix_enabled ? p.mux_suffix.trim() : "";
    return <div className="section-actions"><Button variant="outline" onClick={() => batch(type)}><ListPlus size={16} />批量多集</Button><Button variant="outline" onClick={() => add(type, ep, suffix)}><Plus size={16} />加入队列</Button><Button disabled={running} onClick={() => start(type, ep, suffix)}><Play size={16} />开始</Button></div>;
  };
  return <div className="workspace mux-workspace">
    <Card><CardContent className="mux-form" aria-label="提取轨道">
      <div className="two-col">{field("原视频", "extract_source_dir", true)}{field("视频名", "extract_source_name", false, "[Erai-raws] Title - <ep> <hash>.mkv")}</div>
      <div className="two-col">{field("输出", "extract_output_dir", true)}{field("输出名", "extract_output_name", false, "Title - S01E<ep>.mkv")}</div>
      <div className="chapter-row">
        <Field label="集数" className="episode-field" name="episode-extract" autoComplete="new-password" value={p.extract_ep} onChange={value => update({ extract_ep: value })} />
        <Field label="章节" value={p.extract_chapter_file} onChange={value => update({ extract_chapter_file: value })} compact onBrowse={() => browse("extract_chapter_file", true)} placeholder={"C:\\Folder\\<ep>\\CHAPTER<ep>.txt"} />
      </div>
      <div className="section-bottom">
        <div className="extract-options"><span className="field-label">去除</span>
          <Check label="字幕" checked={p.extract_keep_only_av || p.extract_no_subs} disabled={p.extract_keep_only_av} onChange={value => update({ extract_no_subs: value })} />
          <Check label="字体" checked={p.extract_keep_only_av || p.extract_no_fonts} disabled={p.extract_keep_only_av} onChange={value => update({ extract_no_fonts: value })} />
          <Check label="章节" checked={p.extract_keep_only_av || p.extract_no_chapters} disabled={p.extract_keep_only_av} onChange={value => update({ extract_no_chapters: value })} />
          <Check label="仅保留音视频" checked={p.extract_keep_only_av} onChange={value => update({ extract_keep_only_av: value, extract_no_subs: value, extract_no_fonts: value, extract_no_chapters: value })} />
          <Check label="清除轨道名称" checked={p.extract_remove_names} onChange={value => update({ extract_remove_names: value })} />
        </div>{actions("extract")}
      </div>
    </CardContent></Card>
    <Card><CardContent className="mux-form" aria-label="字体子集化">
      <div className="two-col">{field("字幕目录", "subset_sub_dir", true, "C:\\Folder\\<ep>")}{field("字体目录", "subset_font_dir", true)}</div>
      <div className="subset-row">
        <Field label="集数" className="episode-field" name="episode-subset" autoComplete="new-password" value={p.subset_ep} onChange={value => update({ subset_ep: value })} />
        {field("简体", "subset_sub_sc")}{field("繁体", "subset_sub_tc")}{actions("subset")}
      </div>
    </CardContent></Card>
    <Card><CardContent className="mux-form" aria-label="混流">
      <div className="two-col">{field("视频目录", "mux_video_dir", true)}{field("视频名", "mux_video_name", false, "Title - S01E<ep>.mkv")}</div>
      {field("子集目录", "mux_subset_dir", true, "C:\\Folder\\<ep>")}
      <div className="two-col">{field("输出目录", "mux_output_dir", true)}{field("输出名", "mux_output_name", false, "Title - S01E<ep>.mkv")}</div>
      <div className="subtitle-track">{field("简体", "mux_sub_sc")}{field("名称", "mux_sub_sc_name")}<Check label="简体默认轨" checked={p.mux_sub_sc_default} onChange={value => update({ mux_sub_sc_default: value })} /></div>
      <div className="subtitle-track">{field("繁体", "mux_sub_tc")}{field("名称", "mux_sub_tc_name")}<Check label="繁体默认轨" checked={p.mux_sub_tc_default} onChange={value => update({ mux_sub_tc_default: value })} /></div>
      <div className="section-bottom">
        <Field label="集数" className="episode-field" name="episode-mux" autoComplete="new-password" value={p.mux_ep} onChange={value => update({ mux_ep: value })} />
        <Check label="添加后缀" checked={p.mux_suffix_enabled} onChange={value => update({ mux_suffix_enabled: value })} />
        <Input className="suffix-input" aria-label="混流后缀" value={p.mux_suffix} disabled={!p.mux_suffix_enabled} onChange={event => update({ mux_suffix: event.target.value })} />
        {actions("mux")}
      </div>
    </CardContent></Card>
  </div>;
}
