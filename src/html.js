'use strict';

const cheerio = require('cheerio');

// 本地视频占位：iframe/mpvideo 替换成 HTML5 video 标签（下载失败时按此精确匹配回填）
function videoTag(localSrc) {
  return `<video controls preload="metadata" style="max-width:100%" src="${localSrc}"></video>`;
}

const CSS = `
body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  max-width: 860px; margin: 0 auto; padding: 24px; line-height: 1.7; color: #24292f; }
h1, h2, h3, h4 { margin-top: 1.5em; border-bottom: 1px solid #eaecef; padding-bottom: .3em; }
pre { background: #f6f8fa; padding: 14px; border-radius: 6px; overflow-x: auto; }
code { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 14px; }
p code, li code { background: #f0f1f2; padding: 2px 5px; border-radius: 4px; }
blockquote { border-left: 4px solid #d0d7de; margin: 0; padding: 0 1em; color: #57606a; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7de; padding: 6px 12px; }
img, video { max-width: 100%; }
`;

function wrap(title, body) {
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
    + '<title>' + title + '</title>\n<style>' + CSS + '</style>\n</head>\n<body>\n'
    + body + '\n</body>\n</html>\n';
}

// 方案 B：保留抓取到的微信正文 HTML，包一层样式输出（保真原排版）
function contentToHtml(title, contentHtml) {
  const $ = cheerio.load('<div id="article-body">' + (contentHtml || '') + '</div>');
  // 已下载到本地的视频：iframe 占位替换成 HTML5 video 标签（便于下载失败时回填）
  $('[data-local-src]').each((_, el) => {
    const node = $(el);
    node.replaceWith(videoTag(node.attr('data-local-src')));
  });
  // 只取容器内部 HTML，避免 cheerio 把片段包成完整文档
  const body = $('#article-body').html() || '';
  return wrap(title, body);
}

// 视频下载失败回填：把 html 里的本地 video 标签替换成线上链接（A/B 通用）
function replaceVideoWithLink(html, localSrc, link) {
  const out = String(html || '');
  if (!out) return out;
  const anchor = `<a href="${link}">[视频(线上播放)]</a>`;
  // 先精确匹配 videoTag，再退化为正则（cheerio 序列化会把布尔属性写成 controls="" 之类）
  if (out.includes(videoTag(localSrc))) {
    return out.split(videoTag(localSrc)).join(anchor);
  }
  const escaped = localSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return out.replace(
    new RegExp(`<video[^>]*src="${escaped}"[^>]*>\\s*</video>`, 'g'),
    anchor
  );
}

module.exports = { videoTag, contentToHtml, replaceVideoWithLink };
