import http from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createBridgeServer,
  isAllowedOrigin,
  parseByteRange,
  parseLibraryFoldersVdf,
  resolveSafeSubpath,
} from "../scripts/bridge-server.mjs";
import { checkBridgeHealth, fetchBridgeWallpapers } from "../src/bridge-source";

describe("bridge-server helpers", () => {
  it("extracts paths from Steam libraryfolders.vdf", () => {
    const sample = `
      "libraryfolders"
      {
        "0" { "path" "C:\\\\Program Files (x86)\\\\Steam" }
        "1" { "path" "D:\\\\SteamLibrary" }
      }
    `;
    expect(parseLibraryFoldersVdf(sample)).toEqual([
      "C:\\Program Files (x86)\\Steam",
      "D:\\SteamLibrary",
    ]);
  });

  it("blocks path traversal and null bytes in resolveSafeSubpath", () => {
    const base = path.resolve(os.tmpdir(), "we-test-base");
    expect(resolveSafeSubpath(base, "video.mp4")).toBe(path.join(base, "video.mp4"));
    expect(resolveSafeSubpath(base, "assets/bg.png")).toBe(path.join(base, "assets", "bg.png"));
    expect(resolveSafeSubpath(base, "../secret.txt")).toBeNull();
    expect(resolveSafeSubpath(base, "%2e%2e/secret.txt")).toBeNull();
    expect(resolveSafeSubpath(base, "foo\0bar.mp4")).toBeNull();
  });

  it("parses HTTP Range headers accurately", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9, invalid: false });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99, invalid: false });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99, invalid: false });
    expect(parseByteRange("bytes=150-200", 100)).toEqual({ invalid: true });
    expect(parseByteRange("items=0-5", 100)).toEqual({ invalid: true });
  });

  it("enforces strict CORS origin allowlist", () => {
    expect(isAllowedOrigin("http://127.0.0.1:4179")).toBe(true);
    expect(isAllowedOrigin("http://localhost:3000")).toBe(true);
    expect(isAllowedOrigin("https://app.edgeever.org")).toBe(true);
    expect(isAllowedOrigin("edgeever://desktop")).toBe(true);
    expect(isAllowedOrigin("https://my.edgeever.site", ["https://my.edgeever.site"])).toBe(true);
    expect(isAllowedOrigin("https://evil.example.com")).toBe(false);
    expect(isAllowedOrigin("null")).toBe(false);
  });
});

describe("bridge-server HTTP endpoints", () => {
  let tmpWorkshop: string;
  let server: ReturnType<typeof createBridgeServer>;
  let baseUrl: string;

  beforeAll(async () => {
    tmpWorkshop = await mkdtemp(path.join(os.tmpdir(), "ee-we-workshop-"));
    const videoDir = path.join(tmpWorkshop, "1001");
    const webDir = path.join(tmpWorkshop, "1002");
    await mkdir(videoDir, { recursive: true });
    await mkdir(webDir, { recursive: true });

    await writeFile(
      path.join(videoDir, "project.json"),
      JSON.stringify({
        title: "Ocean Waves",
        type: "video",
        file: "waves.mp4",
        preview: "preview.jpg",
        tags: ["Nature"],
      }),
    );
    await writeFile(path.join(videoDir, "waves.mp4"), Buffer.from("0123456789ABCDEF"));
    await writeFile(path.join(videoDir, "preview.jpg"), Buffer.from("JPGDATA"));

    await writeFile(
      path.join(webDir, "project.json"),
      JSON.stringify({
        title: "Minimal Clock",
        type: "web",
        file: "index.html",
      }),
    );
    await writeFile(path.join(webDir, "index.html"), "<!doctype html><h1>Clock</h1>");

    server = createBridgeServer({
      dirs: [tmpWorkshop],
      allowedOrigins: ["https://selfhosted.edgeever.test"],
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind test bridge server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(tmpWorkshop, { recursive: true, force: true });
  });

  it("serves /health, /api/wallpapers, byte-range streaming, and blocks traversal", async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; count: number };
    expect(health.ok).toBe(true);
    expect(health.count).toBe(2);

    const listRes = await fetch(`${baseUrl}/api/wallpapers`);
    const listData = (await listRes.json()) as {
      wallpapers: Array<{ id: string; renderKind: string; mediaPath: string }>;
    };
    expect(listData.wallpapers).toHaveLength(2);
    const videoItem = listData.wallpapers.find((w) => w.id === "1001")!;
    expect(videoItem.renderKind).toBe("video");

    const rangeRes = await fetch(`${baseUrl}${videoItem.mediaPath}`, {
      headers: { Range: "bytes=2-5" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe("bytes 2-5/16");
    expect(await rangeRes.text()).toBe("2345");

    const badRangeRes = await fetch(`${baseUrl}${videoItem.mediaPath}`, {
      headers: { Range: "bytes=999-1000" },
    });
    expect(badRangeRes.status).toBe(416);

    const traversalStatus = await new Promise<number>((resolve, reject) => {
      const parsed = new URL(baseUrl);
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: "/media/1001/%2e%2e/1002/index.html",
          method: "GET",
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(traversalStatus).toBe(403);

    // Reject untrusted cross-origin browser requests while echoing allowlisted origins
    const evilRes = await fetch(`${baseUrl}/api/wallpapers`, {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(evilRes.status).toBe(403);
    expect(evilRes.headers.get("access-control-allow-origin")).toBeNull();

    const allowedRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://selfhosted.edgeever.test" },
    });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get("access-control-allow-origin")).toBe(
      "https://selfhosted.edgeever.test",
    );
    expect(allowedRes.headers.get("vary")).toContain("Origin");

    // Verify client bridge-source routes all requests through host context.network.fetch
    const hostFetch = vi.fn((input: string, init?: RequestInit & { transport?: string }) =>
      fetch(input, init),
    );
    const healthInfo = await checkBridgeHealth(hostFetch, baseUrl);
    expect(healthInfo?.ok).toBe(true);
    expect(hostFetch).toHaveBeenCalledWith(
      `${baseUrl}/health`,
      expect.objectContaining({ method: "GET", transport: "direct" }),
    );
    const fetched = await fetchBridgeWallpapers(hostFetch, baseUrl);
    expect(fetched.items).toHaveLength(2);
  });
});
