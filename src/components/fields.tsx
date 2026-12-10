import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { FolderOpen } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Checkbox } from "./ui/checkbox";
import { Label } from "./ui/label";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import type { ParamSet } from "../types";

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

export function Segmented({ items, value, onChange, label }: { items: readonly string[]; value: string; onChange: (value: string) => void; label: string }) {
  const labels: Record<string, string> = { with_sub: "有字幕", no_sub: "无字幕", tray: "最小化到托盘", exit: "直接退出", encode: "压制", mux: "封装" };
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
  }, [value, items.length]);

  useEffect(() => {
    if (!indicator.ready || animated) return;
    const frame = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(frame);
  }, [indicator.ready, animated]);

  return <ToggleGroup ref={rootRef} className={"segmented" + (indicator.ready ? " segmented-ready" : "") + (animated ? " segmented-animated" : "")} type="single" value={value} onValueChange={next => { if (next) onChange(next); }} aria-label={label}>
    {indicator.ready && <span className="segmented-indicator" aria-hidden="true" style={{ transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`, width: `${indicator.width}px`, height: `${indicator.height}px` }} />}
    {items.map(item => <ToggleGroupItem key={item} value={item}>{labels[item] ?? item}</ToggleGroupItem>)}
  </ToggleGroup>;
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
