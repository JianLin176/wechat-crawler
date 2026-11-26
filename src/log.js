'use strict';

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function log(msg) {
  console.log(`[${stamp()}] ${msg}`);
}

log.warn = (msg) => console.log(`[${stamp()}] [警告] ${msg}`);
log.error = (msg) => console.error(`[${stamp()}] [错误] ${msg}`);

module.exports = log;
