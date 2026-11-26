'use strict';

const { marked } = require('marked');
const hljs = require('highlight.js');
const cheerio = require('cheerio');
const { videoTag } = require('./markdown');

const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.m4v', '.ogg', '.ogv'];

// 对相对路径做 URL 编码（处理中文/空格），保留 / 不编码
function encodeSrc(src) {
  if (/^(https?:|data:|\/\/)/.test(src)) return src;
  return src.split('/').map(encodeURIComponent).join('/');
}

const renderer = {
  image(token) {
    const src = encodeSrc(token.href || '');
    const alt = token.text || '';
    const ext = (src.match(/\.\w+$/) || [''])[0].toLowerCase();
    if (VIDEO_EXTS.includes(ext)) {
      return '<p><video controls preload="metadata" style="max-width:100%" src="' + src + '"></video></p>';
    }
    return '<img src="' + src + '" alt="' + alt + '" style="max-width:100%">';
  },
  code(token) {
    const lang = ((token.lang || '').match(/\S*/) || [''])[0];
    let codeHtml;
    try {
      codeHtml = lang && hljs.getLanguage(lang)
        ? hljs.highlight(token.text, { language: lang }).value
        : hljs.highlightAuto(token.text).value;
    } catch (_) {
      codeHtml = hljs.highlightAuto(token.text).value;
    }
    return '<pre><code class="hljs language-' + lang + '">' + codeHtml + '</code></pre>';
  }
};

marked.use({ renderer, gfm: true, breaks: false });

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
/* highlight.js 主题（精简 github 风格） */
.hljs { color: #24292f; } .hljs-keyword, .hljs-selector-tag { color: #d73a49; }
.hljs-string, .hljs-attr { color: #032f62; } .hljs-comment, .hljs-quote { color: #6a737d; font-style: italic; }
.hljs-number, .hljs-literal { color: #005cc5; } .hljs-title, .hljs-name { color: #6f42c1; }
.hljs-built_in, .hljs-type { color: #e36209; }
`;

function wrap(title, body) {
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
    + '<title>' + title + '</title>\n<style>' + CSS + '</style>\n</head>\n<body>\n'
    + body + '\n</body>\n</html>\n';
}

// 方案 A：把 Markdown 渲染成 HTML（内容与 article.md 完全一致）
function markdownToHtml(title, markdown) {
  // 去掉 YAML front matter，避免被 marked 当成 setext 标题
  const body = String(markdown || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  return wrap(title, marked.parse(body));
}

// 方案 B：保留抓取到的微信正文 HTML，包一层样式输出（保真原排版）
function contentToHtml(title, contentHtml) {
  const $ = cheerio.load('<div id="article-body">' + (contentHtml || '') + '</div>');
  // 已下载到本地的视频：iframe 占位替换成 HTML5 video 标签（与 Markdown 里的 videoTag 一致，便于下载失败时回填）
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

module.exports = { markdownToHtml, contentToHtml, replaceVideoWithLink };
