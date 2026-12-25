import {
  normalizeBridgeUrl,
  type PluginNetworkFetch,
  type RenderKind,
  type WallpaperItem,
  type WallpaperType,
} from "./types";

export interface BridgeHealthInfo {
  ok: boolean;
  baseUrl: string;
  workshopDirs: string[];
  count: number;
}

interface RawBridgeWallpaper {
  id: string;
  title: string;
  type: WallpaperType;
  renderKind: RenderKind;
  contentRating?: string;
  tags?: string[];
  mediaFile?: string | null;
  previewFile?: string | null;
  fileSize?: number;
  note?: WallpaperItem["note"];
  previewPath?: string | null;
  mediaPath?: string | null;
}

async function fetchJsonWithTimeout<T>(
  networkFetch: PluginNetworkFetch,
  url: string,
  timeoutMs: number,
): Promise<T> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await networkFetch(url, {
      method: "GET",
      transport: "direct",
      signal: controller?.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Bridge HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBridgeHealth(
  networkFetch: PluginNetworkFetch | undefined,
  rawBridgeUrl: string,
  timeoutMs = 1500,
): Promise<BridgeHealthInfo | null> {
  if (!networkFetch) return null;
  const baseUrl = normalizeBridgeUrl(rawBridgeUrl);
  try {
    const data = await fetchJsonWithTimeout<{
      ok?: boolean;
      service?: string;
      workshopDirs?: string[];
      count?: number;
    }>(networkFetch, `${baseUrl}/health`, timeoutMs);
    if (!data || data.ok !== true || data.service !== "edgeever-wallpaper-engine-bridge") {
      return null;
    }
    return {
      ok: true,
      baseUrl,
      workshopDirs: Array.isArray(data.workshopDirs) ? data.workshopDirs : [],
      count: typeof data.count === "number" ? data.count : 0,
    };
  } catch {
    return null;
  }
}

export async function fetchBridgeWallpapers(
  networkFetch: PluginNetworkFetch | undefined,
  rawBridgeUrl: string,
  refresh = false,
): Promise<{ workshopDirs: string[]; items: WallpaperItem[] }> {
  if (!networkFetch) {
    throw new Error("当前宿主环境未提供 context.network.fetch，无法连接本地桥接服务。");
  }
  const baseUrl = normalizeBridgeUrl(rawBridgeUrl);
  const suffix = refresh ? "?refresh=1" : "";
  const data = await fetchJsonWithTimeout<{
    workshopDirs?: string[];
    wallpapers?: RawBridgeWallpaper[];
  }>(networkFetch, `${baseUrl}/api/wallpapers${suffix}`, 8000);

  const rawList = Array.isArray(data.wallpapers) ? data.wallpapers : [];
  const items: WallpaperItem[] = rawList.map((raw) => {
    const previewUrl =
      raw.previewPath && raw.previewPath.startsWith("/media/")
        ? `${baseUrl}${raw.previewPath}`
        : null;
    const mediaUrl =
      raw.mediaPath && raw.mediaPath.startsWith("/media/") ? `${baseUrl}${raw.mediaPath}` : null;

    return {
      id: raw.id,
      title: raw.title || raw.id,
      type: raw.type || "unknown",
      renderKind: raw.renderKind || "unsupported",
      contentRating: raw.contentRating || "Everyone",
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      source: "bridge",
      mediaFile: raw.mediaFile ?? null,
      previewFile: raw.previewFile ?? null,
      fileSize: typeof raw.fileSize === "number" ? raw.fileSize : 0,
      note: raw.note ?? null,
      resolvePreviewUrl: async () => previewUrl,
      resolveMediaUrl: async () => mediaUrl,
    };
  });

  return {
    workshopDirs: Array.isArray(data.workshopDirs) ? data.workshopDirs : [],
    items,
  };
}
