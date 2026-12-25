/* EdgeEver Wallpaper Engine Background Plugin (MIT License) */

// src/types.ts
var DEFAULT_SETTINGS = {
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
  showMature: false
};
function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}
function parseNumberSetting(raw, fallback, min, max) {
  const num = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(num)) return clamp(fallback, min, max);
  return clamp(Math.round(num), min, max);
}
function normalizeBridgeUrl(raw) {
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

// src/bridge-source.ts
async function fetchJsonWithTimeout(networkFetch, url, timeoutMs) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await networkFetch(url, {
      method: "GET",
      transport: "direct",
      signal: controller?.signal,
      cache: "no-store"
    });
    if (!res.ok) {
      throw new Error(`Bridge HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}
async function checkBridgeHealth(networkFetch, rawBridgeUrl, timeoutMs = 1500) {
  if (!networkFetch) return null;
  const baseUrl = normalizeBridgeUrl(rawBridgeUrl);
  try {
    const data = await fetchJsonWithTimeout(networkFetch, `${baseUrl}/health`, timeoutMs);
    if (!data || data.ok !== true || data.service !== "edgeever-wallpaper-engine-bridge") {
      return null;
    }
    return {
      ok: true,
      baseUrl,
      workshopDirs: Array.isArray(data.workshopDirs) ? data.workshopDirs : [],
      count: typeof data.count === "number" ? data.count : 0
    };
  } catch {
    return null;
  }
}
async function fetchBridgeWallpapers(networkFetch, rawBridgeUrl, refresh = false) {
  if (!networkFetch) {
    throw new Error("\u5F53\u524D\u5BBF\u4E3B\u73AF\u5883\u672A\u63D0\u4F9B context.network.fetch\uFF0C\u65E0\u6CD5\u8FDE\u63A5\u672C\u5730\u6865\u63A5\u670D\u52A1\u3002");
  }
  const baseUrl = normalizeBridgeUrl(rawBridgeUrl);
  const suffix = refresh ? "?refresh=1" : "";
  const data = await fetchJsonWithTimeout(networkFetch, `${baseUrl}/api/wallpapers${suffix}`, 8e3);
  const rawList = Array.isArray(data.wallpapers) ? data.wallpapers : [];
  const items = rawList.map((raw) => {
    const previewUrl = raw.previewPath && raw.previewPath.startsWith("/media/") ? `${baseUrl}${raw.previewPath}` : null;
    const mediaUrl = raw.mediaPath && raw.mediaPath.startsWith("/media/") ? `${baseUrl}${raw.mediaPath}` : null;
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
      resolveMediaUrl: async () => mediaUrl
    };
  });
  return {
    workshopDirs: Array.isArray(data.workshopDirs) ? data.workshopDirs : [],
    items
  };
}

// src/workshop-parser.ts
var VIDEO_EXTS = /* @__PURE__ */ new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv", ".ogg", ".mkv"]);
var IMAGE_EXTS = /* @__PURE__ */ new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"]);
var WEB_EXTS = /* @__PURE__ */ new Set([".html", ".htm"]);
function extOf(name) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}
function parseProjectJson(rawText) {
  if (!rawText || typeof rawText !== "string") return {};
  try {
    const cleaned = rawText.replace(/^\uFEFF/, "").trim();
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function classifyWorkshopFiles(project, fileNames, sourceKind) {
  const rawType = typeof project.type === "string" ? project.type.trim().toLowerCase() : "";
  const declaredFile = typeof project.file === "string" ? project.file.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const declaredPreview = typeof project.preview === "string" ? project.preview.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const lowerLookup = /* @__PURE__ */ new Map();
  for (const name of fileNames) {
    lowerLookup.set(name.toLowerCase(), name);
  }
  const findFile = (candidate) => {
    if (!candidate) return null;
    return lowerLookup.get(candidate.toLowerCase()) ?? null;
  };
  const previewFile = findFile(declaredPreview) ?? fileNames.find((f) => /^preview\.(gif|jpg|jpeg|png|webp)$/i.test(f)) ?? fileNames.find((f) => IMAGE_EXTS.has(extOf(f))) ?? null;
  const mainFile = findFile(declaredFile);
  const mainExt = mainFile ? extOf(mainFile) : "";
  if (rawType === "video" || VIDEO_EXTS.has(mainExt)) {
    const videoFile = (mainFile && VIDEO_EXTS.has(mainExt) ? mainFile : null) ?? fileNames.find((f) => VIDEO_EXTS.has(extOf(f))) ?? null;
    if (videoFile) {
      return {
        type: "video",
        renderKind: "video",
        mediaFile: videoFile,
        previewFile,
        note: null
      };
    }
  }
  if (rawType === "web" || WEB_EXTS.has(mainExt)) {
    const htmlFile = (mainFile && WEB_EXTS.has(mainExt) ? mainFile : null) ?? findFile("index.html") ?? fileNames.find((f) => WEB_EXTS.has(extOf(f))) ?? null;
    if (htmlFile && sourceKind === "bridge") {
      return {
        type: "web",
        renderKind: "web",
        mediaFile: htmlFile,
        previewFile,
        note: null
      };
    }
    return {
      type: "web",
      renderKind: previewFile ? "image" : "unsupported",
      mediaFile: previewFile,
      previewFile,
      note: "web-needs-bridge"
    };
  }
  if (mainFile && IMAGE_EXTS.has(mainExt)) {
    return {
      type: "image",
      renderKind: "image",
      mediaFile: mainFile,
      previewFile: previewFile ?? mainFile,
      note: null
    };
  }
  if (rawType === "scene" || rawType === "application") {
    return {
      type: rawType === "application" ? "application" : "scene",
      renderKind: previewFile ? "image" : "unsupported",
      mediaFile: previewFile,
      previewFile,
      note: previewFile ? "scene-preview" : "no-preview"
    };
  }
  const fallbackVideo = fileNames.find((f) => VIDEO_EXTS.has(extOf(f)));
  if (fallbackVideo) {
    return {
      type: "video",
      renderKind: "video",
      mediaFile: fallbackVideo,
      previewFile,
      note: null
    };
  }
  if (previewFile) {
    return {
      type: "image",
      renderKind: "image",
      mediaFile: previewFile,
      previewFile,
      note: null
    };
  }
  return {
    type: "unknown",
    renderKind: "unsupported",
    mediaFile: null,
    previewFile: null,
    note: "no-media"
  };
}
function isMatureRating(rating) {
  const norm = rating.trim().toLowerCase();
  return norm === "mature" || norm === "adult" || norm === "r18";
}
function filterWallpapers(items, opts) {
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
function formatWallpaperBadge(item) {
  if (item.renderKind === "video") return "\u52A8\u6001\u89C6\u9891";
  if (item.renderKind === "web") return "\u7F51\u9875\u52A8\u6001";
  if (item.type === "web" && item.note === "web-needs-bridge") return "\u7F51\u9875 \xB7 \u5C01\u9762\u56FE";
  if (item.type === "scene" || item.type === "application") return "\u573A\u666F \xB7 \u5C01\u9762\u56FE";
  if (item.renderKind === "image") return "\u9759\u6001\u56FE\u7247";
  return "\u4E0D\u652F\u6301";
}
function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// src/local-source.ts
var IDB_NAME = "ee_wallpaper_engine_handles_v1";
var IDB_STORE = "handles";
var IDB_DIR_KEY = "workshop_dir";
function openHandleDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
async function saveSavedDirHandle(handle) {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(handle, IDB_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
async function loadSavedDirHandle() {
  const db = await openHandleDb();
  if (!db) return null;
  const handle = await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_DIR_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return handle;
}
async function clearSavedDirHandle() {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(IDB_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
function supportsDirectoryPicker() {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}
var LocalWorkshopSource = class {
  dirHandle = null;
  directoryName = null;
  needsPermission = false;
  objectUrls = /* @__PURE__ */ new Map();
  getStatus() {
    return {
      hasSavedHandle: this.dirHandle !== null,
      needsPermission: this.needsPermission,
      directoryName: this.directoryName
    };
  }
  cacheObjectUrl(cacheKey, file) {
    const existing = this.objectUrls.get(cacheKey);
    if (existing) return existing;
    const url = URL.createObjectURL(file);
    this.objectUrls.set(cacheKey, url);
    return url;
  }
  revokeAllUrls() {
    for (const url of this.objectUrls.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {
      }
    }
    this.objectUrls.clear();
  }
  /**
   * Attempts silent restore from IndexedDB without requiring a user gesture.
   */
  async trySilentRestore() {
    const saved = await loadSavedDirHandle();
    if (!saved) return null;
    this.dirHandle = saved;
    this.directoryName = saved.name || "431960";
    try {
      const perm = saved.queryPermission ? await saved.queryPermission({ mode: "read" }) : "granted";
      if (perm === "granted") {
        this.needsPermission = false;
        return await this.scanDirectoryHandle(saved);
      }
      this.needsPermission = true;
      return null;
    } catch {
      this.needsPermission = true;
      return null;
    }
  }
  /**
   * Must be called inside a user click gesture when needsPermission is true.
   */
  async requestSavedPermission() {
    if (!this.dirHandle) {
      throw new Error("\u5C1A\u672A\u5173\u8054\u672C\u5730\u58C1\u7EB8\u76EE\u5F55\uFF0C\u8BF7\u70B9\u51FB\u300C\u9009\u62E9\u58C1\u7EB8\u76EE\u5F55\u300D\u3002");
    }
    const perm = this.dirHandle.requestPermission ? await this.dirHandle.requestPermission({ mode: "read" }) : "granted";
    if (perm !== "granted") {
      throw new Error("\u6D4F\u89C8\u5668\u672A\u6388\u4E88\u76EE\u5F55\u8BFB\u53D6\u6743\u9650\uFF0C\u8BF7\u91CD\u8BD5\u3002");
    }
    this.needsPermission = false;
    return await this.scanDirectoryHandle(this.dirHandle);
  }
  async pickDirectory() {
    const picker = window.showDirectoryPicker;
    if (typeof picker !== "function") {
      throw new Error("\u5F53\u524D\u6D4F\u89C8\u5668\u4E0D\u652F\u6301\u76EE\u5F55\u9009\u62E9\u5668\uFF0C\u8BF7\u4F7F\u7528\u517C\u5BB9\u6587\u4EF6\u5BFC\u5165\u3002");
    }
    const handle = await picker({ id: "edgeever-wallpaper-engine", mode: "read" });
    this.dirHandle = handle;
    this.directoryName = handle.name || "431960";
    this.needsPermission = false;
    await saveSavedDirHandle(handle);
    return await this.scanDirectoryHandle(handle);
  }
  async rescanCurrentHandle() {
    if (!this.dirHandle) return [];
    if (this.needsPermission) {
      return await this.requestSavedPermission();
    }
    return await this.scanDirectoryHandle(this.dirHandle);
  }
  async clearSavedDirectory() {
    this.dirHandle = null;
    this.directoryName = null;
    this.needsPermission = false;
    this.revokeAllUrls();
    await clearSavedDirHandle();
  }
  /**
   * Fallback importer for browsers without File System Access API (`<input webkitdirectory>`).
   */
  async importFromFileList(files) {
    this.revokeAllUrls();
    const list = Array.from(files);
    if (list.length === 0) return [];
    const groups = /* @__PURE__ */ new Map();
    let rootLabel = "\u5DF2\u5BFC\u5165\u76EE\u5F55";
    for (const file of list) {
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.replace(/\\/g, "/").split("/").filter(Boolean);
      if (parts.length >= 3) {
        rootLabel = parts[0];
        const folderId = parts[1];
        const innerName = parts.slice(2).join("/");
        if (!groups.has(folderId)) groups.set(folderId, /* @__PURE__ */ new Map());
        groups.get(folderId).set(innerName, file);
      } else if (parts.length === 2) {
        rootLabel = parts[0];
        const folderId = parts[0];
        const innerName = parts[1];
        if (!groups.has(folderId)) groups.set(folderId, /* @__PURE__ */ new Map());
        groups.get(folderId).set(innerName, file);
      } else {
        const folderId = "single";
        if (!groups.has(folderId)) groups.set(folderId, /* @__PURE__ */ new Map());
        groups.get(folderId).set(file.name, file);
      }
    }
    this.directoryName = rootLabel;
    this.needsPermission = false;
    const items = [];
    for (const [id, fileMap] of groups.entries()) {
      const topFiles = Array.from(fileMap.keys()).filter((name) => !name.includes("/"));
      const projectKey = topFiles.find((n) => n.toLowerCase() === "project.json");
      let project = {};
      if (projectKey) {
        try {
          project = parseProjectJson(await fileMap.get(projectKey).text());
        } catch {
          project = {};
        }
      }
      const classified = classifyWorkshopFiles(project, topFiles, "local");
      if (!classified.mediaFile && !classified.previewFile) continue;
      const mediaFileObj = classified.mediaFile ? fileMap.get(classified.mediaFile) ?? null : null;
      const previewFileObj = classified.previewFile ? fileMap.get(classified.previewFile) ?? null : null;
      const parsedProject = project;
      items.push({
        id,
        title: parsedProject.title?.trim() || id,
        type: classified.type,
        renderKind: classified.renderKind,
        contentRating: parsedProject.contentrating?.trim() || "Everyone",
        tags: Array.isArray(parsedProject.tags) ? parsedProject.tags.filter((t) => typeof t === "string" && Boolean(t.trim())) : [],
        source: "local",
        mediaFile: classified.mediaFile,
        previewFile: classified.previewFile,
        fileSize: mediaFileObj?.size ?? 0,
        note: classified.note,
        resolvePreviewUrl: async () => previewFileObj ? this.cacheObjectUrl(`preview:${id}`, previewFileObj) : null,
        resolveMediaUrl: async () => mediaFileObj ? this.cacheObjectUrl(`media:${id}`, mediaFileObj) : null
      });
    }
    items.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return items;
  }
  async scanDirectoryHandle(root) {
    this.revokeAllUrls();
    const rootFiles = /* @__PURE__ */ new Map();
    const subDirs = [];
    for await (const [name, handle] of root.entries()) {
      if (handle.kind === "file") {
        rootFiles.set(name, handle);
      } else if (handle.kind === "directory") {
        subDirs.push([name, handle]);
      }
    }
    const items = [];
    if (Array.from(rootFiles.keys()).some((k) => k.toLowerCase() === "project.json")) {
      const single = await this.buildItemFromHandles(root.name || "wallpaper", rootFiles);
      if (single) items.push(single);
      return items;
    }
    for (const [id, dirHandle] of subDirs) {
      const fileHandles = /* @__PURE__ */ new Map();
      try {
        for await (const [name, child] of dirHandle.entries()) {
          if (child.kind === "file") fileHandles.set(name, child);
        }
      } catch {
        continue;
      }
      const item = await this.buildItemFromHandles(id, fileHandles);
      if (item) items.push(item);
    }
    items.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return items;
  }
  async buildItemFromHandles(id, fileHandles) {
    const fileNames = Array.from(fileHandles.keys());
    const projectKey = fileNames.find((n) => n.toLowerCase() === "project.json");
    let project = {};
    if (projectKey) {
      try {
        const f = await fileHandles.get(projectKey).getFile();
        project = parseProjectJson(await f.text());
      } catch {
        project = {};
      }
    }
    const classified = classifyWorkshopFiles(project, fileNames, "local");
    if (!classified.mediaFile && !classified.previewFile) return null;
    const previewHandle = classified.previewFile ? fileHandles.get(classified.previewFile) ?? null : null;
    const mediaHandle = classified.mediaFile ? fileHandles.get(classified.mediaFile) ?? null : null;
    let fileSize = 0;
    if (mediaHandle) {
      try {
        const f = await mediaHandle.getFile();
        fileSize = f.size;
      } catch {
        fileSize = 0;
      }
    }
    return {
      id,
      title: project.title?.trim() || id,
      type: classified.type,
      renderKind: classified.renderKind,
      contentRating: project.contentrating?.trim() || "Everyone",
      tags: Array.isArray(project.tags) ? project.tags.filter((t) => typeof t === "string" && Boolean(t.trim())) : [],
      source: "local",
      mediaFile: classified.mediaFile,
      previewFile: classified.previewFile,
      fileSize,
      note: classified.note,
      resolvePreviewUrl: async () => {
        if (!previewHandle) return null;
        const cached = this.objectUrls.get(`preview:${id}`);
        if (cached) return cached;
        const file = await previewHandle.getFile();
        return this.cacheObjectUrl(`preview:${id}`, file);
      },
      resolveMediaUrl: async () => {
        if (!mediaHandle) return null;
        const cached = this.objectUrls.get(`media:${id}`);
        if (cached) return cached;
        const file = await mediaHandle.getFile();
        return this.cacheObjectUrl(`media:${id}`, file);
      }
    };
  }
};

// src/picker-panel.ts
function escapeHtml(raw) {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
var FILTER_TABS = [
  { id: "all", label: "\u5168\u90E8" },
  { id: "video", label: "\u52A8\u6001\u89C6\u9891" },
  { id: "web", label: "\u7F51\u9875\u52A8\u6001" },
  { id: "image", label: "\u9759\u6001\u56FE\u7247" },
  { id: "scene", label: "\u573A\u666F\u5C01\u9762" }
];
function mountWallpaperPickerPanel(container, deps) {
  let query = "";
  let typeFilter = "all";
  let lastGridSignature = "";
  container.classList.add("ee-we-panel-root");
  container.innerHTML = `
    <div class="ee-we-panel">
      <header class="ee-we-header">
        <div class="ee-we-header__main">
          <h2 class="ee-we-title">Wallpaper Engine \u8BA2\u9605\u58C1\u7EB8\u5E93</h2>
          <p class="ee-we-subtitle">
            \u4ECE\u672C\u5730 Steam \u8BA2\u9605\u76EE\u5F55\uFF08431960\uFF09\u9009\u62E9\u52A8\u6001\u89C6\u9891\u3001\u7F51\u9875\u6216\u5C01\u9762\u58C1\u7EB8\u3002\u652F\u6301\u7EAF\u6D4F\u89C8\u5668\u9009\u76EE\u5F55\uFF0C\u6216\u914D\u5408\u53EF\u9009\u672C\u5730\u6865\u63A5\u5B9E\u73B0\u81EA\u52A8\u626B\u63CF\u4E0E\u6D41\u5F0F\u64AD\u653E\u3002
          </p>
        </div>
        <div class="ee-we-status-pill" data-role="source-pill">\u672A\u8FDE\u63A5\u58C1\u7EB8\u76EE\u5F55</div>
      </header>

      <div class="ee-we-banner" data-role="permission-banner" hidden>
        <div class="ee-we-banner__text">
          \u5DF2\u8BB0\u4F4F\u4E0A\u6B21\u5173\u8054\u7684\u58C1\u7EB8\u76EE\u5F55\uFF0C\u70B9\u51FB\u53F3\u4FA7\u6309\u94AE\u6062\u590D\u6D4F\u89C8\u5668\u8BFB\u53D6\u6743\u9650\u5373\u53EF\u7ACB\u5373\u6062\u590D\u58C1\u7EB8\u5E93\u3002
        </div>
        <button type="button" class="ee-we-btn ee-we-btn--primary" data-action="restore-permission">
          \u6062\u590D\u76EE\u5F55\u6743\u9650
        </button>
      </div>

      <div class="ee-we-toolbar">
        <div class="ee-we-toolbar__actions">
          <button type="button" class="ee-we-btn ee-we-btn--primary" data-action="pick-dir">
            \u9009\u62E9 431960 \u76EE\u5F55
          </button>
          <input type="file" webkitdirectory directory multiple hidden data-role="fallback-dir-input" />
          <button type="button" class="ee-we-btn" data-action="detect-bridge">\u8FDE\u63A5\u672C\u5730\u6865\u63A5</button>
          <button type="button" class="ee-we-btn" data-action="refresh">\u5237\u65B0</button>
          <button type="button" class="ee-we-btn" data-action="random">\u968F\u673A\u4E00\u5F20</button>
          <button type="button" class="ee-we-btn" data-action="toggle-pause" hidden>\u6682\u505C\u89C6\u9891</button>
          <button type="button" class="ee-we-btn ee-we-btn--ghost" data-action="clear">\u6E05\u9664\u58C1\u7EB8</button>
        </div>

        <div class="ee-we-filter-bar">
          <input
            type="search"
            class="ee-we-search"
            data-role="search"
            placeholder="\u641C\u7D22\u58C1\u7EB8\u540D\u79F0\u3001\u6807\u7B7E\u6216 Workshop ID..."
            aria-label="\u641C\u7D22\u8BA2\u9605\u58C1\u7EB8"
          />
          <div class="ee-we-tabs" role="tablist" aria-label="\u58C1\u7EB8\u7C7B\u578B\u7B5B\u9009">
            ${FILTER_TABS.map(
    (tab) => `<button type="button" class="ee-we-tab" role="tab" data-filter="${tab.id}" aria-selected="${tab.id === "all"}">${tab.label}</button>`
  ).join("")}
          </div>
          <span class="ee-we-count" data-role="count"></span>
        </div>
      </div>

      <p class="ee-we-error" data-role="error" hidden></p>

      <div class="ee-we-grid-wrap" data-role="grid-wrap">
        <div class="ee-we-grid" data-role="grid"></div>
        <div class="ee-we-empty" data-role="empty" hidden></div>
      </div>

      <footer class="ee-we-controls">
        <div class="ee-we-control-group">
          <span class="ee-we-control-label">\u586B\u5145</span>
          <div class="ee-we-seg" role="group" aria-label="\u58C1\u7EB8\u586B\u5145\u65B9\u5F0F">
            <button type="button" class="ee-we-seg__btn" data-fit="cover">\u94FA\u6EE1</button>
            <button type="button" class="ee-we-seg__btn" data-fit="contain">\u5B8C\u6574</button>
          </div>
        </div>

        <label class="ee-we-slider-field">
          <span class="ee-we-control-label">\u538B\u6697 <strong data-role="dim-val">18%</strong></span>
          <input type="range" min="0" max="75" step="1" data-setting="backdropDim" />
        </label>

        <label class="ee-we-slider-field">
          <span class="ee-we-control-label">\u80CC\u666F\u6A21\u7CCA <strong data-role="blur-val">0px</strong></span>
          <input type="range" min="0" max="24" step="1" data-setting="backdropBlur" />
        </label>

        <label class="ee-we-slider-field" data-role="panel-opacity-field">
          <span class="ee-we-control-label">
            \u9762\u677F\u4E0D\u900F\u660E\u5EA6 <strong data-role="opacity-val">72%</strong>
          </span>
          <input type="range" min="10" max="95" step="1" data-setting="panelOpacity" />
        </label>

        <div class="ee-we-control-group">
          <button type="button" class="ee-we-btn ee-we-btn--compact" data-action="toggle-mute">
            \u5DF2\u9759\u97F3
          </button>
          <select class="ee-we-select" data-role="speed-select" aria-label="\u89C6\u9891\u500D\u901F">
            <option value="0.5">0.5x</option>
            <option value="0.75">0.75x</option>
            <option value="1">1.0x</option>
            <option value="1.25">1.25x</option>
            <option value="1.5">1.5x</option>
          </select>
        </div>
      </footer>
    </div>
  `;
  const sourcePill = container.querySelector('[data-role="source-pill"]');
  const permissionBanner = container.querySelector('[data-role="permission-banner"]');
  const fallbackInput = container.querySelector('[data-role="fallback-dir-input"]');
  const searchInput = container.querySelector('[data-role="search"]');
  const countEl = container.querySelector('[data-role="count"]');
  const errorEl = container.querySelector('[data-role="error"]');
  const gridWrap = container.querySelector('[data-role="grid-wrap"]');
  const gridEl = container.querySelector('[data-role="grid"]');
  const emptyEl = container.querySelector('[data-role="empty"]');
  const pauseBtn = container.querySelector('[data-action="toggle-pause"]');
  const clearBtn = container.querySelector('[data-action="clear"]');
  const randomBtn = container.querySelector('[data-action="random"]');
  const muteBtn = container.querySelector('[data-action="toggle-mute"]');
  const speedSelect = container.querySelector('[data-role="speed-select"]');
  const dimInput = container.querySelector('[data-setting="backdropDim"]');
  const blurInput = container.querySelector('[data-setting="backdropBlur"]');
  const opacityInput = container.querySelector('[data-setting="panelOpacity"]');
  const opacityField = container.querySelector('[data-role="panel-opacity-field"]');
  const dimVal = container.querySelector('[data-role="dim-val"]');
  const blurVal = container.querySelector('[data-role="blur-val"]');
  const opacityVal = container.querySelector('[data-role="opacity-val"]');
  const cardItemMap = /* @__PURE__ */ new Map();
  const loadThumbForCard = (card) => {
    const id = card.dataset.wallpaperId;
    if (!id || card.dataset.thumbLoaded === "true") return;
    card.dataset.thumbLoaded = "true";
    const item = cardItemMap.get(id);
    const img = card.querySelector(".ee-we-card__img");
    if (!item || !img) return;
    void item.resolvePreviewUrl().then((url) => {
      if (url && img.isConnected) {
        img.src = url;
        img.classList.add("is-loaded");
      }
    }).catch(() => void 0);
  };
  const thumbObserver = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const el = entry.target;
          loadThumbForCard(el);
          thumbObserver?.unobserve(el);
        }
      }
    },
    { root: gridWrap, rootMargin: "180px" }
  ) : null;
  const renderGrid = (state, settings) => {
    const filtered = filterWallpapers(state.items, {
      query,
      typeFilter,
      showMature: settings.showMature
    });
    const hiddenMatureCount = settings.showMature ? 0 : state.items.filter((i) => isMatureRating(i.contentRating)).length;
    countEl.textContent = state.items.length > 0 ? `\u663E\u793A ${filtered.length} / ${state.items.length}${hiddenMatureCount > 0 ? `\uFF08\u5DF2\u8FC7\u6EE4 ${hiddenMatureCount} \u9879 Mature\uFF09` : ""}` : "";
    const activeId = state.activeRecord?.id ?? "";
    const sig = `${state.loading}|${state.activeSource}|${activeId}|${filtered.map((i) => `${i.id}:${i.renderKind}`).join(",")}`;
    if (sig === lastGridSignature) return;
    lastGridSignature = sig;
    thumbObserver?.disconnect();
    cardItemMap.clear();
    if (state.loading) {
      gridEl.innerHTML = "";
      emptyEl.hidden = false;
      emptyEl.innerHTML = `<div class="ee-we-empty__title">\u6B63\u5728\u626B\u63CF Wallpaper Engine \u8BA2\u9605\u76EE\u5F55\u2026</div>`;
      return;
    }
    if (filtered.length === 0) {
      gridEl.innerHTML = "";
      emptyEl.hidden = false;
      if (state.items.length === 0) {
        emptyEl.innerHTML = `
          <div class="ee-we-empty__title">\u5C1A\u672A\u8F7D\u5165\u4EFB\u4F55 Wallpaper Engine \u8BA2\u9605\u58C1\u7EB8</div>
          <p class="ee-we-empty__desc">
            \u70B9\u51FB\u4E0A\u65B9 <strong>\u300C\u9009\u62E9 431960 \u76EE\u5F55\u300D</strong>\uFF0C\u5B9A\u4F4D\u5230\u4F60\u7684 Steam \u521B\u610F\u5DE5\u574A\u76EE\u5F55\u5373\u53EF\u96F6\u540E\u53F0\u6D4F\u89C8\u4E0E\u5E94\u7528\uFF1A
          </p>
          <code class="ee-we-code">Steam\\steamapps\\workshop\\content\\431960</code>
          <p class="ee-we-empty__desc">
            \u82E5\u5E0C\u671B\u81EA\u52A8\u626B\u63CF Steam \u5E93\u3001\u91CD\u542F\u514D\u6388\u6743\u5E76\u652F\u6301 Web \u7F51\u9875\u52A8\u6001\u58C1\u7EB8\uFF0C\u53EF\u5728\u63D2\u4EF6\u4ED3\u5E93\u8FD0\u884C\u53EF\u9009\u672C\u5730\u6865\u63A5\uFF1A
          </p>
          <code class="ee-we-code">npm run bridge</code>
        `;
      } else {
        emptyEl.innerHTML = `
          <div class="ee-we-empty__title">\u6CA1\u6709\u5339\u914D\u7684\u8BA2\u9605\u58C1\u7EB8</div>
          <p class="ee-we-empty__desc">\u8BD5\u8BD5\u6E05\u7A7A\u641C\u7D22\u5173\u952E\u8BCD\u6216\u5207\u6362\u5230\u300C\u5168\u90E8\u300D\u7C7B\u578B\u7B5B\u9009\u3002</p>
        `;
      }
      return;
    }
    emptyEl.hidden = true;
    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      cardItemMap.set(item.id, item);
      const isCurrent = item.id === activeId;
      const playable = item.renderKind !== "unsupported";
      const badge = formatWallpaperBadge(item);
      const sizeText = formatFileSize(item.fileSize);
      const hint = item.note === "scene-preview" ? "Scene \u4E13\u6709\u5F15\u64CE\uFF0C\u4F7F\u7528\u9884\u89C8\u5C01\u9762" : item.note === "web-needs-bridge" ? "\u7EAF\u76EE\u5F55\u6A21\u5F0F\u4EE5\u5C01\u9762\u663E\u793A\uFF0C\u542F\u52A8\u672C\u5730\u6865\u63A5\u53EF\u8FD0\u884C\u7F51\u9875" : "";
      const card = document.createElement("button");
      card.type = "button";
      card.className = `ee-we-card${isCurrent ? " is-active" : ""}${playable ? "" : " is-disabled"}`;
      card.dataset.wallpaperId = item.id;
      card.disabled = !playable;
      card.title = hint ? `${item.title}
${hint}` : item.title;
      card.innerHTML = `
        <div class="ee-we-card__thumb">
          <img class="ee-we-card__img" alt="" loading="lazy" />
          <span class="ee-we-badge ee-we-badge--${item.renderKind}">${escapeHtml(badge)}</span>
          ${isCurrent ? `<span class="ee-we-badge ee-we-badge--active">\u4F7F\u7528\u4E2D</span>` : ""}
        </div>
        <div class="ee-we-card__meta">
          <div class="ee-we-card__title">${escapeHtml(item.title)}</div>
          <div class="ee-we-card__sub">
            <span>#${escapeHtml(item.id)}</span>
            ${sizeText ? `<span>${escapeHtml(sizeText)}</span>` : ""}
          </div>
        </div>
      `;
      frag.appendChild(card);
      if (thumbObserver) {
        thumbObserver.observe(card);
      } else {
        loadThumbForCard(card);
      }
    }
    gridEl.innerHTML = "";
    gridEl.appendChild(frag);
  };
  const render = () => {
    const state = deps.getState();
    const settings = deps.getSettings();
    if (state.activeSource === "bridge" && state.bridgeHealth) {
      sourcePill.textContent = `\u672C\u5730\u6865\u63A5\u5DF2\u8FDE\u63A5 \xB7 ${state.items.length} \u9879`;
      sourcePill.dataset.status = "bridge";
    } else if (state.activeSource === "local") {
      sourcePill.textContent = `\u6D4F\u89C8\u5668\u76EE\u5F55\uFF1A${state.localStatus.directoryName || "431960"} \xB7 ${state.items.length} \u9879`;
      sourcePill.dataset.status = "local";
    } else {
      sourcePill.textContent = "\u672A\u8FDE\u63A5\u58C1\u7EB8\u76EE\u5F55";
      sourcePill.dataset.status = "none";
    }
    permissionBanner.hidden = !(state.activeSource !== "bridge" && state.localStatus.hasSavedHandle && state.localStatus.needsPermission);
    errorEl.hidden = !state.error;
    errorEl.textContent = state.error || "";
    const isVideo = state.activeRecord?.renderKind === "video";
    pauseBtn.hidden = !isVideo;
    pauseBtn.textContent = state.paused ? "\u6062\u590D\u89C6\u9891" : "\u6682\u505C\u89C6\u9891";
    clearBtn.disabled = !state.activeRecord;
    randomBtn.disabled = state.items.filter((i) => i.renderKind !== "unsupported").length === 0;
    container.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.filter === typeFilter));
    });
    container.querySelectorAll("[data-fit]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.fit === settings.fitMode));
    });
    dimInput.value = String(settings.backdropDim);
    dimVal.textContent = `${settings.backdropDim}%`;
    blurInput.value = String(settings.backdropBlur);
    blurVal.textContent = `${settings.backdropBlur}px`;
    opacityInput.value = String(settings.panelOpacity);
    opacityVal.textContent = state.coexistLiquidGlass ? "\u7531\u6DB2\u6001\u73BB\u7483\u7BA1\u7406" : `${settings.panelOpacity}%`;
    opacityInput.disabled = state.coexistLiquidGlass;
    opacityField.classList.toggle("is-disabled", state.coexistLiquidGlass);
    muteBtn.textContent = settings.videoMuted ? "\u89C6\u9891\uFF1A\u5DF2\u9759\u97F3" : `\u89C6\u9891\uFF1A\u97F3\u91CF ${settings.videoVolume}%`;
    muteBtn.setAttribute("aria-pressed", String(!settings.videoMuted));
    speedSelect.value = String(settings.videoPlaybackRate);
    renderGrid(state, settings);
  };
  const onSearchInput = () => {
    query = searchInput.value;
    render();
  };
  const onFallbackInputChange = () => {
    const files = fallbackInput.files;
    if (files && files.length > 0) {
      void deps.onImportFileList(files);
    }
    fallbackInput.value = "";
  };
  const onSliderInput = (e) => {
    const input = e.target;
    const key = input.dataset.setting;
    if (!key) return;
    const val = Number(input.value);
    if (key === "backdropDim") {
      const clamped = clamp(val, 0, 75);
      dimVal.textContent = `${clamped}%`;
      deps.onPreviewSettings({ backdropDim: clamped });
    } else if (key === "backdropBlur") {
      const clamped = clamp(val, 0, 24);
      blurVal.textContent = `${clamped}px`;
      deps.onPreviewSettings({ backdropBlur: clamped });
    } else if (key === "panelOpacity") {
      const clamped = clamp(val, 10, 95);
      opacityVal.textContent = `${clamped}%`;
      deps.onPreviewSettings({ panelOpacity: clamped });
    }
  };
  const onSliderChange = (e) => {
    const input = e.target;
    const key = input.dataset.setting;
    if (!key) return;
    const val = Number(input.value);
    if (key === "backdropDim") {
      void deps.onPatchSettings({ backdropDim: clamp(val, 0, 75) });
    } else if (key === "backdropBlur") {
      void deps.onPatchSettings({ backdropBlur: clamp(val, 0, 24) });
    } else if (key === "panelOpacity") {
      void deps.onPatchSettings({ panelOpacity: clamp(val, 10, 95) });
    }
  };
  const onSpeedChange = () => {
    const rate = Number(speedSelect.value);
    if (Number.isFinite(rate)) {
      void deps.onPatchSettings({ videoPlaybackRate: rate });
    }
  };
  const onClick = (e) => {
    const target = e.target;
    if (!target) return;
    const card = target.closest(".ee-we-card");
    if (card && card.dataset.wallpaperId) {
      const item = cardItemMap.get(card.dataset.wallpaperId);
      if (item) void deps.onSelectWallpaper(item);
      return;
    }
    const filterBtn = target.closest("[data-filter]");
    if (filterBtn?.dataset.filter) {
      typeFilter = filterBtn.dataset.filter;
      render();
      return;
    }
    const fitBtn = target.closest("[data-fit]");
    if (fitBtn?.dataset.fit === "cover" || fitBtn?.dataset.fit === "contain") {
      void deps.onPatchSettings({ fitMode: fitBtn.dataset.fit });
      return;
    }
    const actionBtn = target.closest("[data-action]");
    if (!actionBtn) return;
    switch (actionBtn.dataset.action) {
      case "pick-dir":
        if (supportsDirectoryPicker()) {
          void deps.onPickLocalDirectory();
        } else {
          fallbackInput.click();
        }
        break;
      case "restore-permission":
        void deps.onRestoreLocalPermission();
        break;
      case "detect-bridge":
        void deps.onRefreshBridge();
        break;
      case "refresh":
        void deps.onRefreshLibrary();
        break;
      case "random":
        void deps.onRandomWallpaper();
        break;
      case "toggle-pause":
        deps.onTogglePause();
        break;
      case "clear":
        void deps.onClearWallpaper();
        break;
      case "toggle-mute": {
        const cur = deps.getSettings();
        void deps.onPatchSettings({ videoMuted: !cur.videoMuted });
        break;
      }
    }
  };
  searchInput.addEventListener("input", onSearchInput);
  fallbackInput.addEventListener("change", onFallbackInputChange);
  dimInput.addEventListener("input", onSliderInput);
  dimInput.addEventListener("change", onSliderChange);
  blurInput.addEventListener("input", onSliderInput);
  blurInput.addEventListener("change", onSliderChange);
  opacityInput.addEventListener("input", onSliderInput);
  opacityInput.addEventListener("change", onSliderChange);
  speedSelect.addEventListener("change", onSpeedChange);
  container.addEventListener("click", onClick);
  const unsubscribe = deps.subscribe(render);
  render();
  return () => {
    unsubscribe();
    thumbObserver?.disconnect();
    searchInput.removeEventListener("input", onSearchInput);
    fallbackInput.removeEventListener("change", onFallbackInputChange);
    dimInput.removeEventListener("input", onSliderInput);
    dimInput.removeEventListener("change", onSliderChange);
    blurInput.removeEventListener("input", onSliderInput);
    blurInput.removeEventListener("change", onSliderChange);
    opacityInput.removeEventListener("input", onSliderInput);
    opacityInput.removeEventListener("change", onSliderChange);
    speedSelect.removeEventListener("change", onSpeedChange);
    container.removeEventListener("click", onClick);
    container.classList.remove("ee-we-panel-root");
  };
}

// src/wallpaper-layer.ts
var LAYER_ID = "edgeever-wallpaper-engine-layer";
function isSafeWallpaperUrl(url) {
  if (!url) return false;
  if (url.startsWith("blob:")) return true;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return true;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && (host === "127.0.0.1" || host === "localhost");
  } catch {
    return false;
  }
}
var WallpaperLayer = class {
  doc;
  settings;
  target = null;
  root = null;
  mediaHost = null;
  videoEl = null;
  imgEl = null;
  iframeEl = null;
  scrimEl = null;
  manualPaused = false;
  windowFocused = true;
  lgObserver = null;
  constructor(doc, settings) {
    this.doc = doc;
    this.settings = settings;
  }
  start() {
    if (!this.root?.isConnected) {
      const root = this.doc.createElement("div");
      root.id = LAYER_ID;
      root.setAttribute("aria-hidden", "true");
      root.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:0;overflow:hidden;";
      const mediaHost = this.doc.createElement("div");
      mediaHost.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden;";
      const scrim = this.doc.createElement("div");
      scrim.style.cssText = "position:absolute;inset:0;pointer-events:none;";
      root.append(mediaHost, scrim);
      (this.doc.body ?? this.doc.documentElement).prepend(root);
      this.root = root;
      this.mediaHost = mediaHost;
      this.scrimEl = scrim;
    }
    if (!this.lgObserver && typeof MutationObserver !== "undefined") {
      this.lgObserver = new MutationObserver(() => this.syncHostAttributes());
      this.lgObserver.observe(this.doc.documentElement, {
        attributes: true,
        attributeFilter: ["data-ee-lg-active", "class"]
      });
    }
    this.apply();
  }
  setTarget(target) {
    if (target && !isSafeWallpaperUrl(target.mediaUrl)) {
      return;
    }
    this.target = target;
    if (!this.root?.isConnected) {
      this.start();
      return;
    }
    this.apply();
  }
  getTarget() {
    return this.target;
  }
  updateSettings(settings) {
    this.settings = settings;
    if (!this.root?.isConnected) {
      this.start();
      return;
    }
    this.apply();
  }
  setWindowFocused(focused) {
    this.windowFocused = focused;
    this.syncPlaybackState();
  }
  toggleManualPause() {
    this.manualPaused = !this.manualPaused;
    this.syncPlaybackState();
    return this.manualPaused;
  }
  isPaused() {
    return this.manualPaused;
  }
  reassert() {
    if (!this.root?.isConnected) {
      this.start();
      return;
    }
    this.syncHostAttributes();
    this.syncPlaybackState();
  }
  clearActiveMedia() {
    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch {
      }
      this.videoEl.removeAttribute("src");
      this.videoEl.remove();
      this.videoEl = null;
    }
    if (this.imgEl) {
      this.imgEl.removeAttribute("src");
      this.imgEl.remove();
      this.imgEl = null;
    }
    if (this.iframeEl) {
      this.iframeEl.removeAttribute("src");
      this.iframeEl.remove();
      this.iframeEl = null;
    }
  }
  syncHostAttributes() {
    const html = this.doc.documentElement;
    const hasActive = this.target !== null;
    const coexistLg = html.getAttribute("data-ee-lg-active") === "true";
    if (hasActive) {
      html.setAttribute("data-ee-we-active", "true");
      html.setAttribute("data-ee-we-coexist-lg", coexistLg ? "true" : "false");
      const opacity = clamp(this.settings.panelOpacity, 10, 95) / 100;
      const blurPx = clamp(this.settings.panelBlur, 0, 24);
      html.style.setProperty("--ee-we-panel-alpha", opacity.toFixed(2));
      html.style.setProperty(
        "--ee-we-sidebar-alpha",
        Math.max(0.08, opacity - 0.1).toFixed(2)
      );
      html.style.setProperty("--ee-we-panel-blur", `${blurPx}px`);
    } else {
      html.removeAttribute("data-ee-we-active");
      html.removeAttribute("data-ee-we-coexist-lg");
      html.style.removeProperty("--ee-we-panel-alpha");
      html.style.removeProperty("--ee-we-sidebar-alpha");
      html.style.removeProperty("--ee-we-panel-blur");
    }
  }
  apply() {
    this.syncHostAttributes();
    if (!this.root || !this.mediaHost || !this.scrimEl) return;
    const blur = clamp(this.settings.backdropBlur, 0, 24);
    this.mediaHost.style.filter = blur > 0 ? `blur(${blur}px)` : "none";
    this.mediaHost.style.transform = blur > 0 ? "scale(1.04)" : "none";
    const dim = clamp(this.settings.backdropDim, 0, 75);
    this.scrimEl.style.background = this.target && dim > 0 ? `rgba(0, 0, 0, ${(dim / 100).toFixed(2)})` : "transparent";
    if (!this.target) {
      this.clearActiveMedia();
      this.root.style.display = "none";
      return;
    }
    this.root.style.display = "block";
    const { record, mediaUrl } = this.target;
    if (record.renderKind === "video") {
      if (!this.videoEl) {
        this.clearActiveMedia();
        const video = this.doc.createElement("video");
        video.autoplay = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute("playsinline", "");
        video.setAttribute("aria-hidden", "true");
        video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none;";
        this.mediaHost.appendChild(video);
        this.videoEl = video;
      }
      if (this.videoEl.getAttribute("src") !== mediaUrl) {
        this.videoEl.setAttribute("src", mediaUrl);
        this.videoEl.src = mediaUrl;
      }
      this.videoEl.style.objectFit = this.settings.fitMode;
      this.videoEl.muted = this.settings.videoMuted;
      this.videoEl.volume = clamp(this.settings.videoVolume, 0, 100) / 100;
      this.videoEl.playbackRate = clamp(this.settings.videoPlaybackRate, 0.25, 2);
      this.syncPlaybackState();
      return;
    }
    if (record.renderKind === "web") {
      if (!this.iframeEl) {
        this.clearActiveMedia();
        const iframe = this.doc.createElement("iframe");
        iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
        iframe.setAttribute("referrerpolicy", "no-referrer");
        iframe.setAttribute("aria-hidden", "true");
        iframe.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;";
        this.mediaHost.appendChild(iframe);
        this.iframeEl = iframe;
      }
      if (this.iframeEl.getAttribute("src") !== mediaUrl) {
        this.iframeEl.setAttribute("src", mediaUrl);
        this.iframeEl.src = mediaUrl;
      }
      return;
    }
    if (record.renderKind === "image") {
      if (!this.imgEl) {
        this.clearActiveMedia();
        const img = this.doc.createElement("img");
        img.alt = "";
        img.decoding = "async";
        img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none;";
        this.mediaHost.appendChild(img);
        this.imgEl = img;
      }
      if (this.imgEl.getAttribute("src") !== mediaUrl) {
        this.imgEl.setAttribute("src", mediaUrl);
        this.imgEl.src = mediaUrl;
      }
      this.imgEl.style.objectFit = this.settings.fitMode;
    }
  }
  syncPlaybackState() {
    if (!this.videoEl) return;
    const docHidden = typeof this.doc.hidden === "boolean" ? this.doc.hidden : false;
    const shouldPause = this.manualPaused || docHidden || this.settings.pauseWhenUnfocused && !this.windowFocused;
    try {
      if (shouldPause) {
        this.videoEl.pause();
      } else {
        const res = this.videoEl.play();
        if (res && typeof res.catch === "function") {
          void res.catch(() => void 0);
        }
      }
    } catch {
    }
  }
  dispose() {
    this.lgObserver?.disconnect();
    this.lgObserver = null;
    this.clearActiveMedia();
    this.target = null;
    this.syncHostAttributes();
    this.root?.remove();
    this.root = null;
    this.mediaHost = null;
    this.scrimEl = null;
  }
};

// src/index.ts
var PLUGIN_ID = "com.edgeever.wallpaper-engine";
var PANEL_ID = "wallpaper-engine-library";
var FALLBACK_STYLE_ID = "ee-we-inline-styles";
var ACTIVE_RECORD_KEY = "active_wallpaper_v1";
var FALLBACK_LS_KEY = "ee_we_active_wallpaper_v1";
function ensureFallbackStyles(pluginId) {
  if (typeof document === "undefined") return null;
  const hostStyle = document.querySelector(`style[data-edgeever-plugin-style="${pluginId}"]`);
  if (hostStyle) return null;
  const css = true ? '/* ==========================================================================\n * EdgeEver Wallpaper Engine Background Plugin\n * - Standalone mode: makes EdgeEver workspace panes smoothly translucent\n * - Coexist mode (with Liquid Glass): yields pane styling to Liquid Glass\n *   while exposing the live wallpaper canvas underneath\n * ========================================================================== */\n\nhtml[data-ee-we-active="true"],\nhtml[data-ee-we-active="true"] body,\nhtml.dark[data-ee-we-active="true"],\nhtml.dark[data-ee-we-active="true"] body {\n  background: transparent !important;\n  background-color: transparent !important;\n}\n\nhtml[data-ee-we-active="true"] #root {\n  position: relative;\n  z-index: 1;\n  background: transparent !important;\n}\n\nhtml[data-ee-we-active="true"] .edgeever-workspace-shell {\n  background: transparent !important;\n}\n\n/* Standalone translucent workspace panes (disabled automatically when Liquid Glass is active) */\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] {\n  --workspace-canvas: transparent;\n  --workspace-sidebar: rgba(255, 255, 255, var(--ee-we-sidebar-alpha, 0.62));\n  --workspace-memo-list: rgba(255, 255, 255, var(--ee-we-panel-alpha, 0.72));\n  --workspace-editor: rgba(255, 255, 255, var(--ee-we-panel-alpha, 0.72));\n}\n\nhtml.dark[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] {\n  --workspace-canvas: transparent;\n  --workspace-sidebar: rgba(16, 20, 25, var(--ee-we-sidebar-alpha, 0.62));\n  --workspace-memo-list: rgba(18, 22, 28, var(--ee-we-panel-alpha, 0.72));\n  --workspace-editor: rgba(18, 22, 28, var(--ee-we-panel-alpha, 0.72));\n}\n\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] #root > div[class*="bg-"],\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] #root > div[class*="min-h-"],\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] #root > main,\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] #root > div > main[class*="bg-"] {\n  background-color: transparent !important;\n  background-image: none !important;\n}\n\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-sidebar,\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-memo-list,\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-editor {\n  backdrop-filter: blur(var(--ee-we-panel-blur, 12px)) saturate(1.12);\n  -webkit-backdrop-filter: blur(var(--ee-we-panel-blur, 12px)) saturate(1.12);\n}\n\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-sidebar {\n  background-color: var(--workspace-sidebar) !important;\n}\n\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-memo-list {\n  background-color: var(--workspace-memo-list) !important;\n}\n\nhtml[data-ee-we-active="true"][data-ee-we-coexist-lg="false"] .edgeever-workspace-editor {\n  background-color: var(--workspace-editor) !important;\n}\n\n/* ==========================================================================\n * Wallpaper Library Picker Panel UI\n * ========================================================================== */\n\n.ee-we-panel-root {\n  --we-bg: #f8fafc;\n  --we-surface: #ffffff;\n  --we-surface-muted: #f1f5f9;\n  --we-border: rgba(15, 23, 42, 0.11);\n  --we-text: #0f172a;\n  --we-text-muted: #475569;\n  --we-accent: #2563eb;\n  --we-accent-hover: #1d4ed8;\n  --we-accent-soft: rgba(37, 99, 235, 0.12);\n  --we-danger: #dc2626;\n  color: var(--we-text);\n  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", ui-sans-serif, system-ui, sans-serif;\n}\n\nhtml.dark .ee-we-panel-root {\n  --we-bg: #0f141a;\n  --we-surface: #171e26;\n  --we-surface-muted: #1f2833;\n  --we-border: rgba(248, 250, 252, 0.12);\n  --we-text: #f1f5f9;\n  --we-text-muted: #94a3b8;\n  --we-accent: #3b82f6;\n  --we-accent-hover: #60a5fa;\n  --we-accent-soft: rgba(59, 130, 246, 0.18);\n  --we-danger: #f87171;\n}\n\n.ee-we-panel {\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  min-height: 520px;\n  max-height: 80vh;\n  padding: 4px;\n  color: var(--we-text);\n}\n\n.ee-we-header {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  flex-wrap: wrap;\n}\n\n.ee-we-header__main {\n  flex: 1 1 320px;\n}\n\n.ee-we-title {\n  margin: 0;\n  font-size: 18px;\n  font-weight: 600;\n  letter-spacing: -0.01em;\n}\n\n.ee-we-subtitle {\n  margin: 4px 0 0;\n  font-size: 13px;\n  line-height: 1.5;\n  color: var(--we-text-muted);\n}\n\n.ee-we-status-pill {\n  padding: 5px 11px;\n  border-radius: 999px;\n  font-size: 12px;\n  font-weight: 500;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface-muted);\n  color: var(--we-text-muted);\n  white-space: nowrap;\n}\n\n.ee-we-status-pill[data-status="bridge"],\n.ee-we-status-pill[data-status="local"] {\n  background: var(--we-accent-soft);\n  border-color: var(--we-accent);\n  color: var(--we-accent);\n}\n\n.ee-we-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 14px;\n  border-radius: 12px;\n  background: var(--we-accent-soft);\n  border: 1px solid var(--we-accent);\n  font-size: 13px;\n}\n\n.ee-we-toolbar {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n.ee-we-toolbar__actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.ee-we-filter-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.ee-we-search {\n  flex: 1 1 200px;\n  height: 34px;\n  padding: 0 12px;\n  border-radius: 9px;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface);\n  color: var(--we-text);\n  font-size: 13px;\n  outline: none;\n}\n\n.ee-we-search:focus {\n  border-color: var(--we-accent);\n}\n\n.ee-we-tabs {\n  display: inline-flex;\n  gap: 4px;\n  padding: 3px;\n  border-radius: 10px;\n  background: var(--we-surface-muted);\n  border: 1px solid var(--we-border);\n}\n\n.ee-we-tab {\n  border: 0;\n  background: transparent;\n  color: var(--we-text-muted);\n  font-size: 12px;\n  font-weight: 500;\n  padding: 5px 10px;\n  border-radius: 7px;\n  cursor: pointer;\n}\n\n.ee-we-tab[aria-selected="true"] {\n  background: var(--we-surface);\n  color: var(--we-text);\n  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);\n}\n\n.ee-we-count {\n  font-size: 12px;\n  color: var(--we-text-muted);\n  margin-left: auto;\n}\n\n.ee-we-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  height: 34px;\n  padding: 0 12px;\n  border-radius: 9px;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface);\n  color: var(--we-text);\n  font-size: 13px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;\n}\n\n.ee-we-btn:hover:not(:disabled) {\n  background: var(--we-surface-muted);\n}\n\n.ee-we-btn:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.ee-we-btn--primary {\n  background: var(--we-accent);\n  border-color: var(--we-accent);\n  color: #ffffff;\n}\n\n.ee-we-btn--primary:hover:not(:disabled) {\n  background: var(--we-accent-hover);\n  border-color: var(--we-accent-hover);\n}\n\n.ee-we-btn--ghost {\n  background: transparent;\n}\n\n.ee-we-btn--compact {\n  height: 30px;\n  font-size: 12px;\n  padding: 0 10px;\n}\n\n.ee-we-btn[aria-pressed="true"] {\n  border-color: var(--we-accent);\n  background: var(--we-accent-soft);\n  color: var(--we-accent);\n}\n\n.ee-we-error {\n  margin: 0;\n  padding: 8px 12px;\n  border-radius: 8px;\n  background: rgba(220, 38, 38, 0.1);\n  color: var(--we-danger);\n  font-size: 13px;\n}\n\n.ee-we-grid-wrap {\n  flex: 1 1 auto;\n  overflow-y: auto;\n  min-height: 220px;\n  max-height: 440px;\n  padding: 2px;\n}\n\n.ee-we-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));\n  gap: 12px;\n}\n\n.ee-we-card {\n  display: flex;\n  flex-direction: column;\n  padding: 0;\n  text-align: left;\n  border-radius: 12px;\n  overflow: hidden;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface);\n  color: var(--we-text);\n  cursor: pointer;\n  transition: transform 160ms ease, border-color 160ms ease, box-shadow 160ms ease;\n}\n\n.ee-we-card:hover:not(:disabled) {\n  transform: translateY(-2px);\n  border-color: var(--we-accent);\n  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.12);\n}\n\n.ee-we-card.is-active {\n  border-color: var(--we-accent);\n  box-shadow: 0 0 0 2px var(--we-accent-soft);\n}\n\n.ee-we-card.is-disabled {\n  opacity: 0.5;\n  cursor: not-allowed;\n}\n\n.ee-we-card__thumb {\n  position: relative;\n  width: 100%;\n  aspect-ratio: 16 / 9;\n  background: var(--we-surface-muted);\n  overflow: hidden;\n}\n\n.ee-we-card__img {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  opacity: 0;\n  transition: opacity 200ms ease;\n  display: block;\n}\n\n.ee-we-card__img.is-loaded {\n  opacity: 1;\n}\n\n.ee-we-badge {\n  position: absolute;\n  left: 8px;\n  bottom: 8px;\n  padding: 2px 7px;\n  border-radius: 6px;\n  font-size: 11px;\n  font-weight: 500;\n  color: #ffffff;\n  background: rgba(15, 23, 42, 0.74);\n  backdrop-filter: blur(6px);\n}\n\n.ee-we-badge--video {\n  background: rgba(37, 99, 235, 0.86);\n}\n\n.ee-we-badge--web {\n  background: rgba(13, 148, 136, 0.86);\n}\n\n.ee-we-badge--active {\n  left: auto;\n  right: 8px;\n  top: 8px;\n  bottom: auto;\n  background: var(--we-accent);\n}\n\n.ee-we-card__meta {\n  padding: 8px 10px 10px;\n}\n\n.ee-we-card__title {\n  font-size: 13px;\n  font-weight: 600;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.ee-we-card__sub {\n  margin-top: 3px;\n  display: flex;\n  justify-content: space-between;\n  gap: 8px;\n  font-size: 11px;\n  color: var(--we-text-muted);\n}\n\n.ee-we-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  text-align: center;\n  padding: 36px 20px;\n  border-radius: 12px;\n  border: 1px dashed var(--we-border);\n  background: var(--we-surface-muted);\n  gap: 8px;\n}\n\n.ee-we-empty__title {\n  font-size: 15px;\n  font-weight: 600;\n}\n\n.ee-we-empty__desc {\n  margin: 0;\n  max-width: 520px;\n  font-size: 13px;\n  line-height: 1.5;\n  color: var(--we-text-muted);\n}\n\n.ee-we-code {\n  padding: 5px 10px;\n  border-radius: 7px;\n  background: var(--we-surface);\n  border: 1px solid var(--we-border);\n  font-size: 12px;\n  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;\n  user-select: all;\n}\n\n.ee-we-controls {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 12px 16px;\n  padding: 12px 14px;\n  border-radius: 12px;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface-muted);\n}\n\n.ee-we-control-group {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.ee-we-control-label {\n  font-size: 12px;\n  color: var(--we-text-muted);\n  white-space: nowrap;\n}\n\n.ee-we-seg {\n  display: inline-flex;\n  padding: 2px;\n  border-radius: 8px;\n  background: var(--we-surface);\n  border: 1px solid var(--we-border);\n}\n\n.ee-we-seg__btn {\n  border: 0;\n  background: transparent;\n  color: var(--we-text-muted);\n  font-size: 12px;\n  padding: 4px 9px;\n  border-radius: 6px;\n  cursor: pointer;\n}\n\n.ee-we-seg__btn[aria-pressed="true"] {\n  background: var(--we-accent);\n  color: #ffffff;\n}\n\n.ee-we-slider-field {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 130px;\n  flex: 1 1 130px;\n}\n\n.ee-we-slider-field.is-disabled {\n  opacity: 0.55;\n}\n\n.ee-we-slider-field input[type="range"] {\n  width: 100%;\n  accent-color: var(--we-accent);\n}\n\n.ee-we-select {\n  height: 30px;\n  padding: 0 8px;\n  border-radius: 8px;\n  border: 1px solid var(--we-border);\n  background: var(--we-surface);\n  color: var(--we-text);\n  font-size: 12px;\n}\n' : "";
  if (!css) return null;
  let styleEl = document.getElementById(FALLBACK_STYLE_ID);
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
async function loadSettings(context) {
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
    showMature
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
    context.settings.get("show_mature").catch(() => null)
  ]);
  const parsedRate = Number(videoPlaybackRate);
  const safeRate = Number.isFinite(parsedRate) && parsedRate >= 0.5 && parsedRate <= 1.5 ? parsedRate : DEFAULT_SETTINGS.videoPlaybackRate;
  return {
    sourceMode: sourceMode === "auto" || sourceMode === "local" || sourceMode === "bridge" ? sourceMode : DEFAULT_SETTINGS.sourceMode,
    bridgeUrl: normalizeBridgeUrl(bridgeUrl),
    fitMode: fitMode === "cover" || fitMode === "contain" ? fitMode : DEFAULT_SETTINGS.fitMode,
    backdropDim: parseNumberSetting(backdropDim, DEFAULT_SETTINGS.backdropDim, 0, 75),
    backdropBlur: parseNumberSetting(backdropBlur, DEFAULT_SETTINGS.backdropBlur, 0, 24),
    panelOpacity: parseNumberSetting(panelOpacity, DEFAULT_SETTINGS.panelOpacity, 10, 95),
    panelBlur: parseNumberSetting(panelBlur, DEFAULT_SETTINGS.panelBlur, 0, 24),
    videoMuted: typeof videoMuted === "boolean" ? videoMuted : DEFAULT_SETTINGS.videoMuted,
    videoVolume: parseNumberSetting(videoVolume, DEFAULT_SETTINGS.videoVolume, 0, 100),
    videoPlaybackRate: safeRate,
    pauseWhenUnfocused: typeof pauseWhenUnfocused === "boolean" ? pauseWhenUnfocused : DEFAULT_SETTINGS.pauseWhenUnfocused,
    showMature: typeof showMature === "boolean" ? showMature : DEFAULT_SETTINGS.showMature
  };
}
async function loadActiveRecord(context) {
  if (context.storage) {
    try {
      const saved = await context.storage.get(ACTIVE_RECORD_KEY);
      if (saved && typeof saved.id === "string" && saved.id) return saved;
    } catch {
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(FALLBACK_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.id === "string" && parsed.id) return parsed;
      }
    } catch {
    }
  }
  return null;
}
async function saveActiveRecord(context, record) {
  if (context.storage) {
    try {
      if (record) await context.storage.set(ACTIVE_RECORD_KEY, record);
      else await context.storage.remove(ACTIVE_RECORD_KEY);
    } catch {
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      if (record) localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(record));
      else localStorage.removeItem(FALLBACK_LS_KEY);
    } catch {
    }
  }
}
var activeDispose = null;
var plugin = {
  async activate(context) {
    if (activeDispose) {
      activeDispose();
      activeDispose = null;
    }
    const fallbackStyleEl = ensureFallbackStyles(PLUGIN_ID);
    let [settings, savedRecord] = await Promise.all([
      loadSettings(context),
      loadActiveRecord(context)
    ]);
    const layer = new WallpaperLayer(document, settings);
    layer.start();
    const localSource = new LocalWorkshopSource();
    let items = [];
    let activeRecord = savedRecord;
    let activeSource = "none";
    let bridgeHealth = null;
    let loading = false;
    let error = null;
    let disposed = false;
    const subscribers = /* @__PURE__ */ new Set();
    const notify = () => {
      for (const fn of subscribers) {
        try {
          fn();
        } catch {
        }
      }
    };
    const getPanelState = () => ({
      items,
      activeRecord,
      activeSource,
      bridgeHealth,
      localStatus: localSource.getStatus(),
      loading,
      error,
      paused: layer.isPaused(),
      coexistLiquidGlass: document.documentElement.getAttribute("data-ee-lg-active") === "true"
    });
    const applyWallpaperItem = async (item, silent = false) => {
      if (item.renderKind === "unsupported") {
        if (!silent) context.ui.showNotice("\u8BE5\u58C1\u7EB8\u7F3A\u5C11\u53EF\u663E\u793A\u7684\u5A92\u4F53\u6216\u5C01\u9762\u6587\u4EF6\u3002");
        return;
      }
      const mediaUrl = await item.resolveMediaUrl();
      if (!mediaUrl) {
        if (!silent) context.ui.showNotice(`\u65E0\u6CD5\u8BFB\u53D6\u58C1\u7EB8\u6587\u4EF6\uFF1A${item.title}`);
        return;
      }
      const previewUrl = await item.resolvePreviewUrl().catch(() => null);
      const record = {
        id: item.id,
        title: item.title,
        type: item.type,
        renderKind: item.renderKind,
        source: item.source
      };
      activeRecord = record;
      layer.setTarget({ record, mediaUrl, previewUrl });
      await saveActiveRecord(context, record);
      if (!silent) {
        if (item.note === "scene-preview") {
          context.ui.showNotice(`\u5DF2\u5E94\u7528\u300C${item.title}\u300D\uFF08Scene \u58C1\u7EB8\u4EE5\u9884\u89C8\u5C01\u9762\u5C55\u793A\uFF09`);
        } else if (item.note === "web-needs-bridge") {
          context.ui.showNotice(`\u5DF2\u5E94\u7528\u300C${item.title}\u300D\u5C01\u9762\u56FE\uFF08\u8FD0\u884C\u672C\u5730\u6865\u63A5\u53EF\u542F\u7528\u7F51\u9875\u52A8\u6001\u6548\u679C\uFF09`);
        } else {
          context.ui.showNotice(`\u5DF2\u5207\u6362\u58C1\u7EB8\uFF1A${item.title}`);
        }
      }
      notify();
    };
    const tryRestoreSavedWallpaper = async () => {
      if (!activeRecord || items.length === 0) return;
      const found = items.find((i) => i.id === activeRecord.id);
      if (found) {
        await applyWallpaperItem(found, true);
      }
    };
    const loadFromBridge = async (refresh = false, quiet = false) => {
      const networkFetch = context.network?.fetch;
      const health = await checkBridgeHealth(networkFetch, settings.bridgeUrl);
      bridgeHealth = health;
      if (!health) {
        if (!quiet) {
          error = !networkFetch ? "\u5F53\u524D EdgeEver \u73AF\u5883\u672A\u6388\u4E88 network \u6743\u9650\uFF0C\u8BF7\u76F4\u63A5\u4F7F\u7528\u300C\u9009\u62E9 431960 \u76EE\u5F55\u300D\u3002" : `\u672A\u68C0\u6D4B\u5230\u672C\u5730\u6865\u63A5\u670D\u52A1\uFF08${settings.bridgeUrl}\uFF09\u3002\u5982\u9700\u4F7F\u7528\u6865\u63A5\uFF0C\u8BF7\u5148\u8FD0\u884C npm run bridge\uFF0C\u6216\u76F4\u63A5\u70B9\u51FB\u300C\u9009\u62E9 431960 \u76EE\u5F55\u300D\u3002`;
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
          error = err instanceof Error ? err.message : "\u8BFB\u53D6\u672C\u5730\u6865\u63A5\u58C1\u7EB8\u5E93\u5931\u8D25\u3002";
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
          error = "\u6240\u9009\u76EE\u5F55\u4E2D\u672A\u53D1\u73B0 Wallpaper Engine \u58C1\u7EB8\uFF08\u8BF7\u9009\u62E9 steamapps/workshop/content/431960 \u76EE\u5F55\uFF09\u3002";
        } else {
          context.ui.showNotice(`\u5DF2\u626B\u63CF\u5230 ${scanned.length} \u4E2A\u8BA2\u9605\u58C1\u7EB8\u3002`);
          await tryRestoreSavedWallpaper();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
        } else {
          error = err instanceof Error ? err.message : "\u8BFB\u53D6\u672C\u5730\u76EE\u5F55\u5931\u8D25\u3002";
        }
      } finally {
        loading = false;
        notify();
      }
    };
    const importFileList = async (files) => {
      loading = true;
      error = null;
      notify();
      try {
        const scanned = await localSource.importFromFileList(files);
        if (disposed) return;
        items = scanned;
        activeSource = "local";
        context.ui.showNotice(`\u5DF2\u5BFC\u5165 ${scanned.length} \u4E2A\u8BA2\u9605\u58C1\u7EB8\u3002`);
        await tryRestoreSavedWallpaper();
      } catch (err) {
        error = err instanceof Error ? err.message : "\u5BFC\u5165\u76EE\u5F55\u5931\u8D25\u3002";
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
        context.ui.showNotice(`\u5DF2\u6062\u590D\u58C1\u7EB8\u76EE\u5F55\u6743\u9650\uFF0C\u5171 ${scanned.length} \u9879\u3002`);
        await tryRestoreSavedWallpaper();
      } catch (err) {
        error = err instanceof Error ? err.message : "\u6062\u590D\u76EE\u5F55\u6743\u9650\u5931\u8D25\u3002";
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
          error = err instanceof Error ? err.message : "\u5237\u65B0\u672C\u5730\u58C1\u7EB8\u76EE\u5F55\u5931\u8D25\u3002";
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
        context.ui.showNotice("\u58C1\u7EB8\u5E93\u4E3A\u7A7A\uFF0C\u8BF7\u5148\u9009\u62E9 Wallpaper Engine \u76EE\u5F55\u6216\u542F\u52A8\u672C\u5730\u6865\u63A5\u3002");
        void context.ui.panels.open(PANEL_ID);
        return;
      }
      const pool = candidates.length > 1 && activeRecord ? candidates.filter((i) => i.id !== activeRecord.id) : candidates;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      await applyWallpaperItem(pick, false);
    };
    const clearWallpaper = async () => {
      activeRecord = null;
      layer.setTarget(null);
      await saveActiveRecord(context, null);
      context.ui.showNotice("\u5DF2\u6E05\u9664 Wallpaper Engine \u58C1\u7EB8\u3002");
      notify();
    };
    let internalSettingWrites = 0;
    const patchSettings = async (patch) => {
      const mapping = [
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
        ["showMature", "show_mature"]
      ];
      settings = { ...settings, ...patch };
      layer.updateSettings(settings);
      notify();
      internalSettingWrites++;
      try {
        for (const [prop, key] of mapping) {
          if (patch[prop] !== void 0) {
            const raw = prop === "videoPlaybackRate" ? String(patch[prop]) : patch[prop];
            await context.settings.set(key, raw);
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
      title: "Wallpaper Engine \u58C1\u7EB8\u5E93",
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
          onRefreshBridge: () => loadFromBridge(true, false).then(() => void 0),
          onRefreshLibrary: refreshLibrary,
          onSelectWallpaper: (item) => applyWallpaperItem(item, false),
          onRandomWallpaper: randomWallpaper,
          onTogglePause: () => {
            const paused = layer.toggleManualPause();
            context.ui.showNotice(paused ? "\u5DF2\u6682\u505C\u52A8\u6001\u58C1\u7EB8" : "\u5DF2\u6062\u590D\u52A8\u6001\u58C1\u7EB8");
            notify();
          },
          onClearWallpaper: clearWallpaper,
          subscribe: (fn) => {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
          }
        });
      }
    });
    const disposeOpenCmd = context.commands.register({
      id: "open-wallpaper-library",
      title: "\u6253\u5F00 Wallpaper Engine \u8BA2\u9605\u58C1\u7EB8\u5E93",
      run: () => context.ui.panels.open(PANEL_ID)
    });
    const disposeRandomCmd = context.commands.register({
      id: "random-wallpaper",
      title: "\u968F\u673A\u5207\u6362 Wallpaper Engine \u8BA2\u9605\u58C1\u7EB8",
      run: randomWallpaper
    });
    const disposePauseCmd = context.commands.register({
      id: "toggle-wallpaper-playback",
      title: "\u6682\u505C / \u6062\u590D\u52A8\u6001\u58C1\u7EB8\u64AD\u653E",
      run: () => {
        const paused = layer.toggleManualPause();
        context.ui.showNotice(paused ? "\u5DF2\u6682\u505C\u52A8\u6001\u58C1\u7EB8" : "\u5DF2\u6062\u590D\u52A8\u6001\u58C1\u7EB8");
        notify();
      }
    });
    const disposeClearCmd = context.commands.register({
      id: "clear-wallpaper",
      title: "\u6E05\u9664 Wallpaper Engine \u58C1\u7EB8",
      run: clearWallpaper
    });
    let disposeSidebar = null;
    try {
      const reg = context.ui.sidebar?.registerItem?.({
        id: "wallpaper-engine-library",
        label: "\u8BA2\u9605\u58C1\u7EB8",
        icon: "image",
        onClick: () => context.ui.panels.open(PANEL_ID)
      });
      if (typeof reg === "function") {
        disposeSidebar = reg;
      } else if (reg && typeof reg.dispose === "function") {
        disposeSidebar = () => reg.dispose?.();
      }
    } catch {
    }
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
          `\u4E0A\u6B21\u4F7F\u7528\u7684\u58C1\u7EB8\u300C${activeRecord.title}\u300D\u9700\u8981\u91CD\u65B0\u6388\u6743\u76EE\u5F55\u8BFB\u53D6\uFF0C\u8BF7\u6253\u5F00\u300C\u8BA2\u9605\u58C1\u7EB8\u300D\u4E00\u952E\u6062\u590D\u3002`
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
  }
};
var index_default = plugin;
export {
  index_default as default
};
