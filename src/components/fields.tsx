import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Check as CheckIcon, ChevronsUpDown, Copy, FileCode2, FolderOpen, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Checkbox } from "./ui/checkbox";
import { Label } from "./ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { cn } from "../lib/utils";
import type { EncodePreset, FfmpegEntry, ParamSet, VapourSynthConfig } from "../types";

export function Field({ label, value, onChange, onBrowse, placeholder, compact = false, className = "", disabled = false, autoComplete = "off", name }: {
  label: string; value: string; onChange: (value: string) => void; onBrowse?: () => void;
  placeholder?: string; compact?: boolean; className?: string; disabled?: boolean; autoComplete?: string; name?: string;
}) {
  const id = useId();
  return <div className={`field-row ${className}`}><label className="field-label" htmlFor={id}>{label}</label>
    <Input id={id} name={name} autoComplete={autoComplete} value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} disabled={disabled} />
    {onBrowse && <Button variant="outline" size={compact ? "icon" : "md"} title={`浏览${label}`} aria-label={`浏览${label}`} onClick={onBrowse}><FolderOpen size={16} />{!compact && "浏览"}</Button>}
  </div>;
}

export function Check({ label, checked, onChange, disabled = false }: { label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return <div className={`check-row ${disabled ? "disabled" : ""}`}><Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={value => onChange(value === true)} /><Label htmlFor={id}>{label}</Label></div>;
}

function useSegmentedIndicator(signature: string) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; top: number; width: number; height: number; ready: boolean }>({ left: 0, top: 0, width: 0, height: 0, ready: false });
  const [animated, setAnimated] = useState(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const sync = () => {
      const active = root.querySelector<HTMLElement>('[data-state="on"]');
      if (!active) return;
      const next = { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight, ready: true };
      setIndicator(prev => prev.ready && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height ? prev : next);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(root);
    return () => observer.disconnect();
  }, [signature]);

  useEffect(() => {
    if (!indicator.ready || animated) return;
    const frame = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(frame);
  }, [indicator.ready, animated]);

  return { rootRef, indicator, animated };
}

