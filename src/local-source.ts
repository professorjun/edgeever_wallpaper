import type { WallpaperItem } from "./types";
import { classifyWorkshopFiles, parseProjectJson } from "./workshop-parser";

interface DirectoryHandleLike {
  kind: "directory";
  name: string;
  entries(): AsyncIterable<[string, FileHandleLike | DirectoryHandleLike]>;
  getFileHandle(name: string): Promise<FileHandleLike>;
  queryPermission?(desc?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(desc?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}

interface FileHandleLike {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}

const IDB_NAME = "ee_wallpaper_engine_handles_v1";
const IDB_STORE = "handles";
const IDB_DIR_KEY = "workshop_dir";

function openHandleDb(): Promise<IDBDatabase | null> {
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

async function saveSavedDirHandle(handle: DirectoryHandleLike): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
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

async function loadSavedDirHandle(): Promise<DirectoryHandleLike | null> {
  const db = await openHandleDb();
  if (!db) return null;
  const handle = await new Promise<DirectoryHandleLike | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_DIR_KEY);
      req.onsuccess = () => resolve((req.result as DirectoryHandleLike | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return handle;
}

async function clearSavedDirHandle(): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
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

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function"
  );
}

export interface LocalFolderStatus {
  hasSavedHandle: boolean;
  needsPermission: boolean;
  directoryName: string | null;
}

export class LocalWorkshopSource {
  private dirHandle: DirectoryHandleLike | null = null;
  private directoryName: string | null = null;
  private needsPermission = false;
  private readonly objectUrls = new Map<string, string>();

  getStatus(): LocalFolderStatus {
    return {
      hasSavedHandle: this.dirHandle !== null,
      needsPermission: this.needsPermission,
      directoryName: this.directoryName,
    };
  }

  private cacheObjectUrl(cacheKey: string, file: File): string {
    const existing = this.objectUrls.get(cacheKey);
    if (existing) return existing;
    const url = URL.createObjectURL(file);
    this.objectUrls.set(cacheKey, url);
    return url;
  }

  revokeAllUrls(): void {
    for (const url of this.objectUrls.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors
      }
    }
    this.objectUrls.clear();
  }

  /**
   * Attempts silent restore from IndexedDB without requiring a user gesture.
   */
  async trySilentRestore(): Promise<WallpaperItem[] | null> {
    const saved = await loadSavedDirHandle();
    if (!saved) return null;
    this.dirHandle = saved;
    this.directoryName = saved.name || "431960";

    try {
      const perm = saved.queryPermission
        ? await saved.queryPermission({ mode: "read" })
        : "granted";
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
  async requestSavedPermission(): Promise<WallpaperItem[]> {
    if (!this.dirHandle) {
      throw new Error("尚未关联本地壁纸目录，请点击「选择壁纸目录」。");
    }
    const perm = this.dirHandle.requestPermission
      ? await this.dirHandle.requestPermission({ mode: "read" })
      : "granted";
    if (perm !== "granted") {
      throw new Error("浏览器未授予目录读取权限，请重试。");
    }
    this.needsPermission = false;
    return await this.scanDirectoryHandle(this.dirHandle);
  }

  async pickDirectory(): Promise<WallpaperItem[]> {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { id?: string; mode?: "read" }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;
    if (typeof picker !== "function") {
      throw new Error("当前浏览器不支持目录选择器，请使用兼容文件导入。");
    }
    const handle = await picker({ id: "edgeever-wallpaper-engine", mode: "read" });
    this.dirHandle = handle;
    this.directoryName = handle.name || "431960";
    this.needsPermission = false;
    await saveSavedDirHandle(handle);
    return await this.scanDirectoryHandle(handle);
  }

  async rescanCurrentHandle(): Promise<WallpaperItem[]> {
    if (!this.dirHandle) return [];
    if (this.needsPermission) {
      return await this.requestSavedPermission();
    }
    return await this.scanDirectoryHandle(this.dirHandle);
  }

  async clearSavedDirectory(): Promise<void> {
    this.dirHandle = null;
    this.directoryName = null;
    this.needsPermission = false;
    this.revokeAllUrls();
    await clearSavedDirHandle();
  }

  /**
   * Fallback importer for browsers without File System Access API (`<input webkitdirectory>`).
   */
  async importFromFileList(files: FileList | File[]): Promise<WallpaperItem[]> {
    this.revokeAllUrls();
    const list = Array.from(files);
    if (list.length === 0) return [];

    const groups = new Map<string, Map<string, File>>();
    let rootLabel = "已导入目录";

    for (const file of list) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = rel.replace(/\\/g, "/").split("/").filter(Boolean);
      if (parts.length >= 3) {
        rootLabel = parts[0]!;
        const folderId = parts[1]!;
        const innerName = parts.slice(2).join("/");
        if (!groups.has(folderId)) groups.set(folderId, new Map());
        groups.get(folderId)!.set(innerName, file);
      } else if (parts.length === 2) {
        rootLabel = parts[0]!;
        const folderId = parts[0]!;
        const innerName = parts[1]!;
        if (!groups.has(folderId)) groups.set(folderId, new Map());
        groups.get(folderId)!.set(innerName, file);
      } else {
        const folderId = "single";
        if (!groups.has(folderId)) groups.set(folderId, new Map());
        groups.get(folderId)!.set(file.name, file);
      }
    }

    this.directoryName = rootLabel;
    this.needsPermission = false;

    const items: WallpaperItem[] = [];
    for (const [id, fileMap] of groups.entries()) {
      const topFiles = Array.from(fileMap.keys()).filter((name) => !name.includes("/"));
      const projectKey = topFiles.find((n) => n.toLowerCase() === "project.json");
      let project = {};
      if (projectKey) {
        try {
          project = parseProjectJson(await fileMap.get(projectKey)!.text());
        } catch {
          project = {};
        }
      }
      const classified = classifyWorkshopFiles(project, topFiles, "local");
      if (!classified.mediaFile && !classified.previewFile) continue;

      const mediaFileObj = classified.mediaFile ? fileMap.get(classified.mediaFile) ?? null : null;
      const previewFileObj = classified.previewFile
        ? fileMap.get(classified.previewFile) ?? null
        : null;

      const parsedProject = project as { title?: string; tags?: string[]; contentrating?: string };
      items.push({
        id,
        title: parsedProject.title?.trim() || id,
        type: classified.type,
        renderKind: classified.renderKind,
        contentRating: parsedProject.contentrating?.trim() || "Everyone",
        tags: Array.isArray(parsedProject.tags)
          ? parsedProject.tags.filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
          : [],
        source: "local",
        mediaFile: classified.mediaFile,
        previewFile: classified.previewFile,
        fileSize: mediaFileObj?.size ?? 0,
        note: classified.note,
        resolvePreviewUrl: async () =>
          previewFileObj ? this.cacheObjectUrl(`preview:${id}`, previewFileObj) : null,
        resolveMediaUrl: async () =>
          mediaFileObj ? this.cacheObjectUrl(`media:${id}`, mediaFileObj) : null,
      });
    }

    items.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return items;
  }

  private async scanDirectoryHandle(root: DirectoryHandleLike): Promise<WallpaperItem[]> {
    this.revokeAllUrls();
    const rootFiles = new Map<string, FileHandleLike>();
    const subDirs: Array<[string, DirectoryHandleLike]> = [];

    for await (const [name, handle] of root.entries()) {
      if (handle.kind === "file") {
        rootFiles.set(name, handle);
      } else if (handle.kind === "directory") {
        subDirs.push([name, handle]);
      }
    }

    const items: WallpaperItem[] = [];

    // Support picking a single wallpaper folder directly (contains project.json at root)
    if (Array.from(rootFiles.keys()).some((k) => k.toLowerCase() === "project.json")) {
      const single = await this.buildItemFromHandles(root.name || "wallpaper", rootFiles);
      if (single) items.push(single);
      return items;
    }

    for (const [id, dirHandle] of subDirs) {
      const fileHandles = new Map<string, FileHandleLike>();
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

  private async buildItemFromHandles(
    id: string,
    fileHandles: Map<string, FileHandleLike>,
  ): Promise<WallpaperItem | null> {
    const fileNames = Array.from(fileHandles.keys());
    const projectKey = fileNames.find((n) => n.toLowerCase() === "project.json");
    let project: ReturnType<typeof parseProjectJson> = {};
    if (projectKey) {
      try {
        const f = await fileHandles.get(projectKey)!.getFile();
        project = parseProjectJson(await f.text());
      } catch {
        project = {};
      }
    }

    const classified = classifyWorkshopFiles(project, fileNames, "local");
    if (!classified.mediaFile && !classified.previewFile) return null;

    const previewHandle = classified.previewFile
      ? fileHandles.get(classified.previewFile) ?? null
      : null;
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
      tags: Array.isArray(project.tags)
        ? project.tags.filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
        : [],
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
      },
    };
  }
}
