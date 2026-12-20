import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Copy, GripVertical, Play, Square, TextSelect, Trash2, X } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "sonner";
import { DndContext, PointerSensor, KeyboardSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { isDesktop } from "../api";
import { Button } from "./ui/button";
import { Card, CardHeader, CardTitle } from "./ui/card";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "./ui/context-menu";
import type { LogBucket, QueueTask, TaskLogEntry } from "../types";

export type Metrics = { elapsed: string; time: string; speed: string; fps: string; bitrate: string };
export const emptyMetrics = (): Metrics => ({ elapsed: "00:00:00", time: "00:00:00.00", speed: "0.00x", fps: "0", bitrate: "0 kbits/s" });
type Controls = { start: () => void; stop: () => void; running: boolean; canStart: boolean };

export function QueuePanel({ queues, reorder, remove, clear, controls }: {
  queues: QueueTask[]; reorder: (from: string, to: string) => void; remove: (id: string) => void; clear: () => void; controls?: Controls;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [queues.length]);
  return <Card className="queue-panel"><CardHeader><CardTitle>任务队列</CardTitle><div className="panel-actions">
    {controls && <Button onClick={controls.running ? controls.stop : controls.start} disabled={!controls.running && !controls.canStart}>{controls.running ? <><Square size={15} />停止</> : <><Play size={15} />开始</>}</Button>}
    <Button variant="outline" onClick={clear} disabled={queues.some(q => q.status === "running")}><Trash2 size={15} />清空</Button>
  </div></CardHeader><DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => { if (over && active.id !== over.id) reorder(String(active.id), String(over.id)); }} accessibility={{ screenReaderInstructions: { draggable: "按空格拾起任务，用上下方向键调整位置，再按空格放下；按 Escape 取消。" } }}>
    <SortableContext items={queues.map(task => task.id)} strategy={verticalListSortingStrategy}><div className="queue-list" ref={list}>
      {queues.map(task => <SortableTask key={task.id} task={task} remove={remove} />)}
    </div></SortableContext>
  </DndContext></Card>;
}

