import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { defaultSettings, emptyParams, newProfile } from "./state";
import { CODECS, HARDWARE, type AppState, type ParamMatrix, type Profile, type ProfileGroup, type Settings, type SystemFont } from "./types";

export const isDesktop = () => "__TAURI_INTERNALS__" in window;
const previewKey = "ffmuxify-preview";
let saveTail: Promise<unknown> = Promise.resolve();
let fontsRequest: Promise<SystemFont[]> | undefined;
let cachedFonts: SystemFont[] | null = null;
type PersistedState = Pick<AppState, "settings" | "profiles" | "profile_order" | "profile_groups" | "profile_group_order">;
// Tauri command arguments use camelCase, independently of the legacy JSON keys.
// Keep this mapping shared by autosave and the final close snapshot.
function stateCommandArgs(state: PersistedState) {
  return {
    settings: state.settings,
    profiles: state.profiles,
    profileOrder: state.profile_order,
    profileGroups: state.profile_groups,
    profileGroupOrder: state.profile_group_order,
  };
}
function normalizeMatrix(matrix?: Partial<ParamMatrix>): ParamMatrix {
  return Object.fromEntries(HARDWARE.map(hardware => [hardware, Object.fromEntries(CODECS.map(codec => [codec, { ...emptyParams(), ...(matrix?.[hardware]?.[codec] ?? {}) }]))]));
}
function normalizeProfileOrder(state: Omit<AppState, "profile_order" | "profile_groups" | "profile_group_order"> & Partial<Pick<AppState, "profile_order" | "profile_groups" | "profile_group_order">>): AppState {
  const profiles = Object.fromEntries(Object.entries(state.profiles ?? {}).map(([name, profile]) => [name, {
    ...profile,
    param_matrix_with_sub: normalizeMatrix(profile.param_matrix_with_sub),
    param_matrix_no_sub: normalizeMatrix(profile.param_matrix_no_sub),
  }])) as Record<string, Profile>;
  const settings: Settings = { ...defaultSettings(), ...state.settings, default_params_matrix: normalizeMatrix(state.settings?.default_params_matrix) };
  const names = Object.keys(profiles);
  const seen = new Set<string>();
  const order = [...(Array.isArray(state.profile_order) ? state.profile_order : []), ...names]
    .filter(name => names.includes(name) && !seen.has(name) && seen.add(name));
  const inputGroups = state.profile_groups && typeof state.profile_groups === "object" ? state.profile_groups : {};
  const groupOrder = [...(Array.isArray(state.profile_group_order) ? state.profile_group_order : []), ...Object.keys(inputGroups)]
    .filter((id, index, values) => values.indexOf(id) === index && !!inputGroups[id]);
  const used = new Set<string>();
  const groups: Record<string, ProfileGroup> = {};
  for (const id of groupOrder) {
    const raw = inputGroups[id];
    if (!raw) continue;
    const members = [...(Array.isArray(raw.profile_order) ? raw.profile_order : [])]
      .filter(name => names.includes(name) && !used.has(name) && (used.add(name), true));
    groups[id] = {
      id,
      name: raw.name?.trim() || "未命名组",
      collapsed: raw.collapsed === true,
      profile_order: members,
    };
  }
  // A profile can only have one owner. Keep the persisted flat order stable;
  // group member order is represented by each group's profile_order array.
  return { ...state, settings, profiles, profile_order: order, profile_groups: groups, profile_group_order: Object.keys(groups) } as AppState;
}
export const api = {
  loadState: async (): Promise<AppState> => {
    if (isDesktop()) return normalizeProfileOrder(await invoke<AppState>("load_state"));
    const stored = localStorage.getItem(previewKey);
    if (stored) {
      const loaded = JSON.parse(stored) as AppState;
      return normalizeProfileOrder({ ...loaded, settings: { ...defaultSettings(), ...loaded.settings } });
    }
    const settings = defaultSettings();
    const query = new URLSearchParams(location.search);
    settings.theme_mode = query.get("theme") === "dark" ? "dark" : "light";
    settings.last_workflow = query.get("view") === "mux" ? "mux" : "encode";
    return { settings, profiles: { "示例配置": newProfile() }, profile_order: ["示例配置"], profile_groups: {}, profile_group_order: [], config_dir: "Browser preview" };
  },
  // Serialize writes so an older edit cannot overwrite a newer one.
  saveState: (settings: Settings, profiles: Record<string, Profile>, profileOrder = Object.keys(profiles), profileGroups: Record<string, ProfileGroup> = {}, profileGroupOrder = Object.keys(profileGroups)): Promise<void> => {
    const snapshot = structuredClone({ settings, profiles, profile_order: profileOrder, profile_groups: profileGroups, profile_group_order: profileGroupOrder });
    const operation = saveTail.catch(() => undefined).then(async () => {
      if (isDesktop()) await invoke("save_state", stateCommandArgs(snapshot));
      else localStorage.setItem(previewKey, JSON.stringify({ ...snapshot, config_dir: "Browser preview" }));
    });
    saveTail = operation;
    return operation;
  },
  flush: () => saveTail,
  cachedFonts: () => cachedFonts,
  listFonts: (): Promise<SystemFont[]> => {
    if (!fontsRequest) {
      fontsRequest = (isDesktop() ? invoke<SystemFont[]>("list_fonts") : Promise.resolve(
        ["Arial", "Consolas", "Microsoft YaHei", "Segoe UI"].map(family => ({ family, display_name: family, aliases: [family] }))
      )).then(fonts => { cachedFonts = fonts; return fonts; })
        .catch(error => { fontsRequest = undefined; throw error; });
    }
    return fontsRequest;
  },
  setTheme: async (dark: boolean) => { if (isDesktop()) await invoke("set_theme", { dark }); },
  frontendReady: async () => { if (isDesktop()) await invoke("frontend_ready"); },
  finishClose: async (exit: boolean, state?: PersistedState) => {
    if (!isDesktop()) return;
    await invoke("finish_close", { exit, ...(state ? stateCommandArgs(state) : {}) });
  },
  runTask: (task: unknown) => isDesktop() ? invoke<string>("run_task", { task }) : Promise.reject("请在桌面客户端运行媒体任务"),
  stopTask: (workflow: "encode" | "mux") => invoke<boolean>("stop_task", { workflow }),
  pickFolder: async () => isDesktop() ? invoke<string | null>("pick_folder") : null,
  pickFile: async () => isDesktop() ? invoke<string | null>("pick_file") : null,
  on: <T,>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> => isDesktop() ? listen<T>(event, e => handler(e.payload)) : Promise.resolve(() => {}),
};
