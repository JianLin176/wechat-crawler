# wechat-crawler — 微信公众号文章抓取

通过本地 MITM 代理，在微信 PC 版 / Mac 版打开公众号文章（含**已付费文章**）时自动抓取全文、下载图片并导出 Markdown。微信聊天等其它流量原样直通，不受影响。

## 工作原理

```
微信内嵌浏览器 ──→ 本代理 (127.0.0.1:8100) ──→ 微信服务器
                      │  mp.weixin.qq.com → MITM 解密，转发的同时解析落盘
                      │  其余全部流量     → 原样直通隧道（聊天主协议不走系统代理，完全无感）
                      ▼
  data/articles/<日期>-<标题>/
    article.md    Markdown 全文（图片、视频已本地化）
    raw.html      原始 HTML
    meta.json     标题/公众号/作者/时间/去重 ID 等元信息
    images/       正文图片
    videos/       正文视频（mp4，默认最高清晰度）
```

## 环境要求

- Node.js ≥ 18
- Windows 或 macOS（核心代理为纯 Node.js，跨平台；仅 `install-cert.bat` / `uninstall-cert.bat` 是 Windows 专用，macOS 见下方「macOS 使用说明」）
- 微信 PC 版或微信 Mac 版（文章要在微信内嵌浏览器中打开）

## 快速开始（Windows）

> 当前环境里 whistle (`w2 start`) 已在 `127.0.0.1:8899` 运行。本工具自带 MITM，**不需要 whistle**；Windows 系统代理同一时间只能指向一个，所以要把端口从 `8899` 改到 `8100`（whistle 停掉或留着不用都可以）。

```bash
cd D:\code\wechat-crawler
npm install          # 依赖已安装，此步可跳过
npm start            # 保持这个窗口开着；首次运行自动生成 certs/rootCA.crt
```

根证书 `certs/rootCA.crt` 已生成，接下来三步：

1. **安装根证书**（只需一次，二选一）
   - 全机（需管理员）：右键 `install-cert.bat` → 以管理员身份运行。
   - 仅当前用户（无需管理员）：
     ```
     certutil -user -addstore -f ROOT "D:\code\wechat-crawler\certs\rootCA.crt"
     ```
   - 卸载：`uninstall-cert.bat`，或在「管理用户证书」→ 受信任的根证书颁发机构里删除 `WeChat Article Crawler Root CA`。
   - 注意：安装根证书意味着本机信任由它签发的证书。请只在自己的电脑上使用，用完后按需卸载。

2. **切换系统代理**
   Windows 设置 → 网络和 Internet → 代理 → 手动设置代理 → 打开「使用代理服务器」，地址 `127.0.0.1`，端口 **`8100`**。
   若这里还是 whistle 的 `8899`，微信流量不会经过本工具，控制台不会有任何输出。

3. **在微信 PC 版里打开文章**
   控制台会打印 `抓取成功《...》` 和 `已保存 → data\articles\...`。
   **付费文章必须用已付款的微信账号在微信客户端里打开**——Chrome / 直连只能拿到几百字的付费墙预览（见下文）。

4. 用完记得把系统代理改回去或关掉，否则其它软件的网络也会走这个代理。

## macOS 使用说明

支持。核心代理只依赖 Node.js 标准库（`http` / `net` / `tls` / `crypto` / `fs` / `path`）和跨平台 npm 包，没有调用任何 Windows API，npm 脚本也只是 `node src/index.js`。macOS 上唯一不同的是**证书安装**和**系统代理设置**要改用 macOS 自己的命令：`.bat` 脚本在 macOS 上不可用，`npm start` 控制台里那几行 ①②③ 是 Windows 措辞，忽略即可，按下面步骤操作。

### 1. 启动代理

```bash
cd /path/to/wechat-crawler
npm install
npm start            # 保持窗口开着，首次运行生成 certs/rootCA.crt
```

### 2. 安装根证书（只需一次）

```bash
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain certs/rootCA.crt
```

输入管理员密码即可。也可以在「钥匙串访问」里把 `certs/rootCA.crt` 拖进「系统」钥匙串，双击证书，把「信任 → 使用此证书时」改为「始终信任」。

