import { useEffect, useId, useRef, useState } from "react";
import { FolderOpen, Plus, RotateCcw, Trash2 } from "lucide-react";
import { api } from "../api";
import type { EncodePreset, FfmpegEntry, Settings, VapourSynthConfig } from "../types";
import { DEFAULT_VS_FFMPEG_INPUT_ARGS, DEFAULT_VSPIPE_ARGS, defaultPresets, duplicateName, newPreset, nextFfmpegName, nextPresetName, normalizeFfmpegPaths, normalizeVapourSynth } from "../state";
import { Check, FfmpegPicker, Field, Parameters, PresetBar, Segmented, VapourSynthBar } from "./fields";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { FontPicker } from "./font-picker";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useDialogMotion } from "./ui/dialog";

type NameKind = "profile" | "group" | "preset";
const NAME_COPY: Record<NameKind, { noun: string; createTitle: string; renameTitle: string; description: string }> = {
  profile: { noun: "配置", createTitle: "新建配置", renameTitle: "重命名配置", description: "请输入配置名称。" },
  group: { noun: "组", createTitle: "新建组", renameTitle: "重命名组", description: "为选中的配置输入组名称。" },
  preset: { noun: "参数配置", createTitle: "新建参数配置", renameTitle: "重命名参数配置", description: "请输入压制参数配置名称。" },
};

export function NameDialog({ target, kind = "profile", initialName, names, close, submit }: { target: string | null; kind?: NameKind; initialName?: string; names: string[]; close: () => void; submit: (name: string) => void }) {
  const { open, dismiss } = useDialogMotion(close);
  const [name, setName] = useState(initialName ?? target ?? "");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const copy = NAME_COPY[kind];
  useEffect(() => { inputRef.current?.select(); }, []);
  return <Dialog open={open} onOpenChange={value => !value && dismiss()}><DialogContent className="name-dialog">
    <DialogTitle>{target === null ? copy.createTitle : copy.renameTitle}</DialogTitle>
    <DialogDescription>{copy.description}</DialogDescription>
    <form onSubmit={event => {
      event.preventDefault();
      const next = name.trim();
      if (!next) return setError(`请输入${copy.noun}名称`);
      const currentName = target === null ? null : (initialName ?? target);
      if (next !== currentName && names.includes(next)) return setError(`该${copy.noun}名称已存在`);
      dismiss(() => submit(next));
    }}>
      <Input ref={inputRef} autoFocus aria-label={`${copy.noun}名称`} value={name} onChange={event => { setName(event.target.value); setError(""); }} aria-invalid={!!error} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button type="button" variant="outline" onClick={() => dismiss()}>取消</Button><Button type="submit">{target === null ? "创建" : "确定"}</Button></div>
    </form>
  </DialogContent></Dialog>;
}

export function ConfirmDialog({ title, description, action, close, confirm }: { title: string; description: string; action: string; close: () => void; confirm: () => void }) {
  const { open, dismiss } = useDialogMotion(close);
  return <Dialog open={open} onOpenChange={value => !value && dismiss()}><DialogContent className="name-dialog">
    <DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription>
    <div className="dialog-actions"><Button variant="outline" onClick={() => dismiss()} autoFocus>取消</Button><Button variant="destructive" onClick={() => dismiss(confirm)}>{action}</Button></div>
  </DialogContent></Dialog>;
}

