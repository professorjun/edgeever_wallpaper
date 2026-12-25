import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORKSHOP_APP_ID = "431960";
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 41960;

const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv", ".ogg", ".mkv"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"]);
const WEB_EXTS = new Set([".html", ".htm"]);

const MIME_MAP = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".ogg": "video/ogg",
  ".mkv": "video/x-matroska",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

export function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || "application/octet-stream";
}

/**
 * Extracts library root paths from Steam's libraryfolders.vdf.
 */
export function parseLibraryFoldersVdf(content) {
  if (typeof content !== "string" || !content) return [];
  const results = [];
  const regex = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const raw = match[1].replace(/\\\\/g, "\\").trim();
    if (raw) results.push(raw);
  }
  return Array.from(new Set(results));
}

/**
 * Resolves a relative URL path safely inside baseDir, blocking path traversal and null bytes.
 */
export function resolveSafeSubpath(baseDir, rawRelPath) {
  if (typeof rawRelPath !== "string" || rawRelPath.includes("\0")) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawRelPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const cleaned = decoded.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned) return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const isWin = process.platform === "win32";
  const normBase = isWin ? resolvedBase.toLowerCase() : resolvedBase;
  const normTarget = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
  const prefix = normBase.endsWith(path.sep) ? normBase : `${normBase}${path.sep}`;
  if (!normTarget.startsWith(prefix)) return null;
  return resolvedTarget;
}

/**
 * Parses a single HTTP Range header ("bytes=start-end") against total file size.
 */
export function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== "string") return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };

  let start;
  let end;
  if (!startStr) {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr ? Number.parseInt(endStr, 10) : totalSize - 1;
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, totalSize - 1), invalid: false };
}

