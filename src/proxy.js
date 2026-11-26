'use strict';

const http = require('http');
const net = require('net');
const tls = require('tls');
const log = require('./log');
const certs = require('./certs');

// 只对公众号文章域名做 MITM 解密，其余流量一律原样直通
const DEFAULT_MITM_HOSTS = ['mp.weixin.qq.com'];

function createProxy({ port, mitmHosts, onRequest }) {
  const hosts = mitmHosts && mitmHosts.length ? mitmHosts : DEFAULT_MITM_HOSTS;
  const mitmSet = new Set(hosts.map((h) => String(h).toLowerCase()));
  const isMitmHost = (host) => mitmSet.has(String(host || '').toLowerCase());

  let tlsServer = null;
  function getTlsServer() {
    if (tlsServer) return tlsServer;
    const fallback = certs.getLeafMaterial('mp.weixin.qq.com');
    tlsServer = new tls.Server(
      {
        // 无 SNI 的客户端走默认证书（正常情况都会带 SNI）
        key: fallback.keyPem,
        cert: fallback.certPem,
        // 明确只协商 HTTP/1.1：微信客户端若优先 h2，解密后的 HTTP 服务器无法解析
        ALPNProtocols: ['http/1.1'],
        SNICallback: (servername, cb) => {
          try {
            cb(null, certs.getLeafContext(servername));
          } catch (err) {
            cb(err);
          }
        },
      },
      (cleartext) => {
        // 把解密后的连接交给 HTTP 服务器解析
        httpServer.emit('connection', cleartext);
      }
    );
    return tlsServer;
  }

  const httpServer = http.createServer((req, res) => {
    Promise.resolve(onRequest(req, res)).catch((err) => {
      log.error(`处理请求失败 ${req.url}: ${err && err.message}`);
      try {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        res.end('proxy internal error');
      } catch (_) {
        /* 客户端可能已断开 */
      }
    });
  });
  httpServer.on('clientError', (err, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    } catch (_) {
      /* 忽略 */
    }
  });

  // CONNECT：HTTPS 隧道入口
  httpServer.on('connect', (req, socket, head) => {
    const idx = req.url.lastIndexOf(':');
    const host = idx === -1 ? req.url : req.url.slice(0, idx);
    const port = idx === -1 ? 443 : parseInt(req.url.slice(idx + 1), 10) || 443;
    socket.on('error', () => {
      /* 忽略 */
    });

    if (isMitmHost(host)) {
      // MITM：本地签发证书伪装目标站点，解密后交回 httpServer 处理
      try {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) socket.unshift(head);
        getTlsServer().emit('connection', socket);
      } catch (err) {
        log.error(`MITM 连接失败 ${host}: ${err && err.message}`);
        socket.destroy();
      }
      return;
    }

    // 其它域名（含微信主协议长连接万一走到系统代理）：原样直通
    const upstream = net.connect({ host, port }, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on('error', () => {
      try {
        socket.destroy();
      } catch (_) {
        /* 忽略 */
      }
    });
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => {
      try {
        socket.destroy();
      } catch (_) {
        /* 忽略 */
      }
    });
  });

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => resolve(httpServer));
  });
}

module.exports = { createProxy };
