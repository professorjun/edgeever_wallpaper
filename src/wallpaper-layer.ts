import {
  clamp,
  type ActiveRenderTarget,
  type WallpaperSettings,
} from "./types";

const LAYER_ID = "edgeever-wallpaper-engine-layer";

function isSafeWallpaperUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("blob:")) return true;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return true;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "127.0.0.1" || host === "localhost")
    );
  } catch {
    return false;
  }
}

export class WallpaperLayer {
  private readonly doc: Document;
  private settings: WallpaperSettings;
  private target: ActiveRenderTarget | null = null;
  private root: HTMLDivElement | null = null;
  private mediaHost: HTMLDivElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private imgEl: HTMLImageElement | null = null;
  private iframeEl: HTMLIFrameElement | null = null;
  private scrimEl: HTMLDivElement | null = null;
  private manualPaused = false;
  private windowFocused = true;
  private lgObserver: MutationObserver | null = null;

  constructor(doc: Document, settings: WallpaperSettings) {
    this.doc = doc;
    this.settings = settings;
  }

  start(): void {
    if (!this.root?.isConnected) {
      const root = this.doc.createElement("div");
      root.id = LAYER_ID;
      root.setAttribute("aria-hidden", "true");
      root.style.cssText =
        "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:0;overflow:hidden;";

      const mediaHost = this.doc.createElement("div");
      mediaHost.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden;";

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
        attributeFilter: ["data-ee-lg-active", "class"],
      });
    }

    this.apply();
  }

  setTarget(target: ActiveRenderTarget | null): void {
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

  getTarget(): ActiveRenderTarget | null {
    return this.target;
  }

  updateSettings(settings: WallpaperSettings): void {
    this.settings = settings;
    if (!this.root?.isConnected) {
      this.start();
      return;
    }
    this.apply();
  }

  setWindowFocused(focused: boolean): void {
    this.windowFocused = focused;
    this.syncPlaybackState();
  }

  toggleManualPause(): boolean {
    this.manualPaused = !this.manualPaused;
    this.syncPlaybackState();
    return this.manualPaused;
  }

  isPaused(): boolean {
    return this.manualPaused;
  }

  reassert(): void {
    if (!this.root?.isConnected) {
      this.start();
      return;
    }
    this.syncHostAttributes();
    this.syncPlaybackState();
  }

  private clearActiveMedia(): void {
    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch {
        // Ignore pause error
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

  private syncHostAttributes(): void {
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
        Math.max(0.08, opacity - 0.1).toFixed(2),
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

  private apply(): void {
    this.syncHostAttributes();
    if (!this.root || !this.mediaHost || !this.scrimEl) return;

    const blur = clamp(this.settings.backdropBlur, 0, 24);
    this.mediaHost.style.filter = blur > 0 ? `blur(${blur}px)` : "none";
    this.mediaHost.style.transform = blur > 0 ? "scale(1.04)" : "none";

    const dim = clamp(this.settings.backdropDim, 0, 75);
    this.scrimEl.style.background =
      this.target && dim > 0 ? `rgba(0, 0, 0, ${(dim / 100).toFixed(2)})` : "transparent";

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
        video.style.cssText =
          "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none;";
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
        iframe.style.cssText =
          "position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;";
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
        img.style.cssText =
          "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none;";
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

  private syncPlaybackState(): void {
    if (!this.videoEl) return;
    const docHidden = typeof this.doc.hidden === "boolean" ? this.doc.hidden : false;
    const shouldPause =
      this.manualPaused || docHidden || (this.settings.pauseWhenUnfocused && !this.windowFocused);
    try {
      if (shouldPause) {
        this.videoEl.pause();
      } else {
        const res = this.videoEl.play();
        if (res && typeof (res as Promise<void>).catch === "function") {
          void (res as Promise<void>).catch(() => undefined);
        }
      }
    } catch {
      // Ignore autoplay restriction or test stub errors
    }
  }

  dispose(): void {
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
}