function readWindowsSteamPath() {
  if (process.platform !== "win32") return null;
  try {
    const out = execFileSync(
      "reg",
      ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const match = /SteamPath\s+REG_\w+\s+(.+)/i.exec(out);
    if (match && match[1]) {
      return path.normalize(match[1].trim());
    }
  } catch {
    // Steam registry entry unavailable
  }
  return null;
}

export async function discoverWorkshopDirs(explicitDirs = []) {
  const candidates = new Set();

  for (const dir of explicitDirs) {
    if (!dir) continue;
    const norm = path.resolve(dir);
    candidates.add(norm);
    const nested = path.join(norm, "steamapps", "workshop", "content", WORKSHOP_APP_ID);
    candidates.add(nested);
  }

  const steamRoots = new Set();
  const regPath = readWindowsSteamPath();
  if (regPath) steamRoots.add(regPath);

  if (process.platform === "win32") {
    for (const drive of ["C", "D", "E", "F", "G"]) {
      for (const rel of [
        "Program Files (x86)\\Steam",
        "Program Files\\Steam",
        "Steam",
        "SteamLibrary",
        "Games\\Steam",
        "Games\\SteamLibrary",
      ]) {
        const p = `${drive}:\\${rel}`;
        if (existsSync(p)) steamRoots.add(p);
      }
    }
  } else if (process.platform === "darwin") {
    steamRoots.add(path.join(os.homedir(), "Library", "Application Support", "Steam"));
  } else {
    steamRoots.add(path.join(os.homedir(), ".local", "share", "Steam"));
    steamRoots.add(path.join(os.homedir(), ".steam", "steam"));
  }

  for (const root of Array.from(steamRoots)) {
    const vdfPath = path.join(root, "steamapps", "libraryfolders.vdf");
    if (existsSync(vdfPath)) {
      try {
        const vdfContent = await readFile(vdfPath, "utf8");
        for (const libPath of parseLibraryFoldersVdf(vdfContent)) {
          steamRoots.add(libPath);
        }
      } catch {
        // Ignore unreadable VDF
      }
    }
  }

  for (const root of steamRoots) {
    candidates.add(path.join(root, "steamapps", "workshop", "content", WORKSHOP_APP_ID));
  }

  const existing = [];
  for (const dir of candidates) {
    try {
      const s = await stat(dir);
      if (s.isDirectory()) existing.push(dir);
    } catch {
      // Directory does not exist
    }
  }
  return Array.from(new Set(existing));
}

function classifyWallpaper(project, files) {
  const rawType = typeof project.type === "string" ? project.type.trim().toLowerCase() : "";
  const declaredFile = typeof project.file === "string" ? project.file.trim().replace(/\\/g, "/") : "";
  const declaredPreview =
    typeof project.preview === "string" ? project.preview.trim().replace(/\\/g, "/") : "";

  const lowerLookup = new Map(files.map((f) => [f.toLowerCase(), f]));
  const findFile = (candidate) => {
    if (!candidate) return null;
    const clean = candidate.replace(/^\/+/, "");
    return lowerLookup.get(clean.toLowerCase()) || null;
  };

  const previewFile =
    findFile(declaredPreview) ||
    files.find((f) => /^preview\.(gif|jpg|jpeg|png|webp)$/i.test(f)) ||
    files.find((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase())) ||
    null;

  const mainFile = findFile(declaredFile);
  const mainExt = mainFile ? path.extname(mainFile).toLowerCase() : "";

  if (rawType === "video" || VIDEO_EXTS.has(mainExt)) {
    const videoFile =
      (mainFile && VIDEO_EXTS.has(mainExt) ? mainFile : null) ||
      files.find((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase())) ||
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
      (mainFile && WEB_EXTS.has(mainExt) ? mainFile : null) ||
      findFile("index.html") ||
      files.find((f) => WEB_EXTS.has(path.extname(f).toLowerCase())) ||
      null;
    if (htmlFile) {
      return {
        type: "web",
        renderKind: "web",
        mediaFile: htmlFile,
        previewFile,
        note: null,
      };
    }
  }

  if (mainFile && IMAGE_EXTS.has(mainExt)) {
    return {
      type: "image",
      renderKind: "image",
      mediaFile: mainFile,
      previewFile: previewFile || mainFile,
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

  const fallbackVideo = files.find((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()));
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

export async function scanWorkshopDirs(workshopDirs) {
  const items = [];
  const dirMap = new Map();

  for (const rootDir of workshopDirs) {
    let entries;
    try {
      entries = await readdir(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const itemDir = path.join(rootDir, entry.name);
      const id = entry.name;
      if (dirMap.has(id)) continue;

      let childEntries;
      try {
        childEntries = await readdir(itemDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const files = childEntries.filter((c) => c.isFile()).map((c) => c.name);
      let project = {};
      if (files.some((f) => f.toLowerCase() === "project.json")) {
        try {
          const raw = await readFile(path.join(itemDir, "project.json"), "utf8");
          project = JSON.parse(raw.replace(/^\uFEFF/, ""));
        } catch {
          project = {};
        }
      }

      const info = classifyWallpaper(project, files);
      if (!info.mediaFile && !info.previewFile) continue;

      let fileSize = 0;
      if (info.mediaFile) {
        try {
          const s = await stat(path.join(itemDir, info.mediaFile));
          fileSize = s.size;
        } catch {
          fileSize = 0;
        }
      }

      const title =
        typeof project.title === "string" && project.title.trim() ? project.title.trim() : id;
      const tags = Array.isArray(project.tags)
        ? project.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())
        : [];
      const contentRating =
        typeof project.contentrating === "string" && project.contentrating.trim()
          ? project.contentrating.trim()
          : "Everyone";

      dirMap.set(id, itemDir);
      items.push({
        id,
        title,
        type: info.type,
        renderKind: info.renderKind,
        contentRating,
        tags,
        mediaFile: info.mediaFile,
        previewFile: info.previewFile,
        fileSize,
        note: info.note,
      });
    }
  }

  items.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  return { items, dirMap };
}

function encodeMediaPath(id, relFile) {
  const encodedRel = relFile
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/media/${encodeURIComponent(id)}/${encodedRel}`;
}

export function isAllowedOrigin(origin, extraAllowedOrigins = []) {
  if (!origin || typeof origin !== "string") return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed === "null") return false;

  const extraSet = new Set(
    extraAllowedOrigins
      .filter((item) => typeof item === "string" && item.trim())
      .map((item) => item.trim().replace(/\/+$/, "").toLowerCase()),
  );
  if (extraSet.has(trimmed.replace(/\/+$/, "").toLowerCase())) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    if (protocol === "edgeever:" || protocol === "app:") return true;
    if (protocol !== "http:" && protocol !== "https:") return false;
    if (host === "127.0.0.1" || host === "localhost") return true;
    if (protocol === "https:" && (host === "edgeever.org" || host.endsWith(".edgeever.org"))) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function createBridgeServer(options = {}) {
  const explicitDirs = options.dirs || [];
  const extraAllowedOrigins = options.allowedOrigins || [];
  let cachedScan = null;
  let lastScanMs = 0;

  async function getLibrary(force = false) {
    const now = Date.now();
    if (!force && cachedScan && now - lastScanMs < 5000) {
      return cachedScan;
    }
    const workshopDirs = await discoverWorkshopDirs(explicitDirs);
    const scanned = await scanWorkshopDirs(workshopDirs);
    cachedScan = { workshopDirs, ...scanned };
    lastScanMs = now;
    return cachedScan;
  }

  return http.createServer(async (req, res) => {
    res.setHeader("Vary", "Origin");
    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";

    if (originHeader) {
      if (!isAllowedOrigin(originHeader, extraAllowedOrigins)) {
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            error: "Origin not allowed. Pass --allow-origin <your-edgeever-origin> when starting bridge.",
          }),
        );
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
      if (req.headers["access-control-request-private-network"] === "true") {
        res.setHeader("Access-Control-Allow-Private-Network", "true");
      }
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const rawPathname = (req.url || "/").split("?")[0] || "/";
    if (
      rawPathname.startsWith("/media/") &&
      /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)|%2f|%5c|\\|%00/i.test(rawPathname.slice("/media/".length))
    ) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden path");
      return;
    }

    const url = new URL(req.url || "/", `http://${DEFAULT_HOST}:${DEFAULT_PORT}`);

    if (url.pathname === "/health") {
      const force = url.searchParams.get("refresh") === "1";
      const lib = await getLibrary(force);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          ok: true,
          service: "edgeever-wallpaper-engine-bridge",
          version: "1.0.1",
          workshopDirs: lib.workshopDirs,
          count: lib.items.length,
        }),
      );
      return;
    }

    if (url.pathname === "/api/wallpapers") {
      const force = url.searchParams.get("refresh") === "1";
      const lib = await getLibrary(force);
      const wallpapers = lib.items.map((item) => ({
        ...item,
        previewPath: item.previewFile ? encodeMediaPath(item.id, item.previewFile) : null,
        mediaPath: item.mediaFile ? encodeMediaPath(item.id, item.mediaFile) : null,
      }));
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ workshopDirs: lib.workshopDirs, wallpapers }));
      return;
    }

    if (url.pathname.startsWith("/media/")) {
      const rest = url.pathname.slice("/media/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx <= 0) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid media path");
        return;
      }
      let id;
      try {
        id = decodeURIComponent(rest.slice(0, slashIdx));
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid wallpaper id");
        return;
      }
      const relPath = rest.slice(slashIdx + 1);
      const lib = await getLibrary(false);
      const itemDir = lib.dirMap.get(id);
      if (!itemDir) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Wallpaper not found");
        return;
      }

      const targetPath = resolveSafeSubpath(itemDir, relPath);
      if (!targetPath) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden path");
        return;
      }

      let fileStat;
      try {
        fileStat = await stat(targetPath);
        if (!fileStat.isFile()) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not a file");
          return;
        }
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("File not found");
        return;
      }

      const totalSize = fileStat.size;
      const contentType = getMimeType(targetPath);
      const rangeHeader = req.headers.range;

      if (rangeHeader) {
        const parsed = parseByteRange(rangeHeader, totalSize);
        if (!parsed || parsed.invalid) {
          res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
          res.end();
          return;
        }
        const chunkLen = parsed.end - parsed.start + 1;
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Length": String(chunkLen),
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "public, max-age=3600",
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        createReadStream(targetPath, { start: parsed.start, end: parsed.end }).pipe(res);
        return;
      }

      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(totalSize),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(targetPath).pipe(res);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Not Found" }));
  });
}

