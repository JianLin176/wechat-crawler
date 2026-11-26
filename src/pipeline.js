'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cheerio = require('cheerio');
const iconv = require('iconv-lite');

const log = require('./log');
const store = require('./store');
const { toMarkdown, videoTag } = require('./markdown');
const { markdownToHtml, contentToHtml, replaceVideoWithLink } = require('./html');
const { downloadImage } = require('./images');
const { videoOptions, parseVideos, pickFormat, downloadVideo, formatBytes } = require('./videos');

// 短期票据/环境参数：写入 meta 前从 URL 中剔除（这些参数几小时内失效且涉及会话）
const VOLATILE_PARAMS = [
  'key', 'key2', 'pass_ticket', 'auth_key', 'ticket', 'sessionid', 'session_us',
  'abtest_cookie', 'devicetype', 'version', 'fontRatio', 'wx_header', 'enterid',
  'enter_from', 'x5', 'is_need_AD', 'preview_diagnosis', 'clicktime', 'fakeid',
  'sharer_username', 'sharer_appid', 'ascene', 'subscene', 'scene',
];

function decodeBody(body, contentType) {
  let charset = (/charset=["']?([\w-]+)/i.exec(String(contentType || '')) || [])[1];
  if (!charset) {
    const probe = body.subarray(0, 4096).toString('latin1');
    charset = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(probe) || [])[1];
  }
  charset = String(charset || 'utf-8').toLowerCase();
  if (charset === 'utf8' || charset === 'utf-8') return body.toString('utf-8');
  try {
    return iconv.decode(body, charset);
  } catch (_) {
    return body.toString('utf-8');
  }
}

// 页面里既有 var biz = "xxx" || ""; 也有压缩 JS 里的 var sn={...}(内含 "lab" 之类字符串)。
// 只接受紧跟赋值号的引号字符串，跳过对象/表达式，避免把无关字符串当成 sn。
function varStr(html, name) {
  const re = new RegExp(`\\bvar\\s+${name}\\s*=\\s*(["'])([^"']*)\\1`, 'g');
  let m;
  while ((m = re.exec(html))) {
    if (m[2]) return m[2];
  }
  return '';
}

function textOf($, selector) {
  try {
    return $(selector).first().text().replace(/\s+/g, ' ').trim();
  } catch (_) {
    return '';
  }
}

function formatUnixTime(sec) {
  const d = new Date(sec * 1000);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function cleanPageUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    for (const k of VOLATILE_PARAMS) u.searchParams.delete(k);
    const q = u.searchParams.toString();
    return u.origin + u.pathname + (q ? `?${q}` : '');
  } catch (_) {
    return rawUrl;
  }
}

