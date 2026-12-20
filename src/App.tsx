import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Moon, Sun, Settings as SettingsIcon, Plus, Pencil, Trash2, Copy, GripVertical, FolderPlus, ChevronRight, Users } from "lucide-react";
import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, KeyboardSensor, closestCenter, pointerWithin, defaultDropAnimationSideEffects, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent, type DropAnimation } from "@dnd-kit/core";
import { SortableContext, useSortable, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "./components/ui/button";
import { Segmented } from "./components/fields";
import { toast } from "sonner";
import { Toaster } from "./components/ui/sonner";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./components/ui/context-menu";
import { BatchDialog, ConfirmDialog, NameDialog, SettingsDialog, type BatchKind, type BatchTarget } from "./components/dialogs";
import { EncodeWorkspace, MuxWorkspace } from "./components/workspaces";
import { EncodeLogPanel, MuxLogPanel, QueuePanel, emptyMetrics } from "./components/panels";
import { api } from "./api";
import { fontStack } from "./lib/fonts";
import { activePresetOf, duplicateName, isEncode, newProfile } from "./state";
import type { AppState, LogBucket, Profile, ProfileGroup, QueueTask, Settings, TaskLogEntry } from "./types";

type Workflow = "encode" | "mux";
type Output = { id: string; line: string; progress?: number | null; pass?: number };
type Finished = { id: string; success: boolean; stopped: boolean; duration: string };
type Confirmation = { title: string; description: string; action: string; confirm: () => void };
type SidebarLayout = { profile_order: string[]; profile_groups: Record<string, ProfileGroup>; profile_group_order: string[] };
type ActiveSidebarDrag = { kind: "profile"; name: string } | { kind: "group"; id: string };
const workflowOf = (task: QueueTask): Workflow => isEncode(task.type) ? "encode" : "mux";
const nextEpisode = (ep: string) => /^\d+$/.test(ep) ? String(Number(ep) + 1).padStart(ep.length, "0") : ep;
const historyKey = (name: string, ep: string, type: string) => JSON.stringify([name, ep, type]);
const sidebarDropAnimation: DropAnimation = {
  duration: 210,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: "0.45" } } }),
};

const cloneSidebar = (layout: SidebarLayout): SidebarLayout => ({
  profile_order: [...layout.profile_order],
  profile_group_order: [...layout.profile_group_order],
  profile_groups: Object.fromEntries(Object.entries(layout.profile_groups).map(([id, group]) => [id, { ...group, profile_order: [...group.profile_order] }])),
});
const ownerGroupOf = (layout: SidebarLayout, name: string) => layout.profile_group_order.find(id => layout.profile_groups[id]?.profile_order.includes(name)) ?? null;
const ungroupedOf = (layout: SidebarLayout, profiles: Record<string, Profile>) => {
  const grouped = new Set(layout.profile_group_order.flatMap(id => layout.profile_groups[id]?.profile_order ?? []));
  return layout.profile_order.filter(name => profiles[name] && !grouped.has(name));
};
const rebuildCanonicalOrder = (ungrouped: string[], groups: Record<string, ProfileGroup>, groupOrder: string[], profiles: Record<string, Profile>) => {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const name of ungrouped) if (profiles[name] && !seen.has(name)) { seen.add(name); order.push(name); }
  for (const id of groupOrder) {
    for (const name of groups[id]?.profile_order ?? []) if (profiles[name] && !seen.has(name)) { seen.add(name); order.push(name); }
  }
  for (const name of Object.keys(profiles)) if (!seen.has(name)) { seen.add(name); order.push(name); }
  return order;
};
const moveProfileInLayout = (
  layout: SidebarLayout,
  profiles: Record<string, Profile>,
  activeName: string,
  overId: string,
  insertAfter: boolean,
  allowCollapsedGroup: boolean,
): SidebarLayout | null => {
  const sourceGroup = ownerGroupOf(layout, activeName);
  let destGroup: string | null;
  let targetItem: string | null = null;
  if (overId === "ungrouped") destGroup = null;
  else if (overId.startsWith("group-drop:")) destGroup = overId.slice("group-drop:".length);
  else if (overId.startsWith("group-empty:")) destGroup = overId.slice("group-empty:".length);
  else if (overId.startsWith("group:")) destGroup = overId.slice("group:".length);
  else {
    destGroup = ownerGroupOf(layout, overId);
    targetItem = overId;
  }
  if (destGroup && !layout.profile_groups[destGroup]) return null;
  if (destGroup && layout.profile_groups[destGroup].collapsed && !allowCollapsedGroup) return null;

  const next = cloneSidebar(layout);
  const ungrouped = ungroupedOf(next, profiles);

  if (sourceGroup === destGroup) {
    if (!targetItem || targetItem === activeName) return null;
    const list = sourceGroup ? next.profile_groups[sourceGroup].profile_order : ungrouped;
    const from = list.indexOf(activeName);
    const to = list.indexOf(targetItem);
    if (from < 0 || to < 0 || from === to) return null;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    if (sourceGroup) next.profile_groups[sourceGroup].profile_order = list;
    next.profile_order = rebuildCanonicalOrder(ungrouped, next.profile_groups, next.profile_group_order, profiles);
    return next;
  }

  if (sourceGroup) {
    next.profile_groups[sourceGroup].profile_order = next.profile_groups[sourceGroup].profile_order.filter(name => name !== activeName);
  } else {
    const index = ungrouped.indexOf(activeName);
    if (index >= 0) ungrouped.splice(index, 1);
  }

  const destList = destGroup ? next.profile_groups[destGroup].profile_order : ungrouped;
  let insertAt = destList.length;
  if (targetItem) {
    const overIndex = destList.indexOf(targetItem);
    if (overIndex >= 0) insertAt = overIndex + (insertAfter ? 1 : 0);
  } else if (destGroup) {
    if (next.profile_groups[destGroup].collapsed) {
      insertAt = destList.length;
    } else {
      const sourceIndex = sourceGroup ? next.profile_group_order.indexOf(sourceGroup) : -1;
      const destIndex = next.profile_group_order.indexOf(destGroup);
      insertAt = sourceIndex < destIndex ? 0 : destList.length;
    }
  }
  destList.splice(insertAt, 0, activeName);
  if (destGroup) next.profile_groups[destGroup].profile_order = destList;
  next.profile_order = rebuildCanonicalOrder(ungrouped, next.profile_groups, next.profile_group_order, profiles);
  return next;
};

const MAX_LINES_PER_TASK = 10000;
const MAX_LOG_TASKS_PER_BUCKET = 200;
const logBucketOf = (type: QueueTask["type"]): LogBucket => isEncode(type) ? "encode" : type === "subset" ? "subset" : "mux";

