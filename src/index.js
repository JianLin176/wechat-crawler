'use strict';

const path = require('path');
const log = require('./log');
const certs = require('./certs');
const { createProxy } = require('./proxy');
const { createRequestHandler } = require('./capture');
const pipeline = require('./pipeline');
const store = require('./store');

function parseArgs(argv) {
  const args = {
    command: 'start',
    port: Number(process.env.PORT) || 8100,
    mitmHosts: process.env.MITM_HOSTS
      ? process.env.MITM_HOSTS.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
  };
  const rest = [...argv];
  const cmd = rest[0];
  if (cmd === 'import') {
    args.command = 'import';
    rest.shift();
    args.file = rest.shift();
    args.url = rest.shift() || 'https://mp.weixin.qq.com/s';
  } else if (cmd === 'reprocess' || cmd === 'list' || cmd === 'start') {
    args.command = cmd;
    rest.shift();
  }
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--port' && rest[i + 1]) {
      args.port = Number(rest[i + 1]);
      i += 1;
    } else if (rest[i] === '--mitm-hosts' && rest[i + 1]) {
      args.mitmHosts = rest[i + 1].split(',').map((s) => s.trim()).filter(Boolean);
      i += 1;
    }
  }
  return args;
}

async function start(args) {
  certs.warmUp('mp.weixin.qq.com');
  const caPath = certs.caCertPath();
  const handler = createRequestHandler(pipeline.processArticleResponse);

  try {
    await createProxy({ port: args.port, mitmHosts: args.mitmHosts, onRequest: handler });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      log.error(`端口 ${args.port} 已被占用。换一个端口: npm start -- --port 8101`);
      process.exit(1);
    }
    throw err;
  }
  store.ensureDirs();

  const mitmList = (args.mitmHosts.length ? args.mitmHosts : ['mp.weixin.qq.com']).join(', ');
  log('微信公众号文章抓取代理已启动');
  log(`  代理地址 : 127.0.0.1:${args.port} (HTTP 代理)`);
  log(`  解密域名 : ${mitmList} (其余流量一律直通)`);
  log(`  根证书   : ${caPath}`);
  log('  ① 右键 install-cert.bat → 以管理员身份运行，安装根证书(只需一次)');
  log(`  ② Windows 设置 → 网络和 Internet → 代理 → 开启“使用代理服务器”：地址 127.0.0.1，端口 ${args.port}`);
  log('  ③ 在微信 PC 版中打开公众号文章(含付费文章)，全文自动保存到 data\\articles\\');
  if (certs.isCaCreated()) {
    log('  (本次已生成新的根证书，请先执行 ① 再在微信里打开文章)');
  }
  log('等待文章中... (Ctrl+C 退出)');
}

function listArticles() {
  const index = store.loadIndex();
  const list = Object.values(index.articles);
  if (!list.length) {
    console.log('还没有抓取过文章');
    return;
  }
  for (const a of list.sort((x, y) => String(y.capturedAt).localeCompare(String(x.capturedAt)))) {
    const lock = a.maybeLocked ? '  [疑似未解锁]' : '';
    const vids = a.videoCount ? `  [视频 ${a.videoCount}]` : '';
    console.log(
      `${String(a.capturedAt || '').slice(0, 19).replace('T', ' ')}  ${a.publishTime || '                '}  《${a.title}》 ${a.account || ''}${lock}${vids}`
    );
    console.log(`    ${path.join(store.ARTICLES_DIR, a.dir)}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'list') {
    listArticles();
    return;
  }
  if (args.command === 'reprocess') {
    await pipeline.reprocessAll();
    return;
  }
  if (args.command === 'import') {
    if (!args.file) {
      log.error('用法: npm run import -- <响应HTML文件> [文章URL]');
      process.exit(1);
    }
    const built = await pipeline.importHtml(args.file, args.url);
    log(`导入完成: 《${built.meta.title}》 正文 ${built.meta.contentChars} 字`);
    return;
  }
  await start(args);
}

process.on('uncaughtException', (err) => log.error(`未捕获异常: ${err && err.stack}`));
process.on('unhandledRejection', (err) => log.error(`未处理的异步错误: ${err && (err.stack || err)}`));

main().catch((err) => {
  log.error(err && (err.stack || err.message || String(err)));
  process.exit(1);
});
