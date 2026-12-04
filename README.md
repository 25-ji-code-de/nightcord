# Nightcord

<div align="center">

![GitHub License](https://img.shields.io/github/license/25-ji-code-de/nightcord?style=flat-square&color=884499)
![GitHub stars](https://img.shields.io/github/stars/25-ji-code-de/nightcord?style=flat-square&color=884499)
![GitHub forks](https://img.shields.io/github/forks/25-ji-code-de/nightcord?style=flat-square&color=884499)
![GitHub issues](https://img.shields.io/github/issues/25-ji-code-de/nightcord?style=flat-square&color=884499)
![GitHub last commit](https://img.shields.io/github/last-commit/25-ji-code-de/nightcord?style=flat-square&color=884499)
![GitHub repo size](https://img.shields.io/github/repo-size/25-ji-code-de/nightcord?style=flat-square&color=884499)
[![CodeFactor](https://img.shields.io/codefactor/grade/github/25-ji-code-de/nightcord?style=flat-square&color=884499)](https://www.codefactor.io/repository/github/25-ji-code-de/nightcord)

</div>

一个采用现代化、模块化架构设计的实时聊天应用。

## ✨ 特性

- 🎯 **高度解耦** - UI、业务逻辑、网络通信完全分离
- 📡 **事件驱动** - 使用发布-订阅模式实现组件间通信
- 🔄 **自动重连** - WebSocket 断线自动重连
- 🧩 **可扩展** - 通过插件系统轻松添加新功能
- 📦 **模块化** - ES6 模块，每个类都是独立文件
- 🧪 **易测试** - 单一职责，易于单元测试
- 📝 **完整文档** - API 文档、架构文档、示例文档
- 🤖 **AI 集成** - 内置 Nako AI 助手，支持流式对话
- 🔐 **SSO 认证** - 集成 SEKAI Pass 单点登录
- 📊 **数据上报** - 自动上报用户活动到 SEKAI Platform
- 🎙️ **房间语音** - 原生 WebRTC + Cloudflare SFU/TURN，最多 8 人；测试房和默认的「作业」房均已开放，需 SEKAI Pass 登录，并受每日 / 每月通话时长限制

### 导航栏

左侧图标栏提供主页、房间大厅、搜索、好友、私信、提及、收件箱、双上箭头、任务、帮助和设置。好友直接打开独立的好友页面；主页返回聊天底部，提及打开成员选择，双上箭头展开 / 收起成员栏。
搜索支持关键词、发送者和日期筛选，可跳回原消息；范围为当前房间已加载的记录（含本浏览器历史），快捷键为 Ctrl / ⌘ + K。收件箱汇总当前房间回复你、提及你及 `@everyone` 的消息，支持按类型及未读筛选、逐条或全部标记已读，并显示未读角标。
搜索、收件箱、任务和帮助直接显示在主内容区，沿用聊天区的配色与标题栏。搜索的发送者及日期条件在「筛选」中展开；返回聊天会保留草稿和原滚动位置，主页按钮仍回到聊天底部。
任务支持新增、编辑、截止日期、完成 / 重新打开、删除及撤销删除；任务和收件箱已读状态按当前身份及房间保存在本浏览器，同源标签页同步，不跨设备同步。帮助入口可搜索使用说明并打开项目文档或问题反馈。
当前用户的头像、昵称和状态位于成员栏底部；点击头像、昵称或资料图标打开「我的资料」。
手机上点击聊天顶栏的菜单按钮，可一起打开导航和成员列表；点击遮罩或按 Escape 收起。
左侧齿轮「设置」可切换灰紫 / 靛蓝 / 兰紫配色，立即应用到聊天区、成员栏、输入框和附件，并保存在当前浏览器；刷新后恢复选择，同源标签页同步。配色独立于布局、字体、圆角等风格设置。
电脑端设置分为「外观与布局」「声音与免打扰」「消息提醒」「应用与推送通知」「成员动态与关注」，右侧内容独立滚动；本次页面内再次打开设置会回到上次分类。分类支持上下方向键及 Home / End。手机端先显示分类列表，点击后进入对应设置，顶部返回按钮或 Escape 返回分类列表；再次打开设置从列表开始。设置内容独立滚动，标题、返回和关闭按钮保持可见。
设置中的「成员列表」可独立切换新版 / 旧版：新版使用 T / 扬声器 / 离线图标与较大的头像，旧版恢复原来的分组箭头、圆角频道和紧凑成员行。两版都只在语音分组显示通话状态图标，文字聊天成员不显示。选择自动保存。
设置中的「圆角」默认开启，关闭后头像、按钮、输入框、卡片和弹窗等界面元素统一使用直角；重新开启恢复原有圆角。选择即时生效、自动保存，并同步到同源标签页。

「设置 → 成员动态与关注 → 我的显示状态」可为当前房间选择「正常显示」「显示为离线」或「从列表隐藏」。隐藏会同时移出在线和离线成员列表；设置按身份和房间保存在服务器，同一账号的其他标签页、设备以及重新连接都会同步。游客按浏览器 Cookie 身份保存，且不保留离线成员记录，因此选择离线时也会暂时移出列表。切换状态不触发上下线提醒，仍可收发消息；消息中的身份和主动加入的语音列表仍可见。

### 私信

使用 SEKAI Pass 登录后，可从成员资料卡发起私信。首条消息作为请求，对方接受后才能继续互发；拒绝请求后仍可重新接受。私信独立于公共聊天室，不会触发 AI 或公共提及提醒。

“隐藏会话”隐藏内容和提醒，新消息仍保存在服务端；“拒收消息”阻止对方发送新消息，已有记录保留。历史、已读和隐藏状态跨设备同步，正文和草稿只在浏览器内存中使用，刷新会清空草稿。私信没有端到端加密。部署开关、接口和存储说明见 [私信文档](docs/DIRECT_MESSAGES.md)。

### @ 提及

在输入框输入 `@` 或点击 `@` 按钮，可选择成员、`everyone` 或 AI。
成员提及绑定用户 ID，同名用户会分开列出，改名后仍能收到提及。点击消息中的成员提及可查看资料。
`@everyone` 会提醒当前房间的所有接收者；个人提及与全体提及都会高亮消息，并显示可跳转到消息的站内提醒。
历史回放、重复消息和自己发出的消息不会弹出提醒。

选择 Nako、Asagi、Miku 或汤川唯后输入问题并发送，会调用对应 AI。点击消息中的 AI 提及可在输入框继续提问。
每次发送调用一个 AI，接收消息不会重复调用；`@Nako`、`/nako` 等原有写法仍可使用。
`role` 类型保留渲染支持，等待自定义身份组功能，不会触发群体提醒。

### 提醒与声音

未查看最新消息时，普通新消息会显示带头像和正文摘要的顶部卡片，连续消息合并计数，点击可跳转；聊天区还提供「回到最新」入口。个人 @ 保留常驻卡片，回复保留底部胶囊。五种原创短旋律分别用于新消息、回复、个人 @、成员上线与下线；全体提及默认不响铃。

在设置的「声音与免打扰」中调整总音量、静音或暂停提醒；「消息提醒」按新消息、回复和提及分别设置提醒、声音与后台推送，也可试听。推送默认关闭，登录后可按设备和房间开启，关闭页面仍可收到通知；连续消息合并，同一房间每分钟最多推送一次。「成员动态与关注」管理页面内的上线 / 下线提醒和关注列表，短暂掉线不会立刻提醒。设置与关注按当前身份和房间保存，同源标签页协调发声。「应用与推送通知」管理设备推送总开关和私信推送。资源限制及部署说明见 [后台推送](docs/PWA.md)。

实现范围见 [提醒说明](docs/NOTIFICATIONS_PLAN.md)，原创通知音效的许可与生成方式见 [音效说明](docs/NOTIFICATION_SOUNDS.md)。

### 图片与原图

聊天图片默认加载压缩预览，点开大图后可选择「查看原图」；工具栏的「下载原图」始终保存
原文件。原图加载时会保留当前预览，浏览器不能显示 HEIC 等格式时仍可下载原文件。
自定义表情也可点击或按 Enter 打开查看器。列表预览最长边 960 像素、自定义表情 480 像素、
大图预览 1600 像素；外部图片链接及普通文件下载保持原有地址。

### Emoji

输入 `::` 可打开表情选择器，也可以输入 `:joy:` 等名称。直接输入或粘贴的 Unicode emoji
会使用同一套表情图片显示，例如 `😂` 与 `:joy:` 显示相同。复制消息时保留输入的原文，
所以输入的 `😂` 复制后仍是 `😂`。表情库尚未收录的组合或肤色变体保留原样。

Unicode 映射由 `scripts/generate-emoji-unicode.mjs` 生成。更新表情库后，下载
[Unicode Emoji 17.0 数据](https://unicode.org/Public/17.0.0/emoji/emoji-test.txt)，
运行 `node scripts/generate-emoji-unicode.mjs <emoji-test.txt 路径>` 即可更新映射。

### 语C

官方频道「语C」（ID `nightcord-roleplay`）支持以角色身份发言。输入框上方的「发言身份」显示当前头像和名称，
点击后可选择 K、雪、えななん、Amia 或「本人」。切换身份保留未发送的草稿。
选择面板内可「添加角色」（最多 16 个，名称不超过 16 个字符，不能与已有角色、AI 或「系统」重名），
自定义角色旁的删除按钮可移除该角色，默认角色不可删除。支持方向键浏览、回车选择、Esc 返回。

四位默认角色在选择栏和聊天消息中使用原作头像，素材来自 `promo/assets/av1.png` 至 `av4.png`，
按 K、雪、えななん、Amia 对应，缩小后保存在 `icons/roleplay/`，随前端发布。

角色消息复用 AI 回复的「由 …… 转发」样式：昵称处显示角色名，旁边标注真实发送者，点击可查看其资料，因此角色不能冒充他人。
线路格式为 `[角色:名字]正文`，仅在语C解析，前缀计入 256 字符上限；其他房间收到同样文本只会当作普通消息。
角色列表和当前选择保存在本机，不跨设备同步。与 AI 转发消息一样，角色消息不触发页面内的 @ / 回复提醒，也不进入收件箱；后台推送仍由服务端按消息正文判断。

### 房间语音

语音按房间逐个开放：测试房和默认的「作业」房已启用，其他房间不会显示语音入口。
需要 SEKAI Pass 登录，单个房间最多 8 人，媒体凭证只留在服务端。面板可开关麦克风、调整输出音量或静音输出，成员栏会显示谁正在说话。

每人每天上限 240 分钟，本部署每月合计 230,000 人分钟；只听或静音同样计时，累计 120 分钟后面板会提示当日剩余时长，用尽则以时长限制结束通话，不会中断其他人的通话。
后端通过 `VOICE_MONTHLY_MINUTES` / `VOICE_DAILY_MINUTES` 调整上限，这些限额不构成计费封顶。
前端是否显示语音入口由 `GET /api/room/<房间>/voice/config` 返回的 `enabled` 决定，因此新房间需要在后端配置后才会出现。

## 📁 项目结构

```
.
├── event-bus.js              # 事件总线
├── websocket-mgr.js          # WebSocket 管理器
├── nightcord-mgr.js          # 聊天室管理器（NightcordManager）
├── storage-manager.js        # 本地存储管理器
├── sekai-pass-auth.js        # SEKAI Pass OAuth 客户端
├── sekai-analytics.js        # SEKAI Analytics 事件上报服务
├── nako-ai-service.js        # Nako AI 服务
├── ui-manager.js             # UI 管理器（主控）
├── ui-sticker-service.js     # UI 贴纸服务（贴纸渲染与数据）
├── ui-autocomplete.js        # UI 自动补全（@提及与贴纸补全）
├── nightcord.js              # 主应用类（Nightcord）
├── index.html                # HTML 入口文件
├── manifest.json             # PWA 清单
├── sw.js                     # Service Worker（离线外壳，network-first）
├── pwa.js                    # PWA 安装、离线状态、更新与推送设置
├── icons/                    # 主屏图标、favicon 与 mark 矢量源
├── docs/API.md               # API 文档
├── docs/ARCHITECTURE.md      # 架构文档
├── docs/NAKO_AI.md           # Nako AI 文档
└── docs/EXAMPLES.md          # 扩展示例
```

## 🚀 快速开始

### 基本使用

```html
<!DOCTYPE html>
<html>
<head>
  <title>Nightcord</title>
</head>
<body>
  <!-- 你的 HTML 结构 -->
  
  <script type="module">
  import { Nightcord } from './nightcord.js';
    
  // 创建并初始化应用
  const app = new Nightcord();
  app.init();
    
  // 暴露到全局（可选）
  window.chatApp = app;
  </script>
</body>
</html>
```

### 自定义配置

```javascript
const app = new Nightcord({
  hostname: 'your-chat-server.com'
});
app.init();
```

### 自部署聊天后端

默认聊天室后端为 `chat.nightcord.de5.net`。Worker 源码、Cloudflare 配置、
本地验证和部署步骤见 [backend/README.md](backend/README.md)。前端构建命令为
`node scripts/build-pages.mjs`，Cloudflare Pages 输出目录为 `dist`。
本地静态预览可使用 `http://localhost:8000` 或 `http://127.0.0.1:8000`；
连接正式聊天后端需要浏览器允许该本地页面使用第三方 Cookie。若浏览器阻止，
请在正式站 `https://nightcord.de5.net` 验证。正式站使用同站 Cookie，不依赖第三方 Cookie。

## CSP 与 Cloudflare

HTML 经 Pages Functions 的 `functions/_middleware.js` 设置 CSP，每个响应生成随机
nonce，让 Cloudflare JavaScript Detections 从响应头继承；业务启动代码放在 `boot.js`。
内联脚本、内联事件处理器及动态求值被禁止，Web Analytics 和 Rocket Loader 的脚本域名
显式放行。图片、媒体和网络连接的完整来源策略仍为 Report-Only，避免阻断消息中的外部媒体。

Pages 构建命令为 `node scripts/build-pages.mjs`、输出目录为 `dist`，并需要一并部署
仓库根目录的 `functions/`。`_routes.json` 让脚本、样式、图标等静态资源直接交给 Pages。
本地连同 CSP 验证请运行 `npx wrangler@latest pages dev dist --compatibility-date=2026-11-05`；
普通静态服务器不会运行 Functions，也不会应用 `_headers`。

违规经 `report-to`（及旧浏览器的 `report-uri`）送到 `/csp-report`。接收器清洗报告后，
通过 `CSP_STORAGE` Service binding 调用 storage Worker 的 `/internal/csp-reports`，
写入 storage 管理的私有 R2 桶 `nightcord-csp-reports`，路径为
`CSPReports/nightcord/YYYY-MM-DD/<uuid>.json`（UTC 日期）。
Pages 的生产和预览环境都需要绑定 `CSP_STORAGE → storage`，并设置与 storage 相同的
`CSP_REPORT_TOKEN` secret。只有存储成功才返回 204；配置缺失或写入失败返回 503，
不会把丢失的数据伪装成接收成功。

接收器限制请求大小和批量数量，不记录 URL 查询参数、片段、URL 内凭据、脚本样本、
nonce、Cookie 或 IP。日志桶不开放公共 URL，与上传媒体分开。可在 Cloudflare R2 控制台
按日期查看，也可用 storage-worker 仓库的 `scripts/export-csp-reports.mjs` 带内部密钥
导出并按违规规则/资源汇总。此前只输出 Pages 实时日志，未保存的旧报告无法补回。
上线后还应核对 Cloudflare 处理后的 HTML：检测脚本的 nonce 要与响应头一致，
统计脚本应能加载并向本站 `/cdn-cgi/rum` 发出请求，不能只检查仓库内的 HTML。

## 📱 PWA 与离线

站点带有 `manifest.json` 与 Service Worker，可安装为独立窗口应用：

- Chrome / Edge：地址栏右侧的安装图标，或菜单 →「安装 Nightcord」。
- iOS Safari：分享 →「添加到主屏幕」。图标与状态栏 meta 在安装时固化，修改后需删除图标重新添加。

离线只保证**应用外壳 + localStorage 里的历史消息**；聊天本身仍然需要网络。

在设置 →「应用与推送通知」中可安装应用、开启或暂停私信推送、申请长期保留本地数据、检查更新。支持的设备会显示未读私信角标。后台推送需部署后端并配置 VAPID 密钥，详见 [PWA 与推送部署说明](docs/PWA.md)。

`version-checker.js` 每 30 秒以 `no-store` 检查 `/version.json`，
版本变化或新 Service Worker 就绪时显示 Update Toast；用户点击后才刷新。新 Service Worker 默认处于 `waiting`，
不会自动 `skipWaiting`，也不会自动刷新页面，避免聊天输入被清空。

维护 Service Worker 时请遵守以下约定（`test/pwa.test.mjs` 会检查）：

- 新增入口脚本或样式后，必须同步加入 `sw.js` 的 `PRECACHE`，否则测试会失败。
- 预缓存键是 `/`，不是 `/index.html`（后者会 308 到 `/`）。
- 不要预缓存 `/version.json`、`/sw.js`、`/api/*` 或音频；`/version.json` 永远走网络。
- 在线时代码一律 network-first，缓存只作离线兜底；不要把它改成 cache-first。
- 站点对未知路径返回 `200 + index.html`，因此写入缓存前必须校验 Content-Type。
- 图标由 `node scripts/generate-icons.mjs` 生成（月牙几何取自 `icons/nightcord-mark.svg`），勿手改：
  favicon / icon-192 / icon-512 是圆形底 + 透明四角；maskable 是满幅方形，圆角交给系统遮罩。
  maskable 月牙以画布中心缩到设计原尺寸的 87.5%，高度占画布约 58.3%，背景保持满幅。
  根据实测 WebAPK 的补边与 Android 裁切，最终月牙占显示高度约 66.7%，
  与 `uk.nightcord.mobile` 原生 App 对齐；这是视觉比例选择，不是 Web 规范要求。
  部分 Chrome / Android 桌面快捷方式会直接裁切 maskable，导致图案偏大；遇到这种情况，
  应选择浏览器菜单里的“安装”，而不是“创建快捷方式”。生成后需重新构建并发布；
  已安装 WebAPK 的图标更新是异步的，网页刷新不代表桌面图标已经更新。
  `apple-touch-icon.png` 例外 —— 用设计提供的 180×180 液态玻璃稿，生成器不会覆盖它。
  底色统一用 `#99509A`，不要用 `apple-touch-icon-purple.png`
  （底色是 `#945397`，与主色不一致）。

## 📚 文档

- **[API.md](./docs/API.md)** - 详细的 API 文档，包含所有类和方法的说明
- **[ARCHITECTURE.md](./docs/ARCHITECTURE.md)** - 架构设计文档，解释设计原则和数据流
- **[NAKO_AI.md](./docs/NAKO_AI.md)** - Nako AI 集成文档，使用方法和技术实现
- **[EXAMPLES.md](./docs/EXAMPLES.md)** - 扩展示例，展示如何添加新功能
- **[LOCAL_STORAGE.md](./docs/LOCAL_STORAGE.md)** - 本地存储（localStorage）键名、迁移与调试说明
- **[DIRECT_MESSAGES.md](./docs/DIRECT_MESSAGES.md)** - 私信请求、隐藏与拒收语义，以及接口、部署配置、存储和验证方式

## 🏗️ 架构概览

```
Nightcord (应用协调器)
  ├── EventBus (事件总线)
  ├── NightcordManager (业务逻辑)
  │   └── WebSocketManager (网络通信)
  ├── NakoAIService (AI 服务)
  └── UIManager (UI 渲染主控)
      ├── StickerService (贴纸解析与加载)
      └── AutocompleteManager (自动补全控制)
      └── StorageManager (存储访问)
```

### 核心类

#### EventBus
事件总线，提供发布-订阅机制，实现组件间解耦通信。

```javascript
const eventBus = new EventBus();
eventBus.on('message:received', (data) => {
  console.log('收到消息:', data);
});
eventBus.emit('message:received', { text: 'Hello' });
```

#### WebSocketManager
WebSocket 连接管理器，处理连接、断开、重连等。

```javascript
const wsManager = new WebSocketManager({
  hostname: 'example.com',
  onMessage: (data) => console.log(data)
});
wsManager.connect('nightcord-default', 'K');
```

#### NightcordManager
聊天室业务逻辑管理器（NightcordManager），完全独立于 UI。

```javascript
const chatRoom = new NightcordManager({ eventBus });
chatRoom.setUser('K');
chatRoom.joinRoom('nightcord-default');
chatRoom.sendMessage('As always, at 25:00.');
```

#### UIManager
UI 管理器，作为 UI 层的主控类，协调 DOM 操作、用户交互以及各个 UI 子模块。

```javascript
const ui = new UIManager(eventBus);
ui.addChatMessage('K', 'As always, at 25:00.');
ui.setupChatRoom((message) => {
  console.log('发送消息:', message);
});
```

#### StickerService
贴纸服务模块，负责贴纸数据的异步加载、缓存以及将消息文本渲染为带图片的 DOM 片段。

#### AutocompleteManager
自动补全管理器，处理输入框中的 `@` 提及用户和 `[` 贴纸指令的实时建议与补全输入。

#### Nightcord
主应用类（Nightcord），协调各个管理器。

```javascript
const app = new Nightcord();
app.init();

// 获取状态
const state = app.getState();
console.log(state.username, state.roomname);

// 使用 Nako AI
app.getNakoService().ask('你好').then(response => {
  console.log('Nako:', response);
});
```

#### NakoAIService
Nako AI 服务，负责调用 AI API 和处理流式响应。

```javascript
const nakoService = new NakoAIService({
  eventBus,
  apiUrl: 'https://nako.nightcord.de5.net/api/chat'
});

// 监听事件
eventBus.on('nako:stream:chunk', (data) => {
  console.log('收到片段:', data.chunk);
});

// 调用 AI
nakoService.ask('你好');
```

## 🔌 扩展示例

### 1. 监听消息

```javascript
const eventBus = chatApp.getEventBus();

eventBus.on('message:received', (data) => {
  console.log(`${data.name}: ${data.message}`);
});
```

### 2. 自动回复机器人

```javascript
eventBus.on('message:received', (data) => {
  if (data.message.includes('@bot')) {
    setTimeout(() => {
  chatApp.getChatRoomManager().sendMessage('我是机器人！');
    }, 1000);
  }
});
```

### 3. 消息过滤

```javascript
const blockedWords = ['spam', 'advertisement'];

eventBus.on('message:received', (data) => {
  const hasBlockedWord = blockedWords.some(word => 
    data.message.toLowerCase().includes(word)
  );
  
  if (hasBlockedWord) {
    console.log('Blocked spam message');
    // 阻止显示
  }
});
```

### 4. 保存聊天历史

```javascript
const history = [];

eventBus.on('message:received', (data) => {
  history.push(data);
  localStorage.setItem('chatHistory', JSON.stringify(history));
});
```

更多示例请查看 [EXAMPLES.md](./EXAMPLES.md)

## 💾 本地存储（localStorage）说明

Nightcord 在浏览器端会把若干最近的聊天消息缓存在 `localStorage` 中，目的是在断网或刷新后为用户展示本地历史记录。

- 按房间存储：每个房间的消息存到 `nightcord-messages:<roomname>`，最新时间戳为 `nightcord-lastmsg:<roomname>`。
- 迁移：如果你在早期版本中有全局键 `nightcord-messages`/`nightcord-lastmsg`，程序会在加载时自动把这些旧数据迁移到 `nightcord-messages:nightcord-default` 并删除旧键（迁移合并时会去重并保留最近 2000 条）。

更多详情请参见 `docs/LOCAL_STORAGE.md`。

## 🎨 事件列表

NightcordManager 通过 EventBus 发出以下事件：

| 事件名 | 数据 | 描述 |
|--------|------|------|
| `user:set` | `{ username }` | 用户设置完成 |
| `user:joined` | `{ username }` | 用户加入房间 |
| `user:quit` | `{ username }` | 用户退出房间 |
| `user:rename` | `{ oldUsername, newUsername }` | 用户重命名 |
| `room:joining` | `{ roomname }` | 正在加入房间 |
| `room:ready` | `{ roomname, isPrivate }` | 房间准备就绪 |
| `room:left` | `{ roomname }` | 离开房间 |
| `message:received` | `{ name, message, timestamp }` | 收到消息 |
| `message:sent` | `{ message }` | 发送消息 |
| `message:error` | `{ error }` | 消息错误 |
| `connection:open` | `{ roomname }` | 连接打开 |
| `connection:close` | `{ roomname }` | 连接关闭 |
| `connection:error` | `{ error }` | 连接错误 |

## 🧪 测试

每个类都可以独立测试：

```javascript
// 测试 EventBus
describe('EventBus', () => {
  it('should emit and receive events', () => {
    const bus = new EventBus();
    let received = false;
    
    bus.on('test', () => { received = true; });
    bus.emit('test');
    
    expect(received).toBe(true);
  });
});

// 测试 NightcordManager（不依赖 UI）
describe('NightcordManager', () => {
  it('should normalize room names', () => {
    const eventBus = new EventBus();
    const chatRoom = new NightcordManager({ eventBus });
    
    chatRoom.joinRoom('Room_123!@#');
    expect(chatRoom.roomname).toBe('room-123');
  });
});
```

## 🔧 开发

### 添加新功能

1. 通过事件系统监听现有事件
2. 或创建插件类扩展功能
3. 不需要修改核心代码

### 替换 UI 实现

可以创建新的 UI 管理器（如 React/Vue 版本）：

```javascript
class ReactUIManager {
  constructor(eventBus) {
    this.eventBus = eventBus;
    
    // 订阅事件
    eventBus.on('message:received', (data) => {
      // 使用 React 更新界面
      this.setState({ messages: [...messages, data] });
    });
  }
}

// 替换 UI
const app = new Nightcord();
app.ui = new ReactUIManager(app.getEventBus());
```

## 📖 设计原则

1. **单一职责** - 每个类只负责一件事
2. **开放封闭** - 对扩展开放，对修改封闭
3. **依赖倒置** - 高层不依赖低层，都依赖抽象
4. **接口隔离** - 客户端不依赖不需要的接口
5. **迪米特法则** - 对象之间保持最少了解

## 🌟 最佳实践

### 错误处理

```javascript
try {
  await chatRoom.createPrivateRoom();
} catch (error) {
  eventBus.emit('error', { message: '创建房间失败', error });
}

eventBus.on('error', (data) => {
  console.error(data.message, data.error);
  // 显示错误提示
});
```

### 日志记录

```javascript
const allEvents = ['user:joined', 'message:received', /* ... */];

allEvents.forEach(event => {
  eventBus.on(event, (data) => {
    console.log(`[${event}]`, data);
  });
});
```

### 性能优化

```javascript
// 限流
let timer;
eventBus.on('typing', (data) => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    // 处理打字状态
  }, 100);
});
```

## 🌐 SEKAI 生态

本项目是 **SEKAI 生态**的一部分。

查看完整的项目列表和架构：**[SEKAI 门户](https://sekai.nightcord.de5.net)**

---

**声明**：本项目受 *Project SEKAI COLORFUL STAGE! feat. Hatsune Miku* 启发。

本项目是非官方、非商业性质的粉丝作品，与 SEGA、Colorful Palette、Crypton Future Media 或任何其他与《Project SEKAI》相关的版权持有方无任何官方关联。

所有游戏相关素材（包括但不限于角色、音乐、图像）的版权归其各自的版权持有方所有。

## 🤝 贡献

欢迎贡献！我们非常感谢任何形式的贡献。

在贡献之前，请阅读：
- [贡献指南](./CONTRIBUTING.md)
- [行为准则](./CODE_OF_CONDUCT.md)

## 🔒 安全

如果发现安全漏洞，请查看我们的 [安全政策](./SECURITY.md)。

## 📄 许可证

本项目采用 GNU Affero General Public License v3.0 only (AGPL-3.0-only) 许可证 - 详见 [LICENSE](./LICENSE) 文件。

⚠️ **重要提示**：AGPL-3.0-only 许可证适用于本项目的原创代码及生成的 `se_notify_*` 通知音效。游戏相关素材（音乐、图像等）的版权归 SEGA、Colorful Palette、Crypton Future Media 等原版权方所有。

本项目包含的第三方库保留其原有许可证：
- **DOMPurify**: Apache License 2.0 / Mozilla Public License 2.0
- **pangu.js**: Copyright (c) 2013 Vinta

`plum-orchid`（兰紫）配色采样自 [nightcord.esahhk.xyz](https://nightcord.esahhk.xyz/) 的色号，未复制其代码、模板、图标或文案。

## 📧 联系方式

- **GitHub Issues**: [https://github.com/25-ji-code-de/nightcord/issues](https://github.com/25-ji-code-de/nightcord/issues)
- **项目主页**: [https://nightcord.de5.net](https://nightcord.de5.net)
- **哔哩哔哩**: [@bili_47177171806](https://space.bilibili.com/3546904856103196)

## 🙏 致谢

- **原作与素材**：感谢 *Project SEKAI COLORFUL STAGE! feat. Hatsune Miku* 提供的设定与精美贴纸素材。角色、音乐、图像等素材版权归 SEGA、Colorful Palette、Crypton Future Media 等原权利方所有。
- **配色参考**：`plum-orchid`（兰紫）的色号采样自 [nightcord.esahhk.xyz](https://nightcord.esahhk.xyz/)。该站的原创代码与 UI 模板由其作者以 CC BY-NC-SA 4.0 发布。
- **开源依赖**：界面净化使用 [DOMPurify](https://github.com/cure53/DOMPurify)（Apache License 2.0 / Mozilla Public License 2.0）；中英文混排间距使用 [pangu.js](https://github.com/vinta/pangu.js)（Copyright © 2013 Vinta）；表情名称映射由 [Unicode 17.0 Emoji 数据](https://unicode.org/Public/17.0.0/emoji/emoji-test.txt)生成。
- **贡献者**：感谢所有为本项目提交代码、反馈问题、校对文档与润色文案的贡献者。

## ⭐ Star History

如果这个项目对你有帮助，请给我们一个 Star！

[![Star History Chart](https://api.star-history.com/svg?repos=25-ji-code-de/nightcord&type=Date)](https://star-history.com/#25-ji-code-de/nightcord&Date)

---

<div align="center">

**[SEKAI 生态](https://sekai.nightcord.de5.net)** 的一部分

Made with 💜 by the [25-ji-code-de](https://github.com/25-ji-code-de) team

</div>
