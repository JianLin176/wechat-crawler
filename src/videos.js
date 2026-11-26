'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');

const log = require('./log');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// NO_VIDEO=1 关闭视频下载；VIDEO_MAX_WIDTH 限制清晰度（默认取可用最高清晰度）
function videoOptions() {
  const maxWidth = Number(process.env.VIDEO_MAX_WIDTH || 0) || 0;
  return { enabled: process.env.NO_VIDEO !== '1', maxWidth };
}

// 页面里的视频直链是 JS 字面量，& 被转义成了 \x26amp;（= "&amp;"），还原成 &
function decodeVideoUrl(raw) {
  return String(raw || '')
    .replace(/\\x26amp;/g, '&')
    .replace(/\\x26/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
}

// 取出 mp_video_trans_info: [ ... ] 的括号内内容（按 [] 配对，URL 里不会出现方括号）
function extractTransBlock(objSrc) {
  const start = objSrc.search(/mp_video_trans_info\s*:\s*\[/);
  if (start === -1) return '';
  const open = objSrc.indexOf('[', start);
  let depth = 0;
  for (let i = open; i < objSrc.length; i += 1) {
    const ch = objSrc[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return objSrc.slice(open + 1, i);
    }
  }
  return objSrc.slice(open + 1);
}

function numField(body, name) {
  const m = new RegExp(`\\b${name}\\s*:\\s*'(\\d+)'`).exec(body);
  return m ? Number(m[1]) : 0;
}

// 每个清晰度形如 { duration_ms, filesize, format_id, height, url, video_quality_wording, width }
function parseFormats(block) {
  const out = [];
  if (!block) return out;
  const bodyRe = /\{([\s\S]*?)\}/g;
  let m;
  while ((m = bodyRe.exec(block))) {
    const body = m[1];
    if (!/format_id/.test(body)) continue;
    const urlM = /url:\s*\(\s*'([^']*)'\s*\)/.exec(body) || /url:\s*'([^']*)'/.exec(body);
    const url = urlM ? decodeVideoUrl(urlM[1]) : '';
    if (!url) continue;
    out.push({
      formatId: numField(body, 'format_id'),
      width: numField(body, 'width'),
      height: numField(body, 'height'),
      filesize: numField(body, 'filesize'),
      durationMs: numField(body, 'duration_ms'),
      quality: (/(?:video_quality_wording|quality_wording):\s*'([^']*)'/.exec(body) || [])[1] || '',
      url,
    });
  }
  return out;
}

// 从文章 HTML 里收集 vid → { cover, formats }。页面上同一视频会出现多次，只有带转码信息的才有直链。
function parseVideos(html) {
  const map = new Map();
  const src = String(html || '');
  const re = /video_id:\s*'(wxv_[A-Za-z0-9]+)'/g;
  const marks = [];
  let m;
  while ((m = re.exec(src))) marks.push({ vid: m[1], index: m.index });

  for (let i = 0; i < marks.length; i += 1) {
    const { vid, index } = marks[i];
    const nextIndex = i + 1 < marks.length ? marks[i + 1].index : src.length;
    const objSrc = src.slice(index, Math.min(nextIndex, index + 20000));
    const formats = parseFormats(extractTransBlock(objSrc));
    if (!formats.length) continue;
    const cover = (/cover_url:\s*'([^']+)'/.exec(objSrc) || [])[1] || '';
    const prev = map.get(vid);
    if (prev && prev.formats.length >= formats.length) continue;
    map.set(vid, { vid, cover: decodeVideoUrl(cover), formats });
  }
  return map;
}

// 选清晰度：默认像素面积最大的那档；VIDEO_MAX_WIDTH 时取不超过该宽度的最大一档
function pickFormat(formats, maxWidth) {
  const usable = (formats || []).filter((f) => f.url);
  if (!usable.length) return null;
  const sorted = [...usable].sort((a, b) => b.width * b.height - a.width * a.height);
  if (!maxWidth) return sorted[0];
  return sorted.find((f) => f.width <= maxWidth) || sorted[sorted.length - 1];
}

function formatBytes(n) {
  if (!n) return '未知大小';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fetchToFile(url, tmpPath, referer, redirects) {
  return new Promise((resolve, reject) => {
    if ((redirects || 0) > 5) {
      reject(new Error('重定向次数过多'));
      return;
    }
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': UA,
          Referer: referer || 'https://mp.weixin.qq.com/',
          Accept: '*/*',
        },
        timeout: 60000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).href;
          fetchToFile(next, tmpPath, referer, (redirects || 0) + 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const expected = Number(res.headers['content-length'] || 0);
        const out = fs.createWriteStream(tmpPath);
        let got = 0;
        res.on('data', (c) => {
          got += c.length;
        });
        res.on('error', reject);
        out.on('error', reject);
        out.on('finish', () => {
          out.close(() => {
            if (!got) return reject(new Error('空响应'));
            if (expected && got !== expected) return reject(new Error(`下载不完整 ${got}/${expected}`));
            resolve(got);
          });
        });
        res.pipe(out);
      }
    );
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

// 先写 .part 再改名，进度中断不会留下半截文件冒充成功
async function downloadVideo(url, filePath, referer) {
  // mpvideo.qpic.cn 的 80 端口节点不稳定（302/RST），443 稳定，强制升级 https
  url = String(url || '').replace(/^http:\/\/(mpvideo\.qpic\.cn)\//, 'https://$1/');
  const tmp = `${filePath}.part`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await fetchToFile(url, tmp, referer);
      fs.renameSync(tmp, filePath);
      return fs.statSync(filePath).size;
    } catch (err) {
      lastErr = err;
      try {
        fs.existsSync(tmp) && fs.unlinkSync(tmp);
      } catch (_) {
        /* 忽略 */
      }
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastErr;
}

module.exports = {
  videoOptions,
  parseVideos,
  pickFormat,
  downloadVideo,
  formatBytes,
  decodeVideoUrl,
};