function SortableProfile({ name, active, selected, grouped, dragKind, select, rename, duplicate, remove }: { name: string; active: boolean; selected: boolean; grouped?: boolean; dragKind: ActiveSidebarDrag["kind"] | null; select: (event: ReactMouseEvent<HTMLButtonElement>) => void; rename: () => void; duplicate: () => void; remove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: name,
    disabled: dragKind === "group",
    transition: { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  });
  return <ContextMenu><ContextMenuTrigger asChild onContextMenu={event => event.stopPropagation()}>
    <button ref={setNodeRef} {...attributes} {...listeners} className={"profile " + (active ? "active " : "") + (selected ? "selected " : "") + (grouped ? "grouped " : "") + (isDragging ? "dragging" : "")} aria-pressed={active} aria-selected={selected} title={dragKind ? undefined : name} onClick={select} style={{ transform: isDragging ? undefined : CSS.Translate.toString(transform), transition }}>
      <GripVertical className="profile-grip" size={14} aria-hidden="true" /><span>{name}</span>
    </button>
  </ContextMenuTrigger><ContextMenuContent><ContextMenuItem onSelect={rename}><Pencil size={14} />重命名</ContextMenuItem><ContextMenuItem onSelect={duplicate}><Copy size={14} />复制配置</ContextMenuItem><ContextMenuItem className="danger" onSelect={remove}><Trash2 size={14} />删除配置</ContextMenuItem></ContextMenuContent></ContextMenu>;
}

function UngroupedDropZone({ empty, draggingProfile, highlighted, children }: { empty: boolean; draggingProfile: boolean; highlighted: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: "ungrouped", disabled: !draggingProfile });
  const active = highlighted || (draggingProfile && isOver);
  return <div ref={setNodeRef} className={"profile-ungrouped-drop" + (active ? " drop-over" : "") + (draggingProfile && empty ? " empty-active" : "")}>
    {children}
    {draggingProfile && empty && <div className="profile-empty-hint">拖到此处移出分组</div>}
  </div>;
}

function EmptyGroupDropZone({ id, draggingProfile }: { id: string; draggingProfile: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `group-empty:${id}`, disabled: !draggingProfile });
  return <div ref={setNodeRef} className={"profile-empty-hint" + (draggingProfile && isOver ? " drop-over" : "")}>拖入配置到此组</div>;
}

