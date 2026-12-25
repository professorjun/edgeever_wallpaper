import type { BridgeHealthInfo } from "./bridge-source";
import { supportsDirectoryPicker, type LocalFolderStatus } from "./local-source";
import {
  clamp,
  type ActiveWallpaperRecord,
  type PluginContext,
  type WallpaperItem,
  type WallpaperSettings,
} from "./types";
import {
  filterWallpapers,
  formatFileSize,
  formatWallpaperBadge,
  isMatureRating,
  type TypeFilter,
} from "./workshop-parser";

export interface PickerPanelState {
  items: WallpaperItem[];
  activeRecord: ActiveWallpaperRecord | null;
  activeSource: "bridge" | "local" | "none";
  bridgeHealth: BridgeHealthInfo | null;
  localStatus: LocalFolderStatus;
  loading: boolean;
  error: string | null;
  paused: boolean;
  coexistLiquidGlass: boolean;
}

export interface PickerPanelDeps {
  context: PluginContext;
  getState: () => PickerPanelState;
  getSettings: () => WallpaperSettings;
  onPatchSettings: (patch: Partial<WallpaperSettings>) => Promise<void>;
  onPreviewSettings: (patch: Partial<WallpaperSettings>) => void;
  onPickLocalDirectory: () => Promise<void>;
  onImportFileList: (files: FileList) => Promise<void>;
  onRestoreLocalPermission: () => Promise<void>;
  onRefreshBridge: () => Promise<void>;
  onRefreshLibrary: () => Promise<void>;
  onSelectWallpaper: (item: WallpaperItem) => Promise<void>;
  onRandomWallpaper: () => Promise<void>;
  onTogglePause: () => void;
  onClearWallpaper: () => Promise<void>;
  subscribe: (fn: () => void) => () => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const FILTER_TABS: Array<{ id: TypeFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "video", label: "动态视频" },
  { id: "web", label: "网页动态" },
  { id: "image", label: "静态图片" },
  { id: "scene", label: "场景封面" },
];

