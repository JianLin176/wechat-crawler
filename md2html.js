const fs = require('fs');
const path = require('path');
const { marked } = require('marked');
const hljs = require('highlight.js');

const ROOT = __dirname;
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
    const ext = path.extname(src).toLowerCase();
    if (VIDEO_EXTS.includes(ext)) {
      return '<p><video controls preload="metadata" style="max-width:100%" src="' + src + '"></video></p>';
    }
    return '<img src="' + src + '" alt="' + alt + '" style="max-width:100%">';
  },
  code(token) {
    const lang = (token.lang || '').match(/\S*/)[0];
    let codeHtml;
    if (lang && hljs.getLanguage(lang)) {
      codeHtml = hljs.highlight(token.text, { language: lang }).value;
    } else {
      codeHtml = hljs.highlightAuto(token.text).value;
    }
    return '<pre><code class="hljs language-' + lang + '">' + codeHtml + '</code></pre>';
  }
};

marked.use({ renderer, gfm: true, breaks: false });

function walk(dir, files) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      walk(full, files);
    } else if (name.toLowerCase().endsWith('.md')) {
      files.push(full);
    }
  }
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

const files = [];
walk(ROOT, files);

let ok = 0, fail = 0;
for (const file of files) {
  try {
    const md = fs.readFileSync(file, 'utf-8');
    const html = wrap(path.basename(file, '.md'), marked.parse(md));
    const out = file.slice(0, -3) + '.html';
    fs.writeFileSync(out, html, 'utf-8');
    ok++;
    console.log('✔ ' + path.relative(ROOT, out));
  } catch (e) {
    fail++;
    console.error('✘ ' + path.relative(ROOT, file) + ' -> ' + e.message);
  }
}
console.log('\n完成：成功 ' + ok + ' 个，失败 ' + fail + ' 个');
