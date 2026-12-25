# EdgeEver Wallpaper Engine 订阅壁纸插件

严格遵循 [EdgeEver 官方插件开发规范（Plugin API v2）](https://github.com/tianma-if/edgeever/blob/main/docs/plugin-development.zh-CN.md) 与插件市场上架规范，支持将本机 Steam **Wallpaper Engine** 订阅壁纸直接应用为 EdgeEver 工作区动态或静态背景。

## 核心能力

- **开箱即用（零后台模式）**：基于浏览器原生 `File System Access API` 直接选择本机 Steam 创意工坊目录（`Steam\steamapps\workshop\content\431960`），零拷贝加载本地高清视频与封面图（不支持该 API 的浏览器自动降级为目录导入），并在 IndexedDB 记住目录句柄方便一键恢复。
- **可选本地桥接增强模式（`npm run bridge`）**：附带零第三方依赖的 Node.js 本机回环服务（仅监听 `127.0.0.1:41960`），自动读取 Windows 注册表与 `libraryfolders.vdf` 发现所有盘符下的 `431960` 目录，支持**重启 EdgeEver 无感自动恢复**、**HTTP Range 流式播放超大 4K 视频**以及 **Web 类型动态网页壁纸**。
- **Wallpaper Engine 全类型智能适配**：
  - **Video（`.mp4` / `.webm` / `.mov` 等）**：原生循环播放，支持铺满/适应、静音与音量调节、0.5x–1.5x 倍速、失焦或切后台自动暂停省电。
  - **Image / GIF**：原生渲染。
  - **Web（`index.html`）**：桥接模式下以沙箱 `<iframe>` 实时运行；纯目录模式下自动降级使用预览图并给出提示。
  - **Scene / Application（`.pkg` 闭源 DirectX 引擎）**：浏览器无法直接执行 DirectX 场景，插件自动提取并展示其 `preview.gif` / `preview.jpg` 封面图并清晰打标。
- **独立可用 & 无缝兼容液态玻璃插件**：
  - 单独使用时自动提供可控的三栏半透明毛玻璃（不透明度与模糊度可调）和壁纸压暗遮罩。
  - 检测到 `edgeever-liquid-glass` 已启用时自动让出工作区面板样式控制权，仅负责提供底层动态壁纸窗景。

## 权限与隐私安全披露（插件市场上架说明）

- **声明权限**：`ui:commands`、`ui:navigation`、`ui:notices`、`ui:panels`、`storage`、`network`。
- **网络访问范围（`networkHosts`）**：仅声明 `127.0.0.1` 与 `localhost`，全部请求均通过宿主 `context.network.fetch(..., { transport: "direct" })` 发起，只用于连接用户主动在本机启动的可选桥接服务；**零外网请求、零遥测上报、零第三方 CDN 依赖**。
- **路径与来源安全**：
  - 插件代码严格校验 `bridge_url` 仅允许本机回环地址。
  - 本地桥接服务强制绑定 `127.0.0.1`，默认仅放行本机回环、`edgeever://` 与 `https://*.edgeever.org` 来源（拒绝未授权的第三方网页跨域读取），自托管域名可通过 `--allow-origin` 显式授权。
  - 所有文件请求均经过原始 URL 与 `resolveSafeSubpath` 双重路径穿越校验（拦截 `..`、编码斜杠、空字节与目录逃逸）。
  - Web 壁纸使用受限 `sandbox` 隔离且禁止拦截工作区鼠标事件。

## 使用方法

### 1. 安装插件

打开 EdgeEver 的 **插件市场**（Web 端或官方桌面端均可）→ 点击 **「从链接安装」** → 直接粘贴以下任一链接即可自动下载并运行：

- **GitHub 仓库链接**：
  ```text
  https://github.com/professorjun/edgeever_wallpaper
  ```
- **或 Manifest 直链**：
  ```text
  https://raw.githubusercontent.com/professorjun/edgeever_wallpaper/main/manifest.json
  ```

本地调试可先构建并启动开发服务：

```bash
npm install
npm run build
npm run dev
```

然后在 EdgeEver 中填写 `http://127.0.0.1:4179/manifest.json` 安装。

### 2. 选择订阅壁纸（方式 A：纯浏览器零后台）

1. 在 EdgeEver 侧边栏点击 **「订阅壁纸」**（或在命令面板执行「打开 Wallpaper Engine 订阅壁纸库」）。
2. 点击 **「选择 431960 目录」**，定位到 Steam 创意工坊壁纸目录，例如：
   - `C:\Program Files (x86)\Steam\steamapps\workshop\content\431960`
   - 或其他盘符的 `SteamLibrary\steamapps\workshop\content\431960`
3. 浏览、搜索或按类型筛选壁纸，点击卡片即可立即应用。

### 3. 可选增强（方式 B：启动本地桥接）

如需自动识别所有 Steam 库目录、重启免授权以及运行 `Web` 网页动态壁纸：

```bash
npm run bridge
# 如需手动指定目录或放行自托管 EdgeEver 域名：
node scripts/bridge-server.mjs --dir "D:\SteamLibrary\steamapps\workshop\content\431960" --allow-origin "https://your-edgeever.example.com"
```

启动后在插件面板点击 **「连接本地桥接」**（或自动模式下重启 EdgeEver 即可自动连接）。

## 开发、测试与构建

```bash
npm run typecheck
npm test
npm run build
```

`npm run build` 会验证 `manifest.json` 契约与产物体积（`main.js ≤ 5 MB`、`styles.css ≤ 1 MB`），在 `dist/` 生成 `manifest.json`、`main.js`（未混淆可读 ESM）、`styles.css` 与 `checksums.json`，并同步镜像到根目录。

## 开源协议

MIT License（详见 [LICENSE](LICENSE)）。
