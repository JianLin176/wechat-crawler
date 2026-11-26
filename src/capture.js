'use strict';

const http = require('http');
const https = require('https');
const tls = require('tls');
const zlib = require('zlib');
const { URL } = require('url');
const log = require('./log');

const HOP_BY_HOP = [
  'connection',
  'proxy-connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
];
const MAX_ARTICLE_BODY = 30 * 1024 * 1024;
const MAX_REQ_BODY = 5 * 1024 * 1024;
const ARTICLE_HOST = 'mp.weixin.qq.com';

function isArticleUrl(target) {
  return (
    target.hostname === ARTICLE_HOST &&
    (target.pathname === '/s' || target.pathname.startsWith('/s/'))
  );
}

function cleanRequestHeaders(headers) {
  const h = { ...headers };
  for (const k of HOP_BY_HOP) delete h[k];
  return h;
}

function bufferStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBytes) parts.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(parts)));
    stream.on('aborted', () => resolve(Buffer.concat(parts)));
    stream.on('error', reject);
  });
}

function decompress(body, contentEncoding) {
  const enc = String(contentEncoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return body;
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(body);
    if (enc.includes('br')) return zlib.brotliDecompressSync(body);
    if (enc.includes('deflate')) {
      try {
        return zlib.inflateSync(body);
      } catch (_) {
        return zlib.inflateRawSync(body);
      }
    }
  } catch (err) {
    log.warn(`响应解压失败(${enc})，按原始数据继续: ${err.message}`);
  }
  return body;
}

// 普通转发：请求/响应原样搬运
function forwardRequest(req, res, target) {
  const isHttps = target.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = cleanRequestHeaders(req.headers);
  headers.host = target.host;
  const upstream = lib.request(
    {
      hostname: target.hostname,
      port: target.port ? Number(target.port) : isHttps ? 443 : 80,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers,
    },
    (upRes) => {
      const outHeaders = { ...upRes.headers };
      delete outHeaders['transfer-encoding'];
      res.writeHead(upRes.statusCode, outHeaders);
      upRes.pipe(res);
    }
  );
  const fail = (err) => {
    log.error(`转发失败 ${target.host}${target.pathname}: ${err && err.message}`);
    try {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`upstream error: ${err && err.message}`);
      } else {
        res.destroy();
      }
    } catch (_) {
      /* 忽略 */
    }
  };
  upstream.on('error', fail);
  req.on('error', () => upstream.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

// 文章请求：缓冲响应体，解析保存后再回给浏览器
async function proxyArticle(req, res, target, onArticleResponse) {
  log(`拦截文章请求: ${target.pathname}`);
  const reqBody = await bufferStream(req, MAX_REQ_BODY).catch(() => Buffer.alloc(0));
  const headers = cleanRequestHeaders(req.headers);
  headers.host = ARTICLE_HOST;
  // 请求未压缩响应，方便直接解析 HTML
  delete headers['accept-encoding'];
  // 避免上游返回 304（浏览器缓存命中）导致拿不到完整 HTML
  delete headers['if-none-match'];
  delete headers['if-modified-since'];

  const isHttps = target.protocol !== 'http:';
  const lib = isHttps ? https : http;

  await new Promise((resolve) => {
    const upstream = lib.request(
      {
        hostname: target.hostname,
        port: target.port ? Number(target.port) : isHttps ? 443 : 80,
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers,
        timeout: 30000,
      },
      (upRes) => {
        const parts = [];
        let size = 0;
        upRes.on('data', (chunk) => {
          size += chunk.length;
          if (size <= MAX_ARTICLE_BODY) parts.push(chunk);
        });
        upRes.on('end', () => {
          let body = Buffer.concat(parts);
          body = decompress(body, upRes.headers['content-encoding']);
          const resHeaders = { ...upRes.headers };
          delete resHeaders['content-encoding'];
          delete resHeaders['transfer-encoding'];

          // 捕获文章（尽力而为，绝不影响给浏览器的响应）
          const capture = Promise.resolve()
            .then(() => onArticleResponse(target.href, upRes.statusCode, resHeaders, body))
            .catch((err) => log.error(`文章处理失败 ${target.pathname}: ${err && err.stack}`));

          capture.then(() => {
            try {
              resHeaders['content-length'] = String(body.length);
              if (upRes.statusMessage) {
                res.writeHead(upRes.statusCode, upRes.statusMessage, resHeaders);
              } else {
                res.writeHead(upRes.statusCode, resHeaders);
              }
              res.end(body);
            } catch (_) {
              /* 客户端可能已断开 */
            }
            resolve();
          });
        });
        upRes.on('aborted', () => {
          try {
            if (!res.headersSent) res.writeHead(502);
            res.end();
          } catch (_) {
            /* 忽略 */
          }
          resolve();
        });
        upRes.on('error', () => {
          try {
            if (!res.headersSent) res.writeHead(502);
            res.end();
          } catch (_) {
            /* 忽略 */
          }
          resolve();
        });
      }
    );
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('error', (err) => {
      log.error(`请求文章失败 ${target.pathname}: ${err && err.message}`);
      try {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`upstream error: ${err && err.message}`);
        } else {
          res.destroy();
        }
      } catch (_) {
        /* 忽略 */
      }
      resolve();
    });
    if (reqBody && reqBody.length) upstream.end(reqBody);
    else upstream.end();
  });
}

function createRequestHandler(onArticleResponse) {
  return async function handleRequest(req, res) {
    // 走 TLS 的请求说明来自 MITM 解密连接；明文请求是标准代理绝对地址形式
    const viaTLS = req.socket instanceof tls.TLSSocket;
    let target;
    try {
      if (viaTLS) {
        const host = String(req.headers.host || '').split(':')[0] || ARTICLE_HOST;
        target = new URL(req.url, `https://${host}`);
      } else {
        target = new URL(req.url);
      }
    } catch (_) {
      res.writeHead(400);
      res.end();
      return;
    }
    if (isArticleUrl(target)) {
      await proxyArticle(req, res, target, onArticleResponse);
    } else {
      forwardRequest(req, res, target);
    }
  };
}

module.exports = { createRequestHandler, isArticleUrl };
