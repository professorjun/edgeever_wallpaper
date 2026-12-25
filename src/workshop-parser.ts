import type {
  RenderKind,
  WallpaperItem,
  WallpaperSourceKind,
  WallpaperType,
} from "./types";

const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv", ".ogg", ".mkv"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"]);
const WEB_EXTS = new Set([".html", ".htm"]);

export interface ParsedProjectJson {
  title?: string;
  type?: string;
  file?: string;
  preview?: string;
  tags?: string[];
  contentrating?: string;
  description?: string;
}

export interface ClassifiedWorkshopItem {
  type: WallpaperType;
  renderKind: RenderKind;
  mediaFile: string | null;
  previewFile: string | null;
  note: WallpaperItem["note"];
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function parseProjectJson(rawText: string): ParsedProjectJson {
  if (!rawText || typeof rawText !== "string") return {};
  try {
    const cleaned = rawText.replace(/^\uFEFF/, "").trim();
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" ? (parsed as ParsedProjectJson) : {};
  } catch {
    return {};
  }
}

/**
 * Classifies a Wallpaper Engine item folder using project.json + file listing.
 * - Video & Image work natively in both local folder and bridge modes.
 * - Web (index.html) runs live in bridge mode and falls back to its preview image in pure folder mode.
 * - Scene / Application (.pkg / executable) are proprietary DirectX formats, so we use their preview.gif/jpg.
 */
export function classifyWorkshopFiles(
  project: ParsedProjectJson,
  fileNames: string[],
  sourceKind: WallpaperSourceKind,
): ClassifiedWorkshopItem {
  const rawType = typeof project.type === "string" ? project.type.trim().toLowerCase() : "";
  const declaredFile =
    typeof project.file === "string" ? project.file.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const declaredPreview =
    typeof project.preview === "string"
      ? project.preview.trim().replace(/\\/g, "/").replace(/^\/+/, "")
      : "";

  const lowerLookup = new Map<string, string>();
  for (const name of fileNames) {
    lowerLookup.set(name.toLowerCase(), name);
  }
  const findFile = (candidate: string): string | null => {
    if (!candidate) return null;
    return lowerLookup.get(candidate.toLowerCase()) ?? null;
  };

  const previewFile =
    findFile(declaredPreview) ??
    fileNames.find((f) => /^preview\.(gif|jpg|jpeg|png|webp)$/i.test(f)) ??
    fileNames.find((f) => IMAGE_EXTS.has(extOf(f))) ??
    null;

  const mainFile = findFile(declaredFile);
  const mainExt = mainFile ? extOf(mainFile) : "";

  if (rawType === "video" || VIDEO_EXTS.has(mainExt)) {
    const videoFile =
      (mainFile && VIDEO_EXTS.has(mainExt) ? mainFile : null) ??
      fileNames.find((f) => VIDEO_EXTS.has(extOf(f))) ??
      null;
    if (videoFile) {
      return {
        type: "video",
        renderKind: "video",
        mediaFile: videoFile,
        previewFile,
        note: null,
      };
    }
  }

  if (rawType === "web" || WEB_EXTS.has(mainExt)) {
    const htmlFile =
      (mainFile && WEB_EXTS.has(mainExt) ? mainFile : null) ??
      findFile("index.html") ??
      fileNames.find((f) => WEB_EXTS.has(extOf(f))) ??
      null;
    if (htmlFile && sourceKind === "bridge") {
      return {
        type: "web",
        renderKind: "web",
        mediaFile: htmlFile,
        previewFile,
        note: null,
      };
    }
    return {
      type: "web",
      renderKind: previewFile ? "image" : "unsupported",
      mediaFile: previewFile,
      previewFile,
      note: "web-needs-bridge",
    };
  }

  if (mainFile && IMAGE_EXTS.has(mainExt)) {
    return {
      type: "image",
      renderKind: "image",
      mediaFile: mainFile,
      previewFile: previewFile ?? mainFile,
      note: null,
    };
  }

  if (rawType === "scene" || rawType === "application") {
    return {
      type: rawType === "application" ? "application" : "scene",
      renderKind: previewFile ? "image" : "unsupported",
      mediaFile: previewFile,
      previewFile,
      note: previewFile ? "scene-preview" : "no-preview",
    };
  }

  const fallbackVideo = fileNames.find((f) => VIDEO_EXTS.has(extOf(f)));
  if (fallbackVideo) {
    return {
      type: "video",
      renderKind: "video",
      mediaFile: fallbackVideo,
      previewFile,
      note: null,
    };
  }

  if (previewFile) {
    return {
      type: "image",
      renderKind: "image",
      mediaFile: previewFile,
      previewFile,
      note: null,
    };
  }

  return {
    type: "unknown",
    renderKind: "unsupported",
    mediaFile: null,
    previewFile: null,
    note: "no-media",
  };
}

export type TypeFilter = "all" | "video" | "web" | "image" | "scene";

export interface WallpaperFilterOptions {
  query: string;
  typeFilter: TypeFilter;
  showMature: boolean;
}

export function isMatureRating(rating: string): boolean {
  const norm = rating.trim().toLowerCase();
  return norm === "mature" || norm === "adult" || norm === "r18";
}

export function filterWallpapers(
  items: WallpaperItem[],
  opts: WallpaperFilterOptions,
): WallpaperItem[] {
  const q = opts.query.trim().toLowerCase();
  return items.filter((item) => {
    if (!opts.showMature && isMatureRating(item.contentRating)) {
      return false;
    }
    if (opts.typeFilter !== "all") {
      if (opts.typeFilter === "scene") {
        if (item.type !== "scene" && item.type !== "application") return false;
      } else if (item.type !== opts.typeFilter) {
        return false;
      }
    }
    if (q) {
      const hay = `${item.title} ${item.id} ${item.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function formatWallpaperBadge(item: Pick<WallpaperItem, "type" | "renderKind" | "note">): string {
  if (item.renderKind === "video") return "动态视频";
  if (item.renderKind === "web") return "网页动态";
  if (item.type === "web" && item.note === "web-needs-bridge") return "网页 · 封面图";
  if (item.type === "scene" || item.type === "application") return "场景 · 封面图";
  if (item.renderKind === "image") return "静态图片";
  return "不支持";
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