export function mountWallpaperPickerPanel(
  container: HTMLElement,
  deps: PickerPanelDeps,
): () => void {
  let query = "";
  let typeFilter: TypeFilter = "all";
  let lastGridSignature = "";

  container.classList.add("ee-we-panel-root");
  container.innerHTML = `
    <div class="ee-we-panel">
      <header class="ee-we-header">
        <div class="ee-we-header__main">
          <h2 class="ee-we-title">Wallpaper Engine 订阅壁纸库</h2>
          <p class="ee-we-subtitle">
            从本地 Steam 订阅目录（431960）选择动态视频、网页或封面壁纸。支持纯浏览器选目录，或配合可选本地桥接实现自动扫描与流式播放。
          </p>
        </div>
        <div class="ee-we-status-pill" data-role="source-pill">未连接壁纸目录</div>
      </header>

      <div class="ee-we-banner" data-role="permission-banner" hidden>
        <div class="ee-we-banner__text">
          已记住上次关联的壁纸目录，点击右侧按钮恢复浏览器读取权限即可立即恢复壁纸库。
        </div>
        <button type="button" class="ee-we-btn ee-we-btn--primary" data-action="restore-permission">
          恢复目录权限
        </button>
      </div>

      <div class="ee-we-toolbar">
        <div class="ee-we-toolbar__actions">
          <button type="button" class="ee-we-btn ee-we-btn--primary" data-action="pick-dir">
            选择 431960 目录
          </button>
          <input type="file" webkitdirectory directory multiple hidden data-role="fallback-dir-input" />
          <button type="button" class="ee-we-btn" data-action="detect-bridge">连接本地桥接</button>
          <button type="button" class="ee-we-btn" data-action="refresh">刷新</button>
          <button type="button" class="ee-we-btn" data-action="random">随机一张</button>
          <button type="button" class="ee-we-btn" data-action="toggle-pause" hidden>暂停视频</button>
          <button type="button" class="ee-we-btn ee-we-btn--ghost" data-action="clear">清除壁纸</button>
        </div>

        <div class="ee-we-filter-bar">
          <input
            type="search"
            class="ee-we-search"
            data-role="search"
            placeholder="搜索壁纸名称、标签或 Workshop ID..."
            aria-label="搜索订阅壁纸"
          />
          <div class="ee-we-tabs" role="tablist" aria-label="壁纸类型筛选">
            ${FILTER_TABS.map(
              (tab) =>
                `<button type="button" class="ee-we-tab" role="tab" data-filter="${tab.id}" aria-selected="${tab.id === "all"}">${tab.label}</button>`,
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
          <span class="ee-we-control-label">填充</span>
          <div class="ee-we-seg" role="group" aria-label="壁纸填充方式">
            <button type="button" class="ee-we-seg__btn" data-fit="cover">铺满</button>
            <button type="button" class="ee-we-seg__btn" data-fit="contain">完整</button>
          </div>
        </div>

        <label class="ee-we-slider-field">
          <span class="ee-we-control-label">压暗 <strong data-role="dim-val">18%</strong></span>
          <input type="range" min="0" max="75" step="1" data-setting="backdropDim" />
        </label>

        <label class="ee-we-slider-field">
          <span class="ee-we-control-label">背景模糊 <strong data-role="blur-val">0px</strong></span>
          <input type="range" min="0" max="24" step="1" data-setting="backdropBlur" />
        </label>

        <label class="ee-we-slider-field" data-role="panel-opacity-field">
          <span class="ee-we-control-label">
            面板不透明度 <strong data-role="opacity-val">72%</strong>
          </span>
          <input type="range" min="10" max="95" step="1" data-setting="panelOpacity" />
        </label>

        <div class="ee-we-control-group">
          <button type="button" class="ee-we-btn ee-we-btn--compact" data-action="toggle-mute">
            已静音
          </button>
          <select class="ee-we-select" data-role="speed-select" aria-label="视频倍速">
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

  const sourcePill = container.querySelector<HTMLElement>('[data-role="source-pill"]')!;
  const permissionBanner = container.querySelector<HTMLElement>('[data-role="permission-banner"]')!;
  const fallbackInput = container.querySelector<HTMLInputElement>('[data-role="fallback-dir-input"]')!;
  const searchInput = container.querySelector<HTMLInputElement>('[data-role="search"]')!;
  const countEl = container.querySelector<HTMLElement>('[data-role="count"]')!;
  const errorEl = container.querySelector<HTMLElement>('[data-role="error"]')!;
  const gridWrap = container.querySelector<HTMLElement>('[data-role="grid-wrap"]')!;
  const gridEl = container.querySelector<HTMLElement>('[data-role="grid"]')!;
  const emptyEl = container.querySelector<HTMLElement>('[data-role="empty"]')!;
  const pauseBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-pause"]')!;
  const clearBtn = container.querySelector<HTMLButtonElement>('[data-action="clear"]')!;
  const randomBtn = container.querySelector<HTMLButtonElement>('[data-action="random"]')!;
  const muteBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-mute"]')!;
  const speedSelect = container.querySelector<HTMLSelectElement>('[data-role="speed-select"]')!;
  const dimInput = container.querySelector<HTMLInputElement>('[data-setting="backdropDim"]')!;
  const blurInput = container.querySelector<HTMLInputElement>('[data-setting="backdropBlur"]')!;
  const opacityInput = container.querySelector<HTMLInputElement>('[data-setting="panelOpacity"]')!;
  const opacityField = container.querySelector<HTMLElement>('[data-role="panel-opacity-field"]')!;
  const dimVal = container.querySelector<HTMLElement>('[data-role="dim-val"]')!;
  const blurVal = container.querySelector<HTMLElement>('[data-role="blur-val"]')!;
  const opacityVal = container.querySelector<HTMLElement>('[data-role="opacity-val"]')!;

  const cardItemMap = new Map<string, WallpaperItem>();

  const loadThumbForCard = (card: HTMLElement) => {
    const id = card.dataset.wallpaperId;
    if (!id || card.dataset.thumbLoaded === "true") return;
    card.dataset.thumbLoaded = "true";
    const item = cardItemMap.get(id);
    const img = card.querySelector<HTMLImageElement>(".ee-we-card__img");
    if (!item || !img) return;
    void item
      .resolvePreviewUrl()
      .then((url) => {
        if (url && img.isConnected) {
          img.src = url;
          img.classList.add("is-loaded");
        }
      })
      .catch(() => undefined);
  };

  const thumbObserver =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                const el = entry.target as HTMLElement;
                loadThumbForCard(el);
                thumbObserver?.unobserve(el);
              }
            }
          },
          { root: gridWrap, rootMargin: "180px" },
        )
      : null;

  const renderGrid = (state: PickerPanelState, settings: WallpaperSettings) => {
    const filtered = filterWallpapers(state.items, {
      query,
      typeFilter,
      showMature: settings.showMature,
    });
    const hiddenMatureCount = settings.showMature
      ? 0
      : state.items.filter((i) => isMatureRating(i.contentRating)).length;

    countEl.textContent =
      state.items.length > 0
        ? `显示 ${filtered.length} / ${state.items.length}${hiddenMatureCount > 0 ? `（已过滤 ${hiddenMatureCount} 项 Mature）` : ""}`
        : "";

    const activeId = state.activeRecord?.id ?? "";
    const sig = `${state.loading}|${state.activeSource}|${activeId}|${filtered
      .map((i) => `${i.id}:${i.renderKind}`)
      .join(",")}`;
    if (sig === lastGridSignature) return;
    lastGridSignature = sig;

    thumbObserver?.disconnect();
    cardItemMap.clear();

    if (state.loading) {
      gridEl.innerHTML = "";
      emptyEl.hidden = false;
      emptyEl.innerHTML = `<div class="ee-we-empty__title">正在扫描 Wallpaper Engine 订阅目录…</div>`;
      return;
    }

    if (filtered.length === 0) {
      gridEl.innerHTML = "";
      emptyEl.hidden = false;
      if (state.items.length === 0) {
        emptyEl.innerHTML = `
          <div class="ee-we-empty__title">尚未载入任何 Wallpaper Engine 订阅壁纸</div>
          <p class="ee-we-empty__desc">
            点击上方 <strong>「选择 431960 目录」</strong>，定位到你的 Steam 创意工坊目录即可零后台浏览与应用：
          </p>
          <code class="ee-we-code">Steam\\steamapps\\workshop\\content\\431960</code>
          <p class="ee-we-empty__desc">
            若希望自动扫描 Steam 库、重启免授权并支持 Web 网页动态壁纸，可在插件仓库运行可选本地桥接：
          </p>
          <code class="ee-we-code">npm run bridge</code>
        `;
      } else {
        emptyEl.innerHTML = `
          <div class="ee-we-empty__title">没有匹配的订阅壁纸</div>
          <p class="ee-we-empty__desc">试试清空搜索关键词或切换到「全部」类型筛选。</p>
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
      const hint =
        item.note === "scene-preview"
          ? "Scene 专有引擎，使用预览封面"
          : item.note === "web-needs-bridge"
            ? "纯目录模式以封面显示，启动本地桥接可运行网页"
            : "";

      const card = document.createElement("button");
      card.type = "button";
      card.className = `ee-we-card${isCurrent ? " is-active" : ""}${playable ? "" : " is-disabled"}`;
      card.dataset.wallpaperId = item.id;
      card.disabled = !playable;
      card.title = hint ? `${item.title}\n${hint}` : item.title;
      card.innerHTML = `
        <div class="ee-we-card__thumb">
          <img class="ee-we-card__img" alt="" loading="lazy" />
          <span class="ee-we-badge ee-we-badge--${item.renderKind}">${escapeHtml(badge)}</span>
          ${isCurrent ? `<span class="ee-we-badge ee-we-badge--active">使用中</span>` : ""}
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
      sourcePill.textContent = `本地桥接已连接 · ${state.items.length} 项`;
      sourcePill.dataset.status = "bridge";
    } else if (state.activeSource === "local") {
      sourcePill.textContent = `浏览器目录：${state.localStatus.directoryName || "431960"} · ${state.items.length} 项`;
      sourcePill.dataset.status = "local";
    } else {
      sourcePill.textContent = "未连接壁纸目录";
      sourcePill.dataset.status = "none";
    }

    permissionBanner.hidden = !(
      state.activeSource !== "bridge" &&
      state.localStatus.hasSavedHandle &&
      state.localStatus.needsPermission
    );

    errorEl.hidden = !state.error;
    errorEl.textContent = state.error || "";

    const isVideo = state.activeRecord?.renderKind === "video";
    pauseBtn.hidden = !isVideo;
    pauseBtn.textContent = state.paused ? "恢复视频" : "暂停视频";
    clearBtn.disabled = !state.activeRecord;
    randomBtn.disabled = state.items.filter((i) => i.renderKind !== "unsupported").length === 0;

    container.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.filter === typeFilter));
    });

    container.querySelectorAll<HTMLButtonElement>("[data-fit]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.fit === settings.fitMode));
    });

    dimInput.value = String(settings.backdropDim);
    dimVal.textContent = `${settings.backdropDim}%`;
    blurInput.value = String(settings.backdropBlur);
    blurVal.textContent = `${settings.backdropBlur}px`;
    opacityInput.value = String(settings.panelOpacity);
    opacityVal.textContent = state.coexistLiquidGlass
      ? "由液态玻璃管理"
      : `${settings.panelOpacity}%`;
    opacityInput.disabled = state.coexistLiquidGlass;
    opacityField.classList.toggle("is-disabled", state.coexistLiquidGlass);

    muteBtn.textContent = settings.videoMuted ? "视频：已静音" : `视频：音量 ${settings.videoVolume}%`;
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

  const onSliderInput = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const key = input.dataset.setting as "backdropDim" | "backdropBlur" | "panelOpacity" | undefined;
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

  const onSliderChange = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const key = input.dataset.setting as "backdropDim" | "backdropBlur" | "panelOpacity" | undefined;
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

  const onClick = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const card = target.closest<HTMLButtonElement>(".ee-we-card");
    if (card && card.dataset.wallpaperId) {
      const item = cardItemMap.get(card.dataset.wallpaperId);
      if (item) void deps.onSelectWallpaper(item);
      return;
    }

    const filterBtn = target.closest<HTMLButtonElement>("[data-filter]");
    if (filterBtn?.dataset.filter) {
      typeFilter = filterBtn.dataset.filter as TypeFilter;
      render();
      return;
    }

    const fitBtn = target.closest<HTMLButtonElement>("[data-fit]");
    if (fitBtn?.dataset.fit === "cover" || fitBtn?.dataset.fit === "contain") {
      void deps.onPatchSettings({ fitMode: fitBtn.dataset.fit });
      return;
    }

    const actionBtn = target.closest<HTMLButtonElement>("[data-action]");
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