function normalizeExt(fmt) {
  const f = String(fmt || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (f === 'jpeg' || f === 'jpg') return 'jpg';
  if (f === 'png' || f === 'gif' || f === 'webp') return f;
  return 'jpg';
}

function extractMeta($, html, pageUrl) {
  const biz = varStr(html, 'biz');
  const mid = varStr(html, 'mid');
  const idx = varStr(html, 'idx');
  const sn = varStr(html, 'sn');

  const title =
    textOf($, '#activity-name') ||
    String($('meta[property="og:title"]').attr('content') || '').trim() ||
    textOf($, 'title');
  const account = textOf($, '#js_name');
  const author =
    textOf($, '#js_author_name') ||
    textOf($, '#meta_author') ||
    String($('meta[name="author"]').attr('content') || '').trim() ||
    String($('meta[property="og:article:author"]').attr('content') || '').trim();

  let publishTime = textOf($, '#publish_time');
  if (!publishTime) {
    const m = /var\s+ct\s*=\s*"?(\d{10})"?/.exec(html);
    if (m) publishTime = formatUnixTime(Number(m[1]));
  }
  if (!publishTime) {
    const m = /var\s+createTime\s*=\s*['"]([^'"]+)['"]/.exec(html);
    if (m) publishTime = m[1];
  }

  const canonicalUrl =
    biz && mid && sn
      ? `https://mp.weixin.qq.com/s?__biz=${biz}&mid=${mid}&idx=${idx || '1'}&sn=${sn}`
      : cleanPageUrl(pageUrl);

  // __biz + mid 唯一定位一篇文章，idx 备用
  const id =
    biz && mid
      ? `${biz}_${mid}_${idx || '1'}`
      : `url-${crypto.createHash('md5').update(canonicalUrl).digest('hex').slice(0, 12)}`;

  const payHint = /js_pay_preview|mp-pay-preview|js_pay_btn|wx_pay_area|pay_price|付费阅读|该文章为付费/.test(html);
  const contentText = $('#js_content').text().replace(/\s+/g, '');
  const maybeLocked = payHint && contentText.length < 800;

  return {
    id,
    title,
    account,
    author,
    publishTime,
    canonicalUrl,
    payHint,
    maybeLocked,
    contentChars: contentText.length,
    imageCount: 0,
  };
}

// 解析 HTML：提取元信息 + 重写图片为本地相对路径 + 生成 Markdown
function buildArticle(html, pageUrl) {
  const $ = cheerio.load(html);
  const meta = extractMeta($, html, pageUrl);
  const contentEl = $('#js_content');
  if (!contentEl.length) return { meta, contentHtml: '', markdown: '', images: [], videos: [] };

  // “阅读原文”链接
  const sourceHref = String($('a#js_view_source').attr('href') || '').trim();
  if (sourceHref) meta.sourceUrl = sourceHref;

  contentEl.find('script, style, noscript, link, button, form').remove();

  // 图片懒加载：data-src 才是真实地址
  const urlToFile = new Map();
  let counter = 0;
  contentEl.find('img').each((_, el) => {
    const img = $(el);
    let src = String(img.attr('data-src') || img.attr('data-original') || img.attr('src') || '').trim();
    if (!src || src.startsWith('data:')) {
      img.removeAttr('src');
      return;
    }
    if (!/^https?:\/\//i.test(src)) {
      try {
        src = new URL(src, 'https://mp.weixin.qq.com/').href;
      } catch (_) {
        return;
      }
    }
    let file = urlToFile.get(src);
    if (!file) {
      counter += 1;
      const ext = normalizeExt((/[?&]wx_fmt=(\w+)/.exec(src) || [])[1]);
      // 文件名带 URL 摘要：全文覆盖预览时不会误用旧编号的图片
      const digest = crypto.createHash('md5').update(src).digest('hex').slice(0, 8);
      file = `img-${String(counter).padStart(3, '0')}-${digest}.${ext}`;
      urlToFile.set(src, file);
    }
    img.attr('src', `images/${file}`);
    img.removeAttr('data-src');
  });
  meta.imageCount = counter;

  // 视频：正文里的 iframe 只有播放器地址，真正的 mp4 直链藏在页面 JS 的 mp_video_trans_info 里
  const videos = [];
  const vidToFile = new Map();
  const vOpts = videoOptions();
  if (vOpts.enabled) {
    const videoInfo = parseVideos(html);
    contentEl.find('iframe, mpvideo').each((_, el) => {
      const node = $(el);
      const vid = String(node.attr('data-mpvid') || node.attr('data-vid') || '').trim();
      if (!vid || !videoInfo.has(vid)) return;
      let file = vidToFile.get(vid);
      if (!file) {
        const best = pickFormat(videoInfo.get(vid).formats, vOpts.maxWidth);
        if (!best) return;
        file = `video-${String(vidToFile.size + 1).padStart(2, '0')}-${vid}.mp4`;
        vidToFile.set(vid, file);
        videos.push({
          vid,
          file,
          url: best.url,
          width: best.width,
          height: best.height,
          filesize: best.filesize,
          quality: best.quality,
          // 下载失败时回填的线上播放页地址
          fallback: String(node.attr('data-src') || node.attr('data-original') || '').trim(),
        });
      }
      node.attr('data-local-src', `videos/${file}`);
    });
  }
  meta.videoCount = videos.length;
  if (videos.length) {
    meta.videos = videos.map((v) => ({
      vid: v.vid,
      file: v.file,
      width: v.width,
      height: v.height,
      filesize: v.filesize,
    }));
  }

  const contentHtml = contentEl.html() || '';
  const markdown = toMarkdown(meta, contentHtml);
  const images = [...urlToFile.entries()].map(([url, file]) => ({ url, file }));
  return { meta, contentHtml, markdown, images, videos };
}

// 代理回调入口：筛选文章页并落盘
async function processArticleResponse(pageUrl, statusCode, resHeaders, body) {
  if (statusCode !== 200) return;
  const contentType = String(resHeaders['content-type'] || '');
  if (!/html/i.test(contentType)) return;
  const html = decodeBody(body, contentType);
  if (!html.includes('js_content')) {
    log.warn(`拦截到 ${pageUrl.split('?')[0]}，但不是文章正文页(可能是跳转/验证页)，忽略`);
    return;
  }
  const built = buildArticle(html, pageUrl);
  if (!built.contentHtml) {
    log.warn(`页面缺少 #js_content 正文容器: ${pageUrl.split('?')[0]}`);
    return;
  }
  await saveArticle(built, html, pageUrl);
}

// 本地已落盘的视频个数（用于判断要不要重抓刷新签名）
function countLocalVideos(dirName) {
  try {
    const dir = path.join(store.ARTICLES_DIR, dirName, 'videos');
    return fs.readdirSync(dir).filter((f) => /\.mp4$/i.test(f)).length;
  } catch (_) {
    return 0;
  }
}

async function saveArticle(built, rawHtml, pageUrl, options = {}) {
  const { meta, markdown, contentHtml, images, videos = [] } = built;
  const index = store.loadIndex();
  const prev = index.articles[meta.id];

  // 去重：已抓过且没有「内容变多 / 解锁成功 / 视频没下全」就不覆盖。
  // 付费文章常先落到短预览，之后在微信里打开拿到全文，靠 contentChars 比较自动升级覆盖；
  // 视频直链带签名会过期，重新打开文章时若本地视频不全，就重抓一次刷新 raw.html 里的签名。
  const prevChars = prev ? Number(prev.contentChars || 0) : 0;
  const missingVideos =
    Boolean(prev && prev.dir) && videos.length > 0 && countLocalVideos(prev.dir) < videos.length;
  const shouldOverwrite =
    !prev || options.reprocess || missingVideos ||
    meta.contentChars > prevChars ||
    (prev.maybeLocked && !meta.maybeLocked);
  if (!shouldOverwrite) {
    log(`《${meta.title}》已抓取过且内容未增加，跳过 (data/articles/${prev.dir})`);
    return;
  }

  let dirName;
  if (options.dir) {
    dirName = path.basename(options.dir);
  } else if (prev && prev.dir) {
    // 同一文章覆盖原目录（比如从“未解锁预览”升级为“已解锁全文”）
    dirName = prev.dir;
  } else {
    dirName = store.uniqueDirName(store.makeDirName(meta.publishTime, meta.title));
  }

  const dir = path.join(store.ARTICLES_DIR, dirName);
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  if (videos.length) fs.mkdirSync(path.join(dir, 'videos'), { recursive: true });

  const capturedAt = options.capturedAt || new Date().toISOString();
  const metaJson = { ...meta, pageUrl: cleanPageUrl(pageUrl), capturedAt };

  fs.writeFileSync(path.join(dir, 'raw.html'), rawHtml, 'utf8');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(metaJson, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'article.md'), markdown, 'utf8');
  fs.writeFileSync(path.join(dir, 'article-a.html'), markdownToHtml(meta.title, markdown), 'utf8');
  fs.writeFileSync(path.join(dir, 'article-b.html'), contentToHtml(meta.title, contentHtml), 'utf8');

  index.articles[meta.id] = {
    id: meta.id,
    title: meta.title,
    account: meta.account,
    publishTime: meta.publishTime,
    dir: dirName,
    url: meta.canonicalUrl,
    maybeLocked: meta.maybeLocked,
    contentChars: meta.contentChars,
    videoCount: videos.length,
    capturedAt,
  };
  store.saveIndex(index);

  log(
    `抓取成功《${meta.title}》 ${meta.account || ''} | ${meta.publishTime || '日期未知'} | 正文 ${meta.contentChars} 字 | 图片 ${meta.imageCount} 张${videos.length ? ` | 视频 ${videos.length} 个` : ''}`
  );
  const rel = path.relative(process.cwd(), path.join(dir, 'article.md'));
  log(`已保存 → ${rel}`);
  if (meta.maybeLocked) {
    log.warn('该页疑似只有付费墙预览(正文过短)。付费文章必须在微信客户端中打开才能拿到全文。');
  }
  if (images.length) track(downloadImagesInBackground(meta.title, images, path.join(dir, 'images')));
  if (videos.length) {
    track(downloadVideosInBackground(meta.title, videos, dir, path.join(dir, 'article.md'), pageUrl));
  }
}

