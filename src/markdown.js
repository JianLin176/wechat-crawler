'use strict';

const TurndownService = require('turndown');
const { gfm } = require('turndown-plugin-gfm');

// 本地视频在 Markdown 里用 HTML5 标签：Typora / Obsidian / VS Code 预览都能直接播放
function videoTag(localSrc) {
  return `<video controls preload="metadata" src="${localSrc}"></video>`;
}

function createTurndown() {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    br: '  \n',
  });
  td.use(gfm);

  // 微信代码块: <pre class="code-snippet__js">
  td.addRule('wechatCodeSnippet', {
    filter: (node) => node.nodeName === 'PRE' && /code-snippet/i.test(node.getAttribute('class') || ''),
    replacement: (_content, node) => {
      const lang = (/[?_\-]snippet[_-](\w+)/.exec(node.getAttribute('class') || '') || [])[1] || '';
      const code = node.textContent.replace(/\n+$/, '');
      return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
    },
  });

  // 视频 / 语音 / 小程序卡片等媒体占位；已下载到本地的视频用 HTML5 video 标签内嵌
  td.addRule('wechatMedia', {
    filter: ['iframe', 'mpvoice', 'mpvideo', 'mp-common-profile', 'mp-miniprogram'],
    replacement: (_content, node) => {
      const local = node.getAttribute('data-local-src');
      if (local) return `\n\n${videoTag(local)}\n\n`;
      const src =
        node.getAttribute('src') ||
        node.getAttribute('data-src') ||
        node.getAttribute('data-mpvid') ||
        node.getAttribute('data-pluginid') ||
        '';
      const tag = String(node.nodeName || '').toLowerCase();
      const label = tag === 'iframe' ? '视频' : tag === 'mpvoice' ? '语音' : '媒体内容';
      return src ? `\n\n> [${label}](${src})\n\n` : `\n\n> [${label}]\n\n`;
    },
  });

  return td;
}

function yamlValue(v) {
  return `"${String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function toMarkdown(meta, contentHtml) {
  const td = createTurndown();
  let body = '';
  try {
    body = td.turndown(contentHtml || '');
  } catch (err) {
    body = `（正文转换失败: ${err.message}，请查看 raw.html）`;
  }
  body = body.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const frontMatter = [
    '---',
    `title: ${yamlValue(meta.title)}`,
    `account: ${yamlValue(meta.account)}`,
    `author: ${yamlValue(meta.author)}`,
    `publish_time: ${yamlValue(meta.publishTime)}`,
    `url: ${yamlValue(meta.canonicalUrl)}`,
    `captured_at: ${yamlValue(meta.capturedAt || new Date().toISOString())}`,
    '---',
    '',
  ].join('\n');

  const header = `# ${meta.title || '无标题'}\n\n`;
  const byline = meta.account || meta.author || meta.publishTime
    ? `${[meta.account, meta.author, meta.publishTime].filter(Boolean).join(' · ')}\n\n`
    : '';
  const footer = meta.sourceUrl ? `\n\n---\n[阅读原文](${meta.sourceUrl})\n` : '\n';

  return frontMatter + header + byline + body + footer;
}

module.exports = { toMarkdown, videoTag };
