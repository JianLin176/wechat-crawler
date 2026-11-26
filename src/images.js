'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function downloadOnce(url, filePath, referer, redirects) {
  return new Promise((resolve, reject) => {
    if ((redirects || 0) > 3) {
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
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        timeout: 20000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).href;
          downloadOnce(next, filePath, referer, (redirects || 0) + 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(parts);
          if (!buf.length) {
            reject(new Error('空响应'));
            return;
          }
          fs.writeFile(filePath, buf, (err) => (err ? reject(err) : resolve(filePath)));
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

async function downloadImage(url, filePath, referer) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await downloadOnce(url, filePath, referer);
    } catch (err) {
      lastErr = err;
      await sleep(400 * attempt);
    }
  }
  throw lastErr;
}

module.exports = { downloadImage };