function downloadImagesInBackground(title, images, imgDir) {
  const queue = [...images];
  let ok = 0;
  let fail = 0;
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      const filePath = path.join(imgDir, item.file);
      try {
        if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
          ok += 1;
          continue;
        }
        await downloadImage(item.url, filePath);
        ok += 1;
      } catch (err) {
        fail += 1;
        log.warn(`图片下载失败 ${item.file}: ${err.message}`);
      }
    }
  });
  return Promise.all(workers).then(() => {
    log(`《${title}》图片下载完成: 成功 ${ok}, 失败 ${fail}${fail ? '（可稍后运行 npm run reprocess 重试）' : ''}`);
  });
}

// 后台任务登记：代理抓取时不阻塞微信页面；命令模式(import / reprocess)退出前统一等待
const pendingTasks = new Set();
function track(promise) {
  const task = Promise.resolve(promise).catch((err) => log.error(`后台任务失败: ${err && err.stack}`));
  pendingTasks.add(task);
  task.finally(() => pendingTasks.delete(task));
  return task;
}

async function awaitPending() {
  while (pendingTasks.size) {
    await Promise.all([...pendingTasks]);
  }
}

// 视频批量下载：串行，避免把 CDN 打爆；单个失败就把 md 里的 video 标签回填成线上链接
async function downloadVideosInBackground(title, videos, dir, mdPath, referer) {
  const videoDir = path.join(dir, 'videos');
  const failures = [];
  let ok = 0;
  for (const v of videos) {
    const filePath = path.join(videoDir, v.file);
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
        ok += 1;
        continue;
      }
      const size = await downloadVideo(v.url, filePath, referer);
      ok += 1;
      log(`视频已下载 ${v.file} (${formatBytes(size)}${v.width ? `, ${v.width}x${v.height}` : ''})`);
    } catch (err) {
      failures.push(v);
      log.warn(`视频下载失败 ${v.file}: ${err.message}`);
    }
  }

  if (failures.length) {
    const dir = path.dirname(mdPath);
    const htmlAPath = path.join(dir, 'article-a.html');
    const htmlBPath = path.join(dir, 'article-b.html');
    try {
      let md = fs.readFileSync(mdPath, 'utf8');
      let htmlA = fs.existsSync(htmlAPath) ? fs.readFileSync(htmlAPath, 'utf8') : '';
      let htmlB = fs.existsSync(htmlBPath) ? fs.readFileSync(htmlBPath, 'utf8') : '';
      for (const v of failures) {
        const link = v.fallback || v.url;
        const text = `> [视频](${link})`;
        md = md.split(videoTag(`videos/${v.file}`)).join(text);
        htmlA = replaceVideoWithLink(htmlA, `videos/${v.file}`, link);
        htmlB = replaceVideoWithLink(htmlB, `videos/${v.file}`, link);
      }
      fs.writeFileSync(mdPath, md, 'utf8');
      if (htmlA) fs.writeFileSync(htmlAPath, htmlA, 'utf8');
      if (htmlB) fs.writeFileSync(htmlBPath, htmlB, 'utf8');
    } catch (err) {
      log.warn(`回填视频链接失败: ${err.message}`);
    }
  }

  log(
    `《${title}》视频下载完成: 成功 ${ok}, 失败 ${failures.length}${
      failures.length ? '（失败的在 article.md 里已回填为线上播放链接，可运行 npm run reprocess 重试）' : ''
    }`
  );
}

