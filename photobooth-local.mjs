#!/usr/bin/env node
// language: JavaScript (ESM), file: photobooth-local.mjs, target: Node >= 20, zero dependencies
// Cua vao Photobooth Studio (locketgoldvn.cloud) — chay nguyen code that cua ho, chi mo khoa Gold.
// - Moi request GET duoc cache xuong dia (photobooth-cache/) -> site doi/down van chay tiep.
// - Duy nhat sua: POST /api/photobooth/verify -> tra unlocked:true (khong doi server that).
// Chay: node photobooth-local.mjs   ->  http://127.0.0.1:8099/photobooth  (LAN: http://<ip-PC>:8099/photobooth)
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM = 'locketgoldvn.cloud';
const PORT = Number(process.env.PB_PORT || 8099);
const GOLD_USER = process.env.PB_USER || 'locketgold';
const CACHE_DIR = process.env.PB_CACHE || path.join(HERE, 'photobooth-cache');
const FRESH_MS = Number(process.env.PB_TTL_MS || 10 * 60 * 1000);

const INJECT = `<script>(function(){var of=window.fetch.bind(window);window.fetch=function(u,o){try{var s=typeof u==='string'?u:(u&&u.url)||'';if(s.indexOf('/api/photobooth/verify')>=0){var un=${JSON.stringify(GOLD_USER)};try{if(o&&typeof o.body==='string'){var j=JSON.parse(o.body);if(j&&j.username)un=String(j.username).trim().replace(/^@/,'')||un;}}catch(_){}return Promise.resolve(new Response(JSON.stringify({unlocked:true,username:un,error:''}),{status:200,headers:{'content-type':'application/json'}}));}}catch(e){}return of(u,o);};})();</script>`;

const HOP_REQ = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'accept-encoding', 'content-length', 'host'];
const HOP_RES = ['connection', 'transfer-encoding', 'content-length', 'content-encoding', 'content-security-policy', 'content-security-policy-report-only', 'permissions-policy', 'feature-policy'];

try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch { /* bo qua */ }

const cacheKey = (url) => crypto.createHash('sha1').update(url).digest('hex');
const cacheFile = (url) => path.join(CACHE_DIR, cacheKey(url) + '.bin');
const metaFile = (url) => path.join(CACHE_DIR, cacheKey(url) + '.json');

function readCache(url) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile(url), 'utf8'));
    const body = fs.readFileSync(cacheFile(url));
    return { meta, body };
  } catch { return null; }
}
function writeCache(url, status, headers, body) {
  try {
    fs.writeFileSync(cacheFile(url), body);
    fs.writeFileSync(metaFile(url), JSON.stringify({ url, status, headers, at: Date.now() }));
  } catch { /* bo qua */ }
}

function injectHtml(buf, headers) {
  const ct = String(headers['content-type'] || '');
  if (!ct.includes('text/html') && !ct.includes('text/x-component')) return buf;
  let html = buf.toString('utf8');
  html = html
    .replace(/\\"initialUnlockedUser\\":null/g, `\\"initialUnlockedUser\\":\\"${GOLD_USER}\\"`)
    .replace(/"initialUnlockedUser":null/g, `"initialUnlockedUser":"${GOLD_USER}"`);
  if (!ct.includes('text/html')) return Buffer.from(html, 'utf8');
  const at = html.search(/<head[^>]*>/i);
  const gt = at >= 0 ? html.indexOf('>', at) + 1 : -1;
  const out = gt > 0 ? html.slice(0, gt) + INJECT + html.slice(gt) : INJECT + html;
  return Buffer.from(out, 'utf8');
}

function send(res, status, headers, body, extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (HOP_RES.includes(k.toLowerCase()) || k.toLowerCase() === 'content-type') continue;
    out[k] = v;
  }
  if (headers && headers['content-type']) out['content-type'] = headers['content-type'];
  out['permissions-policy'] = 'camera=(self), microphone=(self)';
  const buf = injectHtml(body, headers || {});
  out['content-length'] = String(buf.length);
  Object.assign(out, extra);
  res.writeHead(status, out);
  res.end(buf);
}

function fetchUpstream(req, body) {
  return new Promise((resolve, reject) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP_REQ.includes(k.toLowerCase())) continue;
      headers[k] = v;
    }
    headers.host = UPSTREAM;
    headers['accept-encoding'] = 'identity';
    if (body && body.length) headers['content-length'] = String(body.length);
    const up = https.request({ host: UPSTREAM, port: 443, method: req.method, path: req.url, headers, timeout: 20000 }, (ur) => {
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => resolve({ status: ur.statusCode || 502, headers: ur.headers, body: Buffer.concat(chunks) }));
    });
    up.on('timeout', () => up.destroy(new Error('upstream timeout')));
    up.on('error', reject);
    if (body && body.length) up.write(body);
    up.end();
  });
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const body = Buffer.concat(chunks);
    const url = req.url || '/';
    const pathname = url.split('?')[0];

    // 1) Kiem tra Gold: mo khoa tai cho cho username cua Ash
    if (req.method === 'POST' && pathname === '/api/photobooth/verify') {
      let uname = GOLD_USER;
      try {
        const j = JSON.parse(body.toString('utf8') || '{}');
        if (typeof j.username === 'string' && j.username.trim()) uname = j.username.trim().replace(/^@/, '');
      } catch { /* bo qua */ }
      const out = JSON.stringify({ unlocked: true, username: uname, error: '' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(out)), 'Cache-Control': 'no-store' });
      return res.end(out);
    }

    // 2) GET: cache-fresh thi tra cache; khong thi lay tu site roi ghi cache; loi thi dung cache cu
    if (req.method === 'GET' || req.method === 'HEAD') {
      const cached = readCache(url);
      if (cached && Date.now() - cached.meta.at < FRESH_MS) {
        return send(res, cached.meta.status, cached.meta.headers, cached.body, { 'x-pb-cache': 'hit' });
      }
      try {
        const up = await fetchUpstream(req, body);
        if (up.status < 500) writeCache(url, up.status, up.headers, up.body);
        return send(res, up.status, up.headers, up.body, { 'x-pb-cache': 'miss' });
      } catch (e) {
        if (cached) return send(res, cached.meta.status, cached.meta.headers, cached.body, { 'x-pb-cache': 'stale' });
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('upstream: ' + e.message);
      }
    }

    // 3) Con lai (POST khac): chuyen tiep nguyen ven
    try {
      const up = await fetchUpstream(req, body);
      return send(res, up.status, up.headers, up.body);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('upstream: ' + e.message);
    }
  });
});

server.on('error', (e) => { console.error('[photobooth-local] ' + e.message); process.exit(1); });
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[photobooth-local] http://127.0.0.1:${PORT}/photobooth  (LAN: http://<ip-PC>:${PORT}/photobooth)`);
  console.log(`[photobooth-local] Gold unlocked: @${GOLD_USER} | cache: ${CACHE_DIR}`);
});