function parseCliArgs(argv) {
  const dirs = [];
  const allowedOrigins = [];
  let port = Number(process.env.PORT || DEFAULT_PORT);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dir" && argv[i + 1]) {
      dirs.push(argv[++i]);
    } else if (arg === "--allow-origin" && argv[i + 1]) {
      allowedOrigins.push(argv[++i]);
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) port = parsed;
    }
  }
  if (process.env.WE_WORKSHOP_DIR) {
    for (const part of process.env.WE_WORKSHOP_DIR.split(/[;,]/)) {
      if (part.trim()) dirs.push(part.trim());
    }
  }
  if (process.env.BRIDGE_ALLOWED_ORIGINS) {
    for (const part of process.env.BRIDGE_ALLOWED_ORIGINS.split(/[;,]/)) {
      if (part.trim()) allowedOrigins.push(part.trim());
    }
  }
  return { dirs, allowedOrigins, port };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const { dirs, allowedOrigins, port } = parseCliArgs(process.argv.slice(2));
  const server = createBridgeServer({ dirs, allowedOrigins });
  server.listen(port, DEFAULT_HOST, async () => {
    const found = await discoverWorkshopDirs(dirs);
    console.log(`EdgeEver Wallpaper Engine local bridge running on http://${DEFAULT_HOST}:${port}`);
    if (allowedOrigins.length > 0) {
      console.log(`Extra allowed CORS origins: ${allowedOrigins.join(", ")}`);
    } else {
      console.log(
        "Allowed CORS origins: loopback (127.0.0.1/localhost), edgeever://, and https://*.edgeever.org (pass --allow-origin <origin> for self-hosted domains).",
      );
    }
    if (found.length > 0) {
      console.log("Detected Wallpaper Engine workshop directories:");
      for (const d of found) console.log(`  - ${d}`);
    } else {
      console.log(
        "No default Steam 431960 directory detected. Pass --dir <path-to-431960> or set WE_WORKSHOP_DIR.",
      );
    }
  });
}
