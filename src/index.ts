/**
 * EdgeEver Wallpaper Engine Background Plugin
 * Pick subscribed Steam Wallpaper Engine items (431960) as live Video, Web, or Image backgrounds.
 */

import { checkBridgeHealth, fetchBridgeWallpapers, type BridgeHealthInfo } from "./bridge-source";
import { LocalWorkshopSource } from "./local-source";
import { mountWallpaperPickerPanel, type PickerPanelState } from "./picker-panel";
import {
  DEFAULT_SETTINGS,
  normalizeBridgeUrl,
  parseNumberSetting,
  type ActiveWallpaperRecord,
  type EdgeEverPlugin,
  type FitMode,
  type PluginContext,
  type SourceMode,
  type WallpaperItem,
  type WallpaperSettings,
} from "./types";
import { WallpaperLayer } from "./wallpaper-layer";

declare const __EE_WE_INLINE_CSS__: string | undefined;

const PLUGIN_ID = "com.edgeever.wallpaper-engine";
const PANEL_ID = "wallpaper-engine-library";
const FALLBACK_STYLE_ID = "ee-we-inline-styles";
const ACTIVE_RECORD_KEY = "active_wallpaper_v1";
const FALLBACK_LS_KEY = "ee_we_active_wallpaper_v1";

function ensureFallbackStyles(pluginId: string): HTMLStyleElement | null {
  if (typeof document === "undefined") return null;
  const hostStyle = document.querySelector(`style[data-edgeever-plugin-style="${pluginId}"]`);
  if (hostStyle) return null;
  const css = typeof __EE_WE_INLINE_CSS__ === "string" ? __EE_WE_INLINE_CSS__ : "";
  if (!css) return null;
  let styleEl = document.getElementById(FALLBACK_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = FALLBACK_STYLE_ID;
    styleEl.dataset.eeWeFallbackStyle = "true";
    (document.head ?? document.documentElement).appendChild(styleEl);
  }
  if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
  return styleEl;
}

async function loadSettings(context: PluginContext): Promise<WallpaperSettings> {
  const [
    sourceMode,
    bridgeUrl,
    fitMode,
    backdropDim,
    backdropBlur,
    panelOpacity,
    panelBlur,
    videoMuted,
    videoVolume,
    videoPlaybackRate,
    pauseWhenUnfocused,
    showMature,
  ] = await Promise.all([
    context.settings.get("source_mode").catch(() => null),
    context.settings.get("bridge_url").catch(() => null),
    context.settings.get("fit_mode").catch(() => null),
    context.settings.get("backdrop_dim").catch(() => null),
    context.settings.get("backdrop_blur").catch(() => null),
    context.settings.get("panel_opacity").catch(() => null),
    context.settings.get("panel_blur").catch(() => null),
    context.settings.get("video_muted").catch(() => null),
    context.settings.get("video_volume").catch(() => null),
    context.settings.get("video_playback_rate").catch(() => null),
    context.settings.get("pause_when_unfocused").catch(() => null),
    context.settings.get("show_mature").catch(() => null),
  ]);

  const parsedRate = Number(videoPlaybackRate);
  const safeRate =
    Number.isFinite(parsedRate) && parsedRate >= 0.5 && parsedRate <= 1.5
      ? parsedRate
      : DEFAULT_SETTINGS.videoPlaybackRate;

  return {
    sourceMode:
      sourceMode === "auto" || sourceMode === "local" || sourceMode === "bridge"
        ? (sourceMode as SourceMode)
        : DEFAULT_SETTINGS.sourceMode,
    bridgeUrl: normalizeBridgeUrl(bridgeUrl),
    fitMode:
      fitMode === "cover" || fitMode === "contain"
        ? (fitMode as FitMode)
        : DEFAULT_SETTINGS.fitMode,
    backdropDim: parseNumberSetting(backdropDim, DEFAULT_SETTINGS.backdropDim, 0, 75),
    backdropBlur: parseNumberSetting(backdropBlur, DEFAULT_SETTINGS.backdropBlur, 0, 24),
    panelOpacity: parseNumberSetting(panelOpacity, DEFAULT_SETTINGS.panelOpacity, 10, 95),
    panelBlur: parseNumberSetting(panelBlur, DEFAULT_SETTINGS.panelBlur, 0, 24),
    videoMuted: typeof videoMuted === "boolean" ? videoMuted : DEFAULT_SETTINGS.videoMuted,
    videoVolume: parseNumberSetting(videoVolume, DEFAULT_SETTINGS.videoVolume, 0, 100),
    videoPlaybackRate: safeRate,
    pauseWhenUnfocused:
      typeof pauseWhenUnfocused === "boolean"
        ? pauseWhenUnfocused
        : DEFAULT_SETTINGS.pauseWhenUnfocused,
    showMature: typeof showMature === "boolean" ? showMature : DEFAULT_SETTINGS.showMature,
  };
}

