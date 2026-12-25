import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/types";
import { WallpaperLayer } from "../src/wallpaper-layer";

class FakeStyle {
  private props = new Map<string, string>();
  cssText = "";
  display = "";
  objectFit = "";
  background = "";
  filter = "";
  transform = "";

  setProperty(key: string, val: string) {
    this.props.set(key, val);
  }
  getPropertyValue(key: string) {
    return this.props.get(key) ?? "";
  }
  removeProperty(key: string) {
    this.props.delete(key);
  }
}

class FakeElement {
  tagName: string;
  id = "";
  src = "";
  alt = "";
  decoding = "";
  autoplay = false;
  loop = false;
  playsInline = false;
  muted = false;
  volume = 1;
  playbackRate = 1;
  style = new FakeStyle();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  private attrs = new Map<string, string>();
  pause = vi.fn();
  play = vi.fn(() => Promise.resolve());

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get isConnected(): boolean {
    return this.parent !== null || this.tagName === "HTML";
  }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  append(...nodes: FakeElement[]) {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  appendChild(node: FakeElement) {
    node.parent = this;
    this.children.push(node);
    return node;
  }
  prepend(node: FakeElement) {
    node.parent = this;
    this.children.unshift(node);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

function createFakeDoc() {
  const html = new FakeElement("html");
  const body = new FakeElement("body");
  html.appendChild(body);
  return {
    documentElement: html,
    body,
    hidden: false,
    createElement: (tag: string) => new FakeElement(tag),
  };
}

describe("WallpaperLayer", () => {
  it("renders video wallpapers with playback controls and auto-pauses on blur", () => {
    const fakeDoc = createFakeDoc();
    const layer = new WallpaperLayer(fakeDoc as unknown as Document, {
      ...DEFAULT_SETTINGS,
      videoMuted: false,
      videoVolume: 40,
      videoPlaybackRate: 0.75,
      pauseWhenUnfocused: true,
    });
    layer.start();
    layer.setTarget({
      record: {
        id: "123",
        title: "Cyber Rain",
        type: "video",
        renderKind: "video",
        source: "local",
      },
      mediaUrl: "blob:http://localhost/demo-video",
      previewUrl: null,
    });

    expect(fakeDoc.documentElement.getAttribute("data-ee-we-active")).toBe("true");
    expect(fakeDoc.documentElement.getAttribute("data-ee-we-coexist-lg")).toBe("false");

    const root = fakeDoc.body.children[0]!;
    const mediaHost = root.children[0]!;
    const video = mediaHost.children[0]!;
    expect(video.tagName).toBe("VIDEO");
    expect(video.muted).toBe(false);
    expect(video.volume).toBeCloseTo(0.4);
    expect(video.playbackRate).toBe(0.75);
    expect(video.play).toHaveBeenCalled();

    layer.setWindowFocused(false);
    expect(video.pause).toHaveBeenCalledTimes(1);

    layer.setWindowFocused(true);
    expect(video.play).toHaveBeenCalledTimes(2);

    expect(layer.toggleManualPause()).toBe(true);
    expect(video.pause).toHaveBeenCalledTimes(2);

    layer.dispose();
    expect(fakeDoc.documentElement.getAttribute("data-ee-we-active")).toBeNull();
    expect(fakeDoc.body.children).toHaveLength(0);
  });

  it("yields pane styling when Liquid Glass is active and renders sandboxed web iframes", () => {
    const fakeDoc = createFakeDoc();
    fakeDoc.documentElement.setAttribute("data-ee-lg-active", "true");

    const layer = new WallpaperLayer(fakeDoc as unknown as Document, { ...DEFAULT_SETTINGS });
    layer.start();
    layer.setTarget({
      record: {
        id: "456",
        title: "Clock Web",
        type: "web",
        renderKind: "web",
        source: "bridge",
      },
      mediaUrl: "http://127.0.0.1:41960/media/456/index.html",
      previewUrl: null,
    });

    expect(fakeDoc.documentElement.getAttribute("data-ee-we-coexist-lg")).toBe("true");
    const iframe = fakeDoc.body.children[0]!.children[0]!.children[0]!;
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");

    // Reject external non-loopback URLs
    layer.setTarget({
      record: {
        id: "999",
        title: "External",
        type: "web",
        renderKind: "web",
        source: "bridge",
      },
      mediaUrl: "https://evil.example.com/index.html",
      previewUrl: null,
    });
    expect(layer.getTarget()?.record.id).toBe("456");

    layer.dispose();
  });
});