export function ManagedPresetBar({ presets, value, onSelect, onPresetsChange, label }: {
  presets: readonly EncodePreset[];
  value: string;
  onSelect: (id: string) => void;
  onPresetsChange: (next: EncodePreset[], nextSelectedId: string) => void;
  label?: string;
}) {
  const [nameDialog, setNameDialog] = useState<{ target: EncodePreset | null; initialName: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EncodePreset | null>(null);
  return <>
    <PresetBar
      presets={presets}
      value={value}
      label={label}
      onChange={onSelect}
      onAdd={() => setNameDialog({ target: null, initialName: nextPresetName(presets) })}
      onRename={preset => setNameDialog({ target: preset, initialName: preset.name })}
      onDuplicate={preset => {
        const copyName = duplicateName(preset.name, presets.map(item => item.name));
        const copy: EncodePreset = { ...structuredClone(preset), id: `preset-${crypto.randomUUID()}`, name: copyName };
        const index = presets.findIndex(item => item.id === preset.id);
        const next = [...presets];
        next.splice(index >= 0 ? index + 1 : next.length, 0, copy);
        onPresetsChange(next, copy.id);
      }}
      onDelete={preset => { if (presets.length > 1) setDeleteTarget(preset); }}
      onReorder={next => onPresetsChange(next, value)}
    />
    {nameDialog && <NameDialog
      target={nameDialog.target ? nameDialog.target.id : null}
      kind="preset"
      initialName={nameDialog.initialName}
      names={presets.map(preset => preset.name)}
      close={() => setNameDialog(null)}
      submit={name => {
        if (!nameDialog.target) {
          const created = newPreset(name);
          onPresetsChange([...presets, created], created.id);
        } else {
          const targetId = nameDialog.target.id;
          onPresetsChange(presets.map(preset => preset.id === targetId ? { ...preset, name } : preset), value);
        }
        setNameDialog(null);
      }}
    />}
    {deleteTarget && <ConfirmDialog
      title="删除参数配置"
      description={`确定删除参数配置「${deleteTarget.name}」？`}
      action="删除配置"
      close={() => setDeleteTarget(null)}
      confirm={() => {
        if (presets.length > 1) {
          const index = presets.findIndex(preset => preset.id === deleteTarget.id);
          const next = presets.filter(preset => preset.id !== deleteTarget.id);
          const nextSelected = value === deleteTarget.id ? (next[Math.max(0, index - 1)] ?? next[0]).id : value;
          onPresetsChange(next, nextSelected);
        }
        setDeleteTarget(null);
      }}
    />}
  </>;
}

export interface VsPreviewSample {
  src: string;
  ep: string;
  subName: string;
  subPath: string;
  output: string;
  filter: string;
  crf: string;
  pass1: string;
  pass2: string;
  enable2Pass: boolean;
}

const quoteArg = (value: string) => `"${value.replace(/"/g, '\\"')}"`;

function previewFilterPart(rawFilter: string, ep: string, hasSubtitleMode: boolean, subName: string, autoAppendSub: boolean): string {
  const filter = rawFilter.replace(/[\r\n]+/g, " ").trim().replace(/<ep>/g, ep);
  const subEsc = subName.replace(/'/g, "'\\\\\\''");
  if (!filter) return hasSubtitleMode && autoAppendSub ? ` -vf "subtitles='${subEsc}'"` : "";
  const explicit = /^-(?:vf|filter:v(?::\d+)?|filter_complex|lavfi)\s+/.test(filter);
  const hasSub = filter.includes("<sub>");
  const isComplex = /^-(?:filter_complex|lavfi)\s+/.test(filter);
  if (explicit) {
    if (!hasSubtitleMode) return ` ${filter}`;
    if (hasSub) return ` ${filter.replace(/'<sub>'|<sub>/g, `'${subEsc}'`)}`;
    if (isComplex || !autoAppendSub) return ` ${filter}`;
    return ` ${filter} (+subtitles)`;
  }
  const chain = hasSubtitleMode
    ? (hasSub ? filter.replace(/'<sub>'|<sub>/g, `'${subEsc}'`) : autoAppendSub ? `${filter.replace(/,+\s*$/, "")},subtitles='${subEsc}'` : filter)
    : filter;
  return ` -vf ${quoteArg(chain)}`;
}

function buildVsPreview(draft: VapourSynthConfig, vspipePath: string, ffmpegPaths: readonly FfmpegEntry[], hasSubtitleMode: boolean, sample: VsPreviewSample): string {
  const ep = sample.ep.trim() || "01";
  const src = sample.src || "input.mkv";
  const subName = sample.subName || `${ep}.zh-hans.ass`;
  const subPath = sample.subPath || subName;
  const output = sample.output || `output_${ep}.mkv`;
  const apply = (text: string) => {
    let out = text.replace(/[\r\n]+/g, " ").trim().replace(/<src>/g, src).replace(/<ep>/g, ep);
    if (hasSubtitleMode) out = out.replace(/<sub>/g, subName).replace(/<sub_path>/g, subPath);
    return out;
  };
  const vspipeBin = quoteArg(vspipePath.trim() || "VSPipe.exe");
  const vpyTarget = draft.mode === "inline" ? quoteArg("<临时.vpy>") : quoteArg((draft.vpy_path.trim() || "script.vpy").replace(/<ep>/g, ep));
  const vsArgs = apply(draft.vspipe_args);
  const vspipePart = vsArgs ? `${vspipeBin} ${vsArgs} ${vpyTarget} -` : `${vspipeBin} ${vpyTarget} -`;
  const selectedFfmpeg = draft.ffmpeg_id ? ffmpegPaths.find(entry => entry.id === draft.ffmpeg_id) : undefined;
  const ffmpegBin = !draft.ffmpeg_id ? "ffmpeg" : selectedFfmpeg?.path.trim() ? quoteArg(selectedFfmpeg.path.trim()) : quoteArg("<未配置的 FFmpeg>");
  const ffIn = apply(draft.ffmpeg_input_args);
  const ffPrefix = ffIn ? `${ffmpegBin} -y ${ffIn}` : `${ffmpegBin} -y`;
  const vsHandlesSub = hasSubtitleMode && (/<sub(?:_path)?>/.test(draft.vspipe_args) || /<sub(?:_path)?>/.test(draft.ffmpeg_input_args));
  const filter = previewFilterPart(sample.filter, ep, hasSubtitleMode, subName, !vsHandlesSub);
  const flat = (text: string) => text.replace(/[\r\n]+/g, " ").trim();
  if (sample.enable2Pass) {
    const p1 = flat(sample.pass1) || "<Pass 1 参数>";
    const p2 = flat(sample.pass2) || "<Pass 2 参数>";
    return `# Pass 1\n${vspipePart} | ${ffPrefix}${filter} ${p1}\n# Pass 2\n${vspipePart} | ${ffPrefix}${filter} ${p2} ${quoteArg(output)}`;
  }
  const crf = flat(sample.crf) || "<编码参数>";
  return `${vspipePart} | ${ffPrefix}${filter} ${crf} ${quoteArg(output)}`;
}

export function VapourSynthDialog({ value, vspipePath, ffmpegPaths, hasSubtitleMode, sample, close, submit, onError }: {
  value: VapourSynthConfig;
  vspipePath: string;
  ffmpegPaths: readonly FfmpegEntry[];
  hasSubtitleMode: boolean;
  sample: VsPreviewSample;
  close: () => void;
  submit: (next: VapourSynthConfig) => void;
  onError?: (message: string) => void;
}) {
  const { open, dismiss } = useDialogMotion(close);
  const [draft, setDraft] = useState<VapourSynthConfig>(() => normalizeVapourSynth(structuredClone(value)));
  const ffmpegFieldId = useId();
  const scriptFieldId = useId();
  const update = (patch: Partial<VapourSynthConfig>) => setDraft(current => ({ ...current, ...patch }));
  const browseVpy = async () => {
    try {
      const picked = await api.pickFile();
      if (picked) update({ vpy_path: picked });
    } catch (error) {
      onError?.(String(error));
    }
  };
  const preview = buildVsPreview(draft, vspipePath, ffmpegPaths, hasSubtitleMode, sample);
  return <Dialog open={open} onOpenChange={next => !next && dismiss()}><DialogContent className="vs-dialog">
    <DialogTitle>VapourSynth 参数设置</DialogTitle>
    <DialogDescription>配置 VPY 脚本来源、VSPipe 参数、FFmpeg 路径及管道输入参数。</DialogDescription>
    <div className="vs-dialog-body">
      {!vspipePath.trim() && <p className="vs-warning" role="status">尚未在「全局设置 → 工具路径配置」中配置 VapourSynth (VSPipe.exe) 路径。</p>}
      <div className="field-row">
        <span className="field-label">脚本来源</span>
        <Segmented label="脚本来源" items={["file", "inline"]} value={draft.mode} onChange={mode => update({ mode: mode as VapourSynthConfig["mode"] })} />
      </div>
      {draft.mode === "file" ? (
        <Field label="VPY 脚本" value={draft.vpy_path} onChange={vpy_path => update({ vpy_path })} onBrowse={() => void browseVpy()} placeholder="例：E:\anime\ichijyoma_light.vpy（支持 <ep>）" compact />
      ) : (
        <div className="vs-script-field">
          <Label className="field-label" htmlFor={scriptFieldId}>脚本内容</Label>
          <div className="vs-script-wrap">
            <Textarea id={scriptFieldId} className="vs-script-editor" value={draft.vpy_script} onChange={event => update({ vpy_script: event.target.value })} placeholder={"import vapoursynth as vs\ncore = vs.core\nclip = core.lsmas.LWLibavSource(src)\nclip.set_output()"} />
            <span className="vs-hint">运行时会自动写入临时 .vpy 文件，任务结束或停止后自动清理。</span>
          </div>
        </div>
      )}
      <div className="field-row">
        <Label className="field-label" htmlFor={ffmpegFieldId}>FFmpeg 路径</Label>
        <FfmpegPicker id={ffmpegFieldId} entries={ffmpegPaths} value={draft.ffmpeg_id} onChange={ffmpeg_id => update({ ffmpeg_id })} ariaLabel="FFmpeg 路径" />
      </div>
      <Field label="VSPipe 参数" value={draft.vspipe_args} onChange={vspipe_args => update({ vspipe_args })} placeholder={DEFAULT_VSPIPE_ARGS} />
      <Field label="FFmpeg 输入" value={draft.ffmpeg_input_args} onChange={ffmpeg_input_args => update({ ffmpeg_input_args })} placeholder={DEFAULT_VS_FFMPEG_INPUT_ARGS} />
      <div className="vs-hint-row">
        <span className="vs-hint">
          可用占位符：<code>&lt;src&gt;</code> 源视频路径、<code>&lt;ep&gt;</code> 集数
          {hasSubtitleMode ? <>、<code>&lt;sub&gt;</code> 字幕文件名、<code>&lt;sub_path&gt;</code> 字幕完整路径（在参数中使用 <code>&lt;sub&gt;</code> 或 <code>&lt;sub_path&gt;</code> 时，FFmpeg 将不再自动追加 subtitles 滤镜）。</> : "。"}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={() => update({ vspipe_args: DEFAULT_VSPIPE_ARGS, ffmpeg_input_args: DEFAULT_VS_FFMPEG_INPUT_ARGS })}>
          <RotateCcw size={14} />恢复默认参数
        </Button>
      </div>
      <div className="vs-preview-block">
        <span className="field-label">命令预览</span>
        <pre className="vs-preview" aria-label="命令预览">{preview}</pre>
      </div>
    </div>
    <div className="dialog-actions">
      <Button type="button" variant="outline" onClick={() => dismiss()}>取消</Button>
      <Button type="button" onClick={() => dismiss(() => submit(draft))}>确定</Button>
    </div>
  </DialogContent></Dialog>;
}

export type BatchKind = "SC" | "TC" | "BOTH" | "NO_SUB" | "extract" | "subset" | "mux";
export type BatchTarget = { kind: "encode"; subEnabled: boolean } | { kind: "extract" | "subset" | "mux" };
const BATCH_TITLES: Record<BatchTarget["kind"], string> = {
  encode: "批量添加多集",
  extract: "批量添加提取任务",
  subset: "批量添加子集任务",
  mux: "批量添加混流任务",
};
export function BatchDialog({ target, close, submit }: { target: BatchTarget; close: () => void; submit: (episodes: string[], kind: BatchKind, suffix: string) => void }) {
  const { open, dismiss } = useDialogMotion(close);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [suffix, setSuffix] = useState("");
  const [error, setError] = useState("");
  const showSuffix = target.kind === "encode" || target.kind === "mux";
  const singleKind: BatchKind | null = target.kind === "encode"
    ? (target.subEnabled ? null : "NO_SUB")
    : target.kind;
  const add = (kind: BatchKind) => {
    const s = start.trim(), e = end.trim();
    if (!s || !e) return setError("请输入起始和结束集数");
    if (!/^\d+$/.test(s) || !/^\d+$/.test(e)) return setError("集数必须为非负整数");
    const a = Number(s), b = Number(e), count = Math.abs(b - a) + 1;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || count > 10000) return setError("每次最多添加 10000 集");
    const width = Math.max(s.length, e.length);
    dismiss(() => submit(Array.from({ length: count }, (_, i) => String(Math.min(a, b) + i).padStart(width, "0")), kind, showSuffix ? suffix.trim() : ""));
  };
  return <Dialog open={open} onOpenChange={value => !value && dismiss()}><DialogContent className="batch-dialog">
    <DialogTitle>{BATCH_TITLES[target.kind]}</DialogTitle><DialogDescription className="sr-only">设置集数范围，批量添加任务到队列。</DialogDescription>
    <form onSubmit={event => {
      event.preventDefault();
      if (singleKind) add(singleKind);
    }}>
      <div className="range-fields"><Input autoFocus aria-label="起始集数" value={start} onChange={event => { setStart(event.target.value); setError(""); }} placeholder="01" /><span>~</span><Input aria-label="结束集数" value={end} onChange={event => { setEnd(event.target.value); setError(""); }} placeholder="12" /></div>
      {showSuffix && <Field label="后缀（可选）" value={suffix} onChange={setSuffix} placeholder="[V2]" />}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        {target.kind === "encode" && target.subEnabled ? <>
          <Button type="button" variant="outline" onClick={() => add("SC")}>简体</Button>
          <Button type="button" variant="outline" onClick={() => add("TC")}>繁体</Button>
          <Button type="button" onClick={() => add("BOTH")}>简繁</Button>
        </> : <>
          <Button type="button" variant="outline" onClick={() => dismiss()}>取消</Button>
          <Button type="submit">{target.kind === "encode" ? "添加任务" : "加入队列"}</Button>
        </>}
      </div>
    </form>
  </DialogContent></Dialog>;
}

type ParamHeightKey = "param_height_filter" | "param_height_crf" | "param_height_two_pass";
export function SettingsDialog({ settings, close, save }: { settings: Settings; close: () => void; save: (settings: Settings) => Promise<void> }) {
  const { open, dismiss } = useDialogMotion(close);
  const [draft, setDraft] = useState<Settings>(() => structuredClone(settings));
  const [page, setPage] = useState<"常规" | "默认参数">("常规");
  const presets = draft.default_encode_presets.length > 0 ? draft.default_encode_presets : defaultPresets();
  const [selectedPresetId, setSelectedPresetId] = useState(() => presets[0].id);
  const [vsDialogOpen, setVsDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const current = presets.find(preset => preset.id === selectedPresetId) ?? presets[0];
  const vs = normalizeVapourSynth(current.vapoursynth);
  const update = (patch: Partial<Settings>) => { setDraft(currentDraft => ({ ...currentDraft, ...patch })); setMessage(""); };
  const updateParamHeight = (key: ParamHeightKey, height: number) => update({ [key]: height });
  const updateCurrentPreset = (patch: Partial<EncodePreset>) => update({
    default_encode_presets: presets.map(preset => preset.id === current.id ? { ...preset, ...patch } : preset),
  });
  const pick = async (key: "base_path" | "mkvmerge_path" | "assfontsubset_path" | "vspipe_path", file = false) => {
    try { const value = file ? await api.pickFile() : await api.pickFolder(); if (value) update({ [key]: value }); }
    catch (error) { setMessage(String(error)); }
  };
  const pickFfmpeg = async (id: string) => {
    try {
      const value = await api.pickFile();
      if (value) update({ ffmpeg_paths: draft.ffmpeg_paths.map(entry => entry.id === id ? { ...entry, path: value } : entry) });
    } catch (error) { setMessage(String(error)); }
  };
  const pickDefaultVpy = async () => {
    try {
      const value = await api.pickFile();
      if (value) updateCurrentPreset({ vapoursynth: { ...vs, vpy_path: value } });
    } catch (error) { setMessage(String(error)); }
  };
  const addFfmpeg = () => {
    const next: FfmpegEntry = { id: `ffmpeg-${crypto.randomUUID()}`, name: nextFfmpegName(draft.ffmpeg_paths), path: "" };
    update({ ffmpeg_paths: [...draft.ffmpeg_paths, next] });
  };
  const apply = async (exit: boolean) => {
    setSaving(true);
    try {
      const normalized: Settings = { ...draft, ffmpeg_paths: normalizeFfmpegPaths(draft.ffmpeg_paths) };
      setDraft(normalized);
      await save(normalized);
      setMessage("设置已保存");
      if (exit) dismiss();
    } catch (error) { setMessage("保存失败：" + String(error)); }
    finally { setSaving(false); }
  };
  return <Dialog open={open} onOpenChange={value => !value && !saving && dismiss()}><DialogContent className="settings-dialog">
    <DialogTitle>全局设置</DialogTitle><DialogDescription className="sr-only">设置界面字体、工具路径、自动化行为和新配置的默认编码参数。点击应用或确定后保存。</DialogDescription>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">{(["常规", "默认参数"] as const).map(item => <Button variant={item === page ? "secondary" : "ghost"} aria-pressed={item === page} key={item} onClick={() => setPage(item)}>{item}</Button>)}</nav>
      <div className="settings-scroll" key={page}>
        {page === "常规" ? <div className="setting-stack">
          <h3>界面</h3><FontPicker value={draft.font_family ?? ""} onChange={font_family => update({ font_family })} disabled={saving} />
          <Check label="系统原生字体渲染" checked={draft.use_native_font_rendering !== false} onChange={use_native_font_rendering => update({ use_native_font_rendering })} disabled={saving} />
          <h3>存储路径配置</h3><Field label="配置根目录" value={draft.base_path} onChange={value => update({ base_path: value })} onBrowse={() => void pick("base_path")} compact />
          <Check label="在目录下创建独立文件夹" checked={draft.use_sub_folder} onChange={value => update({ use_sub_folder: value })} />
          <Field label="文件夹名称" value={draft.folder_name} disabled={!draft.use_sub_folder} onChange={value => update({ folder_name: value })} />
          <h3>工具路径配置</h3>
          <Field label="MKVToolNix" value={draft.mkvmerge_path} onChange={value => update({ mkvmerge_path: value })} onBrowse={() => void pick("mkvmerge_path", true)} compact />
          <Field label="AssFontSubset" value={draft.assfontsubset_path} onChange={value => update({ assfontsubset_path: value })} onBrowse={() => void pick("assfontsubset_path", true)} compact />
          <Field label="VapourSynth" value={draft.vspipe_path} onChange={value => update({ vspipe_path: value })} onBrowse={() => void pick("vspipe_path", true)} placeholder="选择 VSPipe.exe 路径" compact />
          <div className="ffmpeg-list-section">
            <div className="ffmpeg-list-head">
              <span className="field-label">FFmpeg 路径</span>
              <span className="vs-hint">供启用 VapourSynth 时选择</span>
              <Button type="button" variant="outline" size="sm" onClick={addFfmpeg}><Plus size={14} />添加路径</Button>
            </div>
            {draft.ffmpeg_paths.length === 0 ? (
              <p className="vs-hint ffmpeg-empty">未配置额外 FFmpeg 路径，VapourSynth 将使用系统环境变量中的 ffmpeg。</p>
            ) : (
              <div className="ffmpeg-rows">
                {draft.ffmpeg_paths.map((entry, index) => <div className="ffmpeg-row" key={entry.id}>
                  <Input className="ffmpeg-name-input" aria-label={`FFmpeg 名称 ${index + 1}`} value={entry.name} placeholder={`FFmpeg ${index + 1}`} onChange={event => update({ ffmpeg_paths: draft.ffmpeg_paths.map(item => item.id === entry.id ? { ...item, name: event.target.value } : item) })} />
                  <Input className="ffmpeg-path-input" aria-label={`FFmpeg 路径 ${index + 1}`} value={entry.path} placeholder="选择 ffmpeg.exe 路径" onChange={event => update({ ffmpeg_paths: draft.ffmpeg_paths.map(item => item.id === entry.id ? { ...item, path: event.target.value } : item) })} />
                  <Button type="button" variant="outline" size="icon" aria-label={`浏览 FFmpeg 路径 ${index + 1}`} title="浏览 FFmpeg 路径" onClick={() => void pickFfmpeg(entry.id)}><FolderOpen size={16} /></Button>
                  <Button type="button" variant="ghost" size="icon" className="ffmpeg-remove-btn" aria-label={`删除 FFmpeg 路径 ${index + 1}`} title="删除" onClick={() => update({ ffmpeg_paths: draft.ffmpeg_paths.filter(item => item.id !== entry.id) })}><Trash2 size={15} /></Button>
                </div>)}
              </div>
            )}
          </div>
          <h3>自动化设置</h3>
          <Check label="压制完成后集数自动 +1" checked={draft.auto_ep_encode} onChange={value => update({ auto_ep_encode: value })} />
          <Check label="封装完成后集数自动 +1" checked={draft.auto_ep_mux} onChange={value => update({ auto_ep_mux: value })} />
          <Check label="有字幕和无字幕集数独立计数" checked={draft.ep_not_shared} onChange={value => update({ ep_not_shared: value })} />
          <h3>关闭行为</h3><Segmented label="关闭行为" items={["tray", "exit"]} value={draft.close_behavior} onChange={value => update({ close_behavior: value as Settings["close_behavior"] })} />
          {draft.close_behavior === "exit" && <span className="vs-hint">有任务进行中时，关闭窗口将自动最小化到托盘。</span>}
        </div> : <div className="setting-stack">
          <h3>新配置默认参数</h3>
          <div className="params-head">
            <ManagedPresetBar
              presets={presets}
              value={current.id}
              label="默认参数配置"
              onSelect={setSelectedPresetId}
              onPresetsChange={(next, nextSelected) => { update({ default_encode_presets: next }); setSelectedPresetId(nextSelected); }}
            />
            <span className="grow" />
            <div className="params-toggles">
              <Check label="启用字幕" checked={current.enable_sub} onChange={enable_sub => updateCurrentPreset({ enable_sub })} />
              <Check label="启用 VapourSynth" checked={vs.enabled} onChange={enabled => updateCurrentPreset({ vapoursynth: { ...vs, enabled } })} />
              <Check label="启用 2-Pass Mode" checked={current.enable_2pass} onChange={enable_2pass => updateCurrentPreset({ enable_2pass })} />
            </div>
          </div>
          {vs.enabled && <VapourSynthBar
            value={vs}
            ffmpegPaths={draft.ffmpeg_paths}
            onChange={patch => updateCurrentPreset({ vapoursynth: { ...vs, ...patch } })}
            onBrowseVpy={() => void pickDefaultVpy()}
            onOpenSettings={() => setVsDialogOpen(true)}
          />}
          <Parameters value={current} height={current.enable_2pass ? draft.param_height_two_pass : draft.param_height_crf} onHeightChange={height => updateParamHeight(current.enable_2pass ? "param_height_two_pass" : "param_height_crf", height)} filterHeight={draft.param_height_filter ?? 40} onFilterHeightChange={height => updateParamHeight("param_height_filter", height)} onChange={patch => updateCurrentPreset(patch)} filterPlaceholder={current.enable_sub ? "留空默认 subtitles='<sub>'，示例：setparams=...,ass='<sub>'" : "留空不启用，示例：scale=1920:1080 或 -vf \"...\""} />
        </div>}
      </div>
    </div>
    <div className="dialog-actions"><span className="save-message" role="status">{message}</span><Button variant="outline" disabled={saving} onClick={() => dismiss()}>取消</Button><Button variant="outline" disabled={saving} onClick={() => void apply(false)}>应用</Button><Button disabled={saving} onClick={() => void apply(true)}>确定</Button></div>
    {vsDialogOpen && <VapourSynthDialog
      value={vs}
      vspipePath={draft.vspipe_path}
      ffmpegPaths={draft.ffmpeg_paths}
      hasSubtitleMode={current.enable_sub}
      sample={{ src: "input.mkv", ep: "01", subName: "01.zh-hans.ass", subPath: "01.zh-hans.ass", output: "output_01.mkv", filter: current.filter, crf: current.crf, pass1: current.pass1, pass2: current.pass2, enable2Pass: current.enable_2pass }}
      close={() => setVsDialogOpen(false)}
      submit={next => { updateCurrentPreset({ vapoursynth: next }); setVsDialogOpen(false); }}
      onError={setMessage}
    />}
  </DialogContent></Dialog>;
}
