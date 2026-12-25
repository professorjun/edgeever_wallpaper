export type SourceMode = "auto" | "local" | "bridge";
export type WallpaperType = "video" | "image" | "web" | "scene" | "application" | "unknown";
export type RenderKind = "video" | "image" | "web" | "unsupported";
export type FitMode = "cover" | "contain";
export type WallpaperSourceKind = "local" | "bridge";

export interface WallpaperItem {
  id: string;
  title: string;
  type: WallpaperType;
  renderKind: RenderKind;
  contentRating: string;
  tags: string[];
  source: WallpaperSourceKind;
  mediaFile: string | null;
  previewFile: string | null;
  fileSize: number;
  note: "scene-preview" | "web-needs-bridge" | "no-preview" | "no-media" | null;
  resolvePreviewUrl: () => Promise<string | null>;
  resolveMediaUrl: () => Promise<string | null>;
}

export interface WallpaperSettings {
  sourceMode: SourceMode;
  bridgeUrl: string;
  fitMode: FitMode;
  backdropDim: number;
  backdropBlur: number;
  panelOpacity: number;
  panelBlur: number;
  videoMuted: boolean;
  videoVolume: number;
  videoPlaybackRate: number;
  pauseWhenUnfocused: boolean;
  showMature: boolean;
}

export const DEFAULT_SETTINGS: WallpaperSettings = {
  sourceMode: "auto",
  bridgeUrl: "http://127.0.0.1:41960",
  fitMode: "cover",
  backdropDim: 18,
  backdropBlur: 0,
  panelOpacity: 72,
  panelBlur: 12,
  videoMuted: true,
  videoVolume: 25,
  videoPlaybackRate: 1,
  pauseWhenUnfocused: true,
  showMature: false,
};

export interface ActiveWallpaperRecord {
  id: string;
  title: string;
  type: WallpaperType;
  renderKind: RenderKind;
  source: WallpaperSourceKind;
}

export interface ActiveRenderTarget {
  record: ActiveWallpaperRecord;
  mediaUrl: string;
  previewUrl: string | null;
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function parseNumberSetting(raw: unknown, fallback: number, min: number, max: number): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isFinite(num)) return clamp(fallback, min, max);
  return clamp(Math.round(num), min, max);
}

/**
 * Validates and normalizes the local bridge URL, strictly allowing loopback hosts only
 * (127.0.0.1 or localhost) over HTTP/HTTPS to match manifest networkHosts disclosure.
 */
export function normalizeBridgeUrl(raw: unknown): string {
  const fallback = DEFAULT_SETTINGS.bridgeUrl;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost") return fallback;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return fallback;
  }
}

/* ---------------- EdgeEver Plugin API v2 Contracts ---------------- */

export interface PluginThemeState {
  appearance: "light" | "dark";
  activeThemeId: string | null;
  applied: boolean;
  tokens: Record<string, string>;
}

export interface PluginPanelMountContext {
  close(): void;
}

export type PluginNetworkFetch = (
  input: string,
  init?: RequestInit & { transport?: "direct" | "public" },
) => Promise<Response>;

export interface PluginContext {
  pluginId: string;
  commands: {
    register(command: {
      id: string;
      title: string;
      listed?: boolean;
      menu?: boolean;
      run: () => void | Promise<void>;
    }): () => void;
  };
  settings: {
    get(key: string): Promise<string | number | boolean | null>;
    set(key: string, value: string | number | boolean): Promise<void>;
    remove(key: string): Promise<void>;
  };
  storage?: {
    get<T = unknown>(key: string): Promise<T | null>;
    set<T = unknown>(key: string, value: T): Promise<void>;
    remove(key: string): Promise<void>;
  };
  network?: {
    fetch: PluginNetworkFetch;
  };
  events: {
    on(event: "settings.changed", handler: (payload: { key: string }) => void): () => void;
    on(event: "theme.changed", handler: (payload: PluginThemeState) => void): () => void;
  };
  ui: {
    showNotice(message: string): void;
    theme: {
      get(): PluginThemeState;
    };
    panels: {
      register(panel: {
        id: string;
        title: string;
        purpose: "workflow" | "dashboard" | "preview" | "onboarding";
        presentation?: "dialog" | "fullscreen" | "workspace";
        mount(
          container: HTMLElement,
          ctx: PluginPanelMountContext,
        ): void | (() => void) | Promise<void | (() => void)>;
      }): () => void;
      open(panelId: string): void | Promise<void>;
    };
    sidebar?: {
      registerItem?: (item: {
        id: string;
        label: string;
        icon?: string;
        badge?: string | number;
        onClick: () => void | Promise<void>;
      }) =>
        | { update?: (patch: { active?: boolean; badge?: string | number }) => void; dispose?: () => void }
        | (() => void);
    };
  };
}

export interface EdgeEverPlugin {
  activate(context: PluginContext): void | (() => void) | Promise<void | (() => void)>;
  deactivate?(): void | Promise<void>;
}