export function Segmented({ items, value, onChange, label }: { items: readonly string[]; value: string; onChange: (value: string) => void; label: string }) {
  const labels: Record<string, string> = { with_sub: "有字幕", no_sub: "无字幕", tray: "最小化到托盘", exit: "直接退出", encode: "压制", mux: "封装", file: "VPY 文件", inline: "内联脚本" };
  const { rootRef, indicator, animated } = useSegmentedIndicator(`${value}\0${items.join("\0")}`);
  return <ToggleGroup ref={rootRef} className={"segmented" + (indicator.ready ? " segmented-ready" : "") + (animated ? " segmented-animated" : "")} type="single" value={value} onValueChange={next => { if (next) onChange(next); }} aria-label={label}>
    {indicator.ready && <span className="segmented-indicator" aria-hidden="true" style={{ transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`, width: `${indicator.width}px`, height: `${indicator.height}px` }} />}
    {items.map(item => <ToggleGroupItem key={item} value={item}>{labels[item] ?? item}</ToggleGroupItem>)}
  </ToggleGroup>;
}

function SortablePresetItem({
  preset,
  canDelete,
  isAnyDragging,
  onRename,
  onDuplicate,
  onDelete,
}: {
  preset: EncodePreset;
  canDelete: boolean;
  isAnyDragging: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: preset.id,
    transition: { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  });
  const horizontal = transform ? { ...transform, y: 0, scaleX: 1, scaleY: 1 } : null;
  return <div
    ref={setNodeRef}
    className={"preset-sortable" + (isDragging ? " dragging" : "")}
    style={{ transform: CSS.Translate.toString(horizontal), transition }}
    {...listeners}
  >
    <ContextMenu>
      <ContextMenuTrigger className="preset-item-trigger">
        <ToggleGroupItem value={preset.id} title={isAnyDragging ? undefined : preset.name}>{preset.name}</ToggleGroupItem>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onRename}><Pencil size={14} />重命名</ContextMenuItem>
        <ContextMenuItem onSelect={onDuplicate}><Copy size={14} />复制配置</ContextMenuItem>
        <ContextMenuItem className="danger" disabled={!canDelete} onSelect={onDelete}><Trash2 size={14} />删除配置</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  </div>;
}

export function PresetBar({ presets, value, onChange, onAdd, onRename, onDuplicate, onDelete, onReorder, label = "压制参数配置" }: {
  presets: readonly EncodePreset[];
  value: string;
  onChange: (id: string) => void;
  onAdd: () => void;
  onRename: (preset: EncodePreset) => void;
  onDuplicate: (preset: EncodePreset) => void;
  onDelete: (preset: EncodePreset) => void;
  onReorder?: (next: EncodePreset[]) => void;
  label?: string;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const { rootRef, indicator, animated } = useSegmentedIndicator(
    `${value}\0${draggingId === null ? "idle" : "drag"}\0${presets.map(preset => `${preset.id}:${preset.name}`).join("\0")}`,
  );
  const onDragStart = ({ active }: DragStartEvent) => setDraggingId(String(active.id));
  const onDragCancel = () => setDraggingId(null);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingId(null);
    if (!over || active.id === over.id || !onReorder) return;
    const from = presets.findIndex(item => item.id === String(active.id));
    const to = presets.findIndex(item => item.id === String(over.id));
    if (from < 0 || to < 0 || from === to) return;
    onReorder(arrayMove([...presets], from, to));
  };
  return <div className="preset-bar">
    <div className="preset-strip" onWheel={event => {
      const node = event.currentTarget;
      if (node.scrollWidth <= node.clientWidth || event.deltaY === 0) return;
      event.preventDefault();
      node.scrollLeft += event.deltaY;
    }}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={onDragCancel}>
        <SortableContext items={presets.map(preset => preset.id)} strategy={horizontalListSortingStrategy}>
          <ToggleGroup ref={rootRef} className={"segmented" + (indicator.ready ? " segmented-ready" : "") + (animated ? " segmented-animated" : "") + (draggingId !== null ? " is-dragging" : "")} type="single" value={value} onValueChange={next => { if (next) onChange(next); }} aria-label={label}>
            {indicator.ready && <span className="segmented-indicator" aria-hidden="true" style={{ transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`, width: `${indicator.width}px`, height: `${indicator.height}px` }} />}
            {presets.map(preset => <SortablePresetItem
              key={preset.id}
              preset={preset}
              canDelete={presets.length > 1}
              isAnyDragging={draggingId !== null}
              onRename={() => onRename(preset)}
              onDuplicate={() => onDuplicate(preset)}
              onDelete={() => onDelete(preset)}
            />)}
          </ToggleGroup>
        </SortableContext>
      </DndContext>
    </div>
    <Button type="button" variant="outline" size="icon" className="preset-add-btn" aria-label="新建参数配置" title="新建参数配置" onClick={onAdd}>
      <Plus size={15} />
    </Button>
  </div>;
}