卸载：

```bash
sudo security delete-certificate -c "WeChat Article Crawler Root CA" /Library/Keychains/System.keychain
```

注意：安装根证书意味着本机信任由它签发的证书，请只在自己的电脑上使用，用完按需卸载。

### 3. 设置系统代理

图形界面：系统设置 → 网络 → 当前网络服务（如 Wi-Fi）→ 详细信息 → 代理 → 打开「网页代理 (HTTP)」和「安全网页代理 (HTTPS)」，两者都填 `127.0.0.1`、端口 `8100`。

命令行（把 `Wi-Fi` 换成 `networksetup -listallnetworkservices` 里你实际在用的服务名，带空格的服务名要加引号）：

```bash
sudo networksetup -setwebproxy "Wi-Fi" 127.0.0.1 8100
sudo networksetup -setsecurewebproxy "Wi-Fi" 127.0.0.1 8100
```

如果之前给 whistle 配过 `8899`，先关掉或改成 `8100`——同一时间只能有一个系统代理。

### 4. 验证，然后用微信打开文章

先在微信 Mac 版里打开任意一篇公众号文章，看代理控制台是否打印 `拦截文章请求: /s/...`。有输出说明微信 Mac 版走了系统代理，接着打开已付费文章即可自动落盘到 `data/articles/`。

**如果控制台没有任何输出**：部分 macOS 应用会绕过系统代理，微信 Mac 版可能属于这种情况。此时改用离线方案——在 whistle / Charles 里把文章响应体另存为 HTML，再执行：

```bash
npm run import -- /path/to/response.html "https://mp.weixin.qq.com/s/xxxx"
```

同样能生成 `article.md` / `meta.json` / 图片。付费全文仍需由已付费账号在微信里加载后，从抓包工具导出该次响应（外部直连只能拿到几百字预览）。

### 5. 用完恢复

```bash
sudo networksetup -setwebproxystate "Wi-Fi" off
sudo networksetup -setsecurewebproxystate "Wi-Fi" off
```

并按需执行第 2 步的卸载命令。

## 命令

| 命令 | 说明 |
| --- | --- |
| `npm start` | 启动代理（默认端口 8100；`npm start -- --port 8101` 或环境变量 `PORT` 可改） |
| `npm run list` | 查看已抓取的文章列表，`[疑似未解锁]` 表示只有付费墙预览 |
| `npm run reprocess` | 用已保存的 `raw.html` 重新生成 Markdown（调整解析逻辑、重试失败图片/视频后用） |
| `npm run import -- <响应HTML文件> [文章URL]` | 离线导入：把抓包工具保存的微信文章 HTML 直接转成 Markdown |

环境变量 `MITM_HOSTS=a.com,b.com` 可扩展需要解密的域名（默认仅 `mp.weixin.qq.com`）。

视频相关环境变量：

| 变量 | 说明 |
| --- | --- |
| `VIDEO_MAX_WIDTH=1080` | 只下载宽度不超过该值的清晰度（默认不加限制，取页面提供的最高清晰度） |
| `NO_VIDEO=1` | 完全不下载视频，`article.md` 里保留原来的 `> [视频](线上播放页)` 占位链接 |


## 付费文章是怎么拿到的

- 代理拦截的是微信内嵌浏览器请求 `mp.weixin.qq.com/s...` 时**服务端返回的 HTML**。请求里的 Cookie、`key`、`pass_ticket` 等会话信息原样转发，不做修改，所以已付费账号能拿到解锁后的全文。
- 实测：不带微信会话直连该文章 URL，服务端只返回约 557 字预览（HTML 里带 `js_pay_preview_filter` / `mp-pay-preview-filter`），带会话的微信客户端才有全文。
- 因此**预览先落盘也没关系**：程序按正文字数去重，正文变长就自动覆盖同一目录，`list` 里的 `[疑似未解锁]` 标记会随之消失；反过来，短的预览不会覆盖已保存的全文。
- 若微信里打开后仍是短正文（少数文章由前端异步接口拼装全文），可在 whistle 里把响应体另存为 `.html`，再用 `npm run import` 导入。

## 视频是怎么保存的