function SortableTask({ task, remove }: { task: QueueTask; remove: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, disabled: task.status === "running", transition: { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" } });
  return <ContextMenu><ContextMenuTrigger asChild>
      <div ref={setNodeRef} className={"queue-item " + task.status + " pass-" + task.pass + (isDragging ? " dragging" : "")} style={{ transform: CSS.Transform.toString(transform), transition }} onPointerDown={event => listeners?.onPointerDown?.(event)}>
        <div className="queue-main"><button ref={setActivatorNodeRef} {...attributes} {...listeners} className="queue-grip text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" aria-label={"调整任务位置 " + task.description} disabled={task.status === "running"}><GripVertical size={15} /></button><span className="queue-status" /><span>{task.description}</span></div>
        {task.status === "running" && <div className="progress-track" role="progressbar" aria-valuenow={Math.round(task.progress * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: Math.round(task.progress * 100) + "%" }} /></div>}
        <Button variant="ghost" size="icon" className="queue-remove" aria-label="移除任务" disabled={task.status === "running"} onPointerDown={event => event.stopPropagation()} onClick={() => remove(task.id)}><X size={14} /></Button>
      </div>
    </ContextMenuTrigger><ContextMenuContent><ContextMenuItem disabled={task.status === "running"} onSelect={() => remove(task.id)}><Trash2 size={14} />移除任务</ContextMenuItem></ContextMenuContent></ContextMenu>;
}

const LOG_CHUNK_SIZE = 100;
const LogChunk = memo(function LogChunk({ text }: { text: string }) {
  return <pre className="task-log-chunk">{text}</pre>;
});

async function copyClipboardText(text: string) {
  try {
    if (isDesktop()) await writeText(text);
    else await navigator.clipboard.writeText(text);
  } catch (error) {
    toast.error("复制失败：" + String(error));
  }
}

const TaskLogItem = memo(function TaskLogItem({
  entry,
  onToggle,
  onClearTask,
  onClearAll,
}: {
  entry: TaskLogEntry;
  onToggle: (id: string) => void;
  onClearTask: (id: string) => void;
  onClearAll: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const [hasSelection, setHasSelection] = useState(false);

  const chunks = useMemo(() => {
    if (!entry.expanded || entry.lines.length === 0) return [];
    const out: string[] = [];
    for (let i = 0; i < entry.lines.length; i += LOG_CHUNK_SIZE) {
      out.push(entry.lines.slice(i, i + LOG_CHUNK_SIZE).join("\n"));
    }
    return out;
  }, [entry.expanded, entry.lines]);

  useEffect(() => {
    if (!entry.expanded || entry.status !== "running" || !stickToBottomRef.current) return;
    const node = bodyRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entry.expanded, entry.status, entry.lines.length]);

  useEffect(() => {
    if (entry.expanded && entry.status === "running") stickToBottomRef.current = true;
  }, [entry.expanded, entry.status]);

  const statusLabel = entry.status === "running"
    ? "运行中"
    : entry.status === "done"
      ? (entry.duration ? `完成 ${entry.duration}` : "完成")
      : entry.status === "stopped"
        ? "已停止"
        : (entry.duration ? `失败 ${entry.duration}` : "失败");

  const captureSelection = () => {
    const sel = window.getSelection();
    const body = bodyRef.current;
    const next = Boolean(sel && !sel.isCollapsed && body && sel.rangeCount > 0 && body.contains(sel.anchorNode));
    setHasSelection(previous => previous === next ? previous : next);
  };

  const copySelected = async () => {
    const sel = window.getSelection();
    const text = sel ? sel.toString() : "";
    if (text) await copyClipboardText(text);
  };

  const selectAll = () => {
    const body = bodyRef.current;
    if (!body) return;
    const range = document.createRange();
    range.selectNodeContents(body);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  return <ContextMenu modal={false} onOpenChange={open => { if (open) captureSelection(); }}>
    <ContextMenuTrigger asChild onContextMenu={event => event.stopPropagation()}>
      <div className={"task-log-item " + entry.status + (entry.expanded ? " expanded" : "")}>
        <button
          type="button"
          className="task-log-header"
          aria-expanded={entry.expanded}
          onClick={() => onToggle(entry.id)}
          title={entry.title}
        >
          <ChevronRight className={"task-log-chevron" + (entry.expanded ? " expanded" : "")} size={14} aria-hidden="true" />
          <span className={"task-log-dot " + entry.status} aria-hidden="true" />
          <span className="task-log-title">{entry.title}</span>
          <span className="task-log-meta">
            <span className={"task-log-badge " + entry.status}>{statusLabel}</span>
            <span className="task-log-count">{entry.lines.length} 行</span>
          </span>
        </button>
        {entry.expanded && <div
          ref={bodyRef}
          className="task-log-body"
          onScroll={event => {
            const node = event.currentTarget;
            stickToBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
          }}
        >
          {chunks.length > 0
            ? chunks.map((text, index) => <LogChunk key={index} text={text} />)
            : <div className="task-log-body-empty">等待输出…</div>}
        </div>}
      </div>
    </ContextMenuTrigger>
    <ContextMenuContent onCloseAutoFocus={event => event.preventDefault()}>
      <ContextMenuItem disabled={!hasSelection} onSelect={() => void copySelected()}><Copy size={14} />复制<ContextMenuShortcut>Ctrl+C</ContextMenuShortcut></ContextMenuItem>
      <ContextMenuItem disabled={entry.lines.length === 0} onSelect={() => void copyClipboardText(entry.lines.join("\n"))}><Copy size={14} />复制任务日志</ContextMenuItem>
      <ContextMenuItem disabled={!entry.expanded || entry.lines.length === 0} onSelect={selectAll}><TextSelect size={14} />全选</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => onToggle(entry.id)}>{entry.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{entry.expanded ? "收起日志" : "展开日志"}</ContextMenuItem>
      <ContextMenuItem onSelect={() => onClearTask(entry.id)}><Trash2 size={14} />{entry.status === "running" ? "清空当前任务日志" : "移除此任务日志"}</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onClearAll}><Trash2 size={14} />清空日志</ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>;
});

function TaskLogList({ entries, label, onToggle, onClearTask, onClearAll }: {
  entries: readonly TaskLogEntry[];
  label: string;
  onToggle: (id: string) => void;
  onClearTask: (id: string) => void;
  onClearAll: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const lastId = entries[entries.length - 1]?.id;
  useEffect(() => {
    if (listRef.current && lastId) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [lastId]);

  return <ContextMenu modal={false}>
    <ContextMenuTrigger asChild>
      <div ref={listRef} className="task-log-list" role="region" aria-label={label}>
        {entries.length === 0
          ? <div className="task-log-empty">暂无日志</div>
          : entries.map(entry => <TaskLogItem key={entry.id} entry={entry} onToggle={onToggle} onClearTask={onClearTask} onClearAll={onClearAll} />)}
      </div>
    </ContextMenuTrigger>
    <ContextMenuContent onCloseAutoFocus={event => event.preventDefault()}>
      <ContextMenuItem disabled={entries.length === 0} onSelect={onClearAll}><Trash2 size={14} />清空日志</ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>;
}

export function EncodeLogPanel({ metrics, entries, onToggle, onClearTask, onClearAll, controls }: {
  metrics: Metrics;
  entries: readonly TaskLogEntry[];
  onToggle: (id: string) => void;
  onClearTask: (id: string) => void;
  onClearAll: () => void;
  controls: Controls;
}) {
  return <Card className="log-panel encode-log"><CardHeader><CardTitle>执行控制</CardTitle><div className="panel-actions">
    <Button disabled={controls.running || !controls.canStart} onClick={controls.start}><Play size={16} />开始压制</Button>
    <Button variant="outline" disabled={!controls.running} onClick={controls.stop}><Square size={15} />强制终止</Button>
  </div></CardHeader>
    <div className="metrics-row">{[["已用时间", metrics.elapsed], ["视频位置", metrics.time], ["压制速度", metrics.speed], ["FPS", metrics.fps], ["实时码率", metrics.bitrate]].map(([label, value]) => <div className="metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
    <TaskLogList label="压制日志" entries={entries} onToggle={onToggle} onClearTask={onClearTask} onClearAll={onClearAll} />
  </Card>;
}

export function MuxLogPanel({ muxEntries, subsetEntries, onToggle, onClearTask, onClearAll }: {
  muxEntries: readonly TaskLogEntry[];
  subsetEntries: readonly TaskLogEntry[];
  onToggle: (bucket: LogBucket, id: string) => void;
  onClearTask: (bucket: LogBucket, id: string) => void;
  onClearAll: (bucket: LogBucket) => void;
}) {
  return <Card className="log-panel mux-logs">
    <div className="log-section"><CardTitle>混流日志</CardTitle><TaskLogList label="混流日志" entries={muxEntries} onToggle={id => onToggle("mux", id)} onClearTask={id => onClearTask("mux", id)} onClearAll={() => onClearAll("mux")} /></div>
    <div className="log-section"><CardTitle>子集日志</CardTitle><TaskLogList label="子集日志" entries={subsetEntries} onToggle={id => onToggle("subset", id)} onClearTask={id => onClearTask("subset", id)} onClearAll={() => onClearAll("subset")} /></div>
  </Card>;
}