// 用已保存的 raw.html 重新生成 Markdown（调整解析逻辑后无需重新抓取）
async function reprocessAll() {
  const dirs = store.listArticleDirs();
  if (!dirs.length) {
    log('data/articles 下还没有文章，先抓取一篇吧。');
    return;
  }
  for (const dir of dirs) {
    const rawFile = path.join(dir, 'raw.html');
    if (!fs.existsSync(rawFile)) continue;
    let pageUrl = 'https://mp.weixin.qq.com/s';
    let capturedAt;
    try {
      const old = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
      pageUrl = old.pageUrl || pageUrl;
      capturedAt = old.capturedAt;
    } catch (_) {
      /* 忽略 */
    }
    const html = fs.readFileSync(rawFile, 'utf8');
    if (!html.includes('js_content')) continue;
    const built = buildArticle(html, pageUrl);
    if (!built.contentHtml) continue;
    await saveArticle(built, html, pageUrl, { dir, reprocess: true, capturedAt });
    log(`已重新生成: ${path.join(path.basename(dir), 'article.md')}`);
  }
  await awaitPending();
  log('reprocess 完成');
}

// 离线导入：把外部抓包工具（如 whistle）保存的响应 HTML 直接转成 Markdown
async function importHtml(filePath, pageUrl) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new Error(`文件不存在: ${abs}`);
  const html = decodeBody(fs.readFileSync(abs), '');
  if (!html.includes('js_content')) {
    throw new Error('文件里没有 #js_content，可能不是微信文章正文页');
  }
  const url = pageUrl || 'https://mp.weixin.qq.com/s';
  const built = buildArticle(html, url);
  if (!built.contentHtml) throw new Error('未解析到正文内容');
  await saveArticle(built, html, url);
  await awaitPending();
  return built;
}

module.exports = { processArticleResponse, buildArticle, reprocessAll, decodeBody, importHtml };