正文里的视频在 HTML 中只是一个 `<iframe data-mpvid="wxv_...">` 播放器外壳，没有 `<video>` 源。真正的 mp4 直链在页面尾部的 JS 里：

```js
{ video_id: 'wxv_...', mp_video_trans_info: [
    { format_id: '10002', width: '1944', url: ('http://mpvideo.qpic.cn/xxx.f10002.mp4?dis_k=...&auth_key=...') },
] }
```

本工具按 `data-mpvid` 把 iframe 和这份转码信息对上，下载后在 `article.md` 里替换成 HTML5 标签：

```html
<video controls preload="metadata" src="videos/video-10-wxv_4336068486775881729.mp4"></video>
```

Typora / Obsidian / VS Code 预览都能直接播放。几点说明：

- **默认取像素面积最大的清晰度**（通常标注「超清」），可用 `VIDEO_MAX_WIDTH` 限制，`NO_VIDEO=1` 可整体关闭。
- 直链带签名（`dis_t` / `auth_key`），过一段时间会失效，所以抓取时就在后台立刻下载；同一篇文章的视频串行下载，不阻塞微信页面打开。
- 某个视频下载失败时，`article.md` 里那一处会回填成 `> [视频](线上播放页)`；`npm run reprocess` 会重试（前提是 `raw.html` 里存的签名还没过期）。
- `meta.json` 里记录 `videoCount`，以及每个视频的 `vid / file / 宽高 / 文件大小`。
- 语音消息（`mpvoice`）仍只记录占位链接。

## 与 whistle 配合的两种用法

- **方案 A（默认）**：系统代理指向 `8100`，本工具直接解密并抓取，功能最完整。
- **方案 B（不切换系统代理）**：继续用 whistle 的 `8899` 抓包，把文章响应体保存成 HTML，执行
  `npm run import -- C:\path\to\response.html "https://mp.weixin.qq.com/s/xxxx"`，
  同样生成 `article.md` / `meta.json` / 图片。

## 常见问题

- **`npm install` 报 `ECONNREFUSED 127.0.0.1:7890` 之类**：本机代理配置失效。项目已带 `.npmrc` 指向 npmmirror 镜像；若仍失败，临时绕过代理再装：
  ```bash
  env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy npm install   # Git Bash
  ```
  CMD 下：`set HTTP_PROXY= && set HTTPS_PROXY= && npm install`
- **微信里文章打不开 / 一直转圈**：根证书没装好（步骤 1），或系统代理仍指向 whistle 的 `8899`（步骤 2）。装完证书后重启微信。
- **证书不受信任**：Windows 上确认装到了「受信任的根证书颁发机构」，而不是「个人」或「中间证书颁发机构」；macOS 上确认装进「系统」钥匙串且设为「始终信任」（见「macOS 使用说明」第 2 步）。
- **提示「该页疑似只有付费墙预览」**：抓到的响应正文过短。用已付费账号在微信客户端里打开该文章，会自动覆盖为全文。
- **图片下载失败**：个别图片防盗链或超时会失败（控制台有警告），运行 `npm run reprocess` 可重试缺失的图片。
- **视频下载失败 / 403、404**：`raw.html` 里的 mp4 直链带签名（`dis_t` / `auth_key`），会过期。在微信里重新打开该文章即可——工具发现本地视频数量不足会自动重抓、刷新签名并补下；`npm run reprocess` 只能重试，签名已过期就补不回来。
- **端口 8100 被占用**：`npm start -- --port 8101`，同时把系统代理端口改成 8101。
- **已知限制**：语音消息（`mpvoice`）以占位链接记录；正文里以 CSS 背景图方式引用的图片不下载；「历史消息」列表页接口（profile_ext）暂不解析，逐篇打开文章即可。

## 说明

- 抓取 URL 中的 `key` / `pass_ticket` 等短期会话票据在写入 `meta.json` 前已剔除；`raw.html` 保留了当次完整页面（内含会话参数），仅限本地使用，请勿外传。
- 文章去重依据 `__biz + mid + idx`；同一篇重复打开不会重复保存，但正文变长时会自动升级覆盖。
- 付费内容版权归作者所有，本工具仅供个人已付费内容的本地存档，请勿二次传播。