function ProfileGroupRow({ group, dragKind, dropHighlight, rename, remove, toggle, children }: { group: ProfileGroup; dragKind: ActiveSidebarDrag["kind"] | null; dropHighlight: boolean; rename: () => void; remove: () => void; toggle: () => void; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: `group:${group.id}`,
    disabled: dragKind === "profile",
    transition: { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  });
  const { setNodeRef: setDropRef, isOver: isProfileOver } = useDroppable({
    id: `group-drop:${group.id}`,
    disabled: dragKind === "group",
  });
  const highlighted = dropHighlight || (dragKind === "profile" && isProfileOver);
  return <ContextMenu><ContextMenuTrigger asChild>
    <div ref={setNodeRef} className={"profile-group-shell" + (isDragging ? " dragging" : "") + (highlighted ? " drop-over" : "")} style={{ transform: isDragging ? undefined : CSS.Translate.toString(transform), transition }}>
      <div ref={setDropRef} className={"profile-group" + (highlighted ? " drop-over" : "") + (isDragging ? " dragging" : "")}>
        <div className="profile-group-header-wrap">
          <button ref={setActivatorNodeRef} {...attributes} {...listeners} className="profile-group-header" aria-label={group.name} aria-expanded={!group.collapsed} onClick={toggle} title={dragKind ? undefined : group.name}>
            <GripVertical className="profile-group-grip" size={14} aria-hidden="true" />
            <ChevronRight className={"profile-group-chevron" + (!group.collapsed ? " expanded" : "")} size={15} aria-hidden="true" />
            <Users size={14} aria-hidden="true" /><span>{group.name}</span><small>{group.profile_order.length}</small>
          </button>
        </div>
      </div>
      {!group.collapsed && <div className="profile-group-list">
        {children}
        {group.profile_order.length === 0 && <EmptyGroupDropZone id={group.id} draggingProfile={dragKind === "profile"} />}
      </div>}
    </div>
  </ContextMenuTrigger><ContextMenuContent><ContextMenuItem onSelect={rename}><Pencil size={14} />重命名组</ContextMenuItem><ContextMenuItem className="danger" onSelect={remove}><Trash2 size={14} />删除组</ContextMenuItem></ContextMenuContent></ContextMenu>;
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [startupError, setStartupError] = useState("");
  const startupShown = useRef(false);
  const [profileName, setProfileName] = useState("");
  const [tasks, setTasks] = useState<QueueTask[]>([]);
  const [queueMode, setQueueMode] = useState<Record<Workflow, boolean>>({ encode: false, mux: false });
  const [active, setActive] = useState<Record<Workflow, QueueTask | null>>({ encode: null, mux: null });
  const [taskLogs, setTaskLogs] = useState<Record<LogBucket, TaskLogEntry[]>>({ encode: [], mux: [], subset: [] });
  const [metrics, setMetrics] = useState(emptyMetrics);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [batchTarget, setBatchTarget] = useState<BatchTarget | null>(null);
  const [nameDialog, setNameDialog] = useState<{ target: string | null; kind: "profile" | "group" } | null>(null);
  const [selectedProfiles, setSelectedProfiles] = useState<string[]>([]);
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveSidebarDrag | null>(null);
  const [dragPreview, setDragPreview] = useState<SidebarLayout | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [notice, setNotice] = useState("");
  const stateRef = useRef(state);
  const dragPreviewRef = useRef<SidebarLayout | null>(null);
  const activeRef = useRef<Record<Workflow, QueueTask | null>>({ encode: null, mux: null });
  const pendingLogsRef = useRef<Map<string, { bucket: LogBucket; title: string; lines: string[] }>>(new Map());
  const flushLogsTimerRef = useRef<number | null>(null);
  const startedAt = useRef(0);
  const completed = useRef(new Set<string>());
  const closeHandler = useRef<(quit: boolean) => void>(() => {});
  stateRef.current = state;
  dragPreviewRef.current = dragPreview;
  const workflow = state?.settings.last_workflow ?? "encode";
  const dark = state?.settings.theme_mode === "dark";
  const startupSettled = !!state || !!startupError;
  const profile = state?.profiles[profileName];
  const sidebarLayout: SidebarLayout | null = dragPreview ?? (state ? { profile_order: state.profile_order, profile_groups: state.profile_groups, profile_group_order: state.profile_group_order } : null);
  const profileGroups = sidebarLayout ? sidebarLayout.profile_group_order.map(id => sidebarLayout.profile_groups[id]).filter((group): group is ProfileGroup => !!group) : [];
  const groupedNames = new Set(profileGroups.flatMap(group => group.profile_order));
  const profileNames = state && sidebarLayout ? sidebarLayout.profile_order.filter(name => state.profiles[name] && !groupedNames.has(name)) : [];
  const profileSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const running = !!active[workflow];
  const visibleTasks = tasks.filter(task => workflowOf(task) === workflow);

  const flushPendingLogs = useCallback(() => {
    if (flushLogsTimerRef.current !== null) {
      window.clearTimeout(flushLogsTimerRef.current);
      flushLogsTimerRef.current = null;
    }
    if (pendingLogsRef.current.size === 0) return;
    const batch = Array.from(pendingLogsRef.current.entries());
    pendingLogsRef.current.clear();
    setTaskLogs(previous => {
      const next = { ...previous };
      const touched = new Set<LogBucket>();
      for (const [id, item] of batch) {
        if (item.lines.length === 0) continue;
        if (!touched.has(item.bucket)) {
          next[item.bucket] = [...next[item.bucket]];
          touched.add(item.bucket);
        }
        const list = next[item.bucket];
        const index = list.findIndex(entry => entry.id === id);
        if (index >= 0) {
          const existing = list[index];
          const combined = existing.lines.length + item.lines.length > MAX_LINES_PER_TASK
            ? [...existing.lines, ...item.lines].slice(-MAX_LINES_PER_TASK)
            : [...existing.lines, ...item.lines];
          list[index] = { ...existing, lines: combined };
        } else {
          list.push({
            id,
            bucket: item.bucket,
            title: item.title,
            status: "running",
            lines: item.lines.slice(-MAX_LINES_PER_TASK),
            expanded: true,
          });
        }
      }
      return next;
    });
  }, []);

  const queueLogLine = useCallback((task: QueueTask, line: string) => {
    const bucket = logBucketOf(task.type);
    const existing = pendingLogsRef.current.get(task.id);
    if (existing) existing.lines.push(line);
    else pendingLogsRef.current.set(task.id, { bucket, title: task.description, lines: [line] });
    if (flushLogsTimerRef.current === null) {
      flushLogsTimerRef.current = window.setTimeout(flushPendingLogs, 32);
    }
  }, [flushPendingLogs]);

  const startTaskLog = useCallback((task: QueueTask) => {
    const bucket = logBucketOf(task.type);
    pendingLogsRef.current.delete(task.id);
    setTaskLogs(previous => {
      const filtered = previous[bucket].filter(entry => entry.id !== task.id);
      const nextList: TaskLogEntry[] = [
        ...filtered.slice(-(MAX_LOG_TASKS_PER_BUCKET - 1)),
        { id: task.id, bucket, title: task.description, status: "running", lines: [], expanded: true },
      ];
      return { ...previous, [bucket]: nextList };
    });
  }, []);

  const finishTaskLog = useCallback((task: QueueTask, status: TaskLogEntry["status"], finalLine: string, duration?: string) => {
    const bucket = logBucketOf(task.type);
    const pending = pendingLogsRef.current.get(task.id);
    pendingLogsRef.current.delete(task.id);
    const extraLines = pending ? [...pending.lines, finalLine] : [finalLine];
    setTaskLogs(previous => {
      const list = [...previous[bucket]];
      const index = list.findIndex(entry => entry.id === task.id);
      if (index >= 0) {
        const existing = list[index];
        const combined = existing.lines.length + extraLines.length > MAX_LINES_PER_TASK
          ? [...existing.lines, ...extraLines].slice(-MAX_LINES_PER_TASK)
          : [...existing.lines, ...extraLines];
        list[index] = { ...existing, status, duration, lines: combined, expanded: false };
      } else {
        list.push({
          id: task.id,
          bucket,
          title: task.description,
          status,
          duration,
          lines: extraLines.slice(-MAX_LINES_PER_TASK),
          expanded: false,
        });
      }
      return { ...previous, [bucket]: list };
    });
  }, []);

  const toggleTaskLog = useCallback((bucket: LogBucket, id: string) => {
    setTaskLogs(previous => ({
      ...previous,
      [bucket]: previous[bucket].map(entry => entry.id === id ? { ...entry, expanded: !entry.expanded } : entry),
    }));
  }, []);

  const clearTaskLog = useCallback((bucket: LogBucket, id: string) => {
    pendingLogsRef.current.delete(id);
    setTaskLogs(previous => ({
      ...previous,
      [bucket]: previous[bucket].flatMap(entry => {
        if (entry.id !== id) return [entry];
        return entry.status === "running" ? [{ ...entry, lines: [] }] : [];
      }),
    }));
  }, []);

  const clearAllLogs = useCallback((bucket: LogBucket) => {
    for (const [id, item] of pendingLogsRef.current.entries()) {
      if (item.bucket === bucket) pendingLogsRef.current.delete(id);
    }
    setTaskLogs(previous => ({
      ...previous,
      [bucket]: previous[bucket].filter(entry => entry.status === "running").map(entry => ({ ...entry, lines: [] })),
    }));
  }, []);

  useEffect(() => {
    let disposed = false;
    void api.loadState().then(loaded => {
      if (!disposed) { setState(loaded); setProfileName(loaded.profile_order[0] ?? ""); }
    }).catch(error => { if (!disposed) setStartupError("加载配置失败：" + String(error)); });
    const suppressMenu = (event: MouseEvent) => event.preventDefault();
    document.addEventListener("contextmenu", suppressMenu);
    return () => { disposed = true; document.removeEventListener("contextmenu", suppressMenu); };
  }, []);
  useEffect(() => {
    if (!state) return;
    void api.saveState(state.settings, state.profiles, state.profile_order, state.profile_groups, state.profile_group_order).catch(error => setNotice("自动保存失败：" + String(error)));
  }, [state]);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--ui-font", fontStack(state?.settings.font_family));
    document.documentElement.style.setProperty("--log-font", fontStack(state?.settings.font_family, true));
    document.documentElement.dataset.fontRendering = state?.settings.use_native_font_rendering === false ? "software" : "native";
  }, [state?.settings.font_family, state?.settings.use_native_font_rendering]);
  useEffect(() => {
    if (!startupSettled) return;
    let disposed = false;
    let frame = 0;
    let timer = 0;
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    void api.setTheme(dark).catch(error => setNotice("窗口主题切换失败：" + String(error))).then(() => {
      if (disposed || startupShown.current) return;
      const show = () => {
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        if (disposed || startupShown.current) return;
        startupShown.current = true;
        void api.frontendReady().catch(error => {
          startupShown.current = false;
          setStartupError("显示窗口失败：" + String(error));
          setNotice("显示窗口失败：" + String(error));
        });
      };
      // Allow the committed UI and its theme to paint before revealing the native window.
      frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(show); });
      // Hidden WebView2 windows can suspend animation frames; never wait for them forever.
      timer = window.setTimeout(show, 100);
    });
    return () => { disposed = true; window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [dark, startupSettled]);
  useEffect(() => {
    if (!notice) return;
    toast(notice);
    setNotice("");
  }, [notice]);
  useEffect(() => {
    let disposed = false;
    const subscriptions = [
      api.on<Output>("task-output", output => {
        const task = Object.values(activeRef.current).find(item => item?.id === output.id);
        if (!task) return;
        // FFmpeg status still drives metrics/progress, but must not flood the log.
        if (!isEncode(task.type) || !/^\s*(?:frame|size)=.*\btime=/.test(output.line)) queueLogLine(task, output.line);
        if (isEncode(task.type)) {
          const time = output.line.match(/time=\s*(\d+:\d+:\d+\.\d+)/)?.[1];
          const speed = output.line.match(/speed=\s*([\d.]+x)/)?.[1];
          const fps = output.line.match(/fps=\s*([\d.]+)/)?.[1];
          const bitrate = output.line.match(/bitrate=\s*([\d.]+\s*kbits\/s)/)?.[1];
          setMetrics(previous => ({ ...previous, ...(time && { time }), ...(speed && { speed }), ...(fps && { fps }), ...(bitrate && { bitrate }) }));
        }
        if (typeof output.progress === "number") setTasks(previous => previous.map(item => item.id === task.id ? { ...item, progress: output.progress!, pass: output.pass ?? item.pass } : item));
      }),
      api.on<Finished>("task-finished", result => {
        const task = Object.values(activeRef.current).find(item => item?.id === result.id);
        if (!task) return;
        const mode = workflowOf(task);
        const logStatus = result.stopped ? "stopped" : result.success ? "done" : "error";
        const finalLine = result.stopped ? "任务已停止" : (result.success ? "完成，用时 " : "失败，用时 ") + result.duration;
        finishTaskLog(task, logStatus, finalLine, result.stopped ? undefined : result.duration);
        if (result.stopped) {
          setQueueMode(previous => ({ ...previous, [mode]: false }));
          setTasks(previous => isEncode(task.type) ? previous.filter(item => !isEncode(item.type)) : previous.map(item => item.id === task.id ? { ...item, status: "error" } : item));
        } else setTasks(previous => previous.map(item => item.id === task.id ? { ...item, status: result.success ? "done" : "error", progress: result.success ? 1 : item.progress } : item));
        if (result.success && !task.suffix) {
          completed.current.add(historyKey(task.profileName, task.ep, task.type));
          setState(previous => {
            if (!previous) return previous;
            const p = previous.profiles[task.profileName];
            if (!p) return previous;
            const encode = isEncode(task.type);
            if (encode ? !previous.settings.auto_ep_encode : !previous.settings.auto_ep_mux) return previous;
            if (encode && task.type !== "NO_SUB" && !["SC", "TC"].every(kind => completed.current.has(historyKey(task.profileName, task.ep, kind)))) return previous;
            const key = encode ? task.type === "NO_SUB" ? "last_ep_no_sub" : "last_ep" : task.type + "_ep";
            if (p[key] !== task.ep) return previous;
            const next = nextEpisode(task.ep);
            const patch = encode && !previous.settings.ep_not_shared ? { last_ep: next, last_ep_no_sub: next } : { [key]: next };
            return { ...previous, profiles: { ...previous.profiles, [task.profileName]: { ...p, ...patch } } };
          });
        }
        activeRef.current[mode] = null;
        setActive(previous => ({ ...previous, [mode]: null }));
        if (mode === "encode") setMetrics(emptyMetrics());
      }),
      api.on<{ quit: boolean }>("close-requested", event => closeHandler.current(event.quit)),
    ];
    const unlisteners: (() => void)[] = [];
    for (const subscription of subscriptions) void subscription.then(unlisten => disposed ? unlisten() : unlisteners.push(unlisten));
    return () => {
      disposed = true;
      unlisteners.forEach(unlisten => unlisten());
      if (flushLogsTimerRef.current !== null) {
        window.clearTimeout(flushLogsTimerRef.current);
        flushLogsTimerRef.current = null;
      }
    };
  }, [queueLogLine, finishTaskLog]);
  useEffect(() => {
    if (!active.encode) return;
    const timer = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt.current) / 1000);
      setMetrics(previous => ({ ...previous, elapsed: [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(part => String(part).padStart(2, "0")).join(":") }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active.encode?.id]);

  const updateProfile = (patch: Partial<Profile>) => setState(previous => {
    if (!previous?.profiles[profileName]) return previous;
    return { ...previous, profiles: { ...previous.profiles, [profileName]: { ...previous.profiles[profileName], ...patch } } };
  });
  const updateSettings = (patch: Partial<Settings>) => setState(previous => previous && ({ ...previous, settings: { ...previous.settings, ...patch } }));
  const saveSettings = async (settings: Settings) => {
    if (!stateRef.current) return;
    await api.saveState(settings, stateRef.current.profiles, stateRef.current.profile_order, stateRef.current.profile_groups, stateRef.current.profile_group_order);
    updateSettings(settings);
  };
  const closeWindow = async (quit: boolean) => {
    const current = stateRef.current;
    try {
      if (!current) { await api.finishClose(true); return; }
      await api.saveState(current.settings, current.profiles, current.profile_order, current.profile_groups, current.profile_group_order); await api.flush();
      await api.finishClose(quit, {
        settings: current.settings,
        profiles: current.profiles,
        profile_order: current.profile_order,
        profile_groups: current.profile_groups,
        profile_group_order: current.profile_group_order,
      });
    }
    catch (error) { setNotice("关闭前保存失败：" + String(error)); }
  };
  closeHandler.current = quit => {
    const busy = Object.values(activeRef.current).some(Boolean);
    if (quit) {
      if (busy) setConfirmation({ title: "退出程序", description: "任务仍在运行，退出会停止任务并清理未完成的压制文件。", action: "停止并退出", confirm: () => { setConfirmation(null); void closeWindow(true); } });
      else void closeWindow(true);
      return;
    }
    const exit = stateRef.current?.settings.close_behavior === "exit" && !busy;
    void closeWindow(exit);
  };
  const browse = async (key: keyof Profile, file = false) => {
    try {
      const value = file ? await api.pickFile() : await api.pickFolder();
      if (value) updateProfile({ [key]: value });
    } catch (error) { setNotice(String(error)); }
  };
  const makeTask = (type: QueueTask["type"], ep: string, suffix = ""): QueueTask | null => {
    if (!profile || !state) return null;
    if (!ep.trim()) { setNotice("请输入集数"); return null; }
    const p = structuredClone(profile);
    const params = activePresetOf(p);
    const labels = { extract: "提取", subset: "子集", mux: "混流", SC: "SC", TC: "TC", NO_SUB: "NO_SUB" };
    const tag = (isEncode(type) && params.vapoursynth?.enabled ? " [VS]" : "") + (isEncode(type) && params.enable_2pass ? " [2-Pass]" : "");
    if (!suffix) completed.current.delete(historyKey(profileName, ep.trim(), type));
    return { id: crypto.randomUUID(), type, ep: ep.trim(), suffix: suffix.trim(), profileName, profile: p, description: "[" + labels[type] + "] EP" + ep.trim() + (suffix ? " " + suffix : "") + tag + " - " + profileName, status: "pending", progress: 0, pass: 0 };
  };
  const add = (type: QueueTask["type"] | "BOTH", ep: string, suffix = "") => {
    const added = (type === "BOTH" ? ["SC", "TC"] as const : [type]).map(kind => makeTask(kind, ep, suffix)).filter((task): task is QueueTask => task !== null);
    setTasks(previous => [...previous, ...added]);
  };
  const startTask = (task: QueueTask) => {
    const mode = workflowOf(task);
    if (activeRef.current[mode]) return;
    const settings = stateRef.current?.settings;
    const encodePreset = isEncode(task.type) ? activePresetOf(task.profile) : null;
    const ffmpegId = encodePreset?.vapoursynth?.ffmpeg_id ?? "";
    const ffmpegEntry = ffmpegId ? settings?.ffmpeg_paths?.find(item => item.id === ffmpegId) : undefined;
    const launched = {
      ...task,
      profile: {
        ...task.profile,
        mkvmerge_path: settings?.mkvmerge_path ?? "",
        assfontsubset_path: settings?.assfontsubset_path ?? "",
        vspipe_path: settings?.vspipe_path ?? "",
        vs_ffmpeg_path: ffmpegEntry?.path ?? "",
        vs_ffmpeg_name: ffmpegEntry?.name ?? "",
        vs_ffmpeg_missing: Boolean(ffmpegId && !ffmpegEntry),
      },
    };
    activeRef.current[mode] = launched;
    setActive(previous => ({ ...previous, [mode]: launched }));
    startTaskLog(launched);
    if (mode === "encode") {
      startedAt.current = Date.now();
      setMetrics(emptyMetrics());
    }
    setTasks(previous => previous.map(item => item.id === task.id ? { ...item, status: "running", progress: 0 } : item));
    void api.runTask(launched).catch(error => {
      if (activeRef.current[mode]?.id !== task.id) return;
      finishTaskLog(launched, "error", "失败：" + String(error));
      setTasks(previous => previous.map(item => item.id === task.id ? { ...item, status: "error" } : item));
      activeRef.current[mode] = null;
      setActive(previous => ({ ...previous, [mode]: null }));
    });
  };
  useEffect(() => {
    for (const mode of ["encode", "mux"] as const) {
      if (!queueMode[mode] || activeRef.current[mode]) continue;
      const next = tasks.find(task => workflowOf(task) === mode && task.status === "pending");
      if (next) startTask(next);
      else { setQueueMode(previous => ({ ...previous, [mode]: false })); setNotice("队列中的任务已结束"); }
    }
  }, [queueMode, active, tasks]);
  const startDirect = (type: QueueTask["type"], ep: string, suffix = "") => {
    const mode = isEncode(type) ? "encode" : "mux";
    if (activeRef.current[mode]) return;
    const task = makeTask(type, ep, suffix);
    if (!task) return;
    setQueueMode(previous => ({ ...previous, [mode]: false }));
    setTasks(previous => [...previous, task]);
    startTask(task);
  };
  const batch = (episodes: string[], kind: BatchKind, suffix: string) => {
    const kinds = kind === "BOTH" ? ["SC", "TC"] as const : [kind];
    const added = episodes.flatMap(ep => kinds.map(type => makeTask(type, ep, suffix))).filter((task): task is QueueTask => task !== null);
    setTasks(previous => [...previous, ...added]);
    const nextEp = nextEpisode(episodes[episodes.length - 1]);
    if (kind === "extract" || kind === "subset" || kind === "mux") {
      updateProfile({ [`${kind}_ep`]: nextEp });
    } else {
      const epKey = kind === "NO_SUB" ? "last_ep_no_sub" : "last_ep";
      const epPatch = !stateRef.current?.settings.ep_not_shared
        ? { last_ep: nextEp, last_ep_no_sub: nextEp }
        : { [epKey]: nextEp };
      updateProfile(epPatch);
    }
    setBatchTarget(null);
  };
  const stop = () => setConfirmation({ title: "强制终止", description: workflow === "encode" ? "确定停止当前压制任务？未完成的压制输出会被清理，压制队列会被清空。" : "确定停止当前封装任务？", action: "确认终止", confirm: () => { setConfirmation(null); setQueueMode(previous => ({ ...previous, [workflow]: false })); void api.stopTask(workflow).catch(error => setNotice(String(error))); } });
  const remove = (id: string) => setTasks(previous => previous.filter(task => task.id !== id || task.status === "running"));
  const clear = () => { if (!visibleTasks.some(task => task.status === "running")) setTasks(previous => previous.filter(task => workflowOf(task) !== workflow)); };
  const reorder = (from: string, to: string) => setTasks(previous => {
    const next = [...previous], a = next.findIndex(task => task.id === from), b = next.findIndex(task => task.id === to);
    if (a < 0 || b < 0 || next[a].status === "running" || next[b].status === "running") return previous;
    const [item] = next.splice(a, 1); next.splice(b, 0, item); return next;
  });
  const canonicalProfileOrder = (current: AppState, groups = current.profile_groups, groupOrder = current.profile_group_order) => {
    const seen = new Set<string>();
    const order = current.profile_order.filter(name => current.profiles[name] && !seen.has(name) && seen.add(name));
    for (const id of groupOrder) {
      for (const name of groups[id]?.profile_order ?? []) {
        if (current.profiles[name] && !seen.has(name)) { seen.add(name); order.push(name); }
      }
    }
    for (const name of Object.keys(current.profiles)) if (!seen.has(name)) { seen.add(name); order.push(name); }
    return order;
  };
  const sidebarCollision: CollisionDetection = args => {
    const activeId = String(args.active.id);
    if (activeId.startsWith("group:")) {
      const groupsOnly = args.droppableContainers.filter(container => String(container.id).startsWith("group:"));
      const hits = pointerWithin({ ...args, droppableContainers: groupsOnly });
      return hits.length > 0 ? hits : closestCenter({ ...args, droppableContainers: groupsOnly });
    }
    const valid = args.droppableContainers.filter(container => !String(container.id).startsWith("group:"));
    const pointerHits = pointerWithin({ ...args, droppableContainers: valid });
    if (pointerHits.length > 0) {
      const specific = pointerHits.filter(hit => String(hit.id) !== "ungrouped");
      if (specific.length > 0) {
        const specificIds = new Set(specific.map(hit => hit.id));
        return closestCenter({ ...args, droppableContainers: valid.filter(container => specificIds.has(container.id)) });
      }
      return pointerHits;
    }
    const fallback = profileNames.length > 0 ? valid.filter(container => String(container.id) !== "ungrouped") : valid;
    return closestCenter({ ...args, droppableContainers: fallback });
  };
  const onSidebarDragStart = ({ active }: DragStartEvent) => {
    if (!state) return;
    const raw = String(active.id);
    const nextDrag: ActiveSidebarDrag = raw.startsWith("group:") ? { kind: "group", id: raw.slice("group:".length) } : { kind: "profile", name: raw };
    const snapshot = cloneSidebar({ profile_order: state.profile_order, profile_groups: state.profile_groups, profile_group_order: state.profile_group_order });
    setActiveDrag(nextDrag);
    setDragPreview(snapshot);
    dragPreviewRef.current = snapshot;
    setDropTargetId(null);
  };
  const onSidebarDragOver = ({ active, over }: DragOverEvent) => {
    if (!state || !over) { setDropTargetId(null); return; }
    const activeRaw = String(active.id);
    const overRaw = String(over.id);
    if (activeRaw.startsWith("group:")) return;
    const current = dragPreviewRef.current;
    if (!current) return;
    const sourceGroup = ownerGroupOf(current, activeRaw);
    const destGroup = overRaw === "ungrouped" ? null : overRaw.startsWith("group-drop:") ? overRaw.slice("group-drop:".length) : overRaw.startsWith("group-empty:") ? overRaw.slice("group-empty:".length) : ownerGroupOf(current, overRaw);
    if (destGroup && current.profile_groups[destGroup]?.collapsed) {
      setDropTargetId(`group-drop:${destGroup}`);
      return;
    }
    setDropTargetId(overRaw === "ungrouped" || overRaw.startsWith("group-drop:") || overRaw.startsWith("group-empty:") ? overRaw : null);
    if (sourceGroup === destGroup) return;
    const translated = active.rect.current.translated;
    const insertAfter = Boolean(translated && translated.top + translated.height / 2 > over.rect.top + over.rect.height / 2);
    const updated = moveProfileInLayout(current, state.profiles, activeRaw, overRaw, insertAfter, false);
    if (updated) {
      dragPreviewRef.current = updated;
      setDragPreview(updated);
    }
  };
  const onSidebarDragCancel = () => {
    setActiveDrag(null);
    setDragPreview(null);
    dragPreviewRef.current = null;
    setDropTargetId(null);
  };
  const onSidebarDragEnd = ({ active, over }: DragEndEvent) => {
    const preview = dragPreviewRef.current;
    setActiveDrag(null);
    setDragPreview(null);
    dragPreviewRef.current = null;
    setDropTargetId(null);
    if (!state || !over) return;
    const activeRaw = String(active.id);
    const overRaw = String(over.id);
    if (activeRaw.startsWith("group:")) {
      const activeId = activeRaw.slice("group:".length);
      const overId = overRaw.startsWith("group:") ? overRaw.slice("group:".length) : ownerGroupOf(preview ?? state, overRaw);
      if (!overId || activeId === overId) return;
      setState(previous => {
        if (!previous) return previous;
        const order = [...previous.profile_group_order];
        const from = order.indexOf(activeId), target = order.indexOf(overId);
        if (from < 0 || target < 0 || from === target) return previous;
        order.splice(from, 1);
        order.splice(target, 0, activeId);
        return { ...previous, profile_group_order: order, profile_order: canonicalProfileOrder(previous, previous.profile_groups, order) };
      });
      return;
    }
    const base = preview ?? cloneSidebar({ profile_order: state.profile_order, profile_groups: state.profile_groups, profile_group_order: state.profile_group_order });
    const translated = active.rect.current.translated;
    const insertAfter = Boolean(translated && translated.top + translated.height / 2 > over.rect.top + over.rect.height / 2);
    const finalLayout = moveProfileInLayout(base, state.profiles, activeRaw, overRaw, insertAfter, true) ?? base;
    setState(previous => {
      if (!previous) return previous;
      const unchanged = JSON.stringify([previous.profile_order, previous.profile_groups, previous.profile_group_order]) === JSON.stringify([finalLayout.profile_order, finalLayout.profile_groups, finalLayout.profile_group_order]);
      return unchanged ? previous : { ...previous, ...finalLayout };
    });
  };
  const selectProfile = (name: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!state) return;
    const ordered = [...profileNames, ...profileGroups.flatMap(group => group.profile_order)];
    if (event.shiftKey && selectionAnchor && ordered.includes(selectionAnchor)) {
      const a = ordered.indexOf(selectionAnchor), b = ordered.indexOf(name);
      setSelectedProfiles(ordered.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else if (event.ctrlKey || event.metaKey) {
      setSelectedProfiles(previous => previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name]);
      setSelectionAnchor(name);
    } else {
      setSelectedProfiles([name]);
      setSelectionAnchor(name);
    }
    setProfileName(name); setNameDialog(null);
  };
  const submitName = (name: string) => {
    if (!state || !nameDialog) return;
    const target = nameDialog.target;
    if (nameDialog.kind === "group") {
      const orderedProfiles = [...profileNames, ...profileGroups.flatMap(group => group.profile_order)];
      const members = target ? (state.profile_groups[target]?.profile_order ?? []) : orderedProfiles.filter(profileName => selectedProfiles.includes(profileName));
      if (!target && members.length < 2) return;
      const id = target ?? `group-${crypto.randomUUID()}`;
      setState(previous => {
        if (!previous) return previous;
        const groups = Object.fromEntries(Object.entries(previous.profile_groups).map(([groupId, group]) => [groupId, { ...group, profile_order: group.profile_order.filter(profileName => target === groupId || !members.includes(profileName)) }])) as Record<string, ProfileGroup>;
        if (!target) {
          groups[id] = { id, name, collapsed: false, profile_order: members };
        } else {
          groups[id] = { ...groups[id], id, name, profile_order: members };
        }
        let groupOrder = previous.profile_group_order;
        if (!target) {
          // Place a new group where its first selected profile currently sits in
          // the persisted ordering. This keeps group creation from always
          // appending to the end of the group list.
          const firstProfileIndex = Math.min(...members.map(profileName => previous.profile_order.indexOf(profileName)).filter(index => index >= 0));
          const insertion = Number.isFinite(firstProfileIndex)
            ? previous.profile_group_order.findIndex(groupId => {
              const positions = previous.profile_groups[groupId]?.profile_order.map(profileName => previous.profile_order.indexOf(profileName)).filter(index => index >= 0) ?? [];
              return positions.length > 0 && Math.min(...positions) > firstProfileIndex;
            })
            : -1;
          groupOrder = [...previous.profile_group_order];
          groupOrder.splice(insertion < 0 ? groupOrder.length : insertion, 0, id);
        }
        return { ...previous, profile_groups: groups, profile_group_order: groupOrder, profile_order: canonicalProfileOrder(previous, groups, groupOrder) };
      });
      setSelectedProfiles([]); setSelectionAnchor(null); setNameDialog(null); return;
    }
    if (target === null) {
      setState(previous => {
        if (!previous) return previous;
        const profile_order = [...previous.profile_order.filter(item => item !== name), name];
        return { ...previous, profiles: { ...previous.profiles, [name]: newProfile(previous.settings.default_encode_presets) }, profile_order };
      });
    } else {
      const profiles = Object.fromEntries(Object.entries(state.profiles).map(([key, value]) => [key === target ? name : key, value]));
      const profile_order = state.profile_order.map(item => item === target ? name : item);
      const profile_groups = Object.fromEntries(Object.entries(state.profile_groups).map(([id, group]) => [id, { ...group, profile_order: group.profile_order.map(item => item === target ? name : item) }])) as Record<string, ProfileGroup>;
      setState({ ...state, profiles, profile_order, profile_groups });
      setTasks(previous => previous.map(task => task.profileName === target ? { ...task, profileName: name } : task));
      for (const task of Object.values(activeRef.current)) if (task?.profileName === target) task.profileName = name;
      setSelectedProfiles(previous => previous.map(item => item === target ? name : item));
    }
    setProfileName(name); setNameDialog(null);
  };
  const duplicateProfile = (name: string) => {
    if (!state?.profiles[name]) return;
    const copyName = duplicateName(name, Object.keys(state.profiles));
    const copy = structuredClone(state.profiles[name]);
    setState(previous => {
      if (!previous?.profiles[name]) return previous;
      const profiles = { ...previous.profiles, [copyName]: copy };
      const owner = ownerGroupOf(previous, name);
      let profile_groups = previous.profile_groups;
      let profile_order = [...previous.profile_order];
      if (owner && previous.profile_groups[owner]) {
        const members = [...previous.profile_groups[owner].profile_order];
        const idx = members.indexOf(name);
        members.splice(idx >= 0 ? idx + 1 : members.length, 0, copyName);
        profile_groups = { ...previous.profile_groups, [owner]: { ...previous.profile_groups[owner], profile_order: members } };
        const flatIdx = profile_order.indexOf(name);
        profile_order.splice(flatIdx >= 0 ? flatIdx + 1 : profile_order.length, 0, copyName);
        profile_order = canonicalProfileOrder({ ...previous, profiles, profile_order, profile_groups }, profile_groups, previous.profile_group_order);
      } else {
        const flatIdx = profile_order.indexOf(name);
        profile_order.splice(flatIdx >= 0 ? flatIdx + 1 : profile_order.length, 0, copyName);
      }
      return { ...previous, profiles, profile_order, profile_groups };
    });
    setProfileName(copyName);
    setSelectedProfiles([copyName]);
    setSelectionAnchor(copyName);
  };
  const deleteProfile = (name: string) => setConfirmation({ title: "删除配置", description: "确定删除配置「" + name + "」？", action: "删除配置", confirm: () => {
    if (profileName === name) setProfileName([...profileNames, ...profileGroups.flatMap(group => group.profile_order)].find(item => item !== name) ?? "");
    setState(previous => {
      if (!previous) return previous;
      const profiles = { ...previous.profiles }; delete profiles[name];
      const profile_order = previous.profile_order.filter(item => item !== name);
      const profile_groups = Object.fromEntries(Object.entries(previous.profile_groups).map(([id, group]) => [id, { ...group, profile_order: group.profile_order.filter(item => item !== name) }])) as Record<string, ProfileGroup>;
      return { ...previous, profiles, profile_order, profile_groups };
    });
    setSelectedProfiles(previous => previous.filter(item => item !== name));
    setConfirmation(null);
  } });
  const deleteGroup = (id: string) => setConfirmation({ title: "删除组", description: "确定删除这个组？组内配置会移回未分组列表。", action: "删除组", confirm: () => {
    setState(previous => {
      if (!previous || !previous.profile_groups[id]) return previous;
      const profile_groups = { ...previous.profile_groups }; delete profile_groups[id];
      const profile_group_order = previous.profile_group_order.filter(item => item !== id);
      return { ...previous, profile_groups, profile_group_order, profile_order: canonicalProfileOrder(previous, profile_groups, profile_group_order) };
    });
    setConfirmation(null);
  } });
  const controls = { start: () => { if (!activeRef.current[workflow]) setQueueMode(previous => ({ ...previous, [workflow]: true })); }, stop, running, canStart: !running && visibleTasks.some(task => task.status === "pending") };

  if (!state) return <div className="loading"><div className="flex flex-col items-center gap-3">
    <p role={startupError ? "alert" : "status"}>{startupError || "正在加载配置…"}</p>
    {startupError && <Button variant="outline" onClick={() => window.location.reload()}>重新加载</Button>}
  </div></div>;
  return <><div className="app-shell">
    <aside className="sidebar">
      <div className="workflow-tabs"><Segmented items={["encode", "mux"]} value={workflow} onChange={value => updateSettings({ last_workflow: value as Workflow })} label="工作流程" /></div>
      <div className="profile-actions">
        <Button variant="outline" className="new-profile" onClick={() => setNameDialog({ target: null, kind: "profile" })}><Plus size={17} />新建配置</Button>
        <Button variant="outline" className="new-group" aria-label="新建组" disabled={selectedProfiles.length < 2} onClick={() => setNameDialog({ target: null, kind: "group" })}><FolderPlus size={16} />新建组{selectedProfiles.length > 1 ? ` (${selectedProfiles.length})` : ""}</Button>
      </div>
      <DndContext sensors={profileSensors} collisionDetection={sidebarCollision} measuring={{ droppable: { strategy: MeasuringStrategy.Always } }} onDragStart={onSidebarDragStart} onDragOver={onSidebarDragOver} onDragEnd={onSidebarDragEnd} onDragCancel={onSidebarDragCancel} accessibility={{ screenReaderInstructions: { draggable: "按空格拾起配置或组，用上下方向键调整位置，再按空格放下；按 Escape 取消。" } }}>
        <div className={"profile-list" + (activeDrag ? " is-dragging" : "")} aria-label="配置列表">
          <UngroupedDropZone empty={profileNames.length === 0} draggingProfile={activeDrag?.kind === "profile"} highlighted={dropTargetId === "ungrouped"}>
            <SortableContext items={profileNames} strategy={verticalListSortingStrategy}>
              {profileNames.map(name => <SortableProfile key={name} name={name} active={name === profileName} selected={selectedProfiles.includes(name)} dragKind={activeDrag?.kind ?? null} select={event => selectProfile(name, event)} rename={() => setNameDialog({ target: name, kind: "profile" })} duplicate={() => duplicateProfile(name)} remove={() => deleteProfile(name)} />)}
            </SortableContext>
          </UngroupedDropZone>
          <SortableContext items={profileGroups.map(group => `group:${group.id}`)} strategy={verticalListSortingStrategy}>
            {profileGroups.map(group => <SortableContext key={group.id} items={group.profile_order} strategy={verticalListSortingStrategy}>
              <ProfileGroupRow group={group} dragKind={activeDrag?.kind ?? null} dropHighlight={dropTargetId === `group-drop:${group.id}` || dropTargetId === `group-empty:${group.id}`} toggle={() => setState(previous => previous && { ...previous, profile_groups: { ...previous.profile_groups, [group.id]: { ...group, collapsed: !group.collapsed } } })} rename={() => setNameDialog({ target: group.id, kind: "group" })} remove={() => deleteGroup(group.id)}>
                {group.profile_order.filter(name => state.profiles[name]).map(name => <SortableProfile key={name} name={name} grouped active={name === profileName} selected={selectedProfiles.includes(name)} dragKind={activeDrag?.kind ?? null} select={event => selectProfile(name, event)} rename={() => setNameDialog({ target: name, kind: "profile" })} duplicate={() => duplicateProfile(name)} remove={() => deleteProfile(name)} />)}
              </ProfileGroupRow>
            </SortableContext>)}
          </SortableContext>
        </div>
        <DragOverlay style={{ pointerEvents: "none" }} dropAnimation={sidebarDropAnimation}>
          {activeDrag?.kind === "profile" ? <div className={"profile-drag-overlay" + (activeDrag.name === profileName ? " active" : "")}>
            <GripVertical className="profile-grip" size={14} aria-hidden="true" /><span>{activeDrag.name}</span>
          </div> : activeDrag?.kind === "group" && sidebarLayout?.profile_groups[activeDrag.id] ? <div className="group-drag-overlay">
            <GripVertical className="profile-group-grip" size={14} aria-hidden="true" />
            <ChevronRight className={"profile-group-chevron" + (!sidebarLayout.profile_groups[activeDrag.id].collapsed ? " expanded" : "")} size={15} aria-hidden="true" />
            <Users size={14} aria-hidden="true" />
            <span>{sidebarLayout.profile_groups[activeDrag.id].name}</span>
            <small>{sidebarLayout.profile_groups[activeDrag.id].profile_order.length}</small>
          </div> : null}
        </DragOverlay>
      </DndContext>
      <div className="sidebar-bottom"><div className="sidebar-actions">
        <Button variant="outline" size="icon" aria-label="切换主题" title="切换深浅色模式" onClick={() => updateSettings({ theme_mode: dark ? "light" : "dark" })}>{dark ? <Sun size={17} /> : <Moon size={17} />}</Button>
        <Button variant="outline" size="icon" aria-label="全局设置" title="全局设置" onClick={() => setSettingsOpen(true)}><SettingsIcon size={17} /></Button>
      </div></div>
    </aside>
    <main className="main-content">
      {profile ? workflow === "encode" ? <EncodeWorkspace key="encode" profile={profile} update={updateProfile} browse={browse} paramHeights={{ filter: state.settings.param_height_filter ?? 40, crf: state.settings.param_height_crf, twoPass: state.settings.param_height_two_pass }} onParamHeightChange={(key, height) => updateSettings({ [key]: height })} vspipePath={state.settings.vspipe_path} ffmpegPaths={state.settings.ffmpeg_paths} onNotice={setNotice} add={add} batch={subEnabled => setBatchTarget({ kind: "encode", subEnabled })} /> : <MuxWorkspace key="mux" profile={profile} update={updateProfile} browse={browse} paramHeights={{ filter: state.settings.param_height_filter ?? 40, crf: state.settings.param_height_crf, twoPass: state.settings.param_height_two_pass }} onParamHeightChange={(key, height) => updateSettings({ [key]: height })} add={add} start={startDirect} batch={kind => setBatchTarget({ kind })} running={running} /> : <div className="empty-state">从左侧新建配置，开始处理视频。</div>}
      <div className="bottom-grid"><QueuePanel queues={visibleTasks} reorder={reorder} remove={remove} clear={clear} controls={workflow === "mux" ? controls : undefined} />
        {workflow === "encode" ? <EncodeLogPanel metrics={metrics} entries={taskLogs.encode} onToggle={id => toggleTaskLog("encode", id)} onClearTask={id => clearTaskLog("encode", id)} onClearAll={() => clearAllLogs("encode")} controls={controls} /> : <MuxLogPanel muxEntries={taskLogs.mux} subsetEntries={taskLogs.subset} onToggle={toggleTaskLog} onClearTask={clearTaskLog} onClearAll={clearAllLogs} />}
      </div>
    </main>
    {nameDialog && <NameDialog target={nameDialog.target} kind={nameDialog.kind} initialName={nameDialog.kind === "group" && nameDialog.target ? state.profile_groups[nameDialog.target]?.name : undefined} names={nameDialog.kind === "group" ? profileGroups.map(group => group.name) : Object.keys(state.profiles)} close={() => setNameDialog(null)} submit={submitName} />}
    {confirmation && <ConfirmDialog {...confirmation} close={() => setConfirmation(null)} />}
    {batchTarget && <BatchDialog target={batchTarget} close={() => setBatchTarget(null)} submit={batch} />}
    {settingsOpen && <SettingsDialog settings={state.settings} close={() => setSettingsOpen(false)} save={saveSettings} />}
  </div><Toaster theme={dark ? "dark" : "light"} position="bottom-center" closeButton /></>;
}