async function loadActiveRecord(context: PluginContext): Promise<ActiveWallpaperRecord | null> {
  if (context.storage) {
    try {
      const saved = await context.storage.get<ActiveWallpaperRecord>(ACTIVE_RECORD_KEY);
      if (saved && typeof saved.id === "string" && saved.id) return saved;
    } catch {
      // Fallback to localStorage below
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(FALLBACK_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ActiveWallpaperRecord;
        if (parsed && typeof parsed.id === "string" && parsed.id) return parsed;
      }
    } catch {
      // Ignore corrupt storage
    }
  }
  return null;
}

async function saveActiveRecord(
  context: PluginContext,
  record: ActiveWallpaperRecord | null,
): Promise<void> {
  if (context.storage) {
    try {
      if (record) await context.storage.set(ACTIVE_RECORD_KEY, record);
      else await context.storage.remove(ACTIVE_RECORD_KEY);
    } catch {
      // Fall through to localStorage
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      if (record) localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(record));
      else localStorage.removeItem(FALLBACK_LS_KEY);
    } catch {
      // Ignore storage error
    }
  }
}

let activeDispose: (() => void) | null = null;

const plugin: EdgeEverPlugin = {
  async activate(context: PluginContext) {
    if (activeDispose) {
      activeDispose();
      activeDispose = null;
    }

    const fallbackStyleEl = ensureFallbackStyles(PLUGIN_ID);
    let [settings, savedRecord] = await Promise.all([
      loadSettings(context),
      loadActiveRecord(context),
    ]);

    const layer = new WallpaperLayer(document, settings);
    layer.start();

    const localSource = new LocalWorkshopSource();
    let items: WallpaperItem[] = [];
    let activeRecord: ActiveWallpaperRecord | null = savedRecord;
    let activeSource: "bridge" | "local" | "none" = "none";
    let bridgeHealth: BridgeHealthInfo | null = null;
    let loading = false;
    let error: string | null = null;
    let disposed = false;

    const subscribers = new Set<() => void>();
    const notify = () => {
      for (const fn of subscribers) {
        try {
          fn();
        } catch {
          // Ignore subscriber errors
        }
      }
    };

    const getPanelState = (): PickerPanelState => ({
      items,
      activeRecord,
      activeSource,
      bridgeHealth,
      localStatus: localSource.getStatus(),
      loading,
      error,
      paused: layer.isPaused(),
      coexistLiquidGlass: document.documentElement.getAttribute("data-ee-lg-active") === "true",
    });

    const applyWallpaperItem = async (item: WallpaperItem, silent = false) => {
      if (item.renderKind === "unsupported") {
        if (!silent) context.ui.showNotice("该壁纸缺少可显示的媒体或封面文件。");
        return;
      }
      const mediaUrl = await item.resolveMediaUrl();
      if (!mediaUrl) {
        if (!silent) context.ui.showNotice(`无法读取壁纸文件：${item.title}`);
        return;
      }
      const previewUrl = await item.resolvePreviewUrl().catch(() => null);
      const record: ActiveWallpaperRecord = {
        id: item.id,
        title: item.title,
        type: item.type,
        renderKind: item.renderKind,
        source: item.source,
      };
      activeRecord = record;
      layer.setTarget({ record, mediaUrl, previewUrl });
      await saveActiveRecord(context, record);
      if (!silent) {
        if (item.note === "scene-preview") {
          context.ui.showNotice(`已应用「${item.title}」（Scene 壁纸以预览封面展示）`);
        } else if (item.note === "web-needs-bridge") {
          context.ui.showNotice(`已应用「${item.title}」封面图（运行本地桥接可启用网页动态效果）`);
        } else {
          context.ui.showNotice(`已切换壁纸：${item.title}`);
        }
      }
      notify();
    };

    const tryRestoreSavedWallpaper = async () => {
      if (!activeRecord || items.length === 0) return;
      const found = items.find((i) => i.id === activeRecord!.id);
      if (found) {
        await applyWallpaperItem(found, true);
      }
    };

    const loadFromBridge = async (refresh = false, quiet = false): Promise<boolean> => {
      const networkFetch = context.network?.fetch;
      const health = await checkBridgeHealth(networkFetch, settings.bridgeUrl);
      bridgeHealth = health;
      if (!health) {
        if (!quiet) {
          error = !networkFetch
            ? "当前 EdgeEver 环境未授予 network 权限，请直接使用「选择 431960 目录」。"
            : `未检测到本地桥接服务（${settings.bridgeUrl}）。如需使用桥接，请先运行 npm run bridge，或直接点击「选择 431960 目录」。`;
          notify();
        }
        return false;
      }
      loading = true;
      error = null;
      notify();
      try {
        const res = await fetchBridgeWallpapers(networkFetch, settings.bridgeUrl, refresh);
        if (disposed) return false;
        items = res.items;
        activeSource = "bridge";
        await tryRestoreSavedWallpaper();
        return true;
      } catch (err) {
        if (!quiet) {
          error = err instanceof Error ? err.message : "读取本地桥接壁纸库失败。";
        }
        return false;
      } finally {
        loading = false;
        notify();
      }
    };

    const pickLocalDirectory = async () => {
      loading = true;
      error = null;
      notify();
      try {
        const scanned = await localSource.pickDirectory();
        if (disposed) return;
        items = scanned;
        activeSource = "local";
        if (scanned.length === 0) {
          error = "所选目录中未发现 Wallpaper Engine 壁纸（请选择 steamapps/workshop/content/431960 目录）。";
        } else {
          context.ui.showNotice(`已扫描到 ${scanned.length} 个订阅壁纸。`);
          await tryRestoreSavedWallpaper();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          // User cancelled folder dialog
        } else {
          error = err instanceof Error ? err.message : "读取本地目录失败。";
        }
      } finally {
        loading = false;
        notify();
      }
    };

    const importFileList = async (files: FileList) => {
      loading = true;
      error = null;
      notify();
      try {
        const scanned = await localSource.importFromFileList(files);
        if (disposed) return;
        items = scanned;
        activeSource = "local";
        context.ui.showNotice(`已导入 ${scanned.length} 个订阅壁纸。`);
        await tryRestoreSavedWallpaper();
      } catch (err) {
        error = err instanceof Error ? err.message : "导入目录失败。";
      } finally {
        loading = false;
        notify();
      }
    };

    const restoreLocalPermission = async () => {
      loading = true;
      error = null;
      notify();
      try {
        const scanned = await localSource.requestSavedPermission();
        if (disposed) return;
        items = scanned;
        activeSource = "local";
        context.ui.showNotice(`已恢复壁纸目录权限，共 ${scanned.length} 项。`);
        await tryRestoreSavedWallpaper();
      } catch (err) {
        error = err instanceof Error ? err.message : "恢复目录权限失败。";
      } finally {
        loading = false;
        notify();
      }
    };

    const refreshLibrary = async () => {
      if (activeSource === "bridge" || settings.sourceMode === "bridge") {
        await loadFromBridge(true, false);
        return;
      }
      if (activeSource === "local" || localSource.getStatus().hasSavedHandle) {
        loading = true;
        error = null;
        notify();
        try {
          items = await localSource.rescanCurrentHandle();
          activeSource = "local";
          await tryRestoreSavedWallpaper();
        } catch (err) {
          error = err instanceof Error ? err.message : "刷新本地壁纸目录失败。";
        } finally {
          loading = false;
          notify();
        }
        return;
      }
      await loadFromBridge(true, false);
    };

    const randomWallpaper = async () => {
      const candidates = items.filter((i) => i.renderKind !== "unsupported");
      if (candidates.length === 0) {
        context.ui.showNotice("壁纸库为空，请先选择 Wallpaper Engine 目录或启动本地桥接。");
        void context.ui.panels.open(PANEL_ID);
        return;
      }
      const pool =
        candidates.length > 1 && activeRecord
          ? candidates.filter((i) => i.id !== activeRecord!.id)
          : candidates;
      const pick = pool[Math.floor(Math.random() * pool.length)]!;
      await applyWallpaperItem(pick, false);
    };

    const clearWallpaper = async () => {
      activeRecord = null;
      layer.setTarget(null);
      await saveActiveRecord(context, null);
      context.ui.showNotice("已清除 Wallpaper Engine 壁纸。");
      notify();
    };

    let internalSettingWrites = 0;
    const patchSettings = async (patch: Partial<WallpaperSettings>) => {
      const mapping: Array<[keyof WallpaperSettings, string]> = [
        ["sourceMode", "source_mode"],
        ["bridgeUrl", "bridge_url"],
        ["fitMode", "fit_mode"],
        ["backdropDim", "backdrop_dim"],
        ["backdropBlur", "backdrop_blur"],
        ["panelOpacity", "panel_opacity"],
        ["panelBlur", "panel_blur"],
        ["videoMuted", "video_muted"],
        ["videoVolume", "video_volume"],
        ["videoPlaybackRate", "video_playback_rate"],
        ["pauseWhenUnfocused", "pause_when_unfocused"],
        ["showMature", "show_mature"],
      ];
      settings = { ...settings, ...patch };
      layer.updateSettings(settings);
      notify();
      internalSettingWrites++;
      try {
        for (const [prop, key] of mapping) {
          if (patch[prop] !== undefined) {
            const raw = prop === "videoPlaybackRate" ? String(patch[prop]) : patch[prop];
            await context.settings.set(key, raw as string | number | boolean);
          }
        }
      } finally {
        internalSettingWrites = Math.max(0, internalSettingWrites - 1);
      }
    };

    const unwatchSettings = context.events.on("settings.changed", () => {
      if (internalSettingWrites > 0) return;
      void loadSettings(context).then((next) => {
        if (disposed) return;
        settings = next;
        layer.updateSettings(settings);
        notify();
      });
    });

    const unwatchTheme = context.events.on("theme.changed", () => {
      layer.reassert();
      notify();
    });

    const onWindowFocus = () => layer.setWindowFocused(true);
    const onWindowBlur = () => layer.setWindowFocused(false);
    const onVisibilityChange = () => layer.reassert();

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onWindowFocus);
      window.addEventListener("blur", onWindowBlur);
    }
    document.addEventListener("visibilitychange", onVisibilityChange);

    const disposePanel = context.ui.panels.register({
      id: PANEL_ID,
      title: "Wallpaper Engine 壁纸库",
      purpose: "preview",
      presentation: "dialog",
      mount(container) {
        return mountWallpaperPickerPanel(container, {
          context,
          getState: getPanelState,
          getSettings: () => settings,
          onPatchSettings: patchSettings,
          onPreviewSettings: (patch) => {
            settings = { ...settings, ...patch };
            layer.updateSettings(settings);
          },
          onPickLocalDirectory: pickLocalDirectory,
          onImportFileList: importFileList,
          onRestoreLocalPermission: restoreLocalPermission,
          onRefreshBridge: () => loadFromBridge(true, false).then(() => undefined),
          onRefreshLibrary: refreshLibrary,
          onSelectWallpaper: (item) => applyWallpaperItem(item, false),
          onRandomWallpaper: randomWallpaper,
          onTogglePause: () => {
            const paused = layer.toggleManualPause();
            context.ui.showNotice(paused ? "已暂停动态壁纸" : "已恢复动态壁纸");
            notify();
          },
          onClearWallpaper: clearWallpaper,
          subscribe: (fn) => {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
          },
        });
      },
    });

    const disposeOpenCmd = context.commands.register({
      id: "open-wallpaper-library",
      title: "打开 Wallpaper Engine 订阅壁纸库",
      run: () => context.ui.panels.open(PANEL_ID),
    });

    const disposeRandomCmd = context.commands.register({
      id: "random-wallpaper",
      title: "随机切换 Wallpaper Engine 订阅壁纸",
      run: randomWallpaper,
    });

    const disposePauseCmd = context.commands.register({
      id: "toggle-wallpaper-playback",
      title: "暂停 / 恢复动态壁纸播放",
      run: () => {
        const paused = layer.toggleManualPause();
        context.ui.showNotice(paused ? "已暂停动态壁纸" : "已恢复动态壁纸");
        notify();
      },
    });

    const disposeClearCmd = context.commands.register({
      id: "clear-wallpaper",
      title: "清除 Wallpaper Engine 壁纸",
      run: clearWallpaper,
    });

    let disposeSidebar: (() => void) | null = null;
    try {
      const reg = context.ui.sidebar?.registerItem?.({
        id: "wallpaper-engine-library",
        label: "订阅壁纸",
        icon: "image",
        onClick: () => context.ui.panels.open(PANEL_ID),
      });
      if (typeof reg === "function") {
        disposeSidebar = reg;
      } else if (reg && typeof reg.dispose === "function") {
        disposeSidebar = () => reg.dispose?.();
      }
    } catch {
      // Host without sidebar item registration API
    }

    // Background bootstrap: try bridge (in auto/bridge mode), otherwise silently restore saved folder handle.
    void (async () => {
      if (settings.sourceMode === "bridge" || settings.sourceMode === "auto") {
        const connected = await loadFromBridge(false, true);
        if (connected || disposed || settings.sourceMode === "bridge") return;
      }
      const restored = await localSource.trySilentRestore();
      if (disposed) return;
      if (restored) {
        items = restored;
        activeSource = "local";
        await tryRestoreSavedWallpaper();
        notify();
      } else if (localSource.getStatus().needsPermission && activeRecord) {
        context.ui.showNotice(
          `上次使用的壁纸「${activeRecord.title}」需要重新授权目录读取，请打开「订阅壁纸」一键恢复。`,
        );
        notify();
      }
    })();

    const cleanup = () => {
      disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onWindowFocus);
        window.removeEventListener("blur", onWindowBlur);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      subscribers.clear();
      disposeSidebar?.();
      unwatchSettings();
      unwatchTheme();
      disposePanel();
      disposeOpenCmd();
      disposeRandomCmd();
      disposePauseCmd();
      disposeClearCmd();
      layer.dispose();
      localSource.revokeAllUrls();
      fallbackStyleEl?.remove();
      if (activeDispose === cleanup) activeDispose = null;
    };

    activeDispose = cleanup;
    return cleanup;
  },

  deactivate() {
    if (activeDispose) {
      activeDispose();
      activeDispose = null;
    }
  },
};

export default plugin;