export function FfmpegPicker({ entries, value, onChange, compact = false, id, ariaLabel = "选择 FFmpeg" }: {
  entries: readonly FfmpegEntry[];
  value: string;
  onChange: (id: string) => void;
  compact?: boolean;
  id?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = value ? entries.find(entry => entry.id === value) : undefined;
  const missing = Boolean(value && !selected);
  const display = !value ? "系统默认 (ffmpeg)" : selected ? (selected.name.trim() || selected.path || "未命名 FFmpeg") : "已移除的 FFmpeg";
  const choose = (next: string) => { onChange(next); setOpen(false); };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button id={id} type="button" variant="outline" role="combobox" aria-label={ariaLabel} aria-expanded={open} title={selected?.path || display} className={cn("ffmpeg-picker-trigger justify-between font-normal", compact && "compact", missing && "missing")}>
        <span className="truncate">{display}</span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
      </Button>
    </PopoverTrigger>
    <PopoverContent className="ffmpeg-popover" align="start">
      <div role="listbox" aria-label="FFmpeg 路径列表" className="ffmpeg-options">
        <button type="button" role="option" aria-selected={value === ""} className={cn("ffmpeg-option", value === "" && "selected")} onClick={() => choose("")}>
          <CheckIcon className={cn("h-4 w-4 shrink-0", value !== "" && "invisible")} />
          <span className="truncate">系统默认 (ffmpeg)</span>
          <span className="ffmpeg-option-path">PATH</span>
        </button>
        {entries.map(entry => {
          const name = entry.name.trim() || "未命名 FFmpeg";
          return <button key={entry.id} type="button" role="option" aria-selected={entry.id === value} title={entry.path || name} className={cn("ffmpeg-option", entry.id === value && "selected")} onClick={() => choose(entry.id)}>
            <CheckIcon className={cn("h-4 w-4 shrink-0", entry.id !== value && "invisible")} />
            <span className="truncate">{name}</span>
            <span className="ffmpeg-option-path truncate">{entry.path || "未设置路径"}</span>
          </button>;
        })}
        {entries.length === 0 && <div className="ffmpeg-options-hint">可在全局设置 → 工具路径配置中添加多个 FFmpeg</div>}
      </div>
    </PopoverContent>
  </Popover>;
}

export function VapourSynthBar({ value, ffmpegPaths, onChange, onBrowseVpy, onOpenSettings }: {
  value: VapourSynthConfig;
  ffmpegPaths: readonly FfmpegEntry[];
  onChange: (patch: Partial<VapourSynthConfig>) => void;
  onBrowseVpy: () => void;
  onOpenSettings: () => void;
}) {
  const trimmed = value.vpy_script.trimEnd();
  const lines = trimmed ? trimmed.split(/\r?\n/).length : 0;
  return <div className="vs-bar param-enter">
    <span className="field-label">VapourSynth</span>
    <div className="vs-bar-controls">
      {value.mode === "inline" ? <button type="button" className="vs-inline-summary" onClick={onOpenSettings} title="点击编辑内联 VPY 脚本">
        <FileCode2 size={14} aria-hidden="true" />
        <span className="truncate">{lines > 0 ? `内联脚本（${lines} 行）` : "内联脚本（未填写）"}</span>
      </button> : <>
        <Input aria-label="VPY 脚本" value={value.vpy_path} onChange={event => onChange({ vpy_path: event.target.value })} placeholder="选择或输入 .vpy 脚本路径（支持 <ep>）" />
        <Button type="button" variant="outline" onClick={onBrowseVpy} title="选择 VPY 脚本"><FolderOpen size={16} />选择文件</Button>
      </>}
      <FfmpegPicker entries={ffmpegPaths} value={value.ffmpeg_id} onChange={ffmpeg_id => onChange({ ffmpeg_id })} compact ariaLabel="VapourSynth FFmpeg" />
      <Button type="button" variant="outline" onClick={onOpenSettings}><SlidersHorizontal size={15} />参数设置</Button>
    </div>
  </div>;
}

const MIN_PARAM_HEIGHT = 60;
const MAX_PARAM_HEIGHT = 260;
const MIN_FILTER_HEIGHT = 40;
const MAX_FILTER_HEIGHT = 180;

function ResizableEditor({
  id, label, value, placeholder, title, height, minHeight, maxHeight, className = "", onChange, onHeightChange,
}: {
  id: string; label: string; value: string; placeholder?: string; title?: string;
  height: number; minHeight: number; maxHeight: number; className?: string;
  onChange: (value: string) => void; onHeightChange?: (height: number) => void;
}) {
  const clamp = (next: number) => Math.max(minHeight, Math.min(maxHeight, Math.round(next)));
  const [dragging, setDragging] = useState(false);
  const resizing = useRef(false);
  const pointerId = useRef<number | null>(null);
  const startY = useRef(0);
  const startHeight = useRef(height);
  const heightChange = useRef(onHeightChange);
  heightChange.current = onHeightChange;

  const beginResize = (event: PointerEvent<HTMLDivElement>, node: HTMLDivElement) => {
    resizing.current = true;
    setDragging(true);
    pointerId.current = event.pointerId;
    startY.current = event.clientY;
    startHeight.current = height;
    node.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };
  const resize = (event: PointerEvent<HTMLDivElement>, node: HTMLDivElement) => {
    if (!resizing.current || pointerId.current !== event.pointerId || !heightChange.current) return;
    heightChange.current(clamp(startHeight.current + event.clientY - startY.current));
    event.preventDefault();
    node.setPointerCapture?.(event.pointerId);
  };
  const endResize = (event: PointerEvent<HTMLDivElement>, node: HTMLDivElement) => {
    if (pointerId.current !== event.pointerId) return;
    node.releasePointerCapture?.(event.pointerId);
    resizing.current = false;
    setDragging(false);
    pointerId.current = null;
  };

  return <div className={`param-editor ${className}${dragging ? " resizing" : ""}`} style={{ "--param-height": `${clamp(height)}px` } as CSSProperties}>
    <Textarea id={id} value={value} placeholder={placeholder} title={title} onChange={event => onChange(event.target.value)} />
    <div className="param-resize-handle" role="separator" aria-label={`调整${label}高度`} title="拖动调整高度" onPointerDown={event => beginResize(event, event.currentTarget)} onPointerMove={event => resize(event, event.currentTarget)} onPointerUp={event => endResize(event, event.currentTarget)} onPointerCancel={event => endResize(event, event.currentTarget)} />
  </div>;
}

export function Parameters({ value, onChange, height, onHeightChange, filterHeight = MIN_FILTER_HEIGHT, onFilterHeightChange, filterPlaceholder }: {
  value: ParamSet; onChange: (patch: Partial<ParamSet>) => void;
  height: number; onHeightChange?: (height: number) => void;
  filterHeight?: number; onFilterHeightChange?: (height: number) => void;
  filterPlaceholder?: string;
}) {
  const id = useId();
  const fields = value.enable_2pass ? ([["pass1", "Pass 1 参数"], ["pass2", "Pass 2 参数"]] as const) : ([["crf", "CRF / 单次参数"]] as const);
  return <div className={`params-grid ${value.enable_2pass ? "two-pass" : ""}`}>
    <div className="param-field filter-field">
      <label className="field-label" htmlFor={`${id}-filter`}>视频滤镜</label>
      <ResizableEditor
        id={`${id}-filter`}
        label="视频滤镜"
        value={value.filter ?? ""}
        placeholder={filterPlaceholder}
        title="直接填写滤镜链（自动包成 -vf &quot;...&quot;），以 -vf / -filter:v / -filter_complex 开头时直接透传；有字幕模式可用 <sub> 指定字幕文件名位置，留空或未写 <sub> 时自动使用 subtitles 滤镜；拖动右下角可调整高度"
        height={filterHeight}
        minHeight={MIN_FILTER_HEIGHT}
        maxHeight={MAX_FILTER_HEIGHT}
        className="filter-editor"
        onChange={filter => onChange({ filter })}
        onHeightChange={onFilterHeightChange}
      />
    </div>
    {fields.map(([key, label]) => <div className="param-field param-enter" key={key}>
      <label className="field-label" htmlFor={`${id}-${key}`}>{label}</label>
      <ResizableEditor
        id={`${id}-${key}`}
        label={label}
        value={value[key]}
        title="拖动右下角调整高度，调整会自动保存"
        height={height}
        minHeight={MIN_PARAM_HEIGHT}
        maxHeight={MAX_PARAM_HEIGHT}
        onChange={text => onChange({ [key]: text })}
        onHeightChange={onHeightChange}
      />
    </div>)}
  </div>;
}
