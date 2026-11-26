'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const tls = require('tls');
const forge = require('node-forge');

const CERT_DIR = path.join(__dirname, '..', 'certs');
const CA_CERT_FILE = path.join(CERT_DIR, 'rootCA.crt');
const CA_KEY_FILE = path.join(CERT_DIR, 'rootCA.key');
const CA_CN = 'WeChat Article Crawler Root CA';

let caCert = null; // forge 证书对象
let caKey = null; // forge 私钥对象，用于签发叶子证书
let caWasCreated = false;
const leafCache = new Map(); // hostname -> tls.SecureContext

// DER INTEGER 最高位不能为 1，所以序列号以 1 开头保证为正数
function serial() {
  return '1' + crypto.randomBytes(7).toString('hex');
}

function ensureCA() {
  if (caCert) return;
  fs.mkdirSync(CERT_DIR, { recursive: true });
  if (fs.existsSync(CA_CERT_FILE) && fs.existsSync(CA_KEY_FILE)) {
    caCert = forge.pki.certificateFromPem(fs.readFileSync(CA_CERT_FILE, 'utf8'));
    caKey = forge.pki.privateKeyFromPem(fs.readFileSync(CA_KEY_FILE, 'utf8'));
    return;
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }));
  cert.serialNumber = serial();
  const year = new Date().getFullYear();
  cert.validity.notBefore = new Date(year - 1, 0, 1);
  cert.validity.notAfter = new Date(year + 10, 11, 31);
  const attrs = [
    { name: 'commonName', value: CA_CN },
    { shortName: 'OU', value: 'wechat-crawler' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(keyPem), forge.md.sha256.create());
  fs.writeFileSync(CA_CERT_FILE, forge.pki.certificateToPem(cert));
  fs.writeFileSync(CA_KEY_FILE, keyPem);
  caCert = cert;
  caKey = forge.pki.privateKeyFromPem(keyPem);
  caWasCreated = true;
}

// 用 CA 给指定域名签一张叶子证书（密钥用 node 原生 crypto 生成，比 forge 快得多）
function getLeafMaterial(hostname) {
  ensureCA();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }));
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 360 * 24 * 3600 * 1000);
  cert.setSubject([{ name: 'commonName', value: hostname }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: hostname }] },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return {
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    certPem: forge.pki.certificateToPem(cert),
  };
}

function getLeafContext(hostname) {
  const host = String(hostname || '').toLowerCase();
  let ctx = leafCache.get(host);
  if (!ctx) {
    const m = getLeafMaterial(host);
    ctx = tls.createSecureContext({ key: m.keyPem, cert: m.certPem });
    leafCache.set(host, ctx);
  }
  return ctx;
}

function warmUp(hostname) {
  ensureCA();
  getLeafContext(hostname);
}

function caCertPath() {
  ensureCA();
  return CA_CERT_FILE;
}

module.exports = {
  ensureCA,
  warmUp,
  getLeafContext,
  getLeafMaterial,
  caCertPath,
  isCaCreated: () => caWasCreated,
};
