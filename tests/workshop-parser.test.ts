import { describe, expect, it } from "vitest";
import { normalizeBridgeUrl, parseNumberSetting, type WallpaperItem } from "../src/types";
import {
  classifyWorkshopFiles,
  filterWallpapers,
  formatFileSize,
  formatWallpaperBadge,
  parseProjectJson,
} from "../src/workshop-parser";

describe("workshop-parser", () => {
  it("parses project.json with UTF-8 BOM and handles invalid JSON safely", () => {
    const parsed = parseProjectJson('\uFEFF{"title":"Rainy Tokyo","type":"video","file":"bg.mp4"}');
    expect(parsed.title).toBe("Rainy Tokyo");
    expect(parsed.type).toBe("video");
    expect(parseProjectJson("{broken json")).toEqual({});
  });

  it("classifies video, image, web, and scene items accurately across local and bridge modes", () => {
    const video = classifyWorkshopFiles(
      { type: "video", file: "Loop.MP4", preview: "preview.jpg" },
      ["project.json", "Loop.MP4", "preview.jpg"],
      "local",
    );
    expect(video.type).toBe("video");
    expect(video.renderKind).toBe("video");
    expect(video.mediaFile).toBe("Loop.MP4");
    expect(video.previewFile).toBe("preview.jpg");

    const webBridge = classifyWorkshopFiles(
      { type: "web", file: "index.html", preview: "preview.jpg" },
      ["project.json", "index.html", "preview.jpg"],
      "bridge",
    );
    expect(webBridge.renderKind).toBe("web");
    expect(webBridge.mediaFile).toBe("index.html");
    expect(webBridge.note).toBeNull();

    const webLocal = classifyWorkshopFiles(
      { type: "web", file: "index.html", preview: "preview.jpg" },
      ["project.json", "index.html", "preview.jpg"],
      "local",
    );
    expect(webLocal.type).toBe("web");
    expect(webLocal.renderKind).toBe("image");
    expect(webLocal.mediaFile).toBe("preview.jpg");
    expect(webLocal.note).toBe("web-needs-bridge");

    const scene = classifyWorkshopFiles(
      { type: "scene", file: "scene.json", preview: "preview.gif" },
      ["project.json", "scene.pkg", "scene.json", "preview.gif"],
      "bridge",
    );
    expect(scene.type).toBe("scene");
    expect(scene.renderKind).toBe("image");
    expect(scene.mediaFile).toBe("preview.gif");
    expect(scene.note).toBe("scene-preview");

    const empty = classifyWorkshopFiles({ type: "scene" }, ["project.json", "scene.pkg"], "local");
    expect(empty.renderKind).toBe("unsupported");
  });

  it("filters by query, type, and Mature rating", () => {
    const makeItem = (patch: Partial<WallpaperItem>): WallpaperItem => ({
      id: "1",
      title: "Demo",
      type: "video",
      renderKind: "video",
      contentRating: "Everyone",
      tags: [],
      source: "local",
      mediaFile: "a.mp4",
      previewFile: "preview.jpg",
      fileSize: 1024,
      note: null,
      resolvePreviewUrl: async () => null,
      resolveMediaUrl: async () => null,
      ...patch,
    });

    const items = [
      makeItem({ id: "100", title: "Neon City", type: "video", tags: ["Cyberpunk"] }),
      makeItem({
        id: "200",
        title: "Sakura Rain",
        type: "scene",
        renderKind: "image",
        note: "scene-preview",
      }),
      makeItem({ id: "300", title: "Adult Pack", type: "video", contentRating: "Mature" }),
    ];

    expect(filterWallpapers(items, { query: "", typeFilter: "all", showMature: false })).toHaveLength(
      2,
    );
    expect(filterWallpapers(items, { query: "", typeFilter: "all", showMature: true })).toHaveLength(
      3,
    );
    expect(
      filterWallpapers(items, { query: "cyberpunk", typeFilter: "video", showMature: false }).map(
        (i) => i.id,
      ),
    ).toEqual(["100"]);
    expect(
      filterWallpapers(items, { query: "", typeFilter: "scene", showMature: false }).map(
        (i) => i.id,
      ),
    ).toEqual(["200"]);
  });

  it("validates loopback-only bridge URLs and numeric setting bounds", () => {
    expect(normalizeBridgeUrl("http://127.0.0.1:41960/extra")).toBe("http://127.0.0.1:41960");
    expect(normalizeBridgeUrl("http://localhost:5000")).toBe("http://localhost:5000");
    expect(normalizeBridgeUrl("https://evil.example.com")).toBe("http://127.0.0.1:41960");
    expect(normalizeBridgeUrl("javascript:alert(1)")).toBe("http://127.0.0.1:41960");
    expect(parseNumberSetting("0", 18, 0, 75)).toBe(0);
    expect(parseNumberSetting(999, 18, 0, 75)).toBe(75);
    expect(formatFileSize(1536 * 1024)).toBe("1.5 MB");
    expect(formatWallpaperBadge({ type: "scene", renderKind: "image", note: "scene-preview" })).toBe(
      "场景 · 封面图",
    );
  });
});
