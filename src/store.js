'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const ARTICLES_DIR = path.join(DATA_DIR, 'articles');
const INDEX_FILE = path.join(DATA_DIR, 'index.json');

function ensureDirs() {
  fs.mkdirSync(ARTICLES_DIR, { recursive: true });
}

function sanitizeName(s, max = 60) {
  const name = String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return name || '未命名';
}

function dateFromPublish(publishTime) {
  const m = /(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/.exec(String(publishTime || ''));
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function makeDirName(publishTime, title) {
  return `${dateFromPublish(publishTime)}-${sanitizeName(title)}`;
}

function uniqueDirName(base) {
  ensureDirs();
  let name = base;
  let i = 2;
  while (fs.existsSync(path.join(ARTICLES_DIR, name))) {
    name = `${base}(${i})`;
    i += 1;
  }
  return name;
}

function loadIndex() {
  try {
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    if (idx && typeof idx.articles === 'object') return idx;
  } catch (_) {
    /* 首次运行 */
  }
  return { articles: {} };
}

function saveIndex(index) {
  ensureDirs();
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 2), 'utf8');
}

function listArticleDirs() {
  if (!fs.existsSync(ARTICLES_DIR)) return [];
  return fs
    .readdirSync(ARTICLES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(ARTICLES_DIR, e.name));
}

module.exports = {
  DATA_DIR,
  ARTICLES_DIR,
  INDEX_FILE,
  ensureDirs,
  makeDirName,
  uniqueDirName,
  sanitizeName,
  loadIndex,
  saveIndex,
  listArticleDirs,
};
