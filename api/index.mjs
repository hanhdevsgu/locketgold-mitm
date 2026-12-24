// api/index.mjs
// language: JavaScript (ESM), runtime: Node >= 20 / Vercel Serverless, zero dependencies
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashPassword,
  verifyPassword,
  signHardenedJwt,
  verifyHardenedJwt,
  timingSafeEqualStr,
  parseCookies as secParseCookies,
  serializeCookie,
  getClientIp,
  checkRateLimit,
} from './_lib/security.mjs';
import {
  setInMemoryTestDb,
  usePg,
  dbInit,
  getEffectiveSiteConfig,
  getSiteConfig,
  updateSiteConfig,
  dbRead,
  dbUpdate,
  normalizeAccountUsername,
  normalizeLocketUsername,
  getAdminAccount,
  updateAdminPassword,
  storeHashedSessionToken,
  verifyStoredSessionToken,
  revokeStoredSessionToken,
  createCustomerAccount,
  getCustomerAccount,
  listCustomerAccounts,
  adjustWalletBalance,
  listWalletTransactions,
  createTopupSession,
  getTopupSession,
  rotateExpiredTopupQr,
  createOrPayOrder,
  payPendingOrderWithBalance,
  getOrderByCode,
  listOrdersForCustomer,
  listAllOrdersAdmin,
  refreshOrderQr,
  processBankWebhookMatches,
  adminApproveOrder,
  adminCancelOrder,
  bindUsernameToOrder,
  buildMbQrUrl,
} from './_lib/db.mjs';
import { renderStorefrontHome, renderTopupPage, renderPaymentPage, renderOrdersPage } from './_lib/storefront.mjs';
import { renderAdminLoginHtml, renderAdminPanelHtml } from './_lib/admin.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const DATA_DIR = process.env.LOCKETGOLD_DATA || path.join(ROOT_DIR, 'locketgold-data');
const ASSETS_DIR = path.join(DATA_DIR, 'assets');
const BUNDLED_CA_PEM = path.join(DATA_DIR, 'ca.crt.pem');
const TMP_CACHE_DIR = path.join(os.tmpdir(), 'locketgold-pb-cache');

const DOH_HOST = 'dns.locketgold.local';
const PB_UPSTREAM = 'locketgoldvn.cloud';
const PB_FRESH_MS = Number(process.env.PB_TTL_MS || 10 * 60 * 1000);
const DEFAULT_GOLD_USER = process.env.PB_USER || 'locketgold';

const isPrivateIpv4 = (ip) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(ip || '').trim());

function detectLocalLanIp() {
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list || []) {
        if (i.family === 'IPv4' && !i.internal) return i.address;
      }
    }
  } catch { /* bo qua */ }
  return '';
}

function cleanExternalHost(raw) {
  let s = String(raw || '').trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0].split(':')[0].toLowerCase();
  if (!s || !/^[a-z0-9.-]{3,120}$/.test(s) || !s.includes('.')) return '';
  if (process.env.VERCEL && (s === 'localhost' || isPrivateIpv4(s))) return '';
  return s;
}

const RAW_ENV_MITM_IP = (process.env.LOCKETGOLD_MITM_IP || '13.214.140.217').trim();
const DEFAULT_MITM_IPV6 = (process.env.LOCKETGOLD_MITM_IPV6 || '').trim();
const DEFAULT_FLY_HOST = cleanExternalHost(process.env.LOCKETGOLD_FLY_HOST || 'locketgold-mitm-vn.fly.dev');

// ===================== ADMIN AUTH & REVOCATION CACHE (100% SERVER-SIDE) =====================
const ADMIN_USER = (process.env.LOCKETGOLD_ADMIN_USER || 'admin').trim();
const ADMIN_PASS_HASH = (process.env.LOCKETGOLD_ADMIN_PASS_HASH || '91b4d142823f7d20c5f08df69122de43f35f057a988d9619f6d3138485c9a203').trim();
const ADMIN_API_KEY = (process.env.LOCKETGOLD_ADMIN_API_KEY || '').trim();
const WEBHOOK_SECRET = (process.env.LOCKETGOLD_WEBHOOK_SECRET || process.env.LOCKETGOLD_ADMIN_API_KEY || '').trim();
const VERCEL_GIST_ID = (process.env.LOCKETGOLD_GIST_ID || '').trim();
const VERCEL_GIST_TOKEN = (process.env.LOCKETGOLD_GIST_TOKEN || '').trim();
const adminLoginAttempts = new Map(); // ip -> { count, resetAt }
const vercelRevokedCache = { list: [], fetchedAt: 0 };

async function vercelGistRead() {
  return dbRead();
}

async function vercelGistUpdate(mutator) {
  const res = await dbUpdate((cur) => {
    mutator(cur);
    return cur;
  });
  return Boolean(res && res.ok);
}

// ===================== PERMANENT CAPTION ENGINE (GIST + VPS SYNC) =====================
function normalizeCapHex(hexStr, fallback = '#FFF3B8') {
  const m = String(hexStr || '').trim().match(/^#?([0-9a-f]{6})/i);
  return m ? ('#' + m[1].toUpperCase()) : fallback;
}
function normalizeCapTc(tc, fallback = '#3D2921FF') {
  const m = String(tc || '').trim().match(/^#?([0-9a-f]{6})([0-9a-f]{2})?$/i);
  return m ? ('#' + m[1].toUpperCase() + (m[2] ? m[2].toUpperCase() : 'FF')) : fallback;
}
const CAP_BG_FX_ANIMATED = new Set(['bubble_dream', 'clouds_chill', 'koi_lotus', 'birds_sky', 'fish_swim', 'idol_peek', 'koi_luck', 'snow_fall', 'sakura_fall', 'hearts_fly']);
const CAP_BG_FX_ALLOWED = new Set(['stars', 'snow', 'pink_glow', 'galaxy', 'sakura', 'fire', 'sparkle', 'ocean', 'ice', 'neon_purple', 'sunset_gold', 'rainbow', 'rain', 'tet', ...CAP_BG_FX_ANIMATED]);

function sanitizeVercelCaption(raw, fallbackId = null) {
  if (!raw || typeof raw !== 'object') return null;
  const text = String(raw.text || raw.vi || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
  if (!text) return null;
  const emoji = String(raw.emoji || '✨').trim().slice(0, 12) || '✨';
  let bg = ['#FFF3B8', '#FFE58F'];
  if (Array.isArray(raw.bg) && raw.bg.length >= 2) {
    bg = [normalizeCapHex(raw.bg[0], '#FFF3B8'), normalizeCapHex(raw.bg[1], '#FFE58F')];
  } else if (raw.bgColor || raw.bg1 || raw.bg2) {
    const b1 = normalizeCapHex(raw.bg1 || raw.bgColor, '#FFF3B8');
    const b2 = normalizeCapHex(raw.bg2 || raw.bgColor || b1, b1);
    bg = [b1, b2];
  }
  const tc = normalizeCapTc(raw.tc || raw.textColor, '#3D2921FF');
  const rawFx = String(raw.fx || '').trim().toLowerCase();
  const fx = CAP_BG_FX_ALLOWED.has(rawFx) ? rawFx : '';
  const rawBgImg = String(raw.bgImage || '').trim();
  const bgImage = /^https:\/\/[^\s"'<>]{6,400}$/i.test(rawBgImg) ? rawBgImg : '';
  let id = String(raw.id || fallbackId || ('caption:lg_u_' + crypto.randomBytes(4).toString('hex'))).trim();
  if (!/^caption:[A-Za-z0-9_-]{2,64}$/.test(id)) {
    id = 'caption:lg_u_' + crypto.randomBytes(4).toString('hex');
  }
  const out = { id, emoji, vi: text, en: String(raw.en || text).trim().slice(0, 80) || text, category: 'Tự tạo ✨', bg, tc };
  if (fx) out.fx = fx;
  if (bgImage) out.bgImage = bgImage;
  return out;
}
function normalizeCaptionStateObj(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const items = [];
  for (const it of (Array.isArray(src.items) ? src.items : [])) {
    const c = sanitizeVercelCaption(it);
    if (c) items.push(c);
    if (items.length >= 60) break;
  }
  const overrides = {};
  for (const [k, v] of Object.entries(src.overrides || {})) {
    if (!/^caption:[A-Za-z0-9_-]{2,64}$/.test(k)) continue;
    const c = sanitizeVercelCaption(v, k);
    if (c) overrides[k] = c;
  }
  const hiddenIds = [];
  for (const hid of (Array.isArray(src.hiddenIds) ? src.hiddenIds : [])) {
    const s = String(hid || '').trim();
    if (/^caption:[A-Za-z0-9_-]{2,64}$/.test(s) && !hiddenIds.includes(s)) hiddenIds.push(s);
  }
  return { onlyCustom: Boolean(src.onlyCustom), items, overrides, hiddenIds, updatedAt: String(src.updatedAt || '').trim() };
}
function capStateHasData(cc) {
  if (!cc || typeof cc !== 'object') return false;
  return Boolean((cc.items && cc.items.length) || (cc.overrides && Object.keys(cc.overrides).length) || (cc.hiddenIds && cc.hiddenIds.length) || cc.onlyCustom);
}
export function applyCaptionMutation(prevRaw, body = {}) {
  const next = normalizeCaptionStateObj(prevRaw);
  const action = String(body.action || (body.items || body.overrides ? 'replace_all' : 'upsert'));
  if (action === 'replace_all') {
    const rep = normalizeCaptionStateObj(body);
    rep.updatedAt = new Date().toISOString();
    return { ok: true, state: rep };
  }
  if (action === 'set_mode') {
    next.onlyCustom = Boolean(body.onlyCustom);
  } else if (action === 'clear_custom') {
    next.items = [];
    if (body.all) { next.overrides = {}; next.hiddenIds = []; }
  } else if (action === 'hide_preset') {
    const hid = String(body.id || '').trim();
    if (/^caption:[A-Za-z0-9_-]{2,64}$/.test(hid)) {
      if (!next.hiddenIds.includes(hid)) next.hiddenIds.push(hid);
      delete next.overrides[hid];
    }
  } else if (action === 'unhide_preset') {
    const hid = String(body.id || '').trim();
    next.hiddenIds = next.hiddenIds.filter((x) => x !== hid);
  } else if (action === 'unhide_all') {
    next.hiddenIds = [];
  } else if (action === 'batch_upsert') {
    const cleaned = [];
    for (const raw of (Array.isArray(body.items) ? body.items : [])) {
      const c = sanitizeVercelCaption(raw);
      if (c) cleaned.push(c);
    }
    if (!cleaned.length) return { ok: false, error: 'Chưa có dòng caption hợp lệ nào' };
    for (const c of cleaned.reverse()) {
      const idx = next.items.findIndex((x) => x.vi === c.vi && x.emoji === c.emoji);
      if (idx >= 0) next.items[idx] = c;
      else next.items.unshift(c);
    }
    if (next.items.length > 60) next.items = next.items.slice(0, 60);
    if (typeof body.onlyCustom === 'boolean') next.onlyCustom = body.onlyCustom;
  } else if (action === 'override') {
    const rawId = String(body.id || body.item?.id || '').trim();
    const fullId = rawId.startsWith('caption:') ? rawId : `caption:lg_${rawId}`;
    const clean = sanitizeVercelCaption(body.item || body, fullId);
    if (!clean) return { ok: false, error: 'Nội dung caption không hợp lệ' };
    next.overrides[clean.id] = clean;
  } else if (action === 'delete') {
    const delId = String(body.id || '').trim();
    if (delId) {
      next.items = next.items.filter((x) => x.id !== delId);
      delete next.overrides[delId];
      if (body.hide && !delId.startsWith('caption:lg_u_') && !next.hiddenIds.includes(delId)) {
        next.hiddenIds.push(delId);
      }
    }
  } else {
    const clean = sanitizeVercelCaption(body.item || body, body.id || null);
    if (!clean) return { ok: false, error: 'Nội dung caption không hợp lệ' };
    const inItems = next.items.some((x) => x.id === clean.id);
    if (!clean.id.startsWith('caption:lg_u_') && !inItems) {
      next.overrides[clean.id] = clean;
    } else {
      const idx = next.items.findIndex((x) => x.id === clean.id);
      if (idx >= 0) next.items[idx] = clean;
      else next.items.unshift(clean);
      if (next.items.length > 60) next.items = next.items.slice(0, 60);
    }
    if (typeof body.onlyCustom === 'boolean') next.onlyCustom = body.onlyCustom;
  }
  next.updatedAt = new Date().toISOString();
  return { ok: true, state: next };
}

function getAdminSessionSecret() {
  const s = (process.env.LOCKETGOLD_ADMIN_SECRET || '').trim();
  if (s) return s;
  const pubCa = resolvePublicCA();
  return crypto.createHash('sha256').update(String(pubCa?.der?.toString('hex') || 'lg') + ':lg-adm-local-v1').digest('hex');
}

function safeEqualStr(a, b) {
  return timingSafeEqualStr(a, b);
}

function parseCookies(req) {
  return secParseCookies(req);
}

function getAdminSeedFallback() {
  const isCustomEnv = Boolean((process.env.LOCKETGOLD_ADMIN_PASS_HASH || '').trim());
  const defaultHash = '91b4d142823f7d20c5f08df69122de43f35f057a988d9619f6d3138485c9a203';
  const seedHash = !isCustomEnv && ADMIN_PASS_HASH === defaultHash
    ? hashPassword('000000')
    : ADMIN_PASS_HASH;
  return { seedAdminUser: ADMIN_USER, seedAdminHash: seedHash };
}

function checkAdminPassword(plain, storedHash = ADMIN_PASS_HASH) {
  const pw = String(plain || '');
  const hash = String(storedHash || '');
  if (!pw || !hash) return false;
  if (hash.startsWith('lgp2$')) return verifyPassword(pw, hash);
  const pHash = crypto.createHash('sha256').update(pw).digest('hex');
  return timingSafeEqualStr(pHash, hash);
}

function signAdminCookie(username, tokenVersion = 1) {
  return signHardenedJwt({ u: String(username || ADMIN_USER), tv: Number(tokenVersion || 1), role: 'admin' }, 'adm', 12 * 3600);
}

async function verifyAdminCookie(req) {
  const tok = secParseCookies(req).lg_adm || '';
  if (!tok) return null;
  const obj = verifyHardenedJwt(tok, 'adm');
  if (!obj || typeof obj.u !== 'string') return null;
  const stored = await verifyStoredSessionToken(tok, 'adm');
  if (!stored) return null;
  const admAcc = await getAdminAccount(obj.u, getAdminSeedFallback());
  if (!admAcc) return null;
  if (Number(admAcc.tokenVersion || 1) !== Number(obj.tv || 1)) return null;
  return obj;
}

async function verifyCustomerSession(req) {
  const tok = secParseCookies(req).lg_usr || '';
  if (!tok) return null;
  const payload = verifyHardenedJwt(tok, 'usr');
  if (!payload || !payload.u) return null;
  const [stored, acc] = await Promise.all([
    verifyStoredSessionToken(tok, 'usr'),
    getCustomerAccount(payload.u),
  ]);
  if (!stored || !acc || acc.banned) return null;
  if (Number(acc.tokenVersion || 1) !== Number(payload.tv || 1)) return null;
  return { username: acc.username, email: acc.email || '', balance: Number(acc.balance || 0) };
}

async function parseBodyAuto(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const raw = await readRawBody(req);
  const txt = raw.toString('utf8');
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(txt);
    return Object.fromEntries(params.entries());
  }
  try {
    return JSON.parse(txt || '{}');
  } catch {
    return {};
  }
}

function normalizeAdminTargetBody(body = {}) {
  const raw = String(body.target || '').trim();
  const out = { ...body };
  if (raw) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw) || raw.includes(':')) {
      if (!out.ip) out.ip = raw;
    } else if (/^[a-z0-9]{24,36}$/i.test(raw) && !raw.startsWith('@')) {
      if (!out.uid) out.uid = raw;
    } else {
      const cleanU = cleanUsernameInput(raw) || raw.replace(/^@+/, '').toLowerCase();
      if (!out.username) out.username = cleanU;
    }
  }
  return out;
}

function extractOrderCodesFromText(text) {
  const matches = String(text || '').toUpperCase().match(/\b(?:LG|NAP)[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}\b/g);
  return matches ? [...new Set(matches)] : [];
}

function sendHtml(res, status, html, extraHeaders = {}) {
  const buf = Buffer.from(String(html || ''), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(buf.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  return res.end(buf);
}

function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...extraHeaders });
  return res.end();
}

function toControlOrigin(hostOrUrl) {
  const s = String(hostOrUrl || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(s)) return s.includes(':') ? `http://${s}` : `http://${s}:8787`;
  return `${isFlyTunnelHost(s) ? 'http' : 'https'}://${s}`;
}

function getMitmHostsOrdered(extraHost = '') {
  const list = [];
  const add = (val) => {
    const orig = toControlOrigin(val);
    if (orig && !list.includes(orig)) list.push(orig);
  };
  const vpsOrig = (process.env.LOCKETGOLD_CONTROL_ORIGIN || '').trim()
    || (DEFAULT_MITM_IP && !isPrivateIpv4(DEFAULT_MITM_IP) ? `http://${DEFAULT_MITM_IP}:8787` : '');
  add(vpsOrig);
  if (extraHost) add(cleanExternalHost(extraHost));
  if (!vpsOrig) {
    add(DEFAULT_RENDER_HOST);
    add(DEFAULT_FLY_HOST);
  }
  return list;
}

const vpsHealthCache = { up: true, checkedAt: 0 };
async function isVpsHealthyCached() {
  const vpsOrig = (process.env.LOCKETGOLD_CONTROL_ORIGIN || '').trim()
    || (DEFAULT_MITM_IP && !isPrivateIpv4(DEFAULT_MITM_IP) ? `http://${DEFAULT_MITM_IP}:8787` : '');
  if (!vpsOrig) return false;
  const now = Date.now();
  if (now - vpsHealthCache.checkedAt < 30000) return vpsHealthCache.up;
  vpsHealthCache.checkedAt = now;
  try {
    const r = await fetch(`${vpsOrig}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(1500),
      headers: { 'User-Agent': 'LocketGold-Failover/1.0' },
      cache: 'no-store',
    });
    vpsHealthCache.up = r.ok;
  } catch {
    vpsHealthCache.up = false;
  }
  if (!vpsHealthCache.up) {
    // VPS down/expired -> wake backup Render/Fly automatically in background
    wakeFlyMitm(4500, '', true).catch(() => {});
  }
  return vpsHealthCache.up;
}

async function getMitmHostsAuto(extraHost = '') {
  const vpsOrig = (process.env.LOCKETGOLD_CONTROL_ORIGIN || '').trim()
    || (DEFAULT_MITM_IP && !isPrivateIpv4(DEFAULT_MITM_IP) ? `http://${DEFAULT_MITM_IP}:8787` : '');
  const list = [];
  const add = (val) => {
    const orig = toControlOrigin(val);
    if (orig && !list.includes(orig)) list.push(orig);
  };
  if (vpsOrig && await isVpsHealthyCached()) {
    add(vpsOrig);
    if (extraHost) add(cleanExternalHost(extraHost));
    return list;
  }
  if (extraHost) add(cleanExternalHost(extraHost));
  add(DEFAULT_RENDER_HOST);
  add(DEFAULT_FLY_HOST);
  if (vpsOrig) add(vpsOrig);
  return list;
}

async function callMitmAdmin(host, method, subPath, bodyObj = null, timeoutMs = 7000) {
  const base = toControlOrigin(host);
  const headers = { 'Content-Type': 'application/json' };
  if (ADMIN_API_KEY) headers['X-LG-Admin-Key'] = ADMIN_API_KEY;
  const r = await fetch(`${base}${subPath}`, {
    method,
    headers,
    body: bodyObj ? JSON.stringify(bodyObj) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const txt = await r.text();
  let json = null;
  try { json = JSON.parse(txt); } catch { json = null; }
  return { status: r.status, txt, json };
}

async function refreshVercelRevokedCache(force = false) {
  const now = Date.now();
  if (!force && now - vercelRevokedCache.fetchedAt < 5000) return vercelRevokedCache.list;
  if (!ADMIN_API_KEY) return vercelRevokedCache.list;
  vercelRevokedCache.fetchedAt = now;
  for (const h of getMitmHostsOrdered()) {
    try {
      const r = await callMitmAdmin(h, 'GET', '/api/admin/users', null, 3500);
      if (r.status === 200 && r.json && Array.isArray(r.json.revoked)) {
        vercelRevokedCache.list = r.json.revoked;
        return vercelRevokedCache.list;
      }
    } catch { /* thu host tiep */ }
  }
  return vercelRevokedCache.list;
}

function matchesRevokedList(list, { uid, username, ip } = {}) {
  if (!Array.isArray(list) || !list.length) return false;
  const cleanUid = String(uid || '').trim();
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  for (const r of list) {
    if (!r) continue;
    const rId = String(r.id || '').trim().replace(/^@/, '').toLowerCase();
    const rU = String(r.username || '').trim().replace(/^@/, '').toLowerCase();
    if (cleanUid && ((r.uid && r.uid === cleanUid) || (rId && rId === cleanUid.toLowerCase()))) return true;
    if (cleanU && ((rU && rU === cleanU) || (rId && rId === cleanU))) return true;
    if (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1' && ((r.ip && r.ip === cleanIp) || (rId && rId === cleanIp))) return true;
  }
  return false;
}

let dnsRevokedSnap = { ts: 0, list: [], inflight: null };
async function isRevokedOnVercel({ uid, username, ip } = {}) {
  const [st] = await Promise.all([dbRead(), refreshVercelRevokedCache(false)]);
  const merged = [
    ...(Array.isArray(vercelRevokedCache.list) ? vercelRevokedCache.list : []),
    ...(Array.isArray(st?.revoked) ? st.revoked : []),
  ];
  dnsRevokedSnap = { ts: Date.now(), list: merged, inflight: null };
  return matchesRevokedList(merged, { uid, username, ip });
}

async function fastIsRevokedForDns({ uid, username, ip } = {}) {
  if (matchesRevokedList(vercelRevokedCache.list, { uid, username, ip })) return true;
  if (Date.now() - dnsRevokedSnap.ts < 5000) {
    return matchesRevokedList(dnsRevokedSnap.list, { uid, username, ip });
  }
  if (!dnsRevokedSnap.inflight) {
    dnsRevokedSnap.inflight = Promise.race([
      isRevokedOnVercel({ uid, username, ip }),
      new Promise((r) => setTimeout(() => r(matchesRevokedList(dnsRevokedSnap.list, { uid, username, ip })), 1200)),
    ]).catch(() => false).finally(() => { dnsRevokedSnap.inflight = null; });
  }
  return dnsRevokedSnap.inflight;
}

function notifyAdminTrack({ uid, username, ip, source, plan, revoked } = {}) {
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  const cleanUid = String(uid || '').trim();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  const cleanPlan = plan === 'standard' ? 'standard' : (plan === 'full' ? 'full' : undefined);
  let pushPromise = Promise.resolve();
  if (ADMIN_API_KEY) {
    const reqs = getMitmHostsOrdered().slice(0, 2).map((h) =>
      callMitmAdmin(h, 'POST', '/api/admin/track', { uid: cleanUid, username: cleanU, ip: cleanIp, source, plan: cleanPlan, revoked: Boolean(revoked) }, 2500).catch(() => {})
    );
    pushPromise = Promise.allSettled(reqs);
  }
  if (source === 'profile' && (cleanU || cleanUid) && VERCEL_GIST_ID && VERCEL_GIST_TOKEN) {
    vercelGistUpdate((st) => {
      if (!Array.isArray(st.trackedUsers)) st.trackedUsers = [];
      const key = cleanUid ? `uid:${cleanUid}` : `user:${cleanU}`;
      const idx = st.trackedUsers.findIndex((x) => x && (x.key === key || (cleanU && x.username === cleanU) || (cleanUid && x.uid === cleanUid)));
      const now = new Date().toISOString();
      if (idx >= 0) {
        if (cleanUid) st.trackedUsers[idx].uid = cleanUid;
        if (cleanU) st.trackedUsers[idx].username = cleanU;
        if (cleanIp) st.trackedUsers[idx].ip = cleanIp;
        st.trackedUsers[idx].lastSeen = now;
        st.trackedUsers[idx].hits = (st.trackedUsers[idx].hits || 0) + 1;
      } else {
        st.trackedUsers.push({ key, uid: cleanUid, username: cleanU, ip: cleanIp, lastSeen: now, hits: 1, source: 'profile' });
      }
    }).catch(() => {});
  }
  return pushPromise;
}

function renderAdminLoginPage() {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Admin · Locket Gold</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#0F172A;color:#F8FAFC;font-family:system-ui,-apple-system,sans-serif}
  .card{width:100%;max-width:380px;background:#1E293B;border:1px solid rgba(148,163,184,.22);border-radius:20px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.45)}
  h1{margin:0 0 6px;font-size:20px;font-weight:800}
  p{margin:0 0 18px;font-size:13px;color:#94A3B8}
  label{display:block;font-size:12px;font-weight:700;color:#CBD5E1;margin-bottom:6px}
  input{width:100%;height:44px;border-radius:12px;border:1px solid rgba(148,163,184,.3);background:#0F172A;color:#F8FAFC;padding:0 12px;font-size:14px;margin-bottom:14px;outline:none}
  input:focus{border-color:#F59E0B}
  button{width:100%;height:46px;border-radius:12px;border:none;background:linear-gradient(135deg,#F59E0B,#D97706);color:#111827;font-size:14px;font-weight:800;cursor:pointer}
  #err{margin-top:12px;font-size:13px;font-weight:700;color:#FCA5A5;min-height:18px}
</style></head><body>
<form class="card" id="f">
  <h1>🔐 Admin Panel</h1>
  <p>Đăng nhập quản trị hệ thống Locket Gold</p>
  <label>Tài khoản</label>
  <input id="u" autocomplete="username" required>
  <label>Mật khẩu</label>
  <input id="p" type="password" autocomplete="current-password" required>
  <button type="submit" id="btn">Đăng nhập</button>
  <div id="err"></div>
</form>
<script>
document.getElementById('f').onsubmit=async function(e){
  e.preventDefault();
  const btn=document.getElementById('btn'), err=document.getElementById('err');
  btn.disabled=true; err.textContent='';
  try{
    const r=await fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:document.getElementById('u').value.trim(),password:document.getElementById('p').value})});
    const d=await r.json();
    if(d&&d.ok){location.reload();}
    else{err.textContent=(d&&d.error)||'Sai tài khoản hoặc mật khẩu';}
  }catch(_){err.textContent='Lỗi kết nối';}
  finally{btn.disabled=false;}
};
</script></body></html>`;
}

function renderAdminDashboardPage() {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Quản Lý Thu Hồi · Locket Gold Admin</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:20px;background:#0F172A;color:#F8FAFC;font-family:system-ui,-apple-system,sans-serif}
  .wrap{max-width:980px;margin:0 auto}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:18px}
  .card{background:#1E293B;border:1px solid rgba(148,163,184,.2);border-radius:18px;padding:18px;margin-bottom:16px}
  h1{margin:0;font-size:20px} h2{margin:0 0 10px;font-size:16px}
  .row{display:flex;gap:8px;flex-wrap:wrap}
  input{flex:1 1 220px;height:42px;border-radius:10px;border:1px solid rgba(148,163,184,.3);background:#0F172A;color:#F8FAFC;padding:0 12px;font-size:13.5px}
  button{height:40px;padding:0 14px;border-radius:10px;border:none;font-weight:800;font-size:13px;cursor:pointer}
  .btn-red{background:#EF4444;color:#fff} .btn-green{background:#10B981;color:#fff} .btn-ghost{background:#334155;color:#F8FAFC}
  table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
  th,td{text-align:left;padding:10px 8px;border-bottom:1px solid rgba(148,163,184,.15)}
  th{color:#94A3B8;font-size:12px}
  .badge{display:inline-block;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:800}
  .b-ok{background:rgba(16,185,129,.2);color:#34D399} .b-rev{background:rgba(239,68,68,.2);color:#F87171}
  #msg{margin-top:10px;font-size:13px;font-weight:700;min-height:18px}
</style></head><body>
<div class="wrap">
  <div class="top">
    <div><h1>🛡️ Quản Lý &amp; Vô Hiệu Hóa Locket Gold</h1><div style="font-size:12.5px;color:#94A3B8;margin-top:4px">Xóa / vô hiệu hóa tại đây sẽ ngắt DNS + hủy patch Gold trên máy người đó ngay lập tức (không cần gỡ chứng chỉ).</div></div>
    <div class="row">
      <button class="btn-ghost" onclick="loadData()">🔄 Tải lại</button>
      <button class="btn-ghost" onclick="logout()">🚪 Đăng xuất</button>
    </div>
  </div>
  <div class="card">
    <h2>🚫 Vô hiệu hóa nhanh theo Username / UID / IP</h2>
    <div class="row">
      <input id="targetInput" placeholder="Nhập @username (vd: panhtuan) hoặc Firebase UID hoặc IP...">
      <input id="reasonInput" placeholder="Lý do (tùy chọn)" style="flex:0.7 1 160px">
      <button class="btn-red" onclick="revokeManual()">🚫 Vô hiệu hóa Locket Gold</button>
    </div>
    <div id="msg"></div>
  </div>
  <div class="card">
    <h2>📱 Máy &amp; Tài khoản đã kết nối (<span id="uCount">0</span>)</h2>
    <div style="overflow:auto">
      <table><thead><tr><th>Username</th><th>UID</th><th>IP</th><th>Nguồn</th><th>Lượt</th><th>Hoạt động</th><th>Trạng thái</th><th>Thao tác</th></tr></thead>
      <tbody id="uBody"></tbody></table>
    </div>
  </div>
  <div class="card">
    <h2>⛔ Danh sách đã bị vô hiệu hóa (<span id="rCount">0</span>)</h2>
    <div style="overflow:auto">
      <table><thead><tr><th>Username</th><th>UID</th><th>IP</th><th>Lý do</th><th>Thời gian</th><th>Thao tác</th></tr></thead>
      <tbody id="rBody"></tbody></table>
    </div>
  </div>
</div>
<script>
const esc=(s)=>String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
function fmtAgo(iso){
  const t=Date.parse(iso||'');
  if(!t)return {online:false,label:'⚪ Offline'};
  const sec=Math.max(0,Math.floor((Date.now()-t)/1000));
  return sec<300?{online:true,label:'🟢 Online'}:{online:false,label:'⚪ Offline'};
}
let lastAdminHash='';
async function loadData(isAuto=false){
  const msg=document.getElementById('msg');
  try{
    const r=await fetch('/api/admin/users',{cache:'no-store'});
    if(r.status===401){location.reload();return;}
    const txt=await r.text();
    let d=null;try{d=JSON.parse(txt);}catch(_){d=null;}
    if(!d||!d.ok){if(!isAuto)msg.innerHTML='<span style="color:#F87171">'+(esc(d&&d.error||'Lỗi tải dữ liệu'))+'</span>';return;}
    const users=(d.users||[]).filter(u=>!u.revoked), rev=d.revoked||[];
    const sig=JSON.stringify({users:users.map(u=>[u.key,u.uid,u.username,u.ip,u.hits,u.lastSeen]),rev});
    if(isAuto&&sig===lastAdminHash)return;
    lastAdminHash=sig;
    document.getElementById('uCount').textContent=String(users.length);
    document.getElementById('rCount').textContent=String(rev.length);
    document.getElementById('uBody').innerHTML=users.length?users.map(u=>{
      const st=fmtAgo(u.lastSeen);
      return '<tr>'+
      '<td><b>'+(u.username?'@'+esc(u.username):'—')+'</b></td>'+
      '<td style="font-family:monospace;font-size:11.5px">'+esc(u.uid||'—')+'</td>'+
      '<td style="font-family:monospace">'+esc(u.ip||'—')+'</td>'+
      '<td>'+esc(u.source||'—')+'</td>'+
      '<td>'+esc(u.hits||0)+'</td>'+
      '<td style="font-size:12px">'+esc(st.label)+'</td>'+
      '<td><span class="badge b-ok">Đang dùng Gold</span></td>'+
      '<td><div class="row" style="gap:6px"><button class="btn-red" data-rev-uid="'+esc(u.uid||'')+'" data-rev-user="'+esc(u.username||'')+'" data-rev-ip="'+esc(u.ip||'')+'">🔒 Khóa</button><button class="btn-ghost" data-del-key="'+esc(u.key||'')+'" data-del-uid="'+esc(u.uid||'')+'" data-del-user="'+esc(u.username||'')+'" data-del-ip="'+esc(u.ip||'')+'">🗑️ Xóa</button></div></td>'+
      '</tr>';
    }).join(''):'<tr><td colspan="8" style="color:#94A3B8">Chưa có tài khoản nào đang kết nối.</td></tr>';
    document.getElementById('rBody').innerHTML=rev.length?rev.map(x=>'<tr>'+
      '<td><b>'+(x.username?'@'+esc(x.username):'—')+'</b></td>'+
      '<td style="font-family:monospace;font-size:11.5px">'+esc(x.uid||'—')+'</td>'+
      '<td style="font-family:monospace">'+esc(x.ip||'—')+'</td>'+
      '<td>'+esc(x.reason||'')+'</td>'+
      '<td style="font-size:11.5px">'+esc((x.revokedAt||'').replace('T',' ').slice(0,19))+'</td>'+
      '<td><div class="row" style="gap:6px"><button class="btn-green" data-rest-id="'+esc(x.id||'')+'">🔓 Mở lại</button><button class="btn-ghost" data-del-uid="'+esc(x.uid||'')+'" data-del-user="'+esc(x.username||'')+'" data-del-ip="'+esc(x.ip||'')+'" data-del-id="'+esc(x.id||'')+'">🗑️ Xóa</button></div></td>'+
      '</tr>').join(''):'<tr><td colspan="6" style="color:#94A3B8">Chưa có tài khoản nào bị khóa.</td></tr>';
  }catch(e){if(!isAuto)msg.innerHTML='<span style="color:#F87171">Lỗi: '+esc(e.message)+'</span>';}
}
document.addEventListener('click',function(ev){
  const rb=ev.target&&ev.target.closest?ev.target.closest('[data-rev-uid],[data-rev-user],[data-rev-ip]'):null;
  if(rb){revokeItem({uid:rb.getAttribute('data-rev-uid')||'',username:rb.getAttribute('data-rev-user')||'',ip:rb.getAttribute('data-rev-ip')||''});return;}
  const rsb=ev.target&&ev.target.closest?ev.target.closest('[data-rest-id]'):null;
  if(rsb){restoreItem({id:rsb.getAttribute('data-rest-id')||''});return;}
  const db=ev.target&&ev.target.closest?ev.target.closest('[data-del-key],[data-del-uid],[data-del-user],[data-del-ip],[data-del-id]'):null;
  if(db){deleteUserItem({key:db.getAttribute('data-del-key')||'',id:db.getAttribute('data-del-id')||'',uid:db.getAttribute('data-del-uid')||'',username:db.getAttribute('data-del-user')||'',ip:db.getAttribute('data-del-ip')||''});}
});
async function revokeItem(obj){
  const msg=document.getElementById('msg');
  msg.textContent='⏳ Đang vô hiệu hóa...';
  const r=await fetch('/api/admin/revoke',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(obj)});
  const d=await r.json();
  if(d&&d.ok){msg.innerHTML='<span style="color:#34D399">✅ Đã vô hiệu hóa! Chứng chỉ &amp; Gold trên máy đó đã bị ngắt kết nối.</span>';loadData();}
  else msg.innerHTML='<span style="color:#F87171">'+(esc(d&&d.error||'Lỗi'))+'</span>';
}
async function revokeManual(){
  const raw=document.getElementById('targetInput').value.trim();
  const reason=document.getElementById('reasonInput').value.trim();
  if(!raw)return;
  const body={reason};
  if(/^\\d{1,3}(\\.\\d{1,3}){3}$/.test(raw)||raw.includes(':')) body.ip=raw;
  else if(/^[A-Za-z0-9_-]{20,64}$/.test(raw)) body.uid=raw;
  else body.username=raw.replace(/^@/,'');
  await revokeItem(body);
  document.getElementById('targetInput').value='';
}
async function restoreItem(obj){
  const msg=document.getElementById('msg');
  const r=await fetch('/api/admin/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(obj)});
  const d=await r.json();
  if(d&&d.ok){msg.innerHTML='<span style="color:#34D399">🔓 Đã mở lại Locket Gold.</span>';loadData();}
}
async function deleteUserItem(obj){
  const msg=document.getElementById('msg');
  const r=await fetch('/api/admin/delete-user',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(obj)});
  const d=await r.json();
  if(d&&d.ok){msg.innerHTML='<span style="color:#34D399">🗑️ Đã xóa sạch khỏi danh sách (nếu vào lại sẽ sạch như mới).</span>';loadData();}
}
async function logout(){await fetch('/api/admin/logout',{method:'POST'});location.reload();}
loadData();
setInterval(function(){if(!document.hidden)loadData(true);},4000);
</script></body></html>`;
}
const DEFAULT_RENDER_HOST = cleanExternalHost(process.env.LOCKETGOLD_RENDER_HOST || process.env.LOCKETGOLD_WS_HOST || '');
const DEFAULT_TUNNEL_HOST = DEFAULT_RENDER_HOST || DEFAULT_FLY_HOST;
const FLY_WAKE_URL = (process.env.LOCKETGOLD_WAKE_URL || `http://${DEFAULT_FLY_HOST}/health`).trim();
let lastWakeAt = 0;

async function pingWakeTarget(url, timeoutMs = 8000) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'LocketGold-KeepAlive/1.0' },
      cache: 'no-store',
    });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text.slice(0, 120); }
    return { ok: r.ok, status: r.status, latency_ms: Date.now() - t0, data };
  } catch (e) {
    return { ok: false, status: 0, latency_ms: Date.now() - t0, error: e && e.message ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

async function wakeFlyMitm(timeoutMs = 8000, customRenderHost = '', includeBackup = false) {
  const rHost = cleanExternalHost(customRenderHost) || DEFAULT_RENDER_HOST;
  const tasks = [];
  const vpsOrig = (process.env.LOCKETGOLD_CONTROL_ORIGIN || '').trim()
    || (DEFAULT_MITM_IP && !isPrivateIpv4(DEFAULT_MITM_IP) ? `http://${DEFAULT_MITM_IP}:8787` : '');
  if (vpsOrig && !includeBackup) {
    tasks.push(pingWakeTarget(`${vpsOrig}/health`, Math.min(timeoutMs, 4500)).then((x) => ({ target: `${vpsOrig}/health`, ...x })));
  } else {
    if (vpsOrig) tasks.push(pingWakeTarget(`${vpsOrig}/health`, Math.min(timeoutMs, 2500)).then((x) => ({ target: `${vpsOrig}/health`, ...x })));
    if (rHost && rHost !== DEFAULT_FLY_HOST) {
      const rUrl = `${isFlyTunnelHost(rHost) ? 'http' : 'https'}://${rHost}/health`;
      tasks.push(pingWakeTarget(rUrl, timeoutMs).then((x) => ({ target: rUrl, ...x })));
    }
    if (FLY_WAKE_URL) tasks.push(pingWakeTarget(FLY_WAKE_URL, timeoutMs).then((x) => ({ target: FLY_WAKE_URL, ...x })));
  }
  const results = await Promise.all(tasks);
  lastWakeAt = Date.now();
  const primary = results.find((x) => x.ok) || results[0] || { ok: false, status: 0, latency_ms: 0 };
  const renderRes = rHost ? results.find((x) => x.target.includes(rHost)) : null;
  const vpsRes = vpsOrig ? results.find((x) => x.target.includes(vpsOrig)) : null;
  return {
    ok: results.some((x) => x.ok),
    status: primary.status,
    latency_ms: primary.latency_ms,
    vps: vpsRes || null,
    fly: results.find((x) => x.target === FLY_WAKE_URL)?.data || null,
    render: renderRes || null,
  };
}

function triggerBackgroundWake() {
  if ((DEFAULT_MITM_IP && !isPrivateIpv4(DEFAULT_MITM_IP)) || (!FLY_WAKE_URL && !DEFAULT_RENDER_HOST) || Date.now() - lastWakeAt < 60000) return;
  lastWakeAt = Date.now();
  wakeFlyMitm(4500).catch(() => {});
}
// Tren Vercel Cloud: bo qua IP LAN rieng (192.168/10/172/127) de moi may/username deu noi thang ra Fly.io Cloud, khong bi treo xoay vong.
const DEFAULT_MITM_IP = process.env.VERCEL
  ? (isPrivateIpv4(RAW_ENV_MITM_IP) ? '' : RAW_ENV_MITM_IP)
  : (RAW_ENV_MITM_IP || detectLocalLanIp());

const INTERCEPT = new Set([
  'api.revenuecat.com',
  'api.locketcamera.com',
  'firebaseremoteconfig.googleapis.com',
  'firebaseremoteconfigrealtime.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'us-central1-locket-4252a.cloudfunctions.net',
  'firebasestorage.googleapis.com',
]);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const HOP_REQ = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding',
  'upgrade', 'accept-encoding', 'content-length', 'host',
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-vercel-id',
  'x-vercel-deployment-url', 'x-vercel-forwarded-for', 'x-real-ip',
]);
const HOP_RES = new Set([
  'connection', 'transfer-encoding', 'content-length', 'content-encoding',
  'content-security-policy', 'content-security-policy-report-only',
  'permissions-policy', 'feature-policy', 'set-cookie', 'x-frame-options',
]);

const isValidIpv4 = (s) => {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || '').trim())) return false;
  return String(s).trim().split('.').every((n) => Number(n) >= 0 && Number(n) <= 255);
};
const ipToBytes = (ip) => Buffer.from(ip.split('.').map(Number));
function ipv6ToBytes(ip) {
  const s = String(ip || '').trim();
  if (!s || !s.includes(':')) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.length !== 8) return null;
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(parts[i])) return null;
    buf.writeUInt16BE(parseInt(parts[i], 16), i * 2);
  }
  return buf;
}
const isValidIpv6 = (s) => Boolean(ipv6ToBytes(s));
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uuid = () => crypto.randomUUID().toUpperCase();

function cleanUsernameInput(raw) {
  const s = String(raw || '').trim()
    .replace(/^https?:\/\/(www\.)?locket\.(cam|camera|com)\//i, '')
    .split(/[?#]/)[0]
    .replace(/^\/+|\/+$/g, '')
    .replace(/^@/, '')
    .trim();
  return /^[A-Za-z0-9._-]{2,36}$/.test(s) ? s : '';
}

function getCookie(req, name) {
  const raw = String((req && req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch { return part.slice(idx + 1).trim(); }
    }
  }
  return '';
}

function getUnlockedUser(req) {
  const fromCookie = cleanUsernameInput(getCookie(req, 'lg_gold_user'));
  return fromCookie || DEFAULT_GOLD_USER;
}

// ===================== MINIMAL X.509 FALLBACK CA =====================
const derLen = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const b = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x & 0xff);
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag, content) => Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
function encOid(dotted) {
  const parts = dotted.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (const v of parts.slice(2)) {
    const tmp = [v & 0x7f];
    for (let x = Math.floor(v / 128); x > 0; x = Math.floor(x / 128)) tmp.unshift((x & 0x7f) | 0x80);
    out.push(...tmp);
  }
  return tlv(0x06, Buffer.from(out));
}
const dInt = (n) => {
  if (Buffer.isBuffer(n)) {
    let b = n;
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return tlv(0x02, b);
  }
  const bytes = [];
  let x = n;
  do { bytes.unshift(x & 0xff); x = Math.floor(x / 256); } while (x > 0);
  return dInt(Buffer.from(bytes));
};
const dSeq = (...p) => tlv(0x30, Buffer.concat(p));
const dSet = (...p) => tlv(0x31, Buffer.concat(p));
const dNull = () => Buffer.from([0x05, 0x00]);
const dBool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const dOctet = (b) => tlv(0x04, b);
const dBits = (b, unused = 0) => tlv(0x03, Buffer.concat([Buffer.from([unused]), b]));
function dUtcTime(date) {
  const p = (n) => String(n).padStart(2, '0');
  const s = `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, 'ascii'));
}
const attr = (oid, value, tag = 0x0c) => dSet(dSeq(encOid(oid), tlv(tag, Buffer.from(value, 'utf8'))));
const CA_DN = dSeq(
  attr('2.5.4.3', 'LocketGold Root CA'),
  attr('2.5.4.10', 'LocketGold'),
  attr('2.5.4.6', 'VN', 0x13),
);
const SHA256_RSA = dSeq(encOid('1.2.840.113549.1.1.11'), dNull());

let cachedCa = null;
function resolvePublicCA() {
  if (cachedCa) return cachedCa;

  const envPem = (process.env.LOCKETGOLD_CA_PEM || '').trim();
  if (envPem) {
    try {
      const normalized = envPem.includes('BEGIN CERTIFICATE')
        ? envPem.replace(/\\n/g, '\n')
        : `-----BEGIN CERTIFICATE-----\n${envPem.replace(/\s+/g, '').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
      const x = new crypto.X509Certificate(normalized);
      cachedCa = {
        der: x.raw,
        pem: normalized,
        paired: true,
        source: 'env:LOCKETGOLD_CA_PEM',
        sha256: crypto.createHash('sha256').update(x.raw).digest('hex').slice(0, 16),
      };
      return cachedCa;
    } catch { /* tiep tuc thu file */ }
  }

  if (fs.existsSync(BUNDLED_CA_PEM)) {
    try {
      const pem = fs.readFileSync(BUNDLED_CA_PEM, 'utf8');
      const x = new crypto.X509Certificate(pem);
      cachedCa = {
        der: x.raw,
        pem,
        paired: true,
        source: 'file:locketgold-data/ca.crt.pem',
        sha256: crypto.createHash('sha256').update(x.raw).digest('hex').slice(0, 16),
      };
      return cachedCa;
    } catch { /* fallback */ }
  }

  const tmpCaFile = path.join(os.tmpdir(), 'locketgold-ephemeral-ca.der');
  if (fs.existsSync(tmpCaFile)) {
    try {
      const der = fs.readFileSync(tmpCaFile);
      const x = new crypto.X509Certificate(der);
      cachedCa = {
        der: x.raw,
        paired: false,
        source: 'ephemeral:/tmp',
        sha256: crypto.createHash('sha256').update(x.raw).digest('hex').slice(0, 16),
      };
      return cachedCa;
    } catch { /* tao moi */ }
  }

  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const spki = crypto.createPublicKey(pair.publicKey).export({ type: 'spki', format: 'der' });
  const keyId = crypto.createHash('sha1').update(spki).digest();
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) || 1;
  const now = Date.now();
  const validity = dSeq(dUtcTime(new Date(now - 86400000)), dUtcTime(new Date(now + 3650 * 86400000)));
  const ext = (oid, critical, value) => dSeq(encOid(oid), ...(critical ? [dBool(true)] : []), dOctet(value));
  const exts = [
    ext('2.5.29.19', true, dSeq(dBool(true))),
    ext('2.5.29.15', true, dBits(Buffer.from([0x86]), 1)),
    ext('2.5.29.14', false, dOctet(keyId)),
    ext('2.5.29.35', false, dSeq(tlv(0x80, keyId))),
  ];
  const tbs = dSeq(tlv(0xa0, dInt(2)), dInt(serial), SHA256_RSA, CA_DN, validity, CA_DN, spki, tlv(0xa3, dSeq(...exts)));
  const sig = crypto.sign('sha256', tbs, pair.privateKey);
  const der = dSeq(tbs, SHA256_RSA, dBits(sig, 0));
  try { fs.writeFileSync(tmpCaFile, der); } catch { /* bo qua */ }
  cachedCa = {
    der,
    paired: false,
    source: 'ephemeral:/tmp',
    sha256: crypto.createHash('sha256').update(der).digest('hex').slice(0, 16),
  };
  return cachedCa;
}

function deriveVlessUuid(caDer) {
  const envId = String(process.env.LOCKETGOLD_VLESS_UUID || '').trim().toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(envId)) return envId;
  const h = crypto.createHash('sha256').update('lg-vless-uuid:').update(caDer).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// ===================== STATELESS SIGNED TOKEN (lg1.<payload>.<sig>) =====================
function getTokenSecret() {
  if (process.env.LOCKETGOLD_SECRET) return process.env.LOCKETGOLD_SECRET;
  const ca = resolvePublicCA();
  return 'lg-stateless-' + crypto.createHash('sha256').update(ca.der).digest('hex').slice(0, 32);
}

export function signStatelessToken({ username, uid = '', mitmIp = '', dohMode = 'vercel', plan = 'full', orderCode = '' }) {
  const payloadObj = {
    u: String(username || 'user').slice(0, 36),
    id: uid ? String(uid).slice(0, 64) : '',
    ip: isValidIpv4(mitmIp) ? String(mitmIp).trim() : '',
    dm: dohMode === 'mitm' ? 'mitm' : 'vercel',
    pl: plan === 'standard' ? 'standard' : 'full',
    oc: orderCode ? String(orderCode).trim().toUpperCase().slice(0, 24) : '',
    t: Math.floor(Date.now() / 1000),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', getTokenSecret()).update(payloadB64).digest('base64url').slice(0, 24);
  return `lg1.${payloadB64}.${sigB64}`;
}

export function verifyStatelessToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'lg1') return null;
  const [, payloadB64, sigB64] = parts;
  const expected = crypto.createHmac('sha256', getTokenSecret()).update(payloadB64).digest('base64url').slice(0, 24);
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!obj || typeof obj.u !== 'string') return null;
    return {
      username: obj.u,
      uid: typeof obj.id === 'string' ? obj.id : '',
      mitmIp: isValidIpv4(obj.ip) ? obj.ip : '',
      dohMode: obj.dm === 'mitm' ? 'mitm' : 'vercel',
      plan: obj.pl === 'standard' ? 'standard' : 'full',
      orderCode: typeof obj.oc === 'string' ? obj.oc : '',
      issuedAt: Number(obj.t || 0),
    };
  } catch {
    return null;
  }
}

// ===================== DNS WIRE (RFC 1035 + RFC 8484 DoH) =====================
function parseDnsQuery(buf) {
  if (!buf || buf.length < 12) return null;
  const id = buf.readUInt16BE(0);
  const flags = buf.readUInt16BE(2);
  const qd = buf.readUInt16BE(4);
  if (qd < 1) return null;
  let off = 12;
  const labels = [];
  let guard = 0;
  while (off < buf.length && guard++ < 128) {
    const len = buf[off];
    if (len === 0) { off += 1; break; }
    if ((len & 0xc0) === 0xc0) { off += 2; break; }
    labels.push(buf.subarray(off + 1, off + 1 + len).toString('latin1'));
    off += 1 + len;
  }
  if (off + 4 > buf.length) return null;
  const qtype = buf.readUInt16BE(off);
  const qclass = buf.readUInt16BE(off + 2);
  return { id, flags, qname: labels.join('.').toLowerCase(), qtype, qclass, question: buf.subarray(12, off + 4) };
}

function buildDnsResponse(query, answers = [], rcode = 0) {
  const q = parseDnsQuery(query);
  if (!q) return null;
  const header = Buffer.alloc(12);
  header.writeUInt16BE(q.id, 0);
  header.writeUInt16BE(0x8000 | 0x0400 | (q.flags & 0x0100) | 0x0080 | rcode, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(answers.length, 6);
  const parts = [header, q.question];
  for (const a of answers) {
    const rr = Buffer.alloc(12);
    rr.writeUInt16BE(0xc00c, 0);
    rr.writeUInt16BE(a.type, 2);
    rr.writeUInt16BE(1, 4);
    rr.writeUInt32BE(a.ttl ?? 60, 6);
    rr.writeUInt16BE(a.rdata.length, 10);
    parts.push(rr, a.rdata);
  }
  return Buffer.concat(parts);
}

const vercelDohCache = new Map();
async function forwardDohHttps(queryBuf, parsedQ = null) {
  const q = parsedQ || parseDnsQuery(queryBuf);
  const ckey = q ? `${q.qname}:${q.qtype}` : '';
  const now = Date.now();
  if (ckey) {
    const hit = vercelDohCache.get(ckey);
    if (hit && hit.exp > now && hit.buf && hit.buf.length >= 12) {
      const cloned = Buffer.from(hit.buf);
      queryBuf.copy(cloned, 0, 0, 2);
      return cloned;
    }
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch('https://cloudflare-dns.com/dns-query', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/dns-message',
        'Accept': 'application/dns-message',
      },
      body: queryBuf,
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error('doh upstream ' + r.status);
    const out = Buffer.from(await r.arrayBuffer());
    if (ckey && out.length >= 12) {
      if (vercelDohCache.size > 1500) {
        const oldest = vercelDohCache.keys().next().value;
        if (oldest) vercelDohCache.delete(oldest);
      }
      vercelDohCache.set(ckey, { buf: Buffer.from(out), exp: Date.now() + 60000 });
    }
    return out;
  } finally {
    clearTimeout(t);
  }
}

// ===================== MOBILECONFIG BUILDER =====================
// Dung PayloadIdentifier co dinh (vn.locketgold.profile / vn.locketgold.dns) + SupplementalMatchDomains
// de iOS CHI dinh tuyen cac ten mien Locket/RevenueCat/Firebase qua DoH -> giam 95% tai DNS, khong nong/lag may!
function buildMobileconfig({ token, username, mitmIp, dohMode, origin, caOnly = false, plan = 'full' }) {
  const ca = resolvePublicCA();
  const caB64 = ca.der.toString('base64');
  const useMitmDirect = dohMode === 'mitm' && isValidIpv4(mitmIp) && (!process.env.VERCEL || !isPrivateIpv4(mitmIp));
  const dohUrl = useMitmDirect
    ? `https://${DOH_HOST}/dns-query/${token}`
    : `${origin}/dns-query/${token}`;
  const serverAddrBlock = useMitmDirect
    ? `\n        <key>ServerAddresses</key><array><string>${xmlEsc(mitmIp)}</string></array>`
    : '';
  const matchDomainsXml = getSplitTargetDomains(plan === 'standard')
    .map((d) => `<string>${xmlEsc(d)}</string>`)
    .join('');
  const dnsBlock = caOnly ? '' : `
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>${xmlEsc(dohUrl)}</string>${serverAddrBlock}
        <key>SupplementalMatchDomains</key><array>${matchDomainsXml}</array>
      </dict>
      <key>OnDemandRules</key>
      <array><dict><key>Action</key><string>Connect</string></dict></array>
      <key>PayloadDescription</key><string>DNS dinh tuyen Locket Gold + Video 60s + Am thanh + Photobooth</string>
      <key>PayloadDisplayName</key><string>LocketGold DNS</string>
      <key>PayloadIdentifier</key><string>vn.locketgold.dns</string>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key><string>locketgold-ca.cer</string>
      <key>PayloadContent</key><data>${caB64}</data>
      <key>PayloadDescription</key><string>Root CA tin cay cho LocketGold &amp; Photobooth</string>
      <key>PayloadDisplayName</key><string>LocketGold Root CA</string>
      <key>PayloadIdentifier</key><string>vn.locketgold.ca</string>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>${dnsBlock}
  </array>
  <key>PayloadDescription</key><string>Ho so Locket Gold + Photobooth 1 buoc cho @${xmlEsc(username)}</string>
  <key>PayloadDisplayName</key><string>${caOnly ? 'LocketGold Root CA' : `LocketGold + Photobooth (@${xmlEsc(username)})`}</string>
  <key>PayloadIdentifier</key><string>vn.locketgold.profile</string>
  <key>PayloadOrganization</key><string>LocketGold</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuid()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
}

function getSplitTargetDomains(lite = false) {
  return [...INTERCEPT].filter((h) => !lite || h !== 'firebasestorage.googleapis.com');
}

function isFlyTunnelHost(host) {
  return String(host || '').toLowerCase().endsWith('.fly.dev');
}

function buildVlessUri({ host, uuid: vUuid }) {
  const h = encodeURIComponent(host);
  const insecureParam = isFlyTunnelHost(host) ? '&allowInsecure=1' : '';
  return `vless://${vUuid}@${host}:443?encryption=none&security=tls&sni=${h}${insecureParam}&type=ws&host=${h}&path=%2Flg-ws#LocketGold-${isFlyTunnelHost(host) ? 'Fly' : 'Render'}`;
}

function buildClashSub({ host, uuid: vUuid, lite = false }) {
  const domains = getSplitTargetDomains(lite);
  const isFly = isFlyTunnelHost(host);
  const quicRules = domains.map((d) => `  - AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN,${d})),REJECT`).join('\n');
  const rules = domains.map((d) => `  - DOMAIN,${d},LocketGold`).join('\n');
  const proxyNames = ['"LocketGold-443"'];
  const proxies = [
    '  - name: "LocketGold-443"',
    '    type: vless',
    `    server: ${host}`,
    '    port: 443',
    `    uuid: "${vUuid}"`,
    '    network: ws',
    '    tls: true',
    '    udp: false',
    `    skip-cert-verify: ${isFly ? 'true' : 'false'}`,
    `    servername: ${host}`,
    '    ws-opts:',
    '      path: "/lg-ws"',
    '      headers:',
    `        Host: ${host}`,
  ];
  if (isFly) {
    proxyNames.push('"LocketGold-80"');
    proxies.push(
      '  - name: "LocketGold-80"',
      '    type: vless',
      `    server: ${host}`,
      '    port: 80',
      `    uuid: "${vUuid}"`,
      '    network: ws',
      '    tls: false',
      '    udp: false',
      '    ws-opts:',
      '      path: "/lg-ws"',
      '      headers:',
      `        Host: ${host}`,
    );
  }
  const lanBypassRules = [
    '  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
    '  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
    '  - IP-CIDR,224.0.0.0/4,DIRECT,no-resolve',
  ].join('\n');
  return [
    'mixed-port: 7890',
    'mode: rule',
    'ipv6: true',
    'tcp-concurrent: false',
    'keep-alive-interval: 60',
    'dns:',
    '  enable: true',
    '  ipv6: false',
    '  proxy-server-nameserver:',
    '    - 1.1.1.1',
    '    - 8.8.8.8',
    '  enhanced-mode: redir-host',
    '  default-nameserver:',
    '    - 1.1.1.1',
    '    - 8.8.8.8',
    '  nameserver:',
    '    - system',
    '    - 1.1.1.1',
    '  direct-nameserver:',
    '    - system',
    'sniffer:',
    '  enable: false',
    'proxies:',
    ...proxies,
    'proxy-groups:',
    '  - name: "LocketGold"',
    '    type: select',
    '    proxies:',
    ...proxyNames.map((n) => `      - ${n}`),
    'rules:',
    lanBypassRules,
    quicRules,
    rules,
    '  - MATCH,DIRECT',
    '',
  ].join('\n');
}

function buildSingboxSub({ host, uuid: vUuid, lite = false }) {
  const domains = getSplitTargetDomains(lite);
  const isFly = isFlyTunnelHost(host);
  const tlsObj = { enabled: true, server_name: host };
  if (isFly) tlsObj.insecure = true;
  return JSON.stringify({
    log: { level: 'warn' },
    dns: {
      servers: [{ tag: 'dns_local', type: 'local' }],
      final: 'dns_local',
      strategy: 'prefer_ipv4',
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
        route_exclude_address: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', 'fc00::/7', 'fe80::/10'],
        auto_route: true,
        stack: 'mixed',
      },
    ],
    outbounds: [
      {
        type: 'vless',
        tag: 'LocketGold-Proxy',
        server: host,
        server_port: 443,
        uuid: vUuid,
        tls: tlsObj,
        transport: { type: 'ws', path: '/lg-ws', headers: { Host: host } },
      },
      { type: 'direct', tag: 'direct' },
    ],
    route: {
      rules: [
        { protocol: 'dns', action: 'hijack-dns' },
        { ip_is_private: true, outbound: 'direct' },
        { protocol: 'quic', domain: domains, action: 'reject' },
        { domain: domains, outbound: 'LocketGold-Proxy' },
      ],
      final: 'direct',
      auto_detect_interface: true,
    },
  }, null, 2);
}

// ===================== LOCKET PROFILE LOOKUP =====================
async function lookupLocket(username) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6500);
    const r = await fetch(`https://locket.cam/${encodeURIComponent(username)}`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1' },
    });
    clearTimeout(t);
    const html = await r.text();
    const uid = html.match(/\/invites\/([A-Za-z0-9_-]{28})/)?.[1] ||
      html.match(/users%2F([A-Za-z0-9_-]{28})/)?.[1] ||
      html.match(/users\/([A-Za-z0-9_-]{28})/)?.[1] || null;
    const avatar = html.match(/src="([^"]*profile_pic\.webp[^"]*)"/)?.[1]?.replace(/&amp;/g, '&') || '';
    return { uid, avatar };
  } catch {
    return { uid: null, avatar: '' };
  }
}

// ===================== FULL LOCKETGOLDVN.CLOUD PROXY + 1-STEP UNIFIED UNLOCK =====================
function buildClientInjectScript(activeUser, isHome, isCaptionPage = false) {
  const safeUser = JSON.stringify(activeUser || DEFAULT_GOLD_USER);
  return `<script id="lg-cloud-runtime">(function(){
var DEF_USER=${safeUser};
function getSavedUser(){try{var v=localStorage.getItem('lg_gold_user');if(v&&/^[A-Za-z0-9._-]{2,36}$/.test(v))return v;}catch(_){}return DEF_USER;}
function saveUser(u){try{localStorage.setItem('lg_gold_user',u);document.cookie='lg_gold_user='+encodeURIComponent(u)+'; Path=/; Max-Age=31536000; SameSite=Lax';}catch(_){}}

var origFetch=window.fetch.bind(window);
window.fetch=function(u,o){
  try{
    var s=typeof u==='string'?u:(u&&u.url)||'';
    if(s.indexOf('/api/photobooth/verify')>=0){
      var un=getSavedUser();
      try{if(o&&typeof o.body==='string'){var j=JSON.parse(o.body);if(j&&j.username){var c=String(j.username).trim().replace(/^@/,'');if(c){un=c;saveUser(c);}}}}catch(_){}
      return Promise.resolve(new Response(JSON.stringify({unlocked:true,username:un,error:''}),{status:200,headers:{'content-type':'application/json'}}));
    }
    if(s.indexOf('/api/orders')>=0){
      return Promise.resolve(new Response(JSON.stringify({order:{status:'completed',username:getSavedUser(),install_url:'/gold'}}),{status:200,headers:{'content-type':'application/json'}}));
    }
  }catch(_){}
  return origFetch(u,o);
};

${isCaptionPage ? `
function saveLocalCaptions(d){try{localStorage.setItem('lg_custom_captions',JSON.stringify({items:d.items||[],overrides:d.overrides||{},onlyCustom:Boolean(d.onlyCustom)}));}catch(_){}}
function loadLocalCaptions(){try{return JSON.parse(localStorage.getItem('lg_custom_captions')||'null');}catch(_){return null;}}
function capEsc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');}
function setReactInputVal(el,val){
  if(!el)return;
  try{
    var desc=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value');
    if(desc&&desc.set)desc.set.call(el,val);else el.value=val;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }catch(_){el.value=val;}
}
async function syncCustomCaptions(method,bodyObj){
  var rh='';try{rh=localStorage.getItem('lg_render_host')||'';}catch(_){}
  if(rh==='locketgold-mitm-vn.fly.dev'&&DEFAULT_RENDER_HOST)rh='';
  var url='/api/custom-captions'+(rh?'?host='+encodeURIComponent(rh):'');
  var r=await origFetch(url,{method:method,headers:{'Content-Type':'application/json'},body:bodyObj?JSON.stringify(bodyObj):undefined});
  var txt=await r.text();
  var d=null;try{d=JSON.parse(txt);}catch(_){d={ok:false,error:'HTTP '+r.status};}
  if(d&&d.ok)saveLocalCaptions(d);
  return d;
}
function mountCaptionSyncBar(){
  if(document.getElementById('lg-cap-sync'))return;
  var main=document.querySelector('main');
  if(!main)return;
  var box=document.createElement('section');
  box.id='lg-cap-sync';
  box.style.cssText='max-width:80rem;margin:14px auto 0;padding:0 16px;font-family:Nunito,Quicksand,system-ui,sans-serif;';
  box.innerHTML=
    '<div style="background:linear-gradient(135deg,#FFF8DC 0%,#FFFDF7 60%,#E0F2FE 100%);border:2px solid rgba(101,72,61,.2);border-radius:24px;padding:16px 20px;box-shadow:0 8px 24px rgba(101,72,61,.06);color:#3D2921;">'+
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">'+
        '<div><b style="font-size:15px;">✍️ Đẩy Caption tự chỉnh thẳng vào App Locket</b><div style="font-size:12.5px;color:#6E5348;margin-top:2px;">Tự gõ chữ, emoji &amp; màu bên dưới rồi bấm đẩy vào mục <b>Tự tạo ✨</b> của Locket — hoặc mở Studio riêng để thêm nhiều câu cùng lúc.</div></div>'+
        '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">'+
          '<a href="/my-captions" style="display:inline-flex;align-items:center;height:40px;padding:0 14px;border-radius:14px;border:2px solid rgba(101,72,61,.28);background:#fff;color:#3D2921;font-weight:900;font-size:12.5px;text-decoration:none;white-space:nowrap;">✨ Studio Tự Tạo Riêng</a>'+
          '<button id="lg-cap-push" type="button" style="height:40px;padding:0 16px;border-radius:14px;border:2px solid #3D2921;background:#10B981;color:#fff;font-weight:900;font-size:13px;cursor:pointer;white-space:nowrap;">🚀 Đẩy mẫu đang sửa vào Locket</button>'+
        '</div>'+
      '</div>'+
      '<label style="display:inline-flex;align-items:center;gap:8px;margin-top:10px;padding:6px 12px;border-radius:12px;background:rgba(255,255,255,.78);border:1.5px solid rgba(101,72,61,.15);font-size:12.5px;font-weight:800;cursor:pointer;">'+
        '<input id="lg-cap-only" type="checkbox" style="width:17px;height:17px;accent-color:#10B981;">'+
        '<span>Chỉ hiện caption tự tạo trong app Locket (ẨN 216 mẫu mặc định)</span>'+
      '</label>'+
      '<div id="lg-cap-status" style="margin-top:8px;font-size:12.5px;font-weight:800;"></div>'+
      '<div id="lg-cap-list" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;"></div>'+
    '</div>';
  main.insertBefore(box,main.firstChild);
  var statusEl=document.getElementById('lg-cap-status');
  var listEl=document.getElementById('lg-cap-list');
  var onlyEl=document.getElementById('lg-cap-only');
  var itemMap={};
  function renderList(d){
    var items=(d&&d.items)||[];
    if(onlyEl)onlyEl.checked=Boolean(d&&d.onlyCustom);
    itemMap={};
    listEl.innerHTML=items.map(function(it){
      itemMap[it.id]=it;
      var c1=(it.bg&&it.bg[0])||'#FFF3B8', c2=(it.bg&&it.bg[1])||c1, tc=(it.tc||'#3D2921FF').slice(0,7);
      return '<span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1.5px solid rgba(101,72,61,.2);background:linear-gradient(135deg,'+c1+','+c2+');color:'+tc+';font-size:12px;font-weight:800;">'+
        capEsc(it.emoji||'')+' '+capEsc(it.vi||'')+
        ' <button type="button" data-load="'+capEsc(it.id)+'" title="Nạp vào khung sửa" style="border:none;background:rgba(255,255,255,.65);border-radius:999px;padding:1px 6px;font-size:11px;cursor:pointer;">✏️</button>'+
        ' <button type="button" data-del="'+capEsc(it.id)+'" style="border:none;background:rgba(0,0,0,.15);color:#fff;border-radius:999px;width:18px;height:18px;line-height:16px;font-size:11px;cursor:pointer;">×</button></span>';
    }).join('');
    listEl.querySelectorAll('[data-load]').forEach(function(b){
      b.onclick=function(){
        var it=itemMap[b.getAttribute('data-load')];
        if(!it)return;
        setReactInputVal(document.querySelector('input[placeholder*="Nội dung caption"]'),it.vi||'');
        setReactInputVal(document.querySelector('input[placeholder*="Emoji"]'),it.emoji||'✨');
        statusEl.innerHTML='<span style="color:#065F46">✓ Đã nạp "'+capEsc(it.vi)+'" xuống khung chỉnh bên dưới.</span>';
      };
    });
    listEl.querySelectorAll('[data-del]').forEach(function(b){
      b.onclick=async function(){
        var id=b.getAttribute('data-del');
        var rh='';try{rh=localStorage.getItem('lg_render_host')||'';}catch(_){}
        var url='/api/custom-captions?id='+encodeURIComponent(id)+(rh?'&host='+encodeURIComponent(rh):'');
        var r2=await origFetch(url,{method:'DELETE'});var d2=await r2.json();
        if(d2&&d2.ok){saveLocalCaptions(d2);renderList(d2);statusEl.innerHTML='<span style="color:#065F46">✓ Đã xóa khỏi app Locket.</span>';}
      };
    });
  }
  if(onlyEl){
    onlyEl.onchange=async function(){
      statusEl.textContent='⏳ Đang cập nhật chế độ hiển thị...';
      try{
        var d=await syncCustomCaptions('POST',{action:'set_mode',onlyCustom:onlyEl.checked});
        if(d&&d.ok){renderList(d);statusEl.innerHTML=d.onlyCustom?'<span style="color:#065F46">✅ Đã BẬT chỉ hiện caption tự tạo (ẩn 216 mẫu mặc định).</span>':'<span style="color:#065F46">✓ Đã TẮT chế độ ẩn 216 mẫu mặc định.</span>';}
      }catch(e){statusEl.innerHTML='<span style="color:#DC2626">Lỗi mạng: '+capEsc(e.message)+'</span>';}
    };
  }
  function readEditorValues(){
    var txtEl=document.querySelector('input[placeholder*="Nội dung caption"], input[placeholder*="caption" i], textarea[placeholder*="caption" i], main input[type="text"]');
    var emEl=document.querySelector('input[placeholder*="Emoji" i]');
    var colors=document.querySelectorAll('input[type="color"]');
    var tc=((colors[0]&&colors[0].value)||'#3D2921')+'FF';
    var bg=(colors[1]&&colors[1].value)||'#FFE58F';
    var gradBtn=Array.from(document.querySelectorAll('button')).find(function(b){return (b.textContent||'').trim()==='Gradient';});
    var isGrad=Boolean(gradBtn&&gradBtn.className&&gradBtn.className.indexOf('bg-babypink')>=0);
    var emoji=((emEl&&emEl.value)||'').trim()||'✨';
    return {text:(txtEl&&txtEl.value||'').trim(),emoji:emoji,bg:isGrad?['#FFF9EF',bg]:[bg,bg],tc:tc};
  }
  document.getElementById('lg-cap-push').onclick=async function(){
    var v=readEditorValues();
    if(!v.text){statusEl.innerHTML='<span style="color:#DC2626">Hãy nhập chữ ở ô Nội dung caption trước nhé.</span>';return;}
    statusEl.textContent='⏳ Đang đẩy lên server Locket...';
    try{
      var d=await syncCustomCaptions('POST',{action:'upsert',item:v});
      if(d&&d.ok){renderList(d);statusEl.innerHTML='<span style="color:#065F46">✅ Đã đẩy "'+capEsc(v.text)+'" vào mục Tự tạo ✨ trong app Locket! Vuốt tắt mở lại Locket để cập nhật.</span>';}
      else statusEl.innerHTML='<span style="color:#DC2626">Lỗi đẩy: '+capEsc(d&&d.error||'Server chưa phản hồi')+'</span>';
    }catch(e){statusEl.innerHTML='<span style="color:#DC2626">Lỗi mạng: '+capEsc(e.message)+'</span>';}
  };
  (async function initCapSync(){
    try{
      var d=await syncCustomCaptions('GET');
      var loc=loadLocalCaptions();
      if(d&&d.ok&&(!d.items||!d.items.length)&&!d.onlyCustom&&loc&&((loc.items&&loc.items.length)||Object.keys(loc.overrides||{}).length||loc.onlyCustom)){
        d=await syncCustomCaptions('POST',{action:'replace_all',items:loc.items||[],overrides:loc.overrides||{},onlyCustom:Boolean(loc.onlyCustom)});
      }
      if(d&&d.ok)renderList(d);
    }catch(_){}
  })();
}
if(document.readyState==='complete'){setTimeout(mountCaptionSyncBar,120);}
else{window.addEventListener('load',function(){setTimeout(mountCaptionSyncBar,120);});}
setInterval(function(){if(location.pathname==='/caption'&&!document.getElementById('lg-cap-sync')&&document.querySelector('main'))mountCaptionSyncBar();},600);
` : ''}

// Hard-navigate /gold, /my-captions va cac route dich vu ve trang native (khong de Next SPA chan router)
document.addEventListener('click',function(e){
  var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
  if(!a)return;
  var href=a.getAttribute('href')||'';
  if(href==='/my-captions'||href==='/tu-tao'){
    e.preventDefault();e.stopPropagation();
    window.location.assign('/my-captions');
    return;
  }
  if(href==='/gold'||href==='/orders'||href==='/warranty'||href==='/support'||href==='/admin'){
    e.preventDefault();e.stopPropagation();
    window.location.assign('/gold');
  }
},true);

${isHome ? `
function mountQuickUpgrade(){
  if(document.getElementById('lg-onestep-wrap'))return;
  var main=document.querySelector('main');
  if(!main||!main.parentNode)return;
  var cur=getSavedUser();
  var wrap=document.createElement('section');
  wrap.id='lg-onestep-wrap';
  wrap.style.cssText='max-width:80rem;margin:18px auto 0;padding:0 16px;';
  wrap.innerHTML=
    '<div style="background:linear-gradient(135deg,#FFF8DC 0%,#FFFDF7 52%,#FFE8F0 100%);border:2px solid rgba(101,72,61,.18);border-radius:28px;padding:22px 24px;box-shadow:0 10px 30px rgba(101,72,61,.08);font-family:Nunito,Quicksand,system-ui,sans-serif;color:#3D2921;">'+
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">'+
        '<div style="flex:1 1 320px;min-width:260px;">'+
          '<div style="display:inline-flex;align-items:center;gap:6px;background:#D8F3DC;color:#1B4332;border:1.5px solid rgba(27,67,50,.18);border-radius:999px;padding:4px 12px;font-size:12px;font-weight:800;margin-bottom:8px;">✦ MIỄN PHÍ 1 BƯỚC · GOLD + FULL PHOTOBOOTH + VIDEO 60S + ÂM THANH</div>'+
          '<h2 style="margin:0 0 6px;font-size:22px;font-weight:900;line-height:1.25;color:#3D2921;">Nhập @username → Lên Locket Gold &amp; Mở Khóa Toàn Bộ Studio ♡</h2>'+
          '<p style="margin:0;font-size:13.5px;font-weight:600;color:#6E5348;line-height:1.5;">1 hồ sơ duy nhất cho <b>mọi username</b>: mở Locket Gold vĩnh viễn + Huy hiệu Gold + Video 60s có âm thanh rõ nét (ai cũng nghe được) + Photobooth trong app &amp; 237 khung, 216 caption, 210 sticker, 84 widget trên web.</p>'+
        '</div>'+
        '<form id="lg-home-form" style="flex:1 1 340px;min-width:260px;display:flex;flex-direction:column;gap:8px;">'+
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">'+
            '<input id="lg-home-u" type="text" placeholder="Nhập @username Locket (vd: minhthu)" value="'+(cur&&cur!=='locketgold'?cur:'')+'" autocomplete="off" style="flex:1 1 180px;height:46px;border-radius:16px;border:2px solid rgba(101,72,61,.2);background:#fff;padding:0 16px;font-size:15px;font-weight:700;color:#3D2921;outline:none;">'+
            '<button id="lg-home-btn" type="submit" style="height:46px;padding:0 20px;border-radius:16px;border:2px solid #3D2921;background:#FFE58F;color:#3D2921;font-weight:900;font-size:14px;cursor:pointer;white-space:nowrap;box-shadow:0 3px 0 #3D2921;">⇩ LÊN GOLD + PHOTOBOOTH</button>'+
          '</div>'+
          '<div style="display:flex;flex-wrap:wrap;gap:6px;font-size:12px;font-weight:800;">'+
            '<a href="/photobooth" style="text-decoration:none;background:#fff;border:1.5px solid rgba(101,72,61,.16);color:#65483D;padding:5px 11px;border-radius:999px;">📸 Photobooth (237 khung)</a>'+
            '<a href="/caption" style="text-decoration:none;background:#fff;border:1.5px solid rgba(101,72,61,.16);color:#65483D;padding:5px 11px;border-radius:999px;">✍️ Caption (216 mẫu)</a>'+
            '<a href="/stickers" style="text-decoration:none;background:#fff;border:1.5px solid rgba(101,72,61,.16);color:#65483D;padding:5px 11px;border-radius:999px;">🎀 Stickers (210)</a>'+
            '<a href="/widget" style="text-decoration:none;background:#fff;border:1.5px solid rgba(101,72,61,.16);color:#65483D;padding:5px 11px;border-radius:999px;">🧩 Widget (84)</a>'+
            '<a href="/gold" style="text-decoration:none;background:#FFD6E0;border:1.5px solid rgba(101,72,61,.18);color:#6E2339;padding:5px 11px;border-radius:999px;">📖 Hướng dẫn cài iPhone</a>'+
          '</div>'+
          '<div id="lg-home-out" style="font-size:13px;font-weight:700;"></div>'+
        '</form>'+
      '</div>'+
    '</div>';
  main.parentNode.insertBefore(wrap,main);
  var form=document.getElementById('lg-home-form');
  form.addEventListener('submit',async function(ev){
    ev.preventDefault();
    var inp=document.getElementById('lg-home-u');
    var btn=document.getElementById('lg-home-btn');
    var out=document.getElementById('lg-home-out');
    var raw=(inp.value||'').trim().replace(/^https?:\\/\\/(www\\.)?locket\\.(cam|camera|com)\\//i,'').split(/[?#]/)[0].replace(/^\\/+|\\/+$/g,'').replace(/^@/,'');
    if(!/^[A-Za-z0-9._-]{2,36}$/.test(raw)){out.innerHTML='<span style="color:#DC2626;">Vui lòng nhập username Locket hợp lệ (2–36 ký tự).</span>';return;}
    btn.disabled=true;btn.textContent='Đang tạo hồ sơ @'+raw+'...';out.innerHTML='';
    try{
      var r=await origFetch('/api/profile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:raw})});
      var d=await r.json();
      if(!d.success){out.innerHTML='<span style="color:#DC2626;">'+(d.msg||'Lỗi tạo hồ sơ')+'</span>';return;}
      saveUser(d.username);
      var av=d.avatar?'<img src="'+d.avatar+'" style="width:34px;height:34px;border-radius:50%;object-fit:cover;border:2px solid #F59E0B;flex-shrink:0;">':'';
      out.innerHTML='<div style="display:flex;align-items:center;gap:10px;background:#ECFDF5;border:1.5px solid #6EE7B7;border-radius:14px;padding:8px 12px;color:#065F46;flex-wrap:wrap;">'+av+
        '<div style="flex:1;min-width:150px;">✓ Đã mở Gold + Studio cho <b>@'+d.username+'</b>'+(d.uid?' <span style="opacity:.75;font-size:11px;">(UID '+d.uid.slice(0,8)+'…)</span>':'')+'</div>'+
        '<a href="'+d.profile_url+'" style="background:#10B981;color:#fff;text-decoration:none;padding:6px 12px;border-radius:10px;font-size:12px;font-weight:800;">⇩ Tải lại .mobileconfig</a>'+
        '<a href="/photobooth" style="background:#FFE58F;color:#3D2921;text-decoration:none;padding:6px 12px;border-radius:10px;font-size:12px;font-weight:800;">✦ Mở Photobooth</a>'+
      '</div>';
      window.location.href=d.profile_url;
    }catch(e){out.innerHTML='<span style="color:#DC2626;">Lỗi kết nối: '+e.message+'</span>';}
    finally{btn.disabled=false;btn.textContent='⇩ LÊN GOLD + PHOTOBOOTH';}
  });
}
if(document.readyState==='complete'){setTimeout(mountQuickUpgrade,80);}
else{window.addEventListener('load',function(){setTimeout(mountQuickUpgrade,80);});}
` : ''}
})();</script>`;
}

function pbCachePaths(urlPath) {
  const key = crypto.createHash('sha1').update(urlPath).digest('hex');
  return {
    bin: path.join(TMP_CACHE_DIR, key + '.bin'),
    meta: path.join(TMP_CACHE_DIR, key + '.json'),
  };
}
function pbReadCache(urlPath) {
  try {
    const p = pbCachePaths(urlPath);
    return { meta: JSON.parse(fs.readFileSync(p.meta, 'utf8')), body: fs.readFileSync(p.bin) };
  } catch {
    return null;
  }
}
function pbWriteCache(urlPath, status, headers, body) {
  try {
    fs.mkdirSync(TMP_CACHE_DIR, { recursive: true });
    const p = pbCachePaths(urlPath);
    fs.writeFileSync(p.bin, body);
    fs.writeFileSync(p.meta, JSON.stringify({ url: urlPath, status, headers, at: Date.now() }));
  } catch { /* bo qua */ }
}

function sanitizeStudioJson(buf) {
  try {
    const j = JSON.parse(buf.toString('utf8'));
    if (j && j.settings && typeof j.settings === 'object') {
      j.settings.price_vnd = 0;
      j.settings.bank_id = '';
      j.settings.bank_name = '';
      j.settings.bank_account = '';
      j.settings.bank_account_name = '';
    }
    return Buffer.from(JSON.stringify(j), 'utf8');
  } catch {
    return buf;
  }
}

function pbTransformBody(buf, headers, { activeUser, isHome, pathname }) {
  const ct = String((headers && headers['content-type']) || '');
  if (pathname === '/api/studio' && ct.includes('application/json')) {
    return sanitizeStudioJson(buf);
  }
  if (!ct.includes('text/html') && !ct.includes('text/x-component')) return buf;
  const userEsc = activeUser || DEFAULT_GOLD_USER;
  let text = buf.toString('utf8');
  // Auto-unlock Photobooth + neutralise 50.000d paywall copy dong bo ca SSR HTML lan RSC payload (khong lech hydration)
  text = text
    .replace(/\\"initialUnlockedUser\\":null/g, `\\"initialUnlockedUser\\":\\"${userEsc}\\"`)
    .replace(/"initialUnlockedUser":null/g, `"initialUnlockedUser":"${userEsc}"`)
    .replace(/\\"price_vnd\\":50000/g, '\\"price_vnd\\":0')
    .replace(/"price_vnd":50000/g, '"price_vnd":0')
    .replace(/\\"priceVnd\\":50000/g, '\\"priceVnd\\":0')
    .replace(/"priceVnd":50000/g, '"priceVnd":0')
    .replace(/50\.000đ/g, '0đ')
    .replace(/50,000đ/g, '0đ')
    .replace(/Thanh toán một lần · Vĩnh viễn theo điều kiện dịch vụ/g, 'Miễn phí 1 bước · Gold + Full Photobooth')
    .replace(/2\. Thanh toán QR/g, '2. Tải hồ sơ Gold')
    .replace(/Nhập username trước · thanh toán sau/g, 'Nhập username · nhận hồ sơ Gold + mở khóa Photobooth ngay');
  if (!ct.includes('text/html')) return Buffer.from(text, 'utf8');

  // Go script chan chuot phai / F12 cua upstream de thao tac tien tren Safari/Desktop
  text = text.replace(/<script>\(function\(\)\{var d=document,b=function\(e\)\{e\.preventDefault\(\)[\s\S]*?\}\)\(\);<\/script>/, '');
  const inject = buildClientInjectScript(userEsc, isHome, pathname === '/caption');
  const at = text.search(/<head[^>]*>/i);
  const gt = at >= 0 ? text.indexOf('>', at) + 1 : -1;
  const out = gt > 0 ? text.slice(0, gt) + inject + text.slice(gt) : inject + text;
  return Buffer.from(out, 'utf8');
}

function pbSend(res, status, headers, body, opts = {}, extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (HOP_RES.has(lk) || lk === 'content-type') continue;
    out[k] = v;
  }
  if (headers && headers['content-type']) out['content-type'] = headers['content-type'];
  const ctLow = String((headers && headers['content-type']) || '').toLowerCase();
  if (ctLow.includes('text/html') || ctLow.includes('text/x-component') || (opts && opts.pathname === '/api/studio')) {
    out['cache-control'] = 'no-store';
  }
  out['permissions-policy'] = 'camera=(self), microphone=(self)';
  const buf = pbTransformBody(body, headers || {}, opts);
  out['content-length'] = String(buf.length);
  Object.assign(out, extra);
  res.writeHead(status, out);
  res.end(buf);
}

function fetchPhotoboothUpstream(method, urlPath, reqHeaders, body) {
  return new Promise((resolve, reject) => {
    const headers = {};
    for (const [k, v] of Object.entries(reqHeaders || {})) {
      if (HOP_REQ.has(k.toLowerCase())) continue;
      headers[k] = v;
    }
    headers.host = PB_UPSTREAM;
    headers['accept-encoding'] = 'identity';
    if (body && body.length) headers['content-length'] = String(body.length);

    const up = https.request({
      host: PB_UPSTREAM,
      port: 443,
      method,
      path: urlPath,
      headers,
      timeout: 20000,
    }, (ur) => {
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

// ===================== STATIC ASSET SERVER (/lg-assets/*) =====================
function serveAsset(req, res, relEncoded) {
  let rel;
  try { rel = decodeURIComponent(relEncoded); } catch { rel = relEncoded; }
  rel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.includes('..') || rel.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('bad path');
  }
  const base = path.resolve(ASSETS_DIR);
  const file = path.resolve(base, rel);
  if (!file.startsWith(base + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('forbidden');
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }
  const st = fs.statSync(file);
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
    'Content-Length': String(st.size),
    'Cache-Control': 'public, max-age=86400, s-maxage=86400',
    'Access-Control-Allow-Origin': '*',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function getAssetsSummary() {
  try {
    const mapFile = path.join(ASSETS_DIR, 'real', 'pb-map.json');
    const j = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    return {
      ready: true,
      frames: Object.keys(j.frames || {}).length,
      fourcut: Object.keys(j.fourcut || {}).length,
      single: Object.keys(j.single || {}).length,
      stickers: Object.keys(j.stickers || {}).length,
    };
  } catch {
    return { ready: false, frames: 0, fourcut: 0, single: 0, stickers: 0 };
  }
}

const GOLD_SHARED_CSS = `
:root{
  --bg:#05080F;--surface:#0B111E;--surface-2:#10192B;--surface-3:#162238;
  --ink:#F8FAFC;--ink-soft:#CBD5E1;--muted:#94A3B8;
  --border:rgba(148,163,184,.16);--border-strong:rgba(148,163,184,.28);
  --gold:#F59E0B;--gold-hi:#FDE68A;--gold-dim:rgba(245,158,11,.16);
  --cyan:#2DD4BF;--cyan-hi:#5EEAD4;--cyan-dim:rgba(45,212,191,.14);
  --emerald:#10B981;--emerald-hi:#34D399;
}
*{box-sizing:border-box}
body{
  margin:0;color:var(--ink);font-family:'Be Vietnam Pro','Plus Jakarta Sans',system-ui,-apple-system,sans-serif;
  background-color:var(--bg);
  background-image:
    radial-gradient(ellipse 900px 420px at 14% -4%,rgba(45,212,191,.12),transparent 65%),
    radial-gradient(ellipse 880px 460px at 86% -2%,rgba(245,158,11,.14),transparent 65%),
    radial-gradient(rgba(148,163,184,.08) 1px,transparent 1px);
  background-size:auto,auto,24px 24px;padding-bottom:92px;
}
header{
  position:sticky;top:0;z-index:45;background:rgba(5,8,15,.82);
  backdrop-filter:blur(16px);border-bottom:1px solid var(--border);
}
.nav{max-width:1160px;margin:0 auto;height:66px;padding:0 18px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:11px;text-decoration:none;color:var(--ink);font-weight:800;font-size:17px;letter-spacing:-.02em}
.brand-ico{width:38px;height:38px;border-radius:12px;background:linear-gradient(135deg,#F59E0B,#FDE68A);color:#090D16;display:grid;place-items:center;font-size:18px;box-shadow:0 0 22px rgba(245,158,11,.35)}
.brand-tag{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(16,185,129,.14);color:var(--emerald-hi);border:1px solid rgba(16,185,129,.3);margin-left:2px}
.nav-links{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.nav-links a{text-decoration:none;color:var(--muted);font-size:13px;font-weight:700;padding:8px 13px;border-radius:10px;transition:.16s}
.nav-links a:hover{color:var(--ink);background:rgba(255,255,255,.06)}
.nav-links a.active{background:linear-gradient(135deg,rgba(245,158,11,.18),rgba(245,158,11,.08));color:var(--gold-hi);border:1px solid rgba(245,158,11,.38)}
.wrap{max-width:1140px;margin:0 auto;padding:24px 16px 36px}
.hero{
  background:linear-gradient(155deg,rgba(16,25,43,.94) 0%,rgba(11,17,30,.96) 58%,rgba(22,19,14,.92) 100%);
  border:1px solid var(--border-strong);border-radius:26px;padding:28px;
  box-shadow:0 24px 60px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.06);position:relative;overflow:hidden;
}
.pill{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid var(--border-strong);background:rgba(255,255,255,.04);color:var(--ink-soft)}
.pill-green{background:rgba(16,185,129,.12);color:var(--emerald-hi);border-color:rgba(16,185,129,.32)}
.pill-gold{background:rgba(245,158,11,.14);color:var(--gold-hi);border-color:rgba(245,158,11,.35)}
.pill-cyan{background:var(--cyan-dim);color:var(--cyan-hi);border-color:rgba(45,212,191,.35)}
h1{font-size:clamp(26px,4vw,40px);font-weight:800;margin:14px 0 8px;line-height:1.18;letter-spacing:-.025em;color:#fff}
.hl{background:linear-gradient(120deg,#FDE68A 0%,#F59E0B 55%,#38BDF8 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}
.sub{color:var(--muted);font-size:14.5px;font-weight:500;line-height:1.65;margin:0 0 18px;max-width:780px}
.activator{
  background:rgba(5,8,15,.72);border:1px solid rgba(245,158,11,.28);border-radius:20px;padding:18px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.05);margin-bottom:22px;
}
.act-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.act-row input{flex:1 1 240px}
.act-row button.primary{flex:0 0 auto;width:auto;min-width:250px;margin-top:0;padding:0 22px}
.plans-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:16px}
.grid{display:grid;grid-template-columns:1.15fr 1fr;gap:18px;margin-top:18px}
@media(max-width:860px){.plans-grid,.grid{grid-template-columns:1fr}.nav-links{display:none}.act-row button.primary{width:100%}}
.card{
  background:var(--surface);border:1px solid var(--border);border-radius:22px;padding:22px;
  box-shadow:0 14px 36px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.04);
}
.plan-card{
  position:relative;display:flex;flex-direction:column;justify-content:space-between;
  background:linear-gradient(175deg,var(--surface-2) 0%,var(--surface) 100%);
  border:1.5px solid var(--border-strong);border-radius:24px;padding:24px;transition:transform .16s,border-color .16s,box-shadow .16s;cursor:pointer;
}
.plan-card:hover{transform:translateY(-2px)}
.plan-card.plan-std{border-color:rgba(45,212,191,.32)}
.plan-card.plan-std.selected{border-color:var(--cyan);box-shadow:0 0 0 1px var(--cyan),0 18px 42px rgba(45,212,191,.16)}
.plan-card.plan-full{
  background:linear-gradient(170deg,rgba(26,22,15,.95) 0%,var(--surface-2) 48%,var(--surface) 100%);
  border-color:rgba(245,158,11,.45);
}
.plan-card.plan-full.selected{border-color:var(--gold-hi);box-shadow:0 0 0 1px var(--gold),0 20px 50px rgba(245,158,11,.22)}
.plan-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.plan-price-row{display:flex;align-items:baseline;gap:10px;margin:14px 0 6px}
.plan-price{font-size:32px;font-weight:800;letter-spacing:-.03em;color:#fff}
.plan-subprice{font-size:12.5px;color:var(--muted);font-weight:600}
.plan-btn{
  width:100%;height:48px;margin-top:18px;border-radius:14px;font-weight:800;font-size:14px;cursor:pointer;font-family:inherit;border:none;transition:.15s;
}
.plan-btn-std{background:rgba(45,212,191,.16);color:var(--cyan-hi);border:1.5px solid rgba(45,212,191,.5)}
.plan-btn-std:hover,.plan-card.plan-std.selected .plan-btn-std{background:linear-gradient(135deg,#2DD4BF,#0EA5E9);color:#05080F;border-color:transparent}
.plan-btn-full{background:linear-gradient(135deg,#F59E0B,#FDE68A);color:#090D16;box-shadow:0 8px 24px rgba(245,158,11,.32)}
.plan-btn-full:hover{filter:brightness(1.06)}
.card h2,.plan-card h2{font-size:19px;font-weight:800;margin:0 0 6px;color:#fff}
label{display:block;font-size:12.5px;font-weight:700;color:var(--ink-soft);margin:12px 0 6px}
input,select,textarea{
  width:100%;height:48px;border-radius:14px;border:1px solid var(--border-strong);
  background:var(--bg);color:var(--ink);padding:0 15px;font-size:14.5px;font-weight:600;outline:none;font-family:inherit;transition:.15s;
}
textarea{height:auto;padding:12px 14px;line-height:1.5;resize:vertical}
input::placeholder,textarea::placeholder{color:#64748B}
input:focus,select:focus,textarea:focus{border-color:var(--gold);box-shadow:0 0 0 3px rgba(245,158,11,.22)}
button.primary{
  width:100%;height:48px;margin-top:14px;border-radius:14px;border:none;
  background:linear-gradient(135deg,#F59E0B,#FDE68A);color:#090D16;font-weight:800;font-size:14.5px;cursor:pointer;
  font-family:inherit;box-shadow:0 8px 24px rgba(245,158,11,.28);transition:transform .1s,filter .15s;
}
button.primary:hover{filter:brightness(1.06)}
button.primary:active{transform:translateY(1px)}
button.primary:disabled{opacity:.6;cursor:default}
.dl-btn{
  display:flex;align-items:center;justify-content:center;gap:8px;height:46px;margin-top:12px;padding:0 14px;
  border-radius:13px;border:1px solid rgba(16,185,129,.4);background:linear-gradient(135deg,#059669,#10B981);color:#fff;font-weight:800;
  font-size:13.5px;text-decoration:none;box-shadow:0 6px 20px rgba(16,185,129,.25);
}
.studio-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:10px;margin-top:18px}
.studio-tile{
  display:flex;flex-direction:column;gap:4px;padding:14px 15px;border-radius:16px;text-decoration:none;
  color:var(--ink);background:var(--surface);border:1px solid var(--border);transition:.15s;
}
.studio-tile:hover{transform:translateY(-2px);border-color:var(--gold);background:var(--surface-2)}
.studio-tile b{font-size:13.5px;font-weight:800;color:#fff}
.studio-tile span{font-size:12px;color:var(--muted);font-weight:600}
.feat-list{list-style:none;padding:0;margin:12px 0 0;display:grid;gap:9px}
.feat-list li{display:flex;align-items:flex-start;gap:9px;font-size:13px;font-weight:500;color:var(--ink-soft);line-height:1.45}
.feat-list li b{color:#fff;font-weight:700}
.chk{flex-shrink:0;width:18px;height:18px;border-radius:999px;display:grid;place-items:center;font-size:11px;font-weight:900;margin-top:1px}
.chk-cyan{background:rgba(45,212,191,.18);color:var(--cyan-hi);border:1px solid rgba(45,212,191,.35)}
.chk-gold{background:rgba(245,158,11,.2);color:var(--gold-hi);border:1px solid rgba(245,158,11,.4)}
.steps{background:rgba(5,8,15,.65);border:1px solid var(--border);border-radius:16px;padding:15px 16px;margin-top:14px;font-size:13px;line-height:1.72;color:var(--ink-soft);font-weight:500}
.steps b{color:#fff;font-weight:700}
.steps code,.sub code,code{font-family:'JetBrains Mono',ui-monospace,monospace;background:rgba(148,163,184,.12);padding:2px 6px;border-radius:6px;font-size:12px;color:var(--gold-hi)}
.ok-box{background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.35);border-radius:14px;padding:12px 14px;margin-top:12px;color:var(--emerald-hi);font-weight:700;font-size:13.5px}
.err-box{background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.38);border-radius:14px;padding:10px 14px;margin-top:12px;color:#FCA5A5;font-weight:700;font-size:13.5px}
.meta-tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px}
.mtag{font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.04);border:1px solid var(--border);color:var(--muted);font-family:'JetBrains Mono',ui-monospace,monospace}
.cc-switch{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border-radius:14px;background:var(--bg);border:1px solid var(--border-strong);cursor:pointer;margin:10px 0 12px}
.cc-preview-box{background:linear-gradient(145deg,#020617 0%,#0F172A 100%);border-radius:18px;padding:18px 14px;text-align:center;margin-bottom:12px;border:1px solid var(--border-strong)}
.cc-tabs{display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap}
.cc-tab{flex:1 1 140px;height:40px;border-radius:12px;border:1px solid var(--border-strong);background:var(--bg);color:var(--muted);font-weight:700;font-size:13px;cursor:pointer;font-family:inherit}
.cc-tab.active{background:rgba(245,158,11,.16);color:var(--gold-hi);border-color:rgba(245,158,11,.45)}
.cc-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.cc-pill-fx-sparkle{background-image:radial-gradient(circle at 14% 28%,rgba(255,255,255,.95) 0 1.6px,transparent 2px),radial-gradient(circle at 31% 74%,rgba(255,255,255,.85) 0 1.2px,transparent 1.7px),radial-gradient(circle at 56% 20%,rgba(255,255,255,.95) 0 2px,transparent 2.5px),radial-gradient(circle at 76% 78%,rgba(255,255,255,.95) 0 1.8px,transparent 2.3px),radial-gradient(circle at 88% 30%,rgba(255,255,255,.9) 0 1.4px,transparent 1.9px),linear-gradient(135deg,var(--b1,#9333EA),var(--b2,#C026D3))!important}
.cc-pill-fx-snow{background-image:radial-gradient(circle at 15% 24%,rgba(255,255,255,.92) 0 1.8px,transparent 2.4px),radial-gradient(circle at 42% 76%,rgba(255,255,255,.85) 0 1.4px,transparent 2px),radial-gradient(circle at 68% 22%,rgba(255,255,255,.92) 0 1.8px,transparent 2.4px),radial-gradient(circle at 85% 68%,rgba(255,255,255,.85) 0 1.5px,transparent 2.1px),linear-gradient(135deg,var(--b1,#DC2626),var(--b2,#15803D))!important}
.cc-chip{height:34px;min-width:36px;padding:0 10px;border-radius:999px;border:1px solid var(--border-strong);background:var(--bg);color:#fff;font-size:15px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-family:inherit}
.cc-chip:hover{border-color:var(--gold)}
.cc-pal{height:32px;padding:0 11px;border-radius:999px;border:1px solid rgba(255,255,255,.18);font-size:11.5px;font-weight:800;cursor:pointer;font-family:inherit}
.bottom-nav{
  display:none;position:fixed;bottom:0;left:0;right:0;z-index:45;background:rgba(5,8,15,.95);
  backdrop-filter:blur(12px);border-top:1px solid var(--border);padding:8px 6px calc(8px + env(safe-area-inset-bottom));
}
@media(max-width:860px){.bottom-nav{display:grid;grid-template-columns:repeat(5,1fr);gap:4px}}
.bottom-nav a{display:flex;flex-direction:column;align-items:center;gap:2px;text-decoration:none;color:var(--muted);font-size:11px;font-weight:700}
.bottom-nav a.active{color:var(--gold-hi)}
`;

function renderGoldShellHeader(activeTab) {
  const link = (href, key, label) => `<a href="${href}"${activeTab === key ? ' class="active"' : ''}>${label}</a>`;
  return `<header><div class="nav">
  <a class="brand" href="/"><span class="brand-ico">✦</span><span>Locket Gold</span><span class="brand-tag">24/7 AWS</span></a>
  <nav class="nav-links">
    ${link('/', 'home', 'Trang chủ')}
    ${link('/gold', 'gold', 'So sánh 2 gói')}
    ${link('/my-captions', 'mycap', 'Tự tạo Caption')}
    ${link('/photobooth', 'pb', 'Photobooth')}
    ${link('/caption', 'cap', '216 Mẫu')}
    ${link('/stickers', 'stk', 'Stickers')}
  </nav>
</div></header>`;
}

function renderGoldBottomNav(activeTab) {
  const item = (href, key, ico, label) => `<a href="${href}"${activeTab === key ? ' class="active"' : ''}><span>${ico}</span><span>${label}</span></a>`;
  return `<nav class="bottom-nav">
  ${item('/', 'home', '✦', 'Trang chủ')}
  ${item('/gold', 'gold', '⚡', '2 Gói Gold')}
  ${item('/my-captions', 'mycap', '✍️', 'Tự tạo')}
  ${item('/photobooth', 'pb', '📸', 'Camera')}
  ${item('/caption', 'cap', '🎨', '216 Mẫu')}
</nav>`;
}

const CC_QUICK_EMOJIS = [
  '✨', '❤️', '💗', '💖', '🫶', '🥺', '😭', '🥰', '😍', '😘', '🥹', '😎', '🤪', '😴', '🫠', '💀',
  '🔥', '⚡', '💯', '🪩', '🎧', '🎶', '📸', '🎀', '💌', '🌸', '🌷', '🍀', '☀️', '🌙', '⭐', '🌧️',
  '☕', '🧋', '🍜', '🍰', '🍓', '🍑', '🎮', '📚', '🛵', '🕶️', '🎄', '🎅', '❄️', '⛄', '🎁', '🧧', '🎆', '🎂',
  '♐', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♑', '♒', '♓',
];
const CC_FX_THEMES = [
  { id: '', label: 'Gradient thường', bg1: '#FFF3B8', bg2: '#FFE58F', tc: '#3D2921' },
  { id: 'bubble_dream', label: '🫧 Bong bóng mơ màng (Động)', bg1: '#312E81', bg2: '#6D28D9', tc: '#FFFFFF' },
  { id: 'clouds_chill', label: '☁️ Mây trôi chill ghê (Động)', bg1: '#7DD3FC', bg2: '#E0F2FE', tc: '#1E293B' },
  { id: 'koi_lotus', label: '🎏 Cá koi hồ sen (Động)', bg1: '#0F4C5C', bg2: '#115E59', tc: '#FFFFFF' },
  { id: 'birds_sky', label: '🕊️ Đàn chim bay (Động)', bg1: '#581C87', bg2: '#DB2777', tc: '#FFFFFF' },
  { id: 'fish_swim', label: '🐠 Đàn cá tung tăng (Động)', bg1: '#0F1742', bg2: '#1E40AF', tc: '#FFFFFF' },
  { id: 'idol_peek', label: '🎤 Idol ló đầu (Động)', bg1: '#A78BFA', bg2: '#F472B6', tc: '#FFFFFF' },
  { id: 'koi_luck', label: '🍀 Koi về lộc tới (Động)', bg1: '#064E3B', bg2: '#0F172A', tc: '#A7F3D0' },
  { id: 'snow_fall', label: '❄️ Tuyết rơi đêm đông (Động)', bg1: '#0C2444', bg2: '#38BDF8', tc: '#FFFFFF' },
  { id: 'sakura_fall', label: '🌸 Mưa hoa anh đào (Động)', bg1: '#9D174D', bg2: '#F472B6', tc: '#FFFFFF' },
  { id: 'hearts_fly', label: '💖 Mưa tim đáng yêu (Động)', bg1: '#BE123C', bg2: '#FB7185', tc: '#FFFFFF' },
  { id: 'stars', label: '✨ Trời sao (jack 97)', bg1: '#0B102A', bg2: '#262058', tc: '#FFFFFF' },
  { id: 'snow', label: '❄️ Tuyết rơi (Lạnh thế)', bg1: '#0C2444', bg2: '#1E407D', tc: '#FFFFFF' },
  { id: 'ice', label: '🧊 Băng giá (Trở lạnh)', bg1: '#0F3056', bg2: '#38BDF8', tc: '#FFFFFF' },
  { id: 'pink_glow', label: '💗 Hồng rực rỡ (NAL)', bg1: '#F43F5E', bg2: '#FB92A0', tc: '#FFFFFF' },
  { id: 'neon_purple', label: '💜 Hồng Tím Bóng', bg1: '#BE185D', bg2: '#7C3AED', tc: '#FFFFFF' },
  { id: 'galaxy', label: '🌌 Ngân hà (Nhân Mã)', bg1: '#4C1D95', bg2: '#C026D3', tc: '#FFFFFF' },
  { id: 'sunset_gold', label: '🔥 Hoàng hôn Vàng', bg1: '#EA580C', bg2: '#FACC15', tc: '#FFFFFF' },
  { id: 'rainbow', label: '🌈 Cầu vồng Pastel', bg1: '#FFB3BA', bg2: '#BAE1FF', tc: '#1E293B' },
  { id: 'rain', label: '🌧️ Mưa đêm', bg1: '#0F172A', bg2: '#334155', tc: '#FFFFFF' },
  { id: 'sakura', label: '🌸 Hoa anh đào', bg1: '#BE185D', bg2: '#F472B6', tc: '#FFFFFF' },
  { id: 'fire', label: '🔥 Lửa cháy', bg1: '#7C2D12', bg2: '#EA580C', tc: '#FFFFFF' },
  { id: 'sparkle', label: '💎 Kim tuyến vàng', bg1: '#92400E', bg2: '#F59E0B', tc: '#FFFFFF' },
  { id: 'tet', label: '🧧 Tết / Năm mới', bg1: '#991B1B', bg2: '#DC2626', tc: '#FEF08A' },
  { id: 'ocean', label: '🌊 Biển đêm', bg1: '#0F766E', bg2: '#0284C7', tc: '#FFFFFF' },
];
const CC_PALETTES = [
  { name: 'Vàng Bơ', bg1: '#FFF3B8', bg2: '#FFE58F', tc: '#3D2921', fx: '' },
  { name: 'Hồng Baby', bg1: '#FFE0EB', bg2: '#FFB6C1', tc: '#6E2339', fx: '' },
  { name: 'Dâu Sữa', bg1: '#FFD6E7', bg2: '#FF85A1', tc: '#5C0B24', fx: '' },
  { name: '✦ Tím Nhân Mã', bg1: '#4C1D95', bg2: '#C026D3', tc: '#FFFFFF', fx: 'galaxy' },
  { name: '✨ Trời sao Đêm', bg1: '#0B102A', bg2: '#262058', tc: '#FFFFFF', fx: 'stars' },
  { name: '❄️ Tuyết Băng Giá', bg1: '#0C2444', bg2: '#1E407D', tc: '#FFFFFF', fx: 'snow' },
  { name: '💗 Hồng Phát Sáng', bg1: '#F43F5E', bg2: '#FB92A0', tc: '#FFFFFF', fx: 'pink_glow' },
  { name: '✦ Vàng Kim Tuyến', bg1: '#92400E', bg2: '#F59E0B', tc: '#FFFFFF', fx: 'sparkle' },
  { name: 'Đỏ Đam Mê', bg1: '#EF4444', bg2: '#DC2626', tc: '#FFFFFF', fx: '' },
  { name: 'Cam Đào', bg1: '#FFEDD5', bg2: '#FDBA74', tc: '#7C2D12' },
  { name: 'Hoàng Hôn', bg1: '#FED7AA', bg2: '#FDA4AF', tc: '#7C2D12' },
  { name: 'Matcha', bg1: '#E6F9EC', bg2: '#A7F3D0', tc: '#1B4332' },
  { name: 'Bạc Hà', bg1: '#CCFBF1', bg2: '#5EEAD4', tc: '#134E4A' },
  { name: 'Biển Trưa', bg1: '#E0F2FE', bg2: '#93C5FD', tc: '#1E3A8A' },
  { name: 'Xanh Neon', bg1: '#A8EDEA', bg2: '#D9FF70', tc: '#1E293B' },
  { name: 'Khoai Môn', bg1: '#F3E8FF', bg2: '#DDD6FE', tc: '#3B0764' },
  { name: 'Nho Tím', bg1: '#C084FC', bg2: '#7E22CE', tc: '#FFFFFF' },
  { name: 'Cà Phê Sữa', bg1: '#F5E6D3', bg2: '#D4A373', tc: '#3E2723' },
  { name: 'Đêm Khuya', bg1: '#312E81', bg2: '#1E1B4B', tc: '#FFFFFF' },
  { name: 'Đen Sang', bg1: '#27272A', bg2: '#09090B', tc: '#FFFFFF' },
  { name: 'Trắng Sạch', bg1: '#FFFFFF', bg2: '#E5E7EB', tc: '#111827' },
];
const CC_QUICK_TEMPLATES = [
  { emoji: '🫧', text: 'Bong bóng mơ màng', bg1: '#312E81', bg2: '#6D28D9', tc: '#FFFFFF', fx: 'bubble_dream' },
  { emoji: '☁️', text: 'Mây trôi chill ghê', bg1: '#7DD3FC', bg2: '#E0F2FE', tc: '#1E293B', fx: 'clouds_chill' },
  { emoji: '🎏', text: 'Cá koi dạo hồ sen', bg1: '#0F4C5C', bg2: '#115E59', tc: '#FFFFFF', fx: 'koi_lotus' },
  { emoji: '🕊️', text: 'Đàn chim bay ngang trời', bg1: '#581C87', bg2: '#DB2777', tc: '#FFFFFF', fx: 'birds_sky' },
  { emoji: '🐠', text: 'Đàn cá bay tung tăng', bg1: '#0F1742', bg2: '#1E40AF', tc: '#FFFFFF', fx: 'fish_swim' },
  { emoji: '🎤', text: 'Idol ló đầu chào nè', bg1: '#A78BFA', bg2: '#F472B6', tc: '#FFFFFF', fx: 'idol_peek' },
  { emoji: '🍀', text: 'koi về, lộc tới', bg1: '#064E3B', bg2: '#0F172A', tc: '#A7F3D0', fx: 'koi_luck' },
  { emoji: '❄️', text: 'Tuyết rơi đêm đông', bg1: '#0C2444', bg2: '#38BDF8', tc: '#FFFFFF', fx: 'snow_fall' },
  { emoji: '🌸', text: 'Mưa hoa anh đào', bg1: '#9D174D', bg2: '#F472B6', tc: '#FFFFFF', fx: 'sakura_fall' },
  { emoji: '💖', text: 'Mưa tim đáng yêu', bg1: '#BE123C', bg2: '#FB7185', tc: '#FFFFFF', fx: 'hearts_fly' },
  { emoji: '✨', text: 'jack 97', bg1: '#0B102A', bg2: '#262058', tc: '#FFFFFF', fx: 'stars' },
  { emoji: '❄️', text: 'Lạnh thế', bg1: '#0C2444', bg2: '#1E407D', tc: '#FFFFFF', fx: 'snow' },
  { emoji: '❄️', text: 'Trời trở lạnh rồi đó nha', bg1: '#0F3056', bg2: '#38BDF8', tc: '#FFFFFF', fx: 'ice' },
  { emoji: '✨', text: 'NAL', bg1: '#F43F5E', bg2: '#FB92A0', tc: '#FFFFFF', fx: 'pink_glow' },
  { emoji: '💔', text: 'lại phải lọ', bg1: '#BE185D', bg2: '#7C3AED', tc: '#FFFFFF', fx: 'neon_purple' },
  { emoji: '♐', text: 'Mùa Nhân Mã', bg1: '#4C1D95', bg2: '#C026D3', tc: '#FFFFFF', fx: 'galaxy' },
  { emoji: '✨', text: 'Back to school with besties', bg1: '#0B102A', bg2: '#262058', tc: '#FFFFFF', fx: 'stars' },
  { emoji: '🎬', text: 'ấn vào caption để gửi video', bg1: '#22C55E', bg2: '#16A34A', tc: '#FFFFFF', fx: '' },
  { emoji: '🌈', text: 'Yêu đời quá đi', bg1: '#FFB3BA', bg2: '#BAE1FF', tc: '#1E293B', fx: 'rainbow' },
  { emoji: '🌧️', text: 'Mưa rơi ngoài hiên', bg1: '#0F172A', bg2: '#334155', tc: '#FFFFFF', fx: 'rain' },
  { emoji: '🧧', text: 'Vạn sự như ý', bg1: '#991B1B', bg2: '#DC2626', tc: '#FEF08A', fx: 'tet' },
  { emoji: '📸', text: 'photobooth check.', bg1: '#92400E', bg2: '#F59E0B', tc: '#FFFFFF', fx: 'sparkle' },
  { emoji: '🫶', text: 'thanh xuân trong một khung hình', bg1: '#F43F5E', bg2: '#FB92A0', tc: '#FFFFFF', fx: 'pink_glow' },
  { emoji: '🎄', text: 'Merry Christmas', bg1: '#DC2626', bg2: '#15803D', tc: '#FFFFFF', fx: 'snow' },
  { emoji: '❄️', text: 'Noel ấm áp nha', bg1: '#0284C7', bg2: '#38BDF8', tc: '#FFFFFF', fx: 'snow' },
  { emoji: '🎁', text: 'Noel này có cậu', bg1: '#B91C1C', bg2: '#F43F5E', tc: '#FFFFFF', fx: 'snow' },
  { emoji: '🎆', text: 'Chúc Mừng Năm Mới', bg1: '#DC2626', bg2: '#F59E0B', tc: '#FFFFFF', fx: 'sparkle' },
  { emoji: '🎂', text: 'Happy Birthday!', bg1: '#EC4899', bg2: '#8B5CF6', tc: '#FFFFFF', fx: 'galaxy' },
  { emoji: '🪩', text: 'Quẩy thôi!', bg1: '#A8EDEA', bg2: '#D9FF70', tc: '#1E293B', fx: '' },
  { emoji: '🕶️', text: 'OOTD', bg1: '#FFFFFF', bg2: '#E5E7EB', tc: '#111827' },
  { emoji: '🥰', text: 'Nhớ quá trờiii', bg1: '#EF4444', bg2: '#DC2626', tc: '#FFFFFF' },
  { emoji: '🎧', text: 'Đang chill nhẹ', bg1: '#A8EDEA', bg2: '#FED6E3', tc: '#3A2E2B' },
  { emoji: '☕', text: 'Cà phê thôi!', bg1: '#F6D365', bg2: '#FDA085', tc: '#3A2418' },
  { emoji: '💗', text: 'Nhớ cậu quá ♡', bg1: '#FFB6C1', bg2: '#FFE5EC', tc: '#6E2339' },
  { emoji: '🍜', text: 'Ăn ngon nha!', bg1: '#FFE58F', bg2: '#FFAD87', tc: '#5C3317' },
  { emoji: '🧋', text: 'Trà sữa không nè?', bg1: '#F5E6D3', bg2: '#D4A373', tc: '#3E2723' },
  { emoji: '📚', text: 'Chăm chỉ chạy deadline', bg1: '#C2E9FB', bg2: '#E0C3FC', tc: '#2C2A4A' },
  { emoji: '✨', text: 'Hôm nay thật xinh', bg1: '#FDE68A', bg2: '#FBCFE8', tc: '#5A3A2E' },
  { emoji: '🌙', text: 'Ngủ ngon nhé', bg1: '#312E81', bg2: '#1E1B4B', tc: '#FFFFFF' },
  { emoji: '🥹', text: 'Hôm nay hơi mệt', bg1: '#E0F2FE', bg2: '#93C5FD', tc: '#1E3A8A' },
  { emoji: '🎮', text: 'Đang leo rank', bg1: '#C084FC', bg2: '#7E22CE', tc: '#FFFFFF' },
  { emoji: '🛵', text: 'Đang đi vi vu', bg1: '#CCFBF1', bg2: '#5EEAD4', tc: '#134E4A' },
  { emoji: '🌧️', text: 'Trời mưa buồn quá', bg1: '#27272A', bg2: '#09090B', tc: '#FFFFFF' },
  { emoji: '🫶', text: 'Cười lên nào!', bg1: '#FFE0EB', bg2: '#FFB6C1', tc: '#6E2339' },
];

function capBgAssetUrl(fx) {
  const s = String(fx || '').trim();
  if (!s) return '';
  return `/lg-assets/cap-bg/${s}.${CAP_BG_FX_ANIMATED.has(s) ? 'webp' : 'png'}`;
}

function renderCustomCaptionStudioBlock({ standalone = false } = {}) {
  const emojiChips = CC_QUICK_EMOJIS.map((em) => `<button type="button" class="cc-chip" data-em="${xmlEsc(em)}">${em}</button>`).join('');
  const fxChips = CC_FX_THEMES.map((f) => {
    const bgStyle = f.id
      ? `background-image:url('${capBgAssetUrl(f.id)}');background-size:cover;background-position:center;`
      : `background:linear-gradient(135deg,${f.bg1},${f.bg2});`;
    return `<button type="button" class="cc-pal" data-fx="${xmlEsc(`${f.id}|${f.bg1}|${f.bg2}|${f.tc}`)}" style="${bgStyle}color:${f.tc};text-shadow:0 1px 4px rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.22)">${xmlEsc(f.label)}</button>`;
  }).join('');
  const palChips = CC_PALETTES.map((p) => {
    const bgStyle = p.fx
      ? `background-image:url('${capBgAssetUrl(p.fx)}');background-size:cover;background-position:center;`
      : `background:linear-gradient(135deg,${p.bg1},${p.bg2});`;
    return `<button type="button" class="cc-pal${p.fx ? ' cc-pill-fx-' + p.fx : ''}" data-pal="${xmlEsc(`${p.bg1}|${p.bg2}|${p.tc}|${p.fx || ''}`)}" style="--b1:${p.bg1};--b2:${p.bg2};${bgStyle}color:${p.tc}">${xmlEsc(p.name)}</button>`;
  }).join('');
  const tplChips = CC_QUICK_TEMPLATES.map((t) => {
    const bgStyle = t.fx
      ? `background-image:url('${capBgAssetUrl(t.fx)}');background-size:cover;background-position:center;`
      : `background:linear-gradient(135deg,${t.bg1},${t.bg2});`;
    return `<button type="button" class="cc-pal${t.fx ? ' cc-pill-fx-' + t.fx : ''}" data-tpl="${xmlEsc(`${t.emoji}|${t.text}|${t.bg1}|${t.bg2}|${t.tc}|${t.fx || ''}`)}" style="--b1:${t.bg1};--b2:${t.bg2};${bgStyle}color:${t.tc}">${xmlEsc(t.emoji)} ${xmlEsc(t.text)}</button>`;
  }).join('');
  const navPill = standalone
    ? '<a class="pill" style="text-decoration:none" href="/">← Quay lại trang Locket Gold</a>'
    : '<a class="pill" style="text-decoration:none" href="/my-captions">✨ Mở Studio toàn màn hình ↗</a>';

  return `
    <div class="card" id="customCapCard" style="${standalone ? '' : 'margin-top:18px;'}border-color:rgba(245,158,11,.25)">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
        <h2 style="margin:0">✍️ Studio Tự Tạo Caption Riêng (Không mặc định 216)</h2>
        ${navPill}
      </div>
      <p style="margin:8px 0 10px;font-size:13px;font-weight:500;color:var(--muted);line-height:1.55">
        Tự tạo danh sách caption của riêng bạn (tối đa <b style="color:#fff">60 câu</b> tự tạo) với chữ, emoji và màu gradient tùy thích — đẩy thẳng vào mục <b style="color:#fff">Tự tạo ✨</b> của app Locket. Bật công tắc bên dưới để <b style="color:#fff">ẩn hoàn toàn 216 mẫu mặc định</b> trong app.
      </p>

      <label class="cc-switch">
        <input id="ccOnlyCustom" type="checkbox" style="width:20px;height:20px;margin:2px 0 0;accent-color:#10B981;flex-shrink:0" onchange="toggleOnlyCustom(this.checked)">
        <div>
          <div style="font-size:13.5px;font-weight:700;color:#fff">Chỉ dùng caption tự thêm (ẨN 216 mẫu mặc định trong Locket)</div>
          <div id="ccOnlyHint" style="font-size:12px;color:var(--muted);font-weight:500;margin-top:2px">Đang tắt — app Locket hiện caption bạn tự tạo ở trên đầu + 216 mẫu có sẵn.</div>
        </div>
      </label>

      <div class="cc-preview-box">
        <div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:8px;letter-spacing:.06em">XEM TRƯỚC TRÊN KHUNG ẢNH LOCKET (HIỆU ỨNG ĐỘNG + PILL)</div>
        <div id="ccPreviewFrame" style="position:relative;width:230px;height:230px;margin:0 auto;border-radius:32px;overflow:hidden;background:radial-gradient(circle at 30% 25%,#1e293b 0%,#0f172a 70%);border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 30px rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;padding:14px">
          <img id="ccPreviewAnimOv" alt="" style="display:none;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;z-index:1">
          <span id="ccPreviewPill" style="position:relative;z-index:2;display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:8px 16px;border-radius:999px;background:linear-gradient(135deg,#FFF3B8,#FFE58F);color:#3D2921;font-size:13.5px;font-weight:900;box-shadow:0 4px 14px rgba(0,0,0,.4);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">✨ Hôm nay thế nào nè?</span>
        </div>
        <div id="ccPreviewAnimHint" style="display:none;margin-top:8px;font-size:11.5px;font-weight:700;color:#34D399">🪄 Đang bật Hiệu Ứng Ảnh Động: khi gửi ảnh trên Locket, server tự động ghép lớp hoạt ảnh này phủ lên ảnh (bạn bè không có Gold vẫn xem được).</div>
      </div>

      <div class="cc-tabs">
        <button type="button" id="ccTabBtnSingle" class="cc-tab active" onclick="switchCcTab('single')">✏️ Thêm / Sửa 1 câu</button>
        <button type="button" id="ccTabBtnBatch" class="cc-tab" onclick="switchCcTab('batch')">📋 Thêm nhiều câu 1 lúc</button>
      </div>

      <div id="ccTabSingle">
        <div style="display:grid;grid-template-columns:1fr 82px;gap:8px">
          <input id="ccText" placeholder="Ví dụ: Đang uống trà sữa nè..." maxlength="80" autocomplete="off" oninput="updateCcPreview()">
          <input id="ccEmoji" placeholder="✨" value="✨" maxlength="10" style="text-align:center" autocomplete="off" oninput="updateCcPreview()">
        </div>
        <div class="cc-chips" id="ccQuickEmojis">${emojiChips}</div>
        <div style="font-size:11.5px;font-weight:700;color:var(--muted);margin-top:10px">✨ Hiệu ứng nền ảnh giống TikTok (Trời sao, Tuyết rơi, Ngân hà...):</div>
        <div class="cc-chips" id="ccFxThemes">${fxChips}</div>
        <div style="font-size:11.5px;font-weight:700;color:var(--muted);margin-top:10px">🎨 Bảng màu nhanh (bấm là đổi màu liền):</div>
        <div class="cc-chips" id="ccPalettes">${palChips}</div>
        <div style="font-size:11.5px;font-weight:700;color:var(--muted);margin-top:10px">⚡ Mẫu đẹp có sẵn (bấm chọn cả chữ + icon + nền hiệu ứng):</div>
        <div class="cc-chips" id="ccQuickTpls">${tplChips}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px">
          <label style="margin:0;font-size:11.5px">Màu nền 1 <input id="ccBg1" type="color" value="#FFF3B8" oninput="updateCcPreview()" style="height:36px;padding:2px;margin-top:4px"></label>
          <label style="margin:0;font-size:11.5px">Màu nền 2 <input id="ccBg2" type="color" value="#FFE58F" oninput="updateCcPreview()" style="height:36px;padding:2px;margin-top:4px"></label>
          <label style="margin:0;font-size:11.5px">Màu chữ <input id="ccTc" type="color" value="#3D2921" oninput="updateCcPreview()" style="height:36px;padding:2px;margin-top:4px"></label>
        </div>
        <div style="margin-top:8px">
          <input id="ccBgImage" placeholder="Hoặc dán URL ảnh nền riêng (https://...png/webp/gif — để trống sẽ dùng hiệu ứng/gradient ở trên)" autocomplete="off" oninput="updateCcPreview()" style="font-size:12px">
        </div>
        <input type="hidden" id="ccEditId" value="">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <button type="button" class="primary" onclick="saveCustomCap()" style="margin-top:0;flex:1 1 220px;background:linear-gradient(135deg,#059669,#10B981);color:#fff;box-shadow:0 8px 20px rgba(16,185,129,.25)">💾 LƯU &amp; ĐẨY VÀO APP LOCKET</button>
          <button type="button" onclick="resetCustomCapForm()" style="height:48px;padding:0 16px;border-radius:14px;border:1px solid var(--border-strong);background:var(--bg);color:var(--ink-soft);font-weight:700;font-size:13px;cursor:pointer;font-family:inherit">Làm mới</button>
        </div>
      </div>

      <div id="ccTabBatch" style="display:none">
        <textarea id="ccBatchText" rows="5" placeholder="Mỗi dòng 1 caption (tùy chọn emoji | chữ):&#10;🫶 | Đi chơi thôi nào&#10;☕ | Cà phê sáng nha&#10;Deadline dí tới nơi rồi"></textarea>
        <div style="font-size:12px;color:var(--muted);font-weight:500;margin-top:6px">Các dòng không có dấu <code>|</code> sẽ dùng emoji và màu bạn đang chọn ở Preview phía trên.</div>
        <button type="button" class="primary" onclick="saveBatchCustomCaps()" style="background:linear-gradient(135deg,#059669,#10B981);color:#fff;box-shadow:0 8px 20px rgba(16,185,129,.25)">🚀 THÊM TẤT CẢ CÁC DÒNG VÀO LOCKET</button>
      </div>

      <div id="ccMsg" style="margin-top:10px;font-size:12.5px;font-weight:700"></div>
      <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--emerald-hi);font-weight:700;background:rgba(16,185,129,.1);border:1px solid rgba(16,185,129,.28);border-radius:12px;padding:8px 12px">
        <span>☁️ Sao lưu kép vĩnh viễn: GitHub Gist + AWS VPS 24/7</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" onclick="exportCustomCaps()" style="border:1px solid rgba(16,185,129,.45);background:var(--bg);color:var(--emerald-hi);border-radius:8px;padding:4px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit">💾 Xuất Backup</button>
          <button type="button" onclick="document.getElementById('ccImportFile').click()" style="border:1px solid rgba(16,185,129,.45);background:var(--bg);color:var(--emerald-hi);border-radius:8px;padding:4px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit">📥 Nhập Backup</button>
          <input id="ccImportFile" type="file" accept="application/json,.json" style="display:none" onchange="importCustomCapsFile(this)">
        </div>
      </div>

      <div id="ccLegacyWrap" style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--border-strong)">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <div>
            <b style="font-size:13.5px;color:#fff">📋 Toàn bộ caption trên app Locket (<span id="ccTotalCount">216</span> mẫu)</b>
            <div id="ccTotalBreak" style="font-size:12px;color:var(--emerald-hi);font-weight:700;margin-top:2px">216 mặc định + 0 tự tạo</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" id="ccUnhideAllBtn" onclick="unhideAllPresets()" style="display:none;border:1px solid rgba(16,185,129,.4);background:rgba(16,185,129,.12);color:var(--emerald-hi);border-radius:10px;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit">↩️ Khôi phục đã xóa (<span id="ccHiddenCount">0</span>)</button>
            <button type="button" id="ccClearBtn" onclick="clearCustomCaps()" style="display:none;border:1px solid rgba(239,68,68,.4);background:rgba(239,68,68,.12);color:#FCA5A5;border-radius:10px;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit">🗑️ Xóa hết tự tạo (<span id="ccCount">0</span>)</button>
          </div>
        </div>
        <input id="ccSearch" placeholder="Tìm nhanh trong tất cả caption (hello, tình yêu, deadline, cafe...)" oninput="renderPresetCaps()" style="margin-top:0">
        <div id="ccPresets" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px;margin-top:8px;max-height:360px;overflow:auto"></div>
        <div id="ccEmpty" style="display:none;font-size:12.5px;color:var(--muted);font-weight:600;margin-top:8px">Chưa có caption nào — hãy nhập chữ ở trên rồi bấm Lưu để đẩy vào Locket nhé!</div>
      </div>
    </div>`;
}

function renderCustomCaptionScript() {
  return `
let ccState={items:[],overrides:{},hiddenIds:[],onlyCustom:false}, ccPresets=[], ccById={}, ccPreviewFx='';
function ccGetRh(){
  const el=document.getElementById('rh');
  let stored='';try{stored=localStorage.getItem('lg_render_host')||'';}catch(_){}
  if(stored==='locketgold-mitm-vn.fly.dev'&&DEFAULT_RENDER_HOST)stored='';
  const raw=(el?el.value:'')||stored||DEFAULT_RENDER_HOST||'';
  return String(raw).trim().replace(new RegExp('^https?://','i'),'').split(/[/?#]/)[0].split(':')[0].toLowerCase();
}
function ccEndpoint(q){
  const rh=ccGetRh();
  return '/api/custom-captions'+(q||'')+(rh?((q?'&':'?')+'host='+encodeURIComponent(rh)):'');
}
function saveLocalCc(d){
  try{localStorage.setItem('lg_custom_captions',JSON.stringify({items:d.items||[],overrides:d.overrides||{},hiddenIds:d.hiddenIds||[],onlyCustom:Boolean(d.onlyCustom)}));}catch(_){}
}
function loadLocalCc(){try{return JSON.parse(localStorage.getItem('lg_custom_captions')||'null');}catch(_){return null;}}
function ccEsc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');}
const CC_ANIM_FX_LIST=${JSON.stringify([...CAP_BG_FX_ANIMATED])};
function ccFxUrl(fx){return fx?('/lg-assets/cap-bg/'+fx+'.'+(CC_ANIM_FX_LIST.indexOf(fx)>=0?'webp':'png')):'';}
function updateCcPreview(){
  const pill=document.getElementById('ccPreviewPill');
  if(!pill)return;
  const txt=(document.getElementById('ccText')?.value||'').trim()||'Hôm nay thế nào nè?';
  const em=(document.getElementById('ccEmoji')?.value||'').trim()||'✨';
  const bg1=document.getElementById('ccBg1')?.value||'#FFF3B8';
  const bg2=document.getElementById('ccBg2')?.value||bg1;
  const tc=document.getElementById('ccTc')?.value||'#3D2921';
  const bgImg=(document.getElementById('ccBgImage')?.value||'').trim();
  const resolvedImg=(/^https:\/\/[^\s"'<>]+$/i.test(bgImg)?bgImg:ccFxUrl(ccPreviewFx));
  pill.style.setProperty('--b1',bg1);
  pill.style.setProperty('--b2',bg2);
  if(resolvedImg){
    pill.style.backgroundImage='url("'+resolvedImg.replace(/"/g,'')+'")';
    pill.style.backgroundSize='cover';
    pill.style.backgroundPosition='center';
    pill.style.textShadow='0 1px 4px rgba(0,0,0,.55)';
  }else{
    pill.style.backgroundImage='linear-gradient(135deg,'+bg1+','+bg2+')';
    pill.style.textShadow='none';
  }
  pill.style.color=tc;
  pill.className=ccPreviewFx?('cc-pill-fx-'+ccPreviewFx):'';
  pill.textContent=(em?em+' ':'')+txt;
  const ovImg=document.getElementById('ccPreviewAnimOv');
  const ovHint=document.getElementById('ccPreviewAnimHint');
  const isAnim=Boolean(ccPreviewFx&&CC_ANIM_FX_LIST.indexOf(ccPreviewFx)>=0);
  if(ovImg){
    if(isAnim){ovImg.src='/lg-assets/anim-ov/'+ccPreviewFx+'.apng';ovImg.style.display='block';}
    else{ovImg.removeAttribute('src');ovImg.style.display='none';}
  }
  if(ovHint)ovHint.style.display=isAnim?'block':'none';
}
function switchCcTab(tab){
  const isBatch=tab==='batch';
  document.getElementById('ccTabSingle').style.display=isBatch?'none':'block';
  document.getElementById('ccTabBatch').style.display=isBatch?'block':'none';
  document.getElementById('ccTabBtnSingle').classList.toggle('active',!isBatch);
  document.getElementById('ccTabBtnBatch').classList.toggle('active',isBatch);
}
function resetCustomCapForm(){
  document.getElementById('ccEditId').value='';
  document.getElementById('ccText').value='';
  document.getElementById('ccEmoji').value='✨';
  document.getElementById('ccBg1').value='#FFF3B8';
  document.getElementById('ccBg2').value='#FFE58F';
  document.getElementById('ccTc').value='#3D2921';
  const bi=document.getElementById('ccBgImage');if(bi)bi.value='';
  ccPreviewFx='';
  updateCcPreview();
}
function editCcById(id){
  const it=ccById[id];
  if(!it)return;
  switchCcTab('single');
  document.getElementById('ccEditId').value=it.id;
  document.getElementById('ccText').value=it.vi;
  document.getElementById('ccEmoji').value=it.emoji||'✨';
  document.getElementById('ccBg1').value=(it.bg1||'#FFF3B8').slice(0,7);
  document.getElementById('ccBg2').value=(it.bg2||it.bg1||'#FFE58F').slice(0,7);
  document.getElementById('ccTc').value=(it.tc||'#3D2921').slice(0,7);
  const bi=document.getElementById('ccBgImage');if(bi)bi.value=it.bgImage||'';
  ccPreviewFx=it.fx||'';
  updateCcPreview();
  document.getElementById('ccText').focus();
}
function renderCcModeUi(){
  const cb=document.getElementById('ccOnlyCustom');
  const hint=document.getElementById('ccOnlyHint');
  const legacy=document.getElementById('ccLegacyWrap');
  const on=Boolean(ccState.onlyCustom);
  if(cb)cb.checked=on;
  if(hint){
    hint.innerHTML=on
      ? '<span style="color:#34D399">🟢 Đang BẬT — app Locket CHỈ hiện các caption bạn tự thêm + Tiêu chuẩn/Bảng màu (đã ẩn 216 mẫu mặc định).</span>'
      : 'Đang tắt — app Locket hiện caption bạn tự tạo ở trên đầu + 216 mẫu có sẵn.';
  }
  if(legacy)legacy.style.opacity=on?'0.55':'1';
}
function renderCcList(){
  const cnt=document.getElementById('ccCount');
  const clearBtn=document.getElementById('ccClearBtn');
  const totalEl=document.getElementById('ccTotalCount');
  const breakEl=document.getElementById('ccTotalBreak');
  const userItems=ccState.items||[];
  const ovItems=Object.values(ccState.overrides||{});
  const hiddenSet=new Set(ccState.hiddenIds||[]);
  const baseCount=ccState.onlyCustom?0:Math.max(0,(ccPresets.length||216)-hiddenSet.size);
  const totalLocket=baseCount+userItems.length;
  if(totalEl)totalEl.textContent=String(totalLocket);
  if(breakEl)breakEl.textContent=ccState.onlyCustom?('Chỉ hiện '+userItems.length+' mẫu tự tạo (đã ẩn 216 mặc định)'):(baseCount+' mặc định + '+userItems.length+' tự tạo'+(ovItems.length?', đã sửa '+ovItems.length:''));
  const unhideBtn=document.getElementById('ccUnhideAllBtn');
  const hiddenCnt=document.getElementById('ccHiddenCount');
  if(hiddenCnt)hiddenCnt.textContent=String(hiddenSet.size);
  if(unhideBtn)unhideBtn.style.display=hiddenSet.size?'inline-flex':'none';
  if(cnt)cnt.textContent=String(userItems.length);
  if(clearBtn)clearBtn.style.display=userItems.length?'inline-flex':'none';
  renderCcModeUi();
}
function renderPresetCaps(){
  const wrap=document.getElementById('ccPresets');
  const empty=document.getElementById('ccEmpty');
  if(!wrap)return;
  const hiddenSet=new Set(ccState.hiddenIds||[]);
  const q=(document.getElementById('ccSearch')?.value||'').trim().toLowerCase();
  const userItems=(ccState.items||[]).map((it)=>({
    id:it.id,
    txt:it.vi||'',
    em:it.emoji||'✨',
    c1:(it.bg&&it.bg[0])||'#FFF3B8',
    c2:(it.bg&&it.bg[1])||'#FFE58F',
    tc:(it.tc||'#3D2921FF').slice(0,7),
    fx:it.fx||'',
    bgImage:it.bgImage||'',
    isUser:true,
    delAttr:'data-cc-del',
  }));
  const presetItems=ccState.onlyCustom?[]:ccPresets
    .filter((c)=>!hiddenSet.has('caption:lg_'+c.id))
    .map((c)=>{
      const oid='caption:lg_'+c.id;
      const ov=ccState.overrides&&ccState.overrides[oid];
      const txt=ov?ov.vi:c.text, em=ov?ov.emoji:(c.emoji||'✨');
      return {
        id:oid,
        txt:txt||'',
        em:em||'✨',
        c1:(ov&&ov.bg&&ov.bg[0])||c.bgColor||'#FFF3B8',
        c2:(ov&&ov.bg&&ov.bg[1])||c.bgColor||'#FFE58F',
        tc:((ov&&ov.tc)||c.textColor||'#3D2921').slice(0,7),
        fx:(ov&&ov.fx)||'',
        bgImage:(ov&&ov.bgImage)||'',
        isUser:Boolean(ov),
        delAttr:'data-cc-hide',
      };
    });
  const allRows=[...userItems,...presetItems];
  const rows=q?allRows.filter((r)=>(r.txt+' '+r.em).toLowerCase().includes(q)):allRows;
  if(empty)empty.style.display=rows.length?'none':'block';
  wrap.innerHTML=rows.map((r)=>{
    ccById[r.id]={id:r.id,vi:r.txt,emoji:r.em,bg1:r.c1,bg2:r.c2,tc:r.tc,fx:r.fx||'',bgImage:r.bgImage||''};
    const rowImg=r.bgImage||ccFxUrl(r.fx);
    const rowBg=rowImg?('background-image:url(\''+ccEsc(rowImg)+'\');background-size:cover;background-position:center;text-shadow:0 1px 3px rgba(0,0,0,.55)'):('background:linear-gradient(135deg,'+r.c1+','+r.c2+')');
    return '<div style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding:6px 9px;border-radius:12px;border:'+(r.isUser?'2px solid #10B981':'1px solid rgba(101,72,61,.15)')+';'+rowBg+';color:'+r.tc+';font-size:12px;font-weight:800;">'+
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+ccEsc(r.em)+' '+ccEsc(r.txt)+'</span>'+
      '<div style="display:flex;gap:4px;flex-shrink:0">'+
        '<button type="button" data-cc-edit="'+ccEsc(r.id)+'" title="Sửa" style="border:none;background:rgba(255,255,255,.85);color:#3D2921;border-radius:8px;padding:3px 7px;font-size:11px;font-weight:800;cursor:pointer">✏️</button>'+
        '<button type="button" '+r.delAttr+'="'+ccEsc(r.id)+'" title="Xóa khỏi Locket" style="border:none;background:rgba(185,28,28,.88);color:#fff;border-radius:8px;padding:3px 7px;font-size:11px;font-weight:800;cursor:pointer">🗑️</button>'+
      '</div></div>';
  }).join('');
}
document.getElementById('customCapCard')?.addEventListener('click',(ev)=>{
  const emBtn=ev.target.closest('[data-em]');
  if(emBtn){document.getElementById('ccEmoji').value=emBtn.getAttribute('data-em')||'✨';updateCcPreview();return;}
  const fxBtn=ev.target.closest('[data-fx]');
  if(fxBtn){
    const parts=(fxBtn.getAttribute('data-fx')||'').split('|');
    if(parts.length>=4){
      ccPreviewFx=parts[0]||'';
      document.getElementById('ccBg1').value=parts[1];
      document.getElementById('ccBg2').value=parts[2];
      document.getElementById('ccTc').value=parts[3];
      const bi=document.getElementById('ccBgImage');if(bi)bi.value='';
      updateCcPreview();
    }
    return;
  }
  const palBtn=ev.target.closest('[data-pal]');
  if(palBtn){
    const parts=(palBtn.getAttribute('data-pal')||'').split('|');
    if(parts.length>=3){
      document.getElementById('ccBg1').value=parts[0];
      document.getElementById('ccBg2').value=parts[1];
      document.getElementById('ccTc').value=parts[2];
      ccPreviewFx=parts[3]||'';
      const bi=document.getElementById('ccBgImage');if(bi)bi.value='';
      updateCcPreview();
    }
    return;
  }
  const tplBtn=ev.target.closest('[data-tpl]');
  if(tplBtn){
    const parts=(tplBtn.getAttribute('data-tpl')||'').split('|');
    if(parts.length>=5){
      document.getElementById('ccEmoji').value=parts[0];
      document.getElementById('ccText').value=parts[1];
      document.getElementById('ccBg1').value=parts[2];
      document.getElementById('ccBg2').value=parts[3];
      document.getElementById('ccTc').value=parts[4];
      ccPreviewFx=parts[5]||'';
      const bi=document.getElementById('ccBgImage');if(bi)bi.value='';
      updateCcPreview();
    }
    return;
  }
  const eb=ev.target.closest('[data-cc-edit]');
  if(eb){editCcById(eb.getAttribute('data-cc-edit'));return;}
  const db=ev.target.closest('[data-cc-del]');
  if(db){delCustomCap(db.getAttribute('data-cc-del'));return;}
  const hb=ev.target.closest('[data-cc-hide]');
  if(hb){toggleHidePreset(hb.getAttribute('data-cc-hide'),true);return;}
  const uhb=ev.target.closest('[data-cc-unhide]');
  if(uhb){toggleHidePreset(uhb.getAttribute('data-cc-unhide'),false);}
});
async function toggleOnlyCustom(checked){
  const msg=document.getElementById('ccMsg');
  msg.textContent='⏳ Đang cập nhật chế độ hiển thị...';
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'set_mode',onlyCustom:Boolean(checked)})});
    const d=await r.json();
    if(d&&d.ok){
      ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();
      if(d.onlyCustom&&!(d.items&&d.items.length)){
        msg.innerHTML='<span style="color:#FBBF24">⚠️ Đang bật ẩn 216 mẫu mặc định — hãy thêm ít nhất 1 caption ở trên để hiện trong Locket nhé!</span>';
      }else{
        msg.innerHTML=d.onlyCustom
          ? '<span style="color:#34D399">✅ Đã BẬT ẩn 216 mẫu mặc định! Vuốt tắt mở lại Locket để chỉ hiện caption bạn tự tạo.</span>'
          : '<span style="color:#34D399">✓ Đã TẮT ẩn 216 mẫu (app hiện caption tự tạo + 216 mẫu sẵn).</span>';
      }
    }
  }catch(e){msg.innerHTML='<span style="color:#F87171">Lỗi mạng: '+ccEsc(e.message)+'</span>';}
}
async function saveCustomCap(){
  const msg=document.getElementById('ccMsg');
  const btn=document.querySelector('#ccTabSingle button.primary');
  const text=(document.getElementById('ccText').value||'').trim();
  if(!text){msg.innerHTML='<span style="color:#F87171">Hãy nhập nội dung caption trước nhé.</span>';return;}
  const id=document.getElementById('ccEditId').value.trim()||undefined;
  const bgImage=(document.getElementById('ccBgImage')?.value||'').trim()||undefined;
  const item={id,text,emoji:(document.getElementById('ccEmoji').value||'').trim()||'✨',bg:[document.getElementById('ccBg1').value,document.getElementById('ccBg2').value],tc:document.getElementById('ccTc').value+'FF',fx:ccPreviewFx||undefined,bgImage};
  msg.innerHTML='<span style="color:#FBBF24">⏳ Đang đẩy lên Gist Backup &amp; AWS VPS...</span>';
  if(btn)btn.disabled=true;
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'upsert',item,onlyCustom:Boolean(document.getElementById('ccOnlyCustom')?.checked)})});
    const txt=await r.text();
    let d=null;try{d=JSON.parse(txt);}catch(_){d={ok:false,error:'HTTP '+r.status};}
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();resetCustomCapForm();msg.innerHTML='<span style="color:#34D399">✅ Đã lưu vĩnh viễn &amp; đẩy vào app Locket! Vuốt tắt mở lại app Locket là thấy ngay.</span>';}
    else msg.innerHTML='<span style="color:#F87171">Lỗi: '+ccEsc(d&&d.error||'không đẩy được')+'</span>';
  }catch(e){msg.innerHTML='<span style="color:#F87171">Lỗi mạng: '+ccEsc(e.message)+'</span>';}
  finally{if(btn)btn.disabled=false;}
}
async function saveBatchCustomCaps(){
  const msg=document.getElementById('ccMsg');
  const btn=document.querySelector('#ccTabBatch button.primary');
  const raw=(document.getElementById('ccBatchText')?.value||'');
  const defEmoji=(document.getElementById('ccEmoji')?.value||'').trim()||'✨';
  const bg=[document.getElementById('ccBg1')?.value||'#FFF3B8',document.getElementById('ccBg2')?.value||'#FFE58F'];
  const tc=(document.getElementById('ccTc')?.value||'#3D2921')+'FF';
  const bgImage=(document.getElementById('ccBgImage')?.value||'').trim()||undefined;
  const fx=ccPreviewFx||undefined;
  const lines=raw.split(String.fromCharCode(10)).map((s)=>s.trim()).filter(Boolean);
  if(!lines.length){msg.innerHTML='<span style="color:#F87171">Hãy nhập ít nhất 1 dòng caption trước nhé.</span>';return;}
  const items=lines.slice(0,60).map((line)=>{
    const idx=line.indexOf('|');
    if(idx>0&&idx<=10){return {emoji:line.slice(0,idx).trim()||defEmoji,text:line.slice(idx+1).trim(),bg,tc,fx,bgImage};}
    return {emoji:defEmoji,text:line,bg,tc,fx,bgImage};
  }).filter((x)=>x.text);
  msg.innerHTML='<span style="color:#FBBF24">⏳ Đang lưu '+items.length+' caption lên Cloud &amp; Locket...</span>';
  if(btn)btn.disabled=true;
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'batch_upsert',items,onlyCustom:Boolean(document.getElementById('ccOnlyCustom')?.checked)})});
    const txt=await r.text();
    let d=null;try{d=JSON.parse(txt);}catch(_){d={ok:false,error:'HTTP '+r.status};}
    if(d&&d.ok){
      ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();
      document.getElementById('ccBatchText').value='';
      msg.innerHTML='<span style="color:#34D399">✅ Đã thêm '+items.length+' caption &amp; sao lưu vĩnh viễn! Vuốt tắt mở lại Locket để nhận.</span>';
    }else msg.innerHTML='<span style="color:#F87171">Lỗi: '+ccEsc(d&&d.error||'không đẩy được')+'</span>';
  }catch(e){msg.innerHTML='<span style="color:#F87171">Lỗi mạng: '+ccEsc(e.message)+'</span>';}
  finally{if(btn)btn.disabled=false;}
}
async function delCustomCap(id){
  const msg=document.getElementById('ccMsg');
  try{
    const r=await fetch(ccEndpoint('?id='+encodeURIComponent(id)),{method:'DELETE'});
    const d=await r.json();
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();msg.innerHTML='<span style="color:#34D399">✓ Đã xóa khỏi danh sách Locket.</span>';}
  }catch(_){}
}
async function toggleHidePreset(id,hide){
  const msg=document.getElementById('ccMsg');
  msg.textContent=hide?'⏳ Đang xóa mẫu khỏi Locket...':'⏳ Đang khôi phục mẫu...';
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:hide?'hide_preset':'unhide_preset',id})});
    const d=await r.json();
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();msg.innerHTML=hide?'<span style="color:#34D399">✓ Đã xóa mẫu này khỏi app Locket (tổng còn '+document.getElementById('ccTotalCount').textContent+' mẫu).</span>':'<span style="color:#34D399">✓ Đã khôi phục mẫu này vào app Locket.</span>';}
  }catch(e){msg.innerHTML='<span style="color:#F87171">Lỗi mạng: '+ccEsc(e.message)+'</span>';}
}
async function unhideAllPresets(){
  const msg=document.getElementById('ccMsg');
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'unhide_all'})});
    const d=await r.json();
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();msg.innerHTML='<span style="color:#34D399">✓ Đã khôi phục đủ 216 mẫu mặc định.</span>';}
  }catch(_){}
}
async function clearCustomCaps(){
  if(!(ccState.items||[]).length)return;
  const msg=document.getElementById('ccMsg');
  try{
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'clear_custom'})});
    const d=await r.json();
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();msg.innerHTML='<span style="color:#34D399">✓ Đã xóa toàn bộ danh sách caption tự tạo.</span>';}
  }catch(_){}
}
function exportCustomCaps(){
  const payload={version:1,exportedAt:new Date().toISOString(),onlyCustom:Boolean(ccState.onlyCustom),items:ccState.items||[],overrides:ccState.overrides||{},hiddenIds:ccState.hiddenIds||[]};
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='locketgold-captions-backup.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1500);
  const msg=document.getElementById('ccMsg');
  if(msg)msg.innerHTML='<span style="color:#34D399">💾 Đã tải file backup vĩnh viễn về máy (locketgold-captions-backup.json).</span>';
}
async function importCustomCapsFile(inp){
  const f=inp&&inp.files&&inp.files[0];
  if(!f)return;
  const msg=document.getElementById('ccMsg');
  try{
    const obj=JSON.parse(await f.text());
    if(!obj||typeof obj!=='object'||(!Array.isArray(obj.items)&&typeof obj.overrides!=='object')){
      msg.innerHTML='<span style="color:#F87171">File backup không hợp lệ.</span>';
      return;
    }
    msg.innerHTML='<span style="color:#FBBF24">⏳ Đang khôi phục từ file backup...</span>';
    const r=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'replace_all',forceEmpty:true,items:obj.items||[],overrides:obj.overrides||{},hiddenIds:obj.hiddenIds||[],onlyCustom:Boolean(obj.onlyCustom)})});
    const d=await r.json();
    if(d&&d.ok){ccState=d;saveLocalCc(d);renderCcList();renderPresetCaps();msg.innerHTML='<span style="color:#34D399">✅ Đã khôi phục '+((d.items||[]).length)+' caption tự tạo lên Cloud &amp; app Locket!</span>';}
    else msg.innerHTML='<span style="color:#F87171">Lỗi khôi phục: '+ccEsc(d&&d.error||'không rõ')+'</span>';
  }catch(e){msg.innerHTML='<span style="color:#F87171">Lỗi đọc file: '+ccEsc(e.message)+'</span>';}
  finally{inp.value='';}
}
(async function initCustomCaps(){
  updateCcPreview();
  try{
    const [rCap, rPre]=await Promise.all([
      fetch(ccEndpoint(''),{cache:'no-store'}).then(r=>r.json()).catch(()=>null),
      fetch('/lg-assets/real/captions.json').then(r=>r.json()).catch(()=>null),
    ]);
    if(rPre&&Array.isArray(rPre.captions)){ccPresets=rPre.captions;}
    if(rCap&&rCap.ok){
      const loc=loadLocalCc();
      const srvEmpty=(!rCap.items||!rCap.items.length)&&(!rCap.overrides||!Object.keys(rCap.overrides).length)&&(!rCap.hiddenIds||!rCap.hiddenIds.length)&&!rCap.onlyCustom;
      const locHas=loc&&((loc.items&&loc.items.length)||Object.keys(loc.overrides||{}).length||(loc.hiddenIds&&loc.hiddenIds.length)||loc.onlyCustom);
      if(srvEmpty&&locHas){
        const r2=await fetch(ccEndpoint(''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'replace_all',items:loc.items||[],overrides:loc.overrides||{},hiddenIds:loc.hiddenIds||[],onlyCustom:Boolean(loc.onlyCustom)})}).then(r=>r.json()).catch(()=>null);
        ccState=(r2&&r2.ok)?r2:rCap;
        document.getElementById('ccMsg').innerHTML='<span style="color:#065F46">✓ Đã tự khôi phục '+((ccState.items||[]).length)+' caption tự chỉnh lên server.</span>';
      }else{ccState=rCap;saveLocalCc(rCap);}
    }
    renderCcList();renderPresetCaps();
  }catch(_){}
})();`;
}

function renderMyCaptionsPage({ defaultRenderHost = '', defaultTunnelHost = '' }) {
  const effectiveTunnel = defaultTunnelHost || defaultRenderHost || '';
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#05080F">
<title>Locket Gold · Studio Tự Tạo Caption Riêng</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@500;600;700;800&family=JetBrains+Mono:wght@600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet">
<style>${GOLD_SHARED_CSS}</style></head><body>
${renderGoldShellHeader('mycap')}
<div class="wrap">
  <section class="hero" style="margin-bottom:18px;padding:24px">
    <div style="display:flex;flex-wrap:wrap;gap:8px;">
      <span class="pill pill-green">✦ Tự tạo tối đa 60 câu · Đồng bộ Gist + AWS VPS 24/7</span>
      <span class="pill pill-gold">◇ Tùy chọn ẩn 216 mẫu mặc định</span>
    </div>
    <h1 style="font-size:clamp(22px,3.8vw,32px)">Studio <span class="hl">Tự Tạo Caption</span> Riêng Cho Locket</h1>
    <p class="sub" style="margin-bottom:0">Tự nhập caption theo ý bạn (thêm từng câu hoặc dán hàng loạt nhiều dòng), chọn emoji &amp; màu gradient tùy thích rồi đẩy thẳng vào app Locket. Mọi dữ liệu tự động lưu trên GitHub Gist + AWS VPS và cho phép tải/nhập file backup <code>.json</code>.</p>
  </section>
  ${renderCustomCaptionStudioBlock({ standalone: true })}
</div>
${renderGoldBottomNav('mycap')}
<script>
const DEFAULT_RENDER_HOST=${JSON.stringify(effectiveTunnel)};
${renderCustomCaptionScript()}
</script></body></html>`;
}

// ===================== NATIVE 1-PAGE 2-CARD UI (/ & /gold — MIDNIGHT OBSIDIAN x CHAMPAGNE GOLD) =====================
function renderGoldPage({ origin, defaultMitmIp, defaultMitmIpv6, defaultRenderHost = '', defaultTunnelHost = '', ca, assets, savedUser, activeNav = 'gold', includeRuntimeMarker = false }) {
  const effectiveTunnel = defaultTunnelHost || defaultRenderHost || '';
  const hasIpv4 = Boolean(defaultMitmIp && !isPrivateIpv4(defaultMitmIp));
  const netLabel = hasIpv4
    ? `AWS IPv4 ${defaultMitmIp}${defaultMitmIpv6 ? ' + IPv6' : ''}`
    : (defaultMitmIpv6 ? 'Cloud Fly.io IPv6' : (effectiveTunnel ? 'Tunnel DoH' : 'Local MITM'));
  const prefillUser = savedUser && savedUser !== DEFAULT_GOLD_USER ? savedUser : '';
  const inAppTotal = Number(assets?.frames || 259);
  const inAppFourcut = Number(assets?.fourcut || 162);
  const inAppSingle = Number(assets?.single || 50);
  const inAppMulti = Math.max(0, inAppTotal - inAppFourcut - inAppSingle);
  const inAppStickers = Number(assets?.stickers || 34);

  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#05080F">
<title>Locket Gold · 2 Phiên Bản Chính Chủ &amp; Full 60s Studio (0đ)</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@500;600;700;800&family=JetBrains+Mono:wght@600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet">
<style>${GOLD_SHARED_CSS}</style></head><body>
${renderGoldShellHeader(activeNav)}

<div class="wrap">
  <section class="hero">
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <span class="pill pill-green">● ${hasIpv4 ? `AWS Singapore ${xmlEsc(defaultMitmIp)} · Online 24/7` : 'Cloud Server Ready'}</span>
      <span class="pill pill-gold">✦ Miễn phí 0 đ · Không cần App thứ 3 (Shadowrocket / 3105)</span>
      <span class="pill pill-cyan">↺ Chạy Wi‑Fi IPv4 &amp; 4G/5G</span>
    </div>
    <h1>Nâng Cấp <span class="hl">Locket Gold</span> — Chọn Đúng Bản Bạn Cần</h1>
    <p class="sub">Hệ thống chia rõ <b>2 phiên bản hoạt động thật</b> trên máy chủ <code>${xmlEsc(defaultMitmIp || 'Cloud')}</code>: chọn <b>Gói Chính Chủ (Chuẩn 3s nhẹ máy)</b> hoặc <b>Gói 60s + Full Features</b>. Chỉ cần nhập <b>@username</b> công khai — không hỏi mật khẩu, không OTP, không đụng iCloud.</p>

    <div class="activator" id="activatorBox">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
        <div style="font-size:13px;font-weight:700;color:#fff">⚡ Bước 1 · Nhập <b>@username Locket</b> để tạo hồ sơ cài đặt iPhone</div>
        <div id="planActiveBadge" class="pill pill-gold">Đang chọn: 02 · Locket Gold 60s + Full Features</div>
      </div>
      <div class="act-row">
        <input id="u" placeholder="Nhập @username hoặc link locket.cam (vd: panhtuan)" value="${xmlEsc(prefillUser)}" autocomplete="off" onkeydown="if(event.key==='Enter')go()">
        <button class="primary" id="b" onclick="go()">⇩ TẢI HỒ SƠ GOLD + FULL 60S (.mobileconfig)</button>
      </div>
      <input type="hidden" id="selectedPlan" value="full">
      <div id="out"></div>
      <details style="margin-top:10px">
        <summary style="cursor:pointer;font-size:12px;color:var(--muted);font-weight:700">Tùy chọn kỹ thuật nâng cao (mặc định tự động Cloud DoH)</summary>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:8px">
          <div>
            <label for="ip" style="margin-top:4px">IP máy chủ MITM</label>
            <input id="ip" placeholder="Tự động Cloud" value="${xmlEsc(defaultMitmIp)}" autocomplete="off">
          </div>
          <div>
            <label for="dm" style="margin-top:4px">Chế độ DNS (.mobileconfig)</label>
            <select id="dm">
              <option value="vercel" selected>Cloud DoH — Theo dõi &amp; điều phối qua Vercel (Khuyên dùng)</option>
              <option value="mitm">Direct MITM DoH (Kết nối thẳng IP ${xmlEsc(defaultMitmIp || 'VPS')})</option>
            </select>
          </div>
        </div>
      </details>
    </div>

    <div class="plans-grid" id="plansGrid">
      <!-- CARD 1: LOCKET GOLD CHINH CHU (TIEU CHUAN) -->
      <article class="plan-card plan-std" id="cardPlanStandard" onclick="selectPlan('standard', false)">
        <div>
          <div class="plan-head">
            <div>
              <span class="pill pill-cyan">01 · BẢN TIÊU CHUẨN</span>
              <h2 style="margin-top:10px">Locket Gold Chính Chủ</h2>
            </div>
            <span class="pill">Nhẹ máy · Gốc Apple</span>
          </div>
          <p style="margin:4px 0 0;font-size:13px;color:var(--muted);line-height:1.55">Mở khóa trọn bộ quyền Locket Gold chính thức cho tài khoản, giữ nguyên camera quay 3 giây &amp; up ảnh chuẩn mặc định của app (không qua FFmpeg).</p>
          <div class="plan-price-row">
            <span class="plan-price" style="color:var(--cyan-hi)">0 đ</span>
            <span class="plan-subprice">Miễn phí · Không giới hạn Username &amp; Thiết bị</span>
          </div>
          <ul class="feat-list">
            <li><span class="chk chk-cyan">✓</span><span><b>Không cần App thứ 3</b> (Không cần Shadowrocket / 3105 — chỉ cài 1 hồ sơ DNS)</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Quay video chuẩn 3 giây gốc</b> &amp; <b>up ảnh từ thư viện</b> (giữ nguyên mặc định app, không can thiệp video 60s)</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Huy hiệu Locket Gold</b> chính thức trên hồ sơ (hỗ trợ bật/tắt tùy ý)</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Đổi Icon app &amp; Theme Locket</b> độc quyền trong cài đặt</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Xem ai đã xem Locket</b> (<code>moment_views_v2</code>) &amp; thông báo lượt xem</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Mở giới hạn kết bạn</b> (<code>max_friends_count: 9999</code>) &amp; chế độ Bạn thân / Streak</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>Xóa quảng cáo lịch sử</b> &amp; hỗ trợ gửi <b>caption dài / mặc định</b> của app</span></li>
            <li><span class="chk chk-cyan">✓</span><span><b>An toàn tuyệt đối</b> — kích hoạt lại miễn phí bất cứ lúc nào trên web</span></li>
          </ul>
        </div>
        <button type="button" class="plan-btn plan-btn-std" onclick="event.stopPropagation();selectPlan('standard', true)">CHỌN &amp; CÀI GÓI CHÍNH CHỦ (0Đ)</button>
      </article>

      <!-- CARD 2: LOCKET GOLD 60S + FULL FEATURES -->
      <article class="plan-card plan-full selected" id="cardPlanFull" onclick="selectPlan('full', false)">
        <div>
          <div class="plan-head">
            <div>
              <span class="pill pill-gold">02 · ★ KHUYÊN DÙNG · FULL FEATURES</span>
              <h2 style="margin-top:10px">Locket Gold 60s + Full Studio</h2>
            </div>
            <span class="pill pill-green">AWS 24/7</span>
          </div>
          <p style="margin:4px 0 0;font-size:13px;color:var(--muted);line-height:1.55">Mở khóa toàn bộ sức mạnh máy chủ riêng: quay &amp; đăng video 60 giây có tiếng chuẩn qua FFmpeg, 259 khung Photobooth + bộ lọc trong app, 216+ caption &amp; vá nhạc Spotify.</p>
          <div class="plan-price-row">
            <span class="plan-price" style="color:var(--gold-hi)">0 đ</span>
            <span class="plan-subprice">Miễn phí · Máy chủ AWS Singapore ${xmlEsc(defaultMitmIp || '24/7')}</span>
          </div>
          <ul class="feat-list">
            <li><span class="chk chk-gold">✓</span><span><b>Bao gồm 100% quyền của Gói Chính Chủ</b> (Huy hiệu Gold, Icon, Theme, Views, Bạn bè 9999, Ẩn ads)</span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Quay &amp; Up video từ thư viện tối đa 60 giây</b> (chuẩn hóa <code>4.5 Mbps · 60 FPS</code>, hỗ trợ Ultrawide)</span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Mic &amp; Âm thanh chuẩn H.264 + AAC</b> — FFmpeg server tự chuẩn hóa &amp; kích âm, <b>máy không cài chứng chỉ vẫn nghe rõ</b></span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Photobooth &amp; Khung ảnh ngay trong camera app</b>: <b>${inAppTotal} khung</b> (${inAppFourcut} khung 4-Cut · ${inAppSingle} khung đơn · ${inAppMulti} multicut) + <b>${inAppStickers} Sticker</b></span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Mở khóa bộ lọc Camera &amp; AI Looks có sẵn</b> từ server (<code>/getFilters</code> mở khóa trực tiếp + fallback khi bị chặn)</span></li>
            <li><span class="chk chk-gold">✓</span><span><b>216 mẫu Caption (18 chủ đề) + Studio Tự Tạo tới 60 câu</b>: chỉnh màu/hiệu ứng, ẩn 216 mẫu sẵn, sao lưu Gist + VPS + file <code>.json</code></span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Tự động vá link nghe thử nhạc Spotify</b> trong caption (Spotify Embed + iTunes Search)</span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Full Web Studio 0đ</b>: <b>237</b> khung Photobooth (<b>9</b> bộ sưu tập · <b>21</b> bố cục · <b>24</b> chế độ · <b>42</b> bộ lọc), <b>210</b> Sticker, <b>84</b> Widget Frame</span></li>
            <li><span class="chk chk-gold">✓</span><span><b>Máy chủ AWS IPv4 <code>${xmlEsc(defaultMitmIp || 'Cloud')}</code> chạy 24/7</b> — dùng mượt mọi Wi‑Fi &amp; 4G/5G (kèm tùy chọn Karing/sing-box)</span></li>
          </ul>
        </div>
        <button type="button" class="plan-btn plan-btn-full" onclick="event.stopPropagation();selectPlan('full', true)">CHỌN &amp; CÀI GÓI FULL 60S (0Đ)</button>
      </article>
    </div>

    <div class="grid">
      <div class="card">
        <h2>📖 Hướng dẫn cài iPhone trong 4 bước (30 giây)</h2>
        <div class="steps" style="margin-top:10px">
          <b>Bước 1:</b> Mở trang này bằng <b>Safari</b> trên iPhone → chọn 1 trong 2 gói ở trên, nhập <code>@username</code> → bấm tải → chọn <b>Cho phép</b>.<br>
          <b>Bước 2:</b> Vào <b>Cài đặt → Đã tải về hồ sơ → Cài đặt</b> (nếu từng cài hồ sơ cũ thì hồ sơ mới tự ghi đè).<br>
          <b>Bước 3 (Bắt buộc):</b> Vào <b>Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận</b> → gạt bật <b>LocketGold Root CA</b>.<br>
          <b>Bước 4:</b> Tắt <b>VPN / 1.1.1.1 WARP / Private Relay (Chuyển tiếp bảo mật iCloud)</b> rồi vuốt tắt hẳn app <b>Locket</b> và mở lại!
        </div>
        <div class="meta-tags">
          <span class="mtag">CA: ${xmlEsc(ca.sha256)}</span>
          <span class="mtag">Server: ${xmlEsc(netLabel)}</span>
          <span class="mtag">In-App: ${inAppTotal} khung · ${inAppStickers} sticker</span>
        </div>
      </div>

      <div class="card">
        <h2>🩺 Kiểm tra máy &amp; Trạng thái Server</h2>
        <div id="netDiag" class="steps" style="margin-top:10px">
          <div id="diagStatus">⏳ Đang kiểm tra mạng (IPv4/IPv6) &amp; server AWS...</div>
          <div id="diagDetails" style="margin-top:6px;font-size:12px;color:var(--muted)"></div>
          <button type="button" onclick="checkPhoneReady(true)" style="margin-top:12px;width:100%;height:42px;border-radius:12px;border:1px solid var(--border-strong);background:var(--surface-2);color:#fff;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit">🩺 KIỂM TRA MÁY ĐÃ TIN CẬY CA &amp; THÔNG GOLD CHƯA</button>
        </div>
      </div>
    </div>

    ${renderCustomCaptionStudioBlock({ standalone: false })}

    <div class="studio-grid">
      <a class="studio-tile" href="/my-captions" style="border-color:rgba(245,158,11,.35)"><b>✍️ Tự tạo Caption riêng</b><span>Tối đa 60 câu · Backup vĩnh viễn</span></a>
      <a class="studio-tile" href="/photobooth"><b>📸 Photobooth Studio</b><span>237 khung · 24 chế độ · 42 bộ lọc</span></a>
      <a class="studio-tile" href="/caption"><b>🎨 216 Mẫu Caption</b><span>18 chủ đề &amp; tải ảnh PNG</span></a>
      <a class="studio-tile" href="/stickers"><b>🎀 Sticker Shop</b><span>210 mẫu sticker trên web</span></a>
      <a class="studio-tile" href="/widget"><b>🧩 Widget Frame</b><span>84 mẫu khung Widget</span></a>
      <a class="studio-tile" href="/customize"><b>🖌️ Tùy chỉnh khung</b><span>Tạo khung &amp; phối màu riêng</span></a>
    </div>

    <details class="card" id="renderModeCard" style="margin-top:18px;padding:18px 22px">
      <summary style="cursor:pointer;font-size:14.5px;font-weight:800;color:#fff;display:flex;align-items:center;justify-content:space-between;gap:8px;list-style:none">
        <span>🌐 Tùy chọn dự phòng: Karing / sing-box (Chia luồng tiết kiệm Data)</span>
        <span class="pill">Mở rộng ▾</span>
      </summary>
      <p style="margin:10px 0;font-size:13px;color:var(--muted);line-height:1.6">
        Lưu ý: Hồ sơ DNS <code>.mobileconfig</code> ở trên đã chạy thẳng qua <b>AWS IPv4 <code>${xmlEsc(defaultMitmIp || '')}</code></b> trên cả Wi‑Fi lẫn 4G mà <b>không cần Karing</b>. Chỉ dùng mục dưới đây nếu bạn muốn cấu hình chia luồng qua Render/Fly tunnel.
      </p>
      <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center">
        <input id="rh" placeholder="Mặc định: locketgold-mitm-vn.fly.dev (hoặc dán .onrender.com)" value="${xmlEsc(effectiveTunnel)}" oninput="saveRenderHost()" autocomplete="off">
        <button type="button" onclick="wakeRenderNow()" style="height:48px;padding:0 14px;border-radius:14px;border:1px solid var(--border-strong);background:var(--bg);color:#fff;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;font-family:inherit">⚡ Ping Server</button>
      </div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12.5px;cursor:pointer">
        <input id="rhLite" type="checkbox" style="width:18px;height:18px;margin:0;accent-color:#10B981" onchange="syncRenderLinks()">
        <span>Chế độ tiết kiệm băng thông (bỏ trung chuyển video Firebase, giữ Gold + Caption + Photobooth)</span>
      </label>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:12px">
        <a class="dl-btn" style="margin-top:0;background:linear-gradient(135deg,#D97706,#F59E0B);border-color:rgba(245,158,11,.5)" href="/profile/ca.mobileconfig">1. Cài Chứng chỉ CA (Chỉ CA)</a>
        <a id="btnKaring" class="dl-btn" style="margin-top:0" href="#" onclick="return openTunnelApp('karing')">2A. Mở Karing (1 chạm)</a>
        <a id="btnSingbox" class="dl-btn" style="margin-top:0;background:linear-gradient(135deg,#2563EB,#38BDF8);border-color:rgba(56,189,248,.45)" href="#" onclick="return openTunnelApp('singbox')">2B. Mở sing-box (1 chạm)</a>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        <button type="button" onclick="copyRenderConfig('clash')" style="flex:1 1 180px;height:40px;border-radius:12px;border:1px solid var(--border-strong);background:var(--bg);color:var(--ink-soft);font-weight:700;font-size:12.5px;cursor:pointer;font-family:inherit">📋 Copy Link Karing (Clash YAML)</button>
        <button type="button" onclick="copyRenderConfig('vless')" style="flex:1 1 180px;height:40px;border-radius:12px;border:1px solid var(--border-strong);background:var(--bg);color:var(--ink-soft);font-weight:700;font-size:12.5px;cursor:pointer;font-family:inherit">📋 Copy URI VLESS</button>
      </div>
      <div id="rhMsg" style="margin-top:8px;font-size:12.5px;font-weight:700"></div>
    </details>
  </section>
</div>

${renderGoldBottomNav(activeNav)}

<script${includeRuntimeMarker ? ' id="lg-cloud-runtime"' : ''}>
const DEFAULT_RENDER_HOST=${JSON.stringify(effectiveTunnel)};
function selectPlan(plan, triggerDownload){
  const p = (plan==='standard') ? 'standard' : 'full';
  const inp = document.getElementById('selectedPlan');
  if(inp) inp.value = p;
  document.getElementById('cardPlanStandard')?.classList.toggle('selected', p==='standard');
  document.getElementById('cardPlanFull')?.classList.toggle('selected', p==='full');
  const badge = document.getElementById('planActiveBadge');
  const btn = document.getElementById('b');
  if(badge){
    badge.className = 'pill ' + (p==='standard' ? 'pill-cyan' : 'pill-gold');
    badge.textContent = p==='standard'
      ? 'Đang chọn: 01 · Locket Gold Chính Chủ (Tiêu chuẩn 3s)'
      : 'Đang chọn: 02 · Locket Gold 60s + Full Studio';
  }
  if(btn && !btn.disabled){
    btn.textContent = p==='standard'
      ? '⇩ TẢI HỒ SƠ CHÍNH CHỦ · TIÊU CHUẨN (.mobileconfig)'
      : '⇩ TẢI HỒ SƠ GOLD + FULL 60S (.mobileconfig)';
  }
  if(triggerDownload){
    const uVal = (document.getElementById('u')?.value||'').trim();
    if(uVal){ go(); }
    else{
      const box=document.getElementById('u');
      if(box){ box.focus(); box.scrollIntoView({behavior:'smooth',block:'center'}); }
      const out=document.getElementById('out');
      if(out) out.innerHTML='<div class="ok-box" style="border-color:rgba(245,158,11,.4);color:#FDE68A;background:rgba(245,158,11,.1)">✓ Đã chọn <b>'+(p==='standard'?'Gói 01 · Locket Gold Chính Chủ':'Gói 02 · Locket Gold 60s + Full Studio')+'</b> — hãy nhập @username vào ô phía trên rồi bấm Tải nhé!</div>';
    }
  } else {
    const out=document.getElementById('out');
    if(out && out.textContent.includes('Đã chọn Gói')) out.innerHTML='';
  }
}
function cleanRh(s){
  return String(s||'').trim().replace(/^https?:\\/\\//i,'').split(/[/?#]/)[0].split(':')[0].toLowerCase();
}
function getRh(){
  const el=document.getElementById('rh');
  const v=cleanRh(el?el.value:'')||DEFAULT_RENDER_HOST;
  if(!v)return '';
  return v;
}
function saveRenderHost(){
  const el=document.getElementById('rh');
  const v=cleanRh(el?el.value:'');
  try{
    if(v) localStorage.setItem('lg_render_host',v);
    else localStorage.removeItem('lg_render_host');
  }catch(_){}
  syncRenderLinks();
}
function isLiteMode(){ const c=document.getElementById('rhLite'); return Boolean(c && c.checked); }
function syncRenderLinks(){
  const rh=getRh();
  const q=rh?('?host='+encodeURIComponent(rh)+(isLiteMode()?'&lite=1':'')):'';
  const kEl=document.getElementById('btnKaring'), sEl=document.getElementById('btnSingbox');
  if(!rh){
    if(kEl) kEl.href='#';
    if(sEl) sEl.href='#';
    return;
  }
  const baseOrigin=window.location.origin;
  const clashUrl=baseOrigin+'/sub/clash'+q;
  const sbUrl=baseOrigin+'/sub/singbox'+q;
  if(kEl) kEl.href='karing://install-config?url='+encodeURIComponent(clashUrl)+'&name=LocketGold';
  if(sEl) sEl.href='sing-box://import-remote-profile?url='+encodeURIComponent(sbUrl)+'#LocketGold';
}
function openTunnelApp(app){
  const rh=getRh(), msg=document.getElementById('rhMsg');
  if(!rh){
    if(msg) msg.innerHTML='<span style="color:#B91C1C">⚠️ Hãy dán domain Render (vd: locketgold-mitm.onrender.com) vào ô phía trên trước nhé!</span>';
    return false;
  }
  syncRenderLinks();
  if(msg) msg.innerHTML='<span style="color:#065F46">✓ Đang mở <b>'+app+'</b> để nhập cấu hình <b>'+rh+'</b>...</span>';
  return true;
}
async function copyRenderConfig(kind){
  const rh=getRh(), msg=document.getElementById('rhMsg');
  if(!rh){
    if(msg) msg.innerHTML='<span style="color:#B91C1C">⚠️ Hãy nhập domain Render trước khi copy!</span>';
    return;
  }
  const q='?host='+encodeURIComponent(rh)+(isLiteMode()?'&lite=1':'');
  const txt = kind==='vless'
    ? await fetch('/sub/vless?host='+encodeURIComponent(rh)).then(r=>r.text())
    : (window.location.origin+'/sub/clash'+q);
  try{
    await navigator.clipboard.writeText(txt);
    if(msg) msg.innerHTML='<span style="color:#065F46">✓ Đã copy '+(kind==='vless'?'link VLESS cho V2Box/Streisand':'link Clash YAML cho Karing')+'!</span>';
  }catch(_){
    if(msg) msg.innerHTML='<span style="color:#92400E">Copy thủ công: <code>'+txt+'</code></span>';
  }
}
async function wakeRenderNow(){
  const rh=getRh(), msg=document.getElementById('rhMsg');
  if(!rh){
    if(msg) msg.innerHTML='<span style="color:#B91C1C">⚠️ Nhập domain Render trước rồi bấm đánh thức.</span>';
    return;
  }
  if(msg) msg.innerHTML='⏳ Đang đánh thức Render (nếu mới ngủ sẽ mất ~30–50s)...';
  const r=await fetch('/api/wake?render='+encodeURIComponent(rh),{cache:'no-store'}).then(x=>x.json()).catch(()=>({ok:false}));
  const ok=(r.render && r.render.ok) || r.ok;
  if(msg) msg.innerHTML=ok
    ? '<span style="color:#065F46">✅ Render <b>'+rh+'</b> đang online!</span>'
    : '<span style="color:#B45309">⚠️ Chưa thấy Render phản hồi — đợi ~30s rồi bấm lại.</span>';
}
try{
  const savedRh=localStorage.getItem('lg_render_host');
  const el=document.getElementById('rh');
  if(el && !el.value && savedRh) el.value=savedRh;
}catch(_){}
syncRenderLinks();

${renderCustomCaptionScript()}
async function go(){
  const raw=document.getElementById('u').value.trim();
  const u=raw.replace(/^https?:\\/\\/(www\\.)?locket\\.(cam|camera|com)\\//i,'').split(/[?#]/)[0].replace(/^\\/+|\\/+$/g,'').replace(/^@/,'');
  const plan=(document.getElementById('selectedPlan')?.value==='standard')?'standard':'full';
  const ipEl=document.getElementById('ip');
  const dmEl=document.getElementById('dm');
  const ip=ipEl?ipEl.value.trim():'';
  const dm=dmEl?dmEl.value:'vercel';
  const b=document.getElementById('b'), out=document.getElementById('out');
  const labelIdle = plan==='standard' ? '⇩ TẢI HỒ SƠ CHÍNH CHỦ · TIÊU CHUẨN (.mobileconfig)' : '⇩ TẢI HỒ SƠ GOLD + FULL 60S (.mobileconfig)';
  if(!/^[A-Za-z0-9._-]{2,36}$/.test(u)){
    out.innerHTML='<div class="err-box">Username không hợp lệ (2–36 ký tự chữ, số, ., _, -).</div>';
    return;
  }
  b.disabled=true; b.textContent='Đang tạo hồ sơ cho @'+u+'...'; out.innerHTML='';
  try{
    const r=await fetch('/api/profile',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:u,mitm_ip:ip,doh_mode:dm,plan})
    });
    const d=await r.json();
    if(!d.success){ out.innerHTML='<div class="err-box">'+(d.msg||'Lỗi tạo hồ sơ')+'</div>'; return; }
    try{
      localStorage.setItem('lg_gold_user',d.username);
      document.cookie='lg_gold_user='+encodeURIComponent(d.username)+'; Path=/; Max-Age=31536000; SameSite=Lax';
    }catch(_){}
    const planText = d.plan==='standard' ? 'Gói Chính Chủ (Tiêu chuẩn 3s)' : 'Gói 60s + Full Features';
    const av=d.avatar?'<img src="'+d.avatar+'" style="width:44px;height:44px;border-radius:50%;object-fit:cover;border:2px solid #F59E0B;flex-shrink:0;">':'';
    out.innerHTML='<div class="ok-box" style="display:flex;align-items:center;gap:12px;">'+av+
      '<div>✓ Đã kích hoạt <b>'+planText+'</b> cho <b>@'+d.username+'</b>'+(d.uid?'<br><span style="font-size:11.5px;opacity:.8;">UID: '+d.uid+'</span>':'')+'</div></div>'+
      '<a class="dl-btn" href="'+d.profile_url+'">⇩ TẢI HỒ SƠ ('+planText.toUpperCase()+')</a>';
    window.location.href=d.profile_url;
  }catch(e){ out.innerHTML='<div class="err-box">Lỗi kết nối: '+e.message+'</div>'; }
  finally{ b.disabled=false; b.textContent=labelIdle; }
}

const HAS_SERVER_IPV4=${defaultMitmIp ? 'true' : 'false'};
async function probeUrl(url,ms){
  const c=new AbortController(); const t=setTimeout(()=>c.abort(),ms);
  try{ const r=await fetch(url,{signal:c.signal,cache:'no-store'}); return r.ok; }
  catch(_){ return false; }
  finally{ clearTimeout(t); }
}
function testMitmPingImg(){
  return new Promise((resolve)=>{
    const img=new Image(); let done=false;
    const fin=(ok)=>{ if(done)return; done=true; resolve(ok); };
    const timer=setTimeout(()=>fin(false),4500);
    img.onload=()=>{ clearTimeout(timer); fin(img.naturalWidth===1); };
    img.onerror=()=>{ clearTimeout(timer); fin(false); };
    img.src='https://api.locketcamera.com/lg-assets/ping.png?t='+Date.now();
  });
}
async function checkPhoneReady(interactive){
  const stEl=document.getElementById('diagStatus'), dtEl=document.getElementById('diagDetails');
  if(!stEl||!dtEl)return;
  if(interactive)stEl.innerHTML='⏳ Đang đánh thức server &amp; kiểm tra đường truyền Locket...';
  const [wakeOk, hasV6, hasV4] = await Promise.all([
    fetch('/api/wake',{cache:'no-store'}).then(r=>r.json()).catch(()=>({ok:false})),
    HAS_SERVER_IPV4 ? Promise.resolve(true) : probeUrl('https://api6.ipify.org?format=json',2500),
    probeUrl('https://api4.ipify.org?format=json',2500),
  ]);
  const lines=[];
  if(!HAS_SERVER_IPV4 && hasV4 && !hasV6){
    stEl.innerHTML='<span style="color:#FBBF24;font-weight:800">⚠️ Mạng Wi‑Fi này chỉ có IPv4 (như Hoang Se)!</span>';
    lines.push('• Hồ sơ DNS-over-HTTPS thuần (.mobileconfig) cần 4G/5G hoặc Wi‑Fi có IPv6.');
    lines.push('• Dùng mục <b>🌐 Tùy chọn dự phòng Karing / sing-box</b> bên dưới để chạy cả Wi‑Fi IPv4 lẫn 4G/5G.');
  } else if(!wakeOk || !wakeOk.ok){
    stEl.innerHTML='<span style="color:#FBBF24;font-weight:800">⚠️ Server MITM vừa khởi động lại</span>';
    lines.push('• Đã gửi lệnh kiểm tra server, vui lòng bấm kiểm tra lại sau 3 giây.');
  } else {
    stEl.innerHTML='<span style="color:#34D399;font-weight:800">✓ Mạng &amp; Server AWS đang Online'+(HAS_SERVER_IPV4?' (IPv4 + IPv6)':' (IPv6 OK)')+'</span>';
  }
  if(interactive){
    const caOk = await testMitmPingImg();
    if(caOk){
      stEl.innerHTML='<span style="color:#34D399;font-weight:800">✅ MÁY ĐÃ SẴN SÀNG LOCKET GOLD 100%!</span>';
      lines.push('• Đã thông DNS-over-HTTPS + đã bật Tin cậy <b>LocketGold Root CA</b> thành công.');
      lines.push('• Vuốt tắt hoàn toàn app <b>Locket</b> rồi mở lại để nhận Gold.');
    }else{
      stEl.innerHTML='<span style="color:#F87171;font-weight:800">❌ Máy chưa thông MITM hoặc thiếu Tin cậy CA</span>';
      lines.push('1) Vào <b>Cài đặt → Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận</b> → bật <b>LocketGold Root CA</b>.');
      lines.push('2) Tắt <b>VPN / 1.1.1.1 WARP</b> và tắt <b>Chuyển tiếp bảo mật iCloud (Private Relay)</b>.');
      if(!HAS_SERVER_IPV4 && !hasV6) lines.push('3) <b>Tắt Wi‑Fi → bật 4G/5G</b> rồi bấm nút kiểm tra này lại.');
    }
  } else {
    lines.push('• Bấm nút bên dưới sau khi cài hồ sơ + bật Tin cậy CA để test trực tiếp.');
  }
  dtEl.innerHTML=lines.join('<br>');
}
checkPhoneReady(false);
</script></body></html>`;
}

// ===================== REQUEST HELPERS =====================
async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (req.body && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body), 'utf8');
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function getOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

function resolveUrl(req) {
  let raw = req.url || '/';
  if (raw === '/api/index.mjs' || raw === '/api/index' || raw.startsWith('/api/index.mjs?')) {
    const hdr = req.headers['x-vercel-original-path'] || req.headers['x-matched-path'];
    if (hdr && hdr !== '/api/index.mjs') raw = String(hdr);
  }
  return new URL(raw, getOrigin(req));
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(buf.length),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(buf);
}

// ===================== MAIN VERCEL HANDLER =====================
export default async function handler(req, res) {
  try {
    const u = resolveUrl(req);
    const origin = getOrigin(req);
    const pathname = u.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const activeUser = getUnlockedUser(req);

    // 0) Admin Panel & Server-Side Auth API (/admin, /admin/login, /admin/logout, /api/admin/*)
    if (pathname === '/admin') {
      const adm = await verifyAdminCookie(req);
      if (!adm) {
        return sendHtml(res, 200, renderAdminLoginHtml(), { 'X-Robots-Tag': 'noindex, nofollow' });
      }
      const siteConfig = await getSiteConfig();
      const html = renderAdminPanelHtml({
        customCaptionHtml: renderCustomCaptionStudioBlock({ standalone: true }),
        customCaptionScript: renderCustomCaptionScript(),
        siteConfig,
        origin,
        defaultRenderHost: DEFAULT_RENDER_HOST,
        hasWebhookSecret: Boolean(process.env.LOCKETGOLD_WEBHOOK_SECRET || WEBHOOK_SECRET),
        sqlActive: usePg(),
      });
      return sendHtml(res, 200, html, { 'X-Robots-Tag': 'noindex, nofollow' });
    }
    if ((pathname === '/admin/login' || pathname === '/api/admin/login') && method === 'POST') {
      const rawIp = getClientIp(req);
      const isForm = pathname === '/admin/login';
      if (!checkRateLimit('adm_login', rawIp, 12, 5 * 60 * 1000)) {
        return isForm
          ? sendHtml(res, 429, renderAdminLoginHtml('Quá nhiều lần thử sai. Vui lòng đợi 5 phút.'), { 'X-Robots-Tag': 'noindex, nofollow' })
          : sendJson(res, 429, { ok: false, error: 'Quá nhiều lần thử sai. Đợi 5 phút nhé.' });
      }
      const body = await parseBodyAuto(req);
      const uIn = String(body.username || '').trim().toLowerCase();
      const pIn = String(body.password || '');
      const admAcc = uIn ? await getAdminAccount(uIn, getAdminSeedFallback()) : null;
      if (!admAcc || !timingSafeEqualStr(uIn, admAcc.username) || !checkAdminPassword(pIn, admAcc.passwordHash)) {
        return isForm
          ? sendHtml(res, 401, renderAdminLoginHtml('Sai tài khoản hoặc mật khẩu quản trị.'), { 'X-Robots-Tag': 'noindex, nofollow' })
          : sendJson(res, 401, { ok: false, error: 'Sai tài khoản hoặc mật khẩu' });
      }
      const tok = signAdminCookie(admAcc.username, admAcc.tokenVersion);
      await storeHashedSessionToken({ token: tok, subject: admAcc.username, typ: 'adm', ttlSec: 12 * 3600 });
      const cookieHdr = serializeCookie(req, 'lg_adm', tok, 12 * 3600);
      return isForm
        ? sendRedirect(res, '/admin', { 'Set-Cookie': cookieHdr })
        : sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr });
    }
    if ((pathname === '/admin/logout' || pathname === '/api/admin/logout') && method === 'POST') {
      const oldTok = secParseCookies(req).lg_adm || '';
      if (oldTok) await revokeStoredSessionToken(oldTok).catch(() => {});
      const cookieHdr = serializeCookie(req, 'lg_adm', '', 0);
      return pathname === '/admin/logout'
        ? sendRedirect(res, '/admin', { 'Set-Cookie': cookieHdr })
        : sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr });
    }
    if (pathname.startsWith('/api/admin/')) {
      const adm = await verifyAdminCookie(req);
      if (!adm) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const hosts = await getMitmHostsAuto();

      if (pathname === '/api/admin/users' && method === 'GET') {
        const [mitmResults, gistSt] = await Promise.all([
          hosts.length ? Promise.allSettled(hosts.map((h) => callMitmAdmin(h, 'GET', '/api/admin/users', null, 1800))) : Promise.resolve([]),
          vercelGistRead(),
        ]);
        const liveMitms = mitmResults
          .filter((x) => x.status === 'fulfilled' && x.value && x.value.status === 200 && x.value.json)
          .map((x) => x.value.json);
        if (liveMitms.length || gistSt) {
          const planLookup = { ...(gistSt?.userPlans || {}) };
          for (const m of liveMitms) {
            if (m.userPlans && typeof m.userPlans === 'object') Object.assign(planLookup, m.userPlans);
          }
          const mergedMap = new Map();
          for (const uItem of (Array.isArray(gistSt?.trackedUsers) ? gistSt.trackedUsers : [])) {
            if (uItem && uItem.key) mergedMap.set(uItem.key, { ...uItem, revoked: false });
          }
          for (const m of liveMitms) {
            for (const uItem of (Array.isArray(m.users) ? m.users : [])) {
              if (!uItem || !uItem.key) continue;
              const prev = mergedMap.get(uItem.key);
              mergedMap.set(uItem.key, prev && String(prev.lastSeen || '') > String(uItem.lastSeen || '') ? prev : uItem);
            }
          }
          const revMap = new Map();
          for (const rv of (Array.isArray(gistSt?.revoked) ? gistSt.revoked : [])) {
            if (rv && rv.id) revMap.set(rv.id, rv);
          }
          for (const m of liveMitms) {
            for (const rv of (Array.isArray(m.revoked) ? m.revoked : [])) {
              if (rv && rv.id) revMap.set(rv.id, rv);
            }
          }
          const revArr = [...revMap.values()];
          const nowTs = Date.now();
          const usersArr = [...mergedMap.values()]
            .map((uItem) => {
              const uname = String(uItem.username || '').toLowerCase();
              const resolvedPlan = (uname && planLookup[uname]) || (uItem.uid && planLookup[uItem.uid]) || uItem.plan || 'full';
              const lastMs = uItem.lastSeen ? Date.parse(uItem.lastSeen) : 0;
              return {
                ...uItem,
                plan: resolvedPlan === 'standard' ? 'standard' : 'full',
                lastSeenMsAgo: lastMs > 0 ? Math.max(0, nowTs - lastMs) : 9999999,
                revoked: matchesRevokedList(revArr, { uid: uItem.uid, username: uItem.username, ip: uItem.ip }),
              };
            })
            .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
          vercelRevokedCache.list = revArr;
          vercelRevokedCache.fetchedAt = Date.now();
          const primaryMitm = liveMitms[0] || {};
          return sendJson(res, 200, { ok: true, users: usersArr, revoked: revArr, stats: primaryMitm.stats, gist: primaryMitm.gist });
        }
        return sendJson(res, 502, { ok: false, error: 'MITM server unreachable' });
      }

      if ((pathname === '/api/admin/revoke' || pathname === '/api/admin/restore' || pathname === '/api/admin/unrevoke' || pathname === '/api/admin/delete-user') && method === 'POST') {
        const rawBody = await parseBodyAuto(req);
        const body = normalizeAdminTargetBody(rawBody);
        const isRevoke = pathname === '/api/admin/revoke';
        const isDelete = pathname === '/api/admin/delete-user';
        if (isRevoke && body.username && !body.uid) {
          try {
            const found = await lookupLocket(cleanUsernameInput(body.username) || body.username);
            if (found && found.uid) body.uid = found.uid;
          } catch { /* bo qua */ }
        }
        const sub = isRevoke ? '/api/admin/revoke' : (isDelete ? '/api/admin/delete-user' : '/api/admin/restore');
        const callResults = hosts.length ? await Promise.allSettled(hosts.map((h) => callMitmAdmin(h, 'POST', sub, body, 6500))) : [];
        const okRes = callResults.find((x) => x.status === 'fulfilled' && x.value && x.value.status === 200 && x.value.json)?.value;

        let finalRevoked = okRes && Array.isArray(okRes.json.revoked) ? okRes.json.revoked : null;
        await vercelGistUpdate((st) => {
          if (finalRevoked) {
            st.revoked = finalRevoked;
          } else {
            if (!Array.isArray(st.revoked)) st.revoked = [];
            const id = String(body.username || body.uid || body.ip || body.key || '').trim().toLowerCase();
            if (isRevoke && id) {
              st.revoked = st.revoked.filter((r) => String(r?.id || '').toLowerCase() !== id);
              st.revoked.push({ id, reason: String(body.reason || 'Admin revoked'), at: new Date().toISOString() });
            } else if (!isRevoke && id) {
              st.revoked = st.revoked.filter((r) => String(r?.id || '').toLowerCase() !== id);
            }
            finalRevoked = st.revoked;
          }
          if (isDelete) {
            const cKey = String(body.key || '').trim();
            const cUid = String(body.uid || '').trim();
            const cU = String(body.username || '').trim().replace(/^@/, '').toLowerCase();
            const cIp = String(body.ip || '').trim();
            st.trackedUsers = (Array.isArray(st.trackedUsers) ? st.trackedUsers : []).filter((uItem) => !(
              (cKey && uItem.key === cKey) || (cUid && uItem.uid === cUid) || (cU && uItem.username === cU) || (cIp && uItem.ip === cIp)
            ));
            if (st.userPlans && typeof st.userPlans === 'object') {
              for (const pk of [cKey, cUid, cU, cIp, cUid ? `uid:${cUid}` : '', cU ? `user:${cU}` : '', cIp ? `ip:${cIp}` : ''].filter(Boolean)) {
                delete st.userPlans[pk];
              }
            }
          }
        });
        if (finalRevoked) {
          vercelRevokedCache.list = finalRevoked;
          vercelRevokedCache.fetchedAt = Date.now();
          if (okRes && hosts.length) {
            await Promise.allSettled(hosts.map((h) => callMitmAdmin(h, 'POST', '/api/admin/revoked-replace', { revoked: finalRevoked }, 5000)));
          }
          return sendJson(res, 200, { ok: true, revoked: finalRevoked });
        }
        return sendJson(res, 502, { ok: false, error: 'Database / MITM unreachable' });
      }

      if (pathname === '/api/admin/user-plan' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const cleanTarget = String(body.target || body.username || '').trim().replace(/^@+/, '').toLowerCase();
        const plan = body.plan === 'standard' ? 'standard' : 'full';
        if (!cleanTarget) return sendJson(res, 400, { ok: false, error: 'Thiếu username hoặc đối tượng.' });
        await Promise.allSettled([
          dbUpdate((st) => {
            if (!st.userPlans || typeof st.userPlans !== 'object') st.userPlans = {};
            st.userPlans[cleanTarget] = plan;
            return st;
          }),
          ...hosts.map((h) => callMitmAdmin(h, 'POST', '/api/admin/user-plan', { target: cleanTarget, plan }, 5000)),
        ]);
        return sendJson(res, 200, { ok: true, target: cleanTarget, plan });
      }

      if (pathname === '/api/admin/orders' && method === 'GET') {
        const [{ orders, accountCount }, cfg] = await Promise.all([listAllOrdersAdmin(), getSiteConfig()]);
        let totalRevenue = 0;
        let paidCount = 0;
        let pendingCount = 0;
        for (const o of orders) {
          if (o.status === 'paid') {
            paidCount += 1;
            totalRevenue += Number(o.amount || 0);
          } else if (o.status === 'pending') {
            pendingCount += 1;
          }
        }
        return sendJson(res, 200, {
          ok: true,
          orders,
          stats: { totalRevenue, paidCount, pendingCount, accountCount },
          siteConfig: cfg,
        });
      }

      if (pathname === '/api/admin/accounts' && method === 'GET') {
        const [accounts, transactions] = await Promise.all([listCustomerAccounts(), listWalletTransactions('')]);
        return sendJson(res, 200, { ok: true, accounts, transactions });
      }

      if (pathname === '/api/admin/wallet-adjust' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const targetUser = normalizeAccountUsername(body.username);
        const rawAmt = Math.round(Number(body.amount || 0));
        const isDebit = body.mode === 'debit';
        if (!targetUser || !Number.isFinite(rawAmt) || rawAmt <= 0) {
          return sendJson(res, 400, { ok: false, error: 'Username hoặc số tiền không hợp lệ.' });
        }
        const adj = await adjustWalletBalance({
          username: targetUser,
          deltaAmount: isDebit ? -rawAmt : rawAmt,
          txType: isDebit ? 'admin_debit' : 'admin_credit',
          idempotencyKey: body.idempotencyKey || '',
          note: String(body.note || (isDebit ? 'Admin trừ tiền' : 'Admin cộng tiền')).trim(),
          createdBy: adm.u || 'admin',
        });
        if (!adj.ok) return sendJson(res, adj.code || 400, { ok: false, error: adj.error });
        return sendJson(res, 200, adj);
      }

      if (pathname === '/api/admin/password' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const newPw = String(body.newPassword || '');
        if (newPw.length < 6 || newPw.length > 128) {
          return sendJson(res, 400, { ok: false, error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
        }
        const nextHash = hashPassword(newPw);
        const resPw = await updateAdminPassword(adm.u || ADMIN_USER, nextHash);
        if (!resPw.ok) return sendJson(res, 500, { ok: false, error: resPw.error });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/admin/order-approve' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const orderCode = String(body.orderCode || '').trim().toUpperCase();
        if (!orderCode) return sendJson(res, 400, { ok: false, error: 'Thiếu mã đơn hàng.' });
        const rApp = await adminApproveOrder(orderCode, adm.u || 'admin');
        if (!rApp.ok) return sendJson(res, rApp.code || 400, { ok: false, error: rApp.error });
        return sendJson(res, 200, { ok: true, order: rApp.order });
      }

      if (pathname === '/api/admin/order-cancel' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const orderCode = String(body.orderCode || '').trim().toUpperCase();
        const remove = Boolean(body.remove);
        if (!orderCode) return sendJson(res, 400, { ok: false, error: 'Thiếu mã đơn hàng.' });
        const rCan = await adminCancelOrder(orderCode, remove);
        if (!rCan.ok) return sendJson(res, rCan.code || 400, { ok: false, error: rCan.error });
        const toRevoke = rCan.revokedUsernames || [];
        if (rCan.revokedList?.length) {
          vercelRevokedCache.list = rCan.revokedList;
          vercelRevokedCache.fetchedAt = Date.now();
          dnsRevokedSnap = { ts: 0, list: [], inflight: null };
        }
        if (toRevoke.length && hosts.length) {
          await Promise.allSettled(
            toRevoke.flatMap((uname) => hosts.map((h) => callMitmAdmin(h, 'POST', '/api/admin/revoke', { username: uname, reason: `Order ${orderCode} revoked` }, 5000)))
          );
        }
        return sendJson(res, 200, { ok: true, orderCode, revokedCount: toRevoke.length });
      }

      if (pathname === '/api/admin/config' && method === 'POST') {
        const body = await parseBodyAuto(req);
        const up = await updateSiteConfig(body);
        if (!up.ok) return sendJson(res, 500, { ok: false, error: up.error || 'Lỗi lưu cấu hình.' });
        return sendJson(res, 200, { ok: true, siteConfig: up.siteConfig });
      }

      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }

    // 0b) Customer Auth APIs (SQL database + hashed session tokens)
    if (pathname === '/api/auth/register' && method === 'POST') {
      const ip = getClientIp(req);
      if (!checkRateLimit('usr_reg', ip, 15, 15 * 60 * 1000)) {
        return sendJson(res, 429, { ok: false, error: 'Quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau.' });
      }
      const body = await parseBodyAuto(req);
      const username = normalizeAccountUsername(body.username);
      const password = String(body.password || '');
      const email = String(body.email || '').trim().slice(0, 120);
      if (!username) {
        return sendJson(res, 400, { ok: false, error: 'Tên đăng nhập gồm 3–32 ký tự chữ thường, số, ., _, -.' });
      }
      if (password.length < 6 || password.length > 128) {
        return sendJson(res, 400, { ok: false, error: 'Mật khẩu phải từ 6 đến 128 ký tự.' });
      }
      const pwHash = hashPassword(password);
      const cr = await createCustomerAccount({ username, passwordHash: pwHash, email });
      if (!cr.ok) return sendJson(res, cr.code || 400, { ok: false, error: cr.error });
      const tok = signHardenedJwt({ u: username, tv: 1 }, 'usr', 30 * 86400);
      await storeHashedSessionToken({ token: tok, subject: username, typ: 'usr', ttlSec: 30 * 86400 });
      return sendJson(res, 200, { ok: true, user: { username, email, balance: 0 } }, {
        'Set-Cookie': serializeCookie(req, 'lg_usr', tok, 30 * 86400),
      });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const ip = getClientIp(req);
      if (!checkRateLimit('usr_login', ip, 20, 10 * 60 * 1000)) {
        return sendJson(res, 429, { ok: false, error: 'Quá nhiều lần đăng nhập sai. Đợi 10 phút nhé.' });
      }
      const body = await parseBodyAuto(req);
      const username = normalizeAccountUsername(body.username);
      const password = String(body.password || '');
      if (!username || !password) {
        return sendJson(res, 401, { ok: false, error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      }
      const acc = await getCustomerAccount(username);
      if (!acc || acc.banned || !verifyPassword(password, acc.passwordHash)) {
        return sendJson(res, 401, { ok: false, error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      }
      const tok = signHardenedJwt({ u: acc.username, tv: Number(acc.tokenVersion || 1) }, 'usr', 30 * 86400);
      await storeHashedSessionToken({ token: tok, subject: acc.username, typ: 'usr', ttlSec: 30 * 86400 });
      return sendJson(res, 200, { ok: true, user: { username: acc.username, email: acc.email || '', balance: Number(acc.balance || 0) } }, {
        'Set-Cookie': serializeCookie(req, 'lg_usr', tok, 30 * 86400),
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const oldTok = secParseCookies(req).lg_usr || '';
      if (oldTok) await revokeStoredSessionToken(oldTok).catch(() => {});
      return sendJson(res, 200, { ok: true }, {
        'Set-Cookie': serializeCookie(req, 'lg_usr', '', 0),
      });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = await verifyCustomerSession(req);
      return sendJson(res, 200, { ok: true, user });
    }

    // 0b2) Customer Wallet & 5-Min Auto-Rotating MB Bank Top-up QR APIs (/api/wallet/*)
    if (pathname === '/api/wallet/summary' && method === 'GET') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const transactions = await listWalletTransactions(user.username);
      return sendJson(res, 200, { ok: true, balance: Number(user.balance || 0), transactions });
    }

    if (pathname === '/api/wallet/topup-qr' && method === 'POST') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập tài khoản trước.' });
      const body = await parseBodyAuto(req);
      const suggestedAmount = Math.max(10000, Math.round(Number(body.amount || 30000)));
      const [tp, siteConfig] = await Promise.all([
        createTopupSession({ accountUser: user.username, suggestedAmount, idempotencyKey: body.idempotencyKey || '' }),
        getSiteConfig(),
      ]);
      const qrUrl = buildMbQrUrl({
        bankCode: siteConfig.bankCode,
        bankAccount: siteConfig.bankAccount,
        bankOwner: siteConfig.bankOwner,
        amount: tp.suggestedAmount,
        addInfo: tp.topupCode,
      });
      return sendJson(res, 200, { ok: true, topup: { ...tp, qrUrl } });
    }

    if (pathname === '/api/wallet/refresh-qr' && method === 'POST') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const body = await parseBodyAuto(req);
      const [rot, siteConfig] = await Promise.all([
        rotateExpiredTopupQr({ topupCode: body.topupCode, accountUser: user.username, force: Boolean(body.force) }),
        getSiteConfig(),
      ]);
      if (!rot.ok) return sendJson(res, rot.code || 400, { ok: false, error: rot.error });
      const tp = rot.topup;
      const qrUrl = buildMbQrUrl({
        bankCode: siteConfig.bankCode,
        bankAccount: siteConfig.bankAccount,
        bankOwner: siteConfig.bankOwner,
        amount: tp.suggestedAmount,
        addInfo: tp.topupCode,
      });
      return sendJson(res, 200, { ok: true, rotated: rot.rotated, topup: { ...tp, qrUrl } });
    }

    if (pathname === '/api/wallet/status' && method === 'GET') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const code = String(u.searchParams.get('code') || '').trim().toUpperCase();
      const tp = await getTopupSession(code);
      if (!tp || tp.accountUser !== user.username) {
        return sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên nạp tiền.' });
      }
      return sendJson(res, 200, { ok: true, topup: tp, balance: Number(user.balance || 0) });
    }

    // 0c) Customer Orders, Idempotent Wallet Pay, 5-Min QR Refresh & Automated Bank Webhook
    if (pathname === '/api/orders/create' && method === 'POST') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập tài khoản trước khi mua gói.' });
      const body = await parseBodyAuto(req);
      const plan = body.plan === 'full' ? 'full' : 'standard';
      const payWithBalance = Boolean(body.payWithBalance);
      const idempotencyKey = String(body.idempotencyKey || req.headers['idempotency-key'] || '').trim();
      const resOrd = await createOrPayOrder({ accountUser: user.username, plan, payWithBalance, idempotencyKey });
      if (!resOrd.ok) return sendJson(res, resOrd.code || 400, { ok: false, error: resOrd.error });
      return sendJson(res, 200, resOrd);
    }

    if (pathname === '/api/orders/pay-balance' && method === 'POST') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const body = await parseBodyAuto(req);
      const orderCode = String(body.orderCode || '').trim().toUpperCase();
      const idempotencyKey = String(body.idempotencyKey || req.headers['idempotency-key'] || '').trim();
      const rPay = await payPendingOrderWithBalance({ orderCode, accountUser: user.username, idempotencyKey });
      if (!rPay.ok) return sendJson(res, rPay.code || 400, { ok: false, error: rPay.error });
      return sendJson(res, 200, rPay);
    }

    if (pathname === '/api/orders/refresh-qr' && method === 'POST') {
      const user = await verifyCustomerSession(req);
      const adm = user ? null : await verifyAdminCookie(req);
      if (!user && !adm) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const body = await parseBodyAuto(req);
      const [rot, siteConfig] = await Promise.all([
        refreshOrderQr({
          orderCode: body.orderCode,
          accountUser: user?.username || '',
          isAdmin: Boolean(adm),
          force: Boolean(body.force),
        }),
        getSiteConfig(),
      ]);
      if (!rot.ok) return sendJson(res, rot.code || 400, { ok: false, error: rot.error });
      const o = rot.order;
      const qrUrl = `${buildMbQrUrl({
        bankCode: siteConfig.bankCode,
        bankAccount: siteConfig.bankAccount,
        bankOwner: siteConfig.bankOwner,
        amount: o.amount,
        addInfo: o.orderCode,
      })}&n=${Number(o.qrNonce || 1)}`;
      return sendJson(res, 200, { ok: true, refreshed: rot.refreshed, order: o, qrUrl });
    }

    if (pathname === '/api/orders/status' && method === 'GET') {
      const user = await verifyCustomerSession(req);
      const adm = user ? null : await verifyAdminCookie(req);
      if (!user && !adm) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const orderCode = String(u.searchParams.get('order') || '').trim().toUpperCase();
      if (!orderCode) return sendJson(res, 400, { ok: false, error: 'Missing ?order=' });
      const order = await getOrderByCode(orderCode);
      if (!order) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy đơn hàng.' });
      if (!adm && order.accountUser !== user.username) {
        return sendJson(res, 403, { ok: false, error: 'Đơn hàng không thuộc tài khoản này.' });
      }
      return sendJson(res, 200, { ok: true, order });
    }

    if (pathname === '/api/orders/list' && method === 'GET') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const orders = await listOrdersForCustomer(user.username);
      return sendJson(res, 200, { ok: true, orders });
    }

    if (pathname === '/api/payment/webhook' && method === 'POST') {
      if (!checkRateLimit(`wh:${getClientIp(req)}`, 120, 60000)) {
        return sendJson(res, 429, { success: false, error: 'Too many webhook requests' });
      }
      const expectedSec = (process.env.LOCKETGOLD_WEBHOOK_SECRET || WEBHOOK_SECRET || '').trim();
      if (!expectedSec) {
        return sendJson(res, 503, { success: false, error: 'Webhook secret not configured on server' });
      }
      const authHdr = String(req.headers['authorization'] || '').trim();
      const authToken = authHdr.replace(/^(Apikey|Bearer)\s+/i, '').trim();
      const headerSecret = String(
        req.headers['x-webhook-secret'] ||
        req.headers['x-locketgold-webhook-key'] ||
        req.headers['secure-token'] ||
        authToken || ''
      ).trim();
      if (!timingSafeEqualStr(headerSecret, expectedSec)) {
        return sendJson(res, 401, { success: false, error: 'Invalid webhook secret' });
      }

      const body = await parseBodyAuto(req);
      const txs = [];
      if (Array.isArray(body?.data)) {
        // Casso JSON array: { error: 0, data: [{ id, tid, description, amount }] }
        for (const item of body.data) {
          if (!item || Number(item.amount || 0) <= 0) continue;
          const codes = extractOrderCodesFromText(item.description || item.code || '');
          for (const c of codes) {
            txs.push({ code: c, amount: Number(item.amount), txId: String(item.tid || item.id || '') });
          }
        }
      } else if (Array.isArray(body?.transactions)) {
        // Web2M MB Bank JSON: { status: true, transactions: [{ transactionID, amount, description, type: "IN" }] }
        for (const item of body.transactions) {
          if (!item) continue;
          if (item.type && String(item.type).toUpperCase() !== 'IN') continue;
          const amt = Number(item.amount || 0);
          if (amt <= 0) continue;
          const txId = String(item.transactionID || item.id || item.refNo || '');
          const codes = extractOrderCodesFromText(item.description || item.content || '');
          for (const c of codes) txs.push({ code: c, amount: amt, txId });
        }
      } else if (body?.data && typeof body.data === 'object') {
        // PayOS object webhook: { code: "00", data: { orderCode, amount, description, reference } }
        const d = body.data;
        const amt = Number(d.amount || 0);
        const txId = String(d.reference || d.paymentLinkId || '');
        const codes = extractOrderCodesFromText(`${d.description || ''} ${d.orderCode || ''}`);
        for (const c of codes) txs.push({ code: c, amount: amt, txId });
      } else {
        // SePay / Android MB Noti Forwarder / direct JSON
        if (body?.transferType && String(body.transferType).toLowerCase() !== 'in') {
          return sendJson(res, 200, { success: true, ignored: 'outgoing transfer' });
        }
        if (body?.accountNumber) {
          const siteCfg = await getSiteConfig();
          const expectedAcc = String(siteCfg?.bankAccount || '').trim();
          const gotAcc = String(body.accountNumber || '').trim();
          if (expectedAcc && gotAcc && gotAcc !== expectedAcc) {
            return sendJson(res, 200, { success: true, ignored: 'account mismatch' });
          }
        }
        const rawAmt = Number(body?.transferAmount ?? body?.amount ?? 0);
        const rawTxId = String(body?.referenceCode || body?.bankTxId || body?.id || '');
        const codes = extractOrderCodesFromText(`${body?.orderCode || ''} ${body?.code || ''} ${body?.content || ''} ${body?.description || ''} ${body?.message || ''}`);
        for (const c of codes) {
          txs.push({ code: c, amount: rawAmt, txId: rawTxId });
        }
      }

      if (!txs.length) {
        return sendJson(res, 200, { success: true, matched: [], duplicates: [] });
      }
      const { matched, duplicates } = await processBankWebhookMatches(txs);
      return sendJson(res, 200, { success: true, matched: matched.map((m) => m.code), details: matched, duplicates });
    }

    // 1) Public Storefront, Wallet Top-up, Orders & MB Bank Payment Portal
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/warranty' || pathname === '/support' || pathname === '/control')) {
      return sendRedirect(res, '/');
    }
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html' || pathname === '/gold')) {
      const [user, siteConfig] = await Promise.all([verifyCustomerSession(req), getSiteConfig()]);
      const orders = user ? await listOrdersForCustomer(user.username) : [];
      const html = renderStorefrontHome({ user, orders, siteConfig });
      return method === 'HEAD' ? sendHtml(res, 200, '') : sendHtml(res, 200, html);
    }
    if ((method === 'GET' || method === 'HEAD') && pathname === '/topup') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendRedirect(res, `/?auth=login&next=${encodeURIComponent(u.pathname + u.search)}`);
      const reqAmt = Math.max(10000, Math.round(Number(u.searchParams.get('amount') || 30000)));
      const [topup, transactions, siteConfig] = await Promise.all([
        createTopupSession({ accountUser: user.username, suggestedAmount: reqAmt }),
        listWalletTransactions(user.username),
        getSiteConfig(),
      ]);
      const html = renderTopupPage({ user, topup, transactions, siteConfig });
      return method === 'HEAD' ? sendHtml(res, 200, '') : sendHtml(res, 200, html);
    }
    if ((method === 'GET' || method === 'HEAD') && pathname === '/payment') {
      const user = await verifyCustomerSession(req);
      const adm = user ? null : await verifyAdminCookie(req);
      if (!user && !adm) return sendRedirect(res, `/?auth=login&next=${encodeURIComponent(u.pathname + u.search)}`);
      const orderCode = String(u.searchParams.get('order') || '').trim().toUpperCase();
      const [order, siteConfig] = await Promise.all([getOrderByCode(orderCode), getSiteConfig()]);
      if (!order) return sendRedirect(res, '/orders');
      if (!adm && order.accountUser !== user.username) return sendRedirect(res, '/orders');
      const effUser = user || { username: order.accountUser || adm.u, balance: 0 };
      const html = renderPaymentPage({ user: effUser, order, siteConfig });
      return method === 'HEAD' ? sendHtml(res, 200, '') : sendHtml(res, 200, html);
    }
    if ((method === 'GET' || method === 'HEAD') && pathname === '/orders') {
      const user = await verifyCustomerSession(req);
      if (!user) return sendRedirect(res, `/?auth=login&next=${encodeURIComponent(u.pathname + u.search)}`);
      const [orders, siteConfig] = await Promise.all([listOrdersForCustomer(user.username), getSiteConfig()]);
      const html = renderOrdersPage({ user, orders, siteConfig });
      return method === 'HEAD' ? sendHtml(res, 200, '') : sendHtml(res, 200, html);
    }

    // 1b) Internal Caption Studio pages (/my-captions, /tu-tao) gated STRICTLY to Admin
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/my-captions' || pathname === '/tu-tao')) {
      if (!(await verifyAdminCookie(req))) return sendRedirect(res, '/admin');
      const html = renderMyCaptionsPage({
        defaultRenderHost: DEFAULT_RENDER_HOST,
        defaultTunnelHost: DEFAULT_TUNNEL_HOST,
      });
      return method === 'HEAD' ? sendHtml(res, 200, '') : sendHtml(res, 200, html, { 'X-Robots-Tag': 'noindex, nofollow' });
    }

    // 2b) Quan ly Caption tu chinh: CHI ADMIN DUOC TRUY CAP (/api/custom-captions)
    if (pathname === '/api/custom-captions') {
      if (method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
        return res.end();
      }
      if (!(await verifyAdminCookie(req))) {
        return sendJson(res, 401, { ok: false, error: 'Admin authentication required' });
      }
      const hosts = await getMitmHostsAuto(u.searchParams.get('host') || '');
      const hasGist = Boolean(VERCEL_GIST_ID && VERCEL_GIST_TOKEN);
      const rawBody = (method === 'POST' || method === 'PUT') ? await readRawBody(req) : undefined;
      const callCapHost = async (baseOrigin, reqMethod, qs, bodyStr, timeoutMs = 6000) => {
        const hdrs = { 'Content-Type': 'application/json' };
        if (ADMIN_API_KEY) hdrs['X-LG-Admin-Key'] = ADMIN_API_KEY;
        const up = await fetch(`${baseOrigin}/api/custom-captions${qs}`, {
          method: reqMethod,
          signal: AbortSignal.timeout(timeoutMs),
          headers: hdrs,
          body: bodyStr || undefined,
        });
        const txt = await up.text();
        let json = null;
        try { json = JSON.parse(txt); } catch { json = null; }
        return { status: up.status, txt, json };
      };
      const fanOutReplace = (capState) => {
        if (!hosts.length) return Promise.resolve([]);
        const syncPayload = JSON.stringify({ action: 'replace_all', skipGist: true, forceEmpty: true, ...capState });
        return Promise.allSettled(hosts.map((h) => callCapHost(h, 'POST', '', syncPayload, 6000)));
      };

      try {
        if (method === 'GET') {
          if (hasGist) {
            const [gst, ...srvSettled] = await Promise.all([
              vercelGistRead(),
              ...hosts.map((h) => callCapHost(h, 'GET', '', undefined, 5000).catch(() => null)),
            ]);
            const gistCap = normalizeCaptionStateObj(gst?.customCaptions ? { ...gst.customCaptions, updatedAt: gst.customCaptions.updatedAt || gst.updatedAt || '' } : {});
            const srvCaps = srvSettled
              .filter((r) => r && r.status === 200 && r.json && r.json.ok)
              .map((r, idx) => ({ host: hosts[idx], state: normalizeCaptionStateObj(r.json) }));
            const bestSrv = srvCaps.sort((a, b) => String(b.state.updatedAt || '').localeCompare(String(a.state.updatedAt || '')))[0]?.state;
            let authCap = gistCap;
            const useSrv = bestSrv && capStateHasData(bestSrv) && (!capStateHasData(gistCap) || (bestSrv.updatedAt && gistCap.updatedAt && bestSrv.updatedAt > gistCap.updatedAt));
            if (useSrv) {
              authCap = bestSrv;
              vercelGistUpdate((st) => { st.customCaptions = authCap; }).catch(() => {});
            }
            if (capStateHasData(authCap)) {
              const outOfSync = hosts.filter((_, i) => {
                const sc = srvSettled[i]?.json ? normalizeCaptionStateObj(srvSettled[i].json) : null;
                return !sc || !capStateHasData(sc) || sc.items.length !== authCap.items.length || (authCap.updatedAt && sc.updatedAt !== authCap.updatedAt);
              });
              if (outOfSync.length) {
                const syncPayload = JSON.stringify({ action: 'replace_all', skipGist: true, forceEmpty: true, ...authCap });
                Promise.allSettled(outOfSync.map((h) => callCapHost(h, 'POST', '', syncPayload, 5000))).catch(() => {});
              }
            }
            return sendJson(res, 200, { ok: true, backed_up: true, ...authCap }, { 'Cache-Control': 'no-store' });
          }

          let lastErr = null;
          for (const h of hosts) {
            try {
              const r = await callCapHost(h, 'GET', u.search, undefined, 8000);
              res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
              return res.end(r.txt);
            } catch (e) { lastErr = e; }
          }
          throw lastErr || new Error('no host reachable');
        }

        if (hasGist) {
          let payload = {};
          if (method === 'DELETE') {
            payload = { action: 'delete', id: u.searchParams.get('id') || '', hide: u.searchParams.get('hide') === '1' };
          } else {
            try { payload = JSON.parse((rawBody ? rawBody.toString('utf8') : '') || '{}'); } catch { payload = {}; }
          }
          const gst = await vercelGistRead();
          let baseCap = normalizeCaptionStateObj(gst?.customCaptions ? { ...gst.customCaptions, updatedAt: gst.customCaptions.updatedAt || gst.updatedAt || '' } : {});
          if (!capStateHasData(baseCap) && hosts.length) {
            for (const h of hosts) {
              try {
                const r = await callCapHost(h, 'GET', '', undefined, 4500);
                if (r.status === 200 && r.json && r.json.ok && capStateHasData(r.json)) {
                  baseCap = normalizeCaptionStateObj(r.json);
                  break;
                }
              } catch { /* thu host tiep */ }
            }
          }
          const mutated = applyCaptionMutation(baseCap, payload);
          if (!mutated.ok) return sendJson(res, 400, { ok: false, error: mutated.error || 'Dữ liệu caption không hợp lệ' });
          const nextCap = mutated.state;
          const [gistSaved] = await Promise.all([
            vercelGistUpdate((st) => { st.customCaptions = nextCap; }),
            fanOutReplace(nextCap),
          ]);
          return sendJson(res, 200, { ok: true, backed_up: Boolean(gistSaved), ...nextCap }, { 'Cache-Control': 'no-store' });
        }

        if (!hosts.length) return sendJson(res, 400, { ok: false, error: 'missing tunnel host' });
        const primaryRes = await callCapHost(hosts[0], method, u.search, rawBody && rawBody.length ? rawBody.toString('utf8') : undefined, 8000);
        res.writeHead(primaryRes.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(primaryRes.txt);
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: 'mitm unreachable: ' + (e && e.message ? e.message : String(e)) });
      }
    }

    // 2b) Keep-Alive / UptimeRobot Wake Endpoint (/api/wake -> danh thuc Fly.io / Render 24/7)
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/api/wake' || pathname === '/health')) {
      const customRender = u.searchParams.get('render') || '';
      const wake = await wakeFlyMitm(10000, customRender);
      if (method === 'HEAD') {
        res.writeHead(wake.ok ? 200 : 503, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      return sendJson(res, wake.ok ? 200 : 503, {
        ok: wake.ok,
        target: FLY_WAKE_URL,
        ...wake,
        at: new Date().toISOString(),
      });
    }

    // 2c) Split-Routing Subscription & VLESS URI (Gated behind Admin, signed token, or paid customer)
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/sub/clash' || pathname === '/sub/singbox' || pathname === '/sub/vless')) {
      const adm = await verifyAdminCookie(req);
      const qTok = u.searchParams.get('token') ? verifyStatelessToken(u.searchParams.get('token')) : null;
      let hasPaidCust = false;
      if (!adm && !qTok) {
        const cust = await verifyCustomerSession(req);
        if (cust) {
          const orders = await listOrdersForCustomer(cust.username);
          hasPaidCust = orders.some((o) => o && o.status === 'paid');
        }
      }
      if (!adm && !qTok && !hasPaidCust) {
        return sendJson(res, 402, { ok: false, error: 'Payment or valid profile token required' });
      }
      const rHost = cleanExternalHost(u.searchParams.get('host')) || DEFAULT_TUNNEL_HOST;
      if (!rHost) {
        return sendJson(res, 400, { ok: false, error: 'missing ?host=<server-host>' });
      }
      const ca = resolvePublicCA();
      const vUuid = deriveVlessUuid(ca.der);
      const lite = u.searchParams.get('lite') === '1' || u.searchParams.get('lite') === 'true';
      let body = '';
      let ct = 'text/plain; charset=utf-8';
      const extra = { 'Cache-Control': 'no-store' };
      if (pathname === '/sub/clash') {
        body = buildClashSub({ host: rHost, uuid: vUuid, lite });
        ct = 'text/yaml; charset=utf-8';
        extra['Content-Disposition'] = 'attachment; filename="LocketGold-Karing.yaml"';
      } else if (pathname === '/sub/singbox') {
        body = buildSingboxSub({ host: rHost, uuid: vUuid, lite });
        ct = 'application/json; charset=utf-8';
        extra['Content-Disposition'] = 'attachment; filename="LocketGold-singbox.json"';
      } else {
        body = buildVlessUri({ host: rHost, uuid: vUuid });
      }
      const buf = Buffer.from(body, 'utf8');
      res.writeHead(200, { 'Content-Type': ct, 'Content-Length': String(buf.length), ...extra });
      return method === 'HEAD' ? res.end() : res.end(buf);
    }

    // 2) Health & Status API (sanitized for public; full internals only for Admin)
    if (method === 'GET' && pathname === '/api/status') {
      const ca = resolvePublicCA();
      const adm = await verifyAdminCookie(req);
      if (!adm) {
        return sendJson(res, 200, {
          ok: true,
          status: 'operational',
          assets_ready: getAssetsSummary().ready,
          ca_paired: ca.paired,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        platform: process.env.VERCEL ? 'vercel' : 'node',
        region: process.env.VERCEL_REGION || 'local',
        origin,
        default_mitm_ip: DEFAULT_MITM_IP || null,
        default_mitm_ipv6: DEFAULT_MITM_IPV6 || null,
        default_render_host: DEFAULT_RENDER_HOST || null,
        default_tunnel_host: DEFAULT_TUNNEL_HOST || null,
        vless_ws_path: '/lg-ws',
        doh_endpoint: `${origin}/dns-query/<token>`,
        ca: { paired: ca.paired, source: ca.source, sha256: ca.sha256 },
        assets: getAssetsSummary(),
        intercept_hosts: [...INTERCEPT],
      });
    }

    // 3) Create stateless signed profile token (GATED BEHIND PAID ORDER OR ADMIN)
    if (method === 'POST' && pathname === '/api/profile') {
      const body = await parseBodyAuto(req);
      const username = cleanUsernameInput(body.username);
      if (!username) {
        return sendJson(res, 400, { ok: false, success: false, error: 'Username không hợp lệ (2–36 ký tự A-Z, 0-9, ., _, -).' });
      }
      const adm = await verifyAdminCookie(req);
      const isAdminBypass = Boolean(adm && body.adminBypass === true && !body.orderCode);
      let effectivePlan = body.plan === 'standard' ? 'standard' : 'full';
      let updatedOrder = null;

      if (!isAdminBypass) {
        const cust = await verifyCustomerSession(req);
        if (!cust) {
          return sendJson(res, 401, { ok: false, success: false, error: 'Vui lòng đăng nhập tài khoản trước khi nhập @username.' });
        }
        const normTarget = normalizeLocketUsername(username);
        let chosenCode = String(body.orderCode || '').trim().toUpperCase();
        if (!chosenCode) {
          const custOrders = await listOrdersForCustomer(cust.username);
          const paidOrders = custOrders.filter((o) => o && o.status === 'paid');
          const matched = paidOrders.find((o) => Array.isArray(o.boundUsernames) && o.boundUsernames.includes(normTarget))
            || paidOrders.find((o) => (Array.isArray(o.boundUsernames) ? o.boundUsernames.length : 0) < Number(o.maxUsernames || 1));
          if (!matched) {
            return sendJson(res, 402, { ok: false, success: false, error: 'Bạn chưa có đơn đã thanh toán hoặc đã dùng hết lượt @username.' });
          }
          chosenCode = matched.orderCode;
        }
        const resBind = await bindUsernameToOrder({
          orderCode: chosenCode,
          accountUser: cust.username,
          targetUsername: normTarget,
        });
        if (!resBind.ok) {
          return sendJson(res, resBind.code || 402, { ok: false, success: false, error: resBind.error || 'Đơn hàng chưa hợp lệ.' });
        }
        updatedOrder = resBind.order;
        effectivePlan = updatedOrder.plan === 'standard' ? 'standard' : 'full';
      } else {
        await dbUpdate((draft) => {
          if (!draft.userPlans || typeof draft.userPlans !== 'object') draft.userPlans = {};
          draft.userPlans[username.toLowerCase()] = effectivePlan;
          return draft;
        }).catch(() => {});
      }

      const reqMitmIp = String(body.mitm_ip || '').trim();
      const safeReqIp = (isValidIpv4(reqMitmIp) && (!process.env.VERCEL || !isPrivateIpv4(reqMitmIp))) ? reqMitmIp : '';
      const mitmIp = safeReqIp || (isValidIpv4(DEFAULT_MITM_IP) ? DEFAULT_MITM_IP : '');
      const dohMode = (body.doh_mode === 'mitm' && mitmIp) ? 'mitm' : 'vercel';
      const [found, hosts] = await Promise.all([lookupLocket(username), getMitmHostsAuto()]);
      if (await isRevokedOnVercel({ uid: found.uid, username })) {
        return sendJson(res, 403, { ok: false, success: false, error: 'Tài khoản này đã bị Admin vô hiệu hóa Locket Gold.' });
      }
      const reqClientIp = getClientIp(req);
      notifyAdminTrack({ uid: found.uid || '', username, ip: reqClientIp, source: 'profile', plan: effectivePlan });
      if (hosts.length) {
        Promise.allSettled(hosts.map((h) => callMitmAdmin(h, 'POST', '/api/admin/user-plan', { target: username, plan: effectivePlan }, 4500))).catch(() => {});
      }
      const token = signStatelessToken({ username, uid: found.uid || '', mitmIp: dohMode === 'mitm' ? mitmIp : '', dohMode, plan: effectivePlan, orderCode: updatedOrder?.orderCode || '' });
      const downloadUrl = `${origin}/profile/${encodeURIComponent(token)}.mobileconfig`;
      return sendJson(res, 200, {
        ok: true,
        success: true,
        username,
        uid: found.uid,
        avatar: found.avatar,
        plan: effectivePlan,
        order: updatedOrder,
        token,
        downloadUrl,
        profile_url: downloadUrl,
      });
    }

    // 3b) Direct 1-click download by username: GET /profile?u=<username> (GATED BEHIND PAID ORDER OR ADMIN)
    if (method === 'GET' && pathname === '/profile' && u.searchParams.get('u')) {
      const username = cleanUsernameInput(u.searchParams.get('u'));
      if (!username) {
        return sendJson(res, 400, { ok: false, error: 'invalid username' });
      }
      const adm = await verifyAdminCookie(req);
      let effectivePlan = u.searchParams.get('plan') === 'standard' ? 'standard' : 'full';
      let boundOrderCode = '';
      if (!adm) {
        const cust = await verifyCustomerSession(req);
        if (!cust) {
          return sendJson(res, 402, { ok: false, error: 'Vui lòng đăng nhập và thanh toán MB Bank trước khi tải hồ sơ.' });
        }
        const normTarget = normalizeLocketUsername(username);
        const reqCode = String(u.searchParams.get('order') || '').trim().toUpperCase();
        const custOrders = await listOrdersForCustomer(cust.username);
        const paidOrders = custOrders.filter((o) => o && o.status === 'paid' && (!reqCode || o.orderCode === reqCode));
        const matched = paidOrders.find((o) => Array.isArray(o.boundUsernames) && o.boundUsernames.includes(normTarget))
          || paidOrders.find((o) => (Array.isArray(o.boundUsernames) ? o.boundUsernames.length : 0) < Number(o.maxUsernames || 1));
        if (!matched) {
          return sendJson(res, 402, { ok: false, error: 'Đơn hàng chưa thanh toán hoặc đã hết lượt @username.' });
        }
        const resBind = await bindUsernameToOrder({ orderCode: matched.orderCode, accountUser: cust.username, targetUsername: normTarget });
        if (!resBind.ok) return sendJson(res, resBind.code || 402, { ok: false, error: resBind.error });
        effectivePlan = resBind.order.plan === 'standard' ? 'standard' : 'full';
        boundOrderCode = resBind.order.orderCode;
      }
      const reqIp = String(u.searchParams.get('ip') || '').trim();
      const safeReqIp = (isValidIpv4(reqIp) && (!process.env.VERCEL || !isPrivateIpv4(reqIp))) ? reqIp : '';
      const mitmIp = safeReqIp || (isValidIpv4(DEFAULT_MITM_IP) ? DEFAULT_MITM_IP : '');
      const dohMode = (u.searchParams.get('dm') === 'mitm' && mitmIp) ? 'mitm' : 'vercel';
      const found = await lookupLocket(username);
      if (await isRevokedOnVercel({ uid: found.uid, username })) {
        return sendJson(res, 403, { ok: false, msg: 'Tài khoản này đã bị Admin vô hiệu hóa Locket Gold.' });
      }
      const reqClientIp = getClientIp(req);
      notifyAdminTrack({ uid: found.uid || '', username, ip: reqClientIp, source: 'profile', plan: effectivePlan });
      const token = signStatelessToken({ username, uid: found.uid || '', mitmIp: dohMode === 'mitm' ? mitmIp : '', dohMode, plan: effectivePlan, orderCode: boundOrderCode });
      const xml = buildMobileconfig({ token, username, mitmIp, dohMode, origin, plan: effectivePlan });
      const buf = Buffer.from(xml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
        'Content-Disposition': `attachment; filename="LocketGold-${username}.mobileconfig"`,
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    // 4) Download .mobileconfig (CA-only gated to paid user or Admin; token endpoint verifies signed paid token + not revoked)
    if (method === 'GET' && pathname === '/profile/ca.mobileconfig') {
      const adm = await verifyAdminCookie(req);
      if (!adm) {
        const cust = await verifyCustomerSession(req);
        const orders = cust ? await listOrdersForCustomer(cust.username) : [];
        const hasPaid = cust && orders.some((o) => o && o.status === 'paid');
        if (!hasPaid) {
          return sendJson(res, 402, { ok: false, error: 'Thanh toán đơn hàng trước khi tải hồ sơ CA.' });
        }
      }
      const xml = buildMobileconfig({ token: '', username: 'ca', mitmIp: '', dohMode: 'vercel', origin, caOnly: true });
      const buf = Buffer.from(xml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
        'Content-Disposition': 'attachment; filename="LocketGold-RootCA.mobileconfig"',
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }
    if (method === 'GET' && pathname.startsWith('/profile/') && pathname.endsWith('.mobileconfig')) {
      const rawToken = decodeURIComponent(pathname.slice('/profile/'.length, -'.mobileconfig'.length));
      const parsed = verifyStatelessToken(rawToken);
      if (!parsed) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('invalid or expired profile token');
      }
      if (await isRevokedOnVercel({ uid: parsed.uid, username: parsed.username })) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('revoked');
      }
      if (parsed.orderCode) {
        const ord = await getOrderByCode(parsed.orderCode);
        if (!ord || ord.status !== 'paid') {
          res.writeHead(402, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('payment required');
        }
        const normU = normalizeLocketUsername(parsed.username);
        if (!Array.isArray(ord.boundUsernames) || !ord.boundUsernames.includes(normU)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('username mismatch');
        }
      }
      const rawIp = parsed.mitmIp || DEFAULT_MITM_IP;
      const mitmIp = (process.env.VERCEL && isPrivateIpv4(rawIp)) ? '' : rawIp;
      const xml = buildMobileconfig({
        token: rawToken,
        username: parsed.username,
        mitmIp,
        dohMode: parsed.dohMode,
        origin,
        caOnly: u.searchParams.get('mode') === 'ca',
        plan: parsed.plan,
      });
      const buf = Buffer.from(xml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
        'Content-Disposition': `attachment; filename="LocketGold-${parsed.username}.mobileconfig"`,
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    // 5) RFC 8484 DNS-over-HTTPS (/dns-query/<token> hoac /dns-query?token=...)
    if (pathname === '/dns-query' || pathname.startsWith('/dns-query/')) {
      const token = decodeURIComponent(pathname.split('/')[2] || u.searchParams.get('token') || '').trim();
      let query;
      if (method === 'POST') {
        query = await readRawBody(req);
      } else if (method === 'GET' && u.searchParams.get('dns')) {
        query = Buffer.from(u.searchParams.get('dns'), 'base64url');
      } else {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('bad doh request');
      }

      const q = parseDnsQuery(query);
      if (!q) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('invalid dns packet');
      }

      let answer;
      let isIntercepted = false;
      const clientIp = String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || '').trim();
      if (INTERCEPT.has(q.qname)) {
        const verified = verifyStatelessToken(token);
        if (!verified) {
          return sendJson(res, 403, { error: 'invalid token' });
        }
        const isDnsRevoked = await fastIsRevokedForDns({ uid: verified.uid, username: verified.username, ip: clientIp });
        if (q.qname === 'firebasestorage.googleapis.com' && (verified.plan === 'standard' || isDnsRevoked)) {
          try { answer = await forwardDohHttps(query, q); } catch { answer = buildDnsResponse(query, [], 2); }
        } else {
          isIntercepted = true;
          triggerBackgroundWake();
          const trackP = notifyAdminTrack({ uid: verified.uid, username: verified.username, ip: clientIp, source: 'doh', plan: verified.plan, revoked: isDnsRevoked });
          if (isDnsRevoked) await Promise.race([trackP, new Promise((r) => setTimeout(r, 300))]);
          const backupIp = (process.env.LOCKETGOLD_BACKUP_MITM_IP || '').trim();
          const vpsUp = (!verified.mitmIp && isValidIpv4(DEFAULT_MITM_IP)) ? await isVpsHealthyCached() : true;
          const activeDefaultIp = (!vpsUp && isValidIpv4(backupIp)) ? backupIp : DEFAULT_MITM_IP;
          const rawTargetIp = (verified.dohMode === 'vercel' && isValidIpv4(activeDefaultIp) && !verified.mitmIp)
            ? activeDefaultIp
            : (verified.mitmIp || activeDefaultIp);
          const targetIp6 = isValidIpv6(DEFAULT_MITM_IPV6) ? DEFAULT_MITM_IPV6 : '';
          const targetIp = ((targetIp6 || process.env.VERCEL) && isPrivateIpv4(rawTargetIp)) ? '' : rawTargetIp;
          if (!isValidIpv4(targetIp) && !targetIp6) {
            return sendJson(res, 503, { error: 'mitm ip not configured' });
          }
          if (q.qtype === 1 && isValidIpv4(targetIp)) {
            answer = buildDnsResponse(query, [{ type: 1, ttl: 60, rdata: ipToBytes(targetIp) }]);
          } else if (q.qtype === 28 && targetIp6) {
            answer = buildDnsResponse(query, [{ type: 28, ttl: 60, rdata: ipv6ToBytes(targetIp6) }]);
          } else {
            answer = buildDnsResponse(query, []);
          }
        }
      } else {
        try {
          answer = await forwardDohHttps(query, q);
        } catch {
          answer = buildDnsResponse(query, [], 2);
        }
      }

      res.writeHead(200, {
        'Content-Type': 'application/dns-message',
        'Content-Length': String(answer.length),
        'Cache-Control': isIntercepted ? 'private, max-age=30' : 'private, max-age=60',
      });
      return res.end(answer);
    }

    // 6) Static Frame & Sticker Assets (/lg-assets/*)
    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/lg-assets/')) {
      return serveAsset(req, res, pathname.slice('/lg-assets/'.length));
    }

    // 7) Gated Internal Tools & Photobooth Proxy (/photobooth, /caption, /stickers, /widget, /customize, /api/studio, /api/photobooth/verify) — Admin ONLY
    if (pathname === '/api/orders' || pathname.startsWith('/api/orders/')) {
      return sendJson(res, 404, { ok: false, error: 'Order endpoint not found' });
    }
    if (method === 'POST' && pathname === '/api/photobooth/verify') {
      if (!(await verifyAdminCookie(req))) {
        return sendJson(res, 401, { unlocked: false, error: 'Admin authentication required' });
      }
      const raw = await readRawBody(req);
      let uname = activeUser;
      try {
        const j = JSON.parse(raw.toString('utf8') || '{}');
        const cleaned = cleanUsernameInput(j.username);
        if (cleaned) uname = cleaned;
      } catch { /* bo qua */ }
      return sendJson(res, 200, { unlocked: true, username: uname, error: '' });
    }

    if (pathname === '/caption' || pathname === '/caption/') {
      return sendRedirect(res, '/');
    }
    const isInternalToolRoute =
      pathname === '/photobooth' ||
      pathname === '/stickers' ||
      pathname === '/widget' ||
      pathname === '/customize' ||
      pathname === '/api/studio' ||
      pathname.startsWith('/frames-') ||
      pathname.startsWith('/_next/');
    if (isInternalToolRoute && !(await verifyAdminCookie(req))) {
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 401, { ok: false, error: 'Admin authentication required' });
      }
      return sendRedirect(res, '/admin');
    }

    // 8) Internal Photobooth & Caption Upstream Proxy (chỉ Admin hợp lệ mới đi qua tới đây)
    const isHome = pathname === '/' || pathname === '/index.html';
    const upstreamPath = isHome ? ('/' + u.search) : (pathname + u.search);
    const sendOpts = { activeUser, isHome, pathname };
    const body = (method === 'GET' || method === 'HEAD') ? Buffer.alloc(0) : await readRawBody(req);

    if (method === 'GET' || method === 'HEAD') {
      const cached = pbReadCache(upstreamPath);
      if (cached && Date.now() - cached.meta.at < PB_FRESH_MS) {
        return pbSend(res, cached.meta.status, cached.meta.headers, cached.body, sendOpts, { 'x-pb-cache': 'hit' });
      }
      try {
        const up = await fetchPhotoboothUpstream(method, upstreamPath, req.headers, body);
        if (up.status < 500) pbWriteCache(upstreamPath, up.status, up.headers, up.body);
        return pbSend(res, up.status, up.headers, up.body, sendOpts, { 'x-pb-cache': 'miss' });
      } catch (e) {
        if (cached) return pbSend(res, cached.meta.status, cached.meta.headers, cached.body, sendOpts, { 'x-pb-cache': 'stale' });
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('photobooth upstream: ' + e.message);
      }
    }

    try {
      const up = await fetchPhotoboothUpstream(method, upstreamPath, req.headers, body);
      return pbSend(res, up.status, up.headers, up.body, sendOpts);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('photobooth upstream: ' + e.message);
    }
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('error: ' + (e && e.message ? e.message : String(e)));
  }
}

// ===================== CLI SELFTEST & LOCAL PREVIEW =====================
async function runSelftest() {
  let fail = 0;
  const ok = (name, cond) => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
    if (!cond) fail++;
  };

  const ca = resolvePublicCA();
  ok('CA resolved (DER non-empty)', Buffer.isBuffer(ca.der) && ca.der.length > 200);

  const pwHash = hashPassword('MySecretPass123!');
  ok('hashPassword + verifyPassword multi-round scrypt+pbkdf2', pwHash.startsWith('lgp2$') && verifyPassword('MySecretPass123!', pwHash) && !verifyPassword('WrongPass', pwHash));

  const usrJwt = signHardenedJwt({ u: 'khach01', tv: 1 }, 'usr', 3600);
  const admJwt = signHardenedJwt({ u: 'admin', role: 'admin' }, 'adm', 3600);
  ok('hardened AES-GCM+HMACx8 JWT signed (5 segments) & opaque', usrJwt.split('.').length === 5 && !Buffer.from(usrJwt.split('.')[2], 'base64url').toString('utf8').includes('khach01'));
  ok('verifyHardenedJwt accepts valid & rejects tamper/cross-typ',
    Boolean(verifyHardenedJwt(usrJwt, 'usr')?.u === 'khach01') &&
    verifyHardenedJwt(usrJwt, 'adm') === null &&
    verifyHardenedJwt(usrJwt.slice(0, -3) + 'abc', 'usr') === null &&
    Boolean(verifyHardenedJwt(admJwt, 'adm')?.u === 'admin')
  );

  const tok = signStatelessToken({ username: 'other_user_99', mitmIp: '203.0.113.25', dohMode: 'vercel', plan: 'standard' });
  const ver = verifyStatelessToken(tok);
  ok('stateless token sign + verify (with plan)', Boolean(ver && ver.username === 'other_user_99' && ver.mitmIp === '203.0.113.25' && ver.dohMode === 'vercel' && ver.plan === 'standard'));
  const m1 = applyCaptionMutation({ items: [] }, { action: 'upsert', item: { text: 'Test Backup', emoji: '🔥', bg: ['#112233', '#445566'], tc: '#FFFFFFFF' } });
  const m2 = applyCaptionMutation(m1.state, { action: 'hide_preset', id: 'caption:lg_cap-1-1' });
  ok('applyCaptionMutation upsert + hide_preset preserves state + updatedAt',
    Boolean(m1.ok && m2.ok && m2.state.items.length === 1 && m2.state.items[0].vi === 'Test Backup' && m2.state.hiddenIds.includes('caption:lg_cap-1-1') && m2.state.updatedAt));
  ok('stateless token tamper rejected', verifyStatelessToken(tok.slice(0, -2) + 'xx') === null);
  ok('firebasestorage intercepted in DoH', INTERCEPT.has('firebasestorage.googleapis.com'));
  ok('firestore NOT intercepted in DoH', !INTERCEPT.has('firestore.googleapis.com'));

  const prevWebhookSec = process.env.LOCKETGOLD_WEBHOOK_SECRET;
  process.env.LOCKETGOLD_WEBHOOK_SECRET = 'selftest-mb-webhook-sec';
  setInMemoryTestDb({});

  const srv = http.createServer((req, res) => handler(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1) Storefront & no secret/internal/placeholder leaks
    const rHome = await fetch(`${base}/`);
    const homeHtml = await rHome.text();
    ok('GET / storefront (20K & 40K, Light/Dark, SVG icon, clean Locket copy, no leaks)',
      rHome.status === 200 &&
      homeHtml.includes('20.000') &&
      homeHtml.includes('40.000') &&
      homeHtml.includes('Locket Gold Classic') &&
      homeHtml.includes('Locket Gold Ultimate') &&
      homeHtml.includes('Không cần phần mềm thứ 3') &&
      homeHtml.includes('Không cần iCloud') &&
      homeHtml.includes('Hệ thống thanh toán tự động') &&
      homeHtml.includes('website còn hoạt động') &&
      homeHtml.includes('data-theme') &&
      homeHtml.includes('rel="icon"') &&
      !homeHtml.includes('/admin') &&
      !homeHtml.includes('customCapCard') &&
      !homeHtml.includes('13.214.140.217') &&
      !homeHtml.includes('moment_views_v2') &&
      !homeHtml.includes('max_friends_count') &&
      !homeHtml.includes('Shadowrocket') &&
      !homeHtml.includes('3105') &&
      !homeHtml.includes('Wi-Fi') &&
      !homeHtml.includes('Huy hiệu') &&
      !homeHtml.includes('trọn đời') &&
      !homeHtml.includes('mãi mãi') &&
      !homeHtml.includes('vĩnh viễn') &&
      !homeHtml.includes('Quét VietQR MB Bank') &&
      !homeHtml.includes('Thanh toán an toàn qua MB Bank') &&
      !homeHtml.includes('authEmail') &&
      !homeHtml.includes('vd: thanhdat01') &&
      !homeHtml.includes('Tối thiểu 6')
    );

    // 2) Public gate checks on internal tools & unpaid endpoints
    const rMyCapAnon = await fetch(`${base}/my-captions`, { redirect: 'manual' });
    const rPbAnon = await fetch(`${base}/photobooth`, { redirect: 'manual' });
    const rCapApiAnon = await fetch(`${base}/api/custom-captions`);
    const rStudioAnon = await fetch(`${base}/api/studio`);
    const rVerifyAnon = await fetch(`${base}/api/photobooth/verify`, { method: 'POST', body: '{}' });
    const rProfAnon = await fetch(`${base}/api/profile`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"panhtuan"}' });
    const rCaAnon = await fetch(`${base}/profile/ca.mobileconfig`);
    const rClashAnon = await fetch(`${base}/sub/clash`);
    ok('Unauthenticated gates block /my-captions, /photobooth, caption/studio APIs, /api/profile, CA, /sub',
      rMyCapAnon.status === 302 && rPbAnon.status === 302 && rCapApiAnon.status === 401 && rStudioAnon.status === 401 &&
      rVerifyAnon.status === 401 && rProfAnon.status === 401 && rCaAnon.status === 402 && rClashAnon.status === 402
    );

    // 3) Customer Register -> Create Order -> Unpaid Block (402) -> MB Webhook -> Download Unlocked + Slot Enforcement
    const rReg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'khach_test', password: 'Password123!' }),
    });
    const regCookie = (rReg.headers.get('set-cookie') || '').split(';')[0];
    const regJson = await rReg.json();
    ok('POST /api/auth/register issues lg_usr cookie', rReg.status === 200 && regJson.ok && regCookie.startsWith('lg_usr='));

    const rOrd = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ plan: 'full' }),
    });
    const ordJson = await rOrd.json();
    const orderCode = ordJson.order?.orderCode || '';
    ok('POST /api/orders/create returns pending 40K order (1 maxUsername)',
      rOrd.status === 200 && ordJson.ok && /^LG[A-Z0-9]{6}$/.test(orderCode) && ordJson.order.amount === 40000 && ordJson.order.maxUsernames === 1 && ordJson.order.status === 'pending'
    );

    const rPayPend = await fetch(`${base}/payment?order=${orderCode}`, { headers: { Cookie: regCookie } });
    const payPendHtml = await rPayPend.text();
    ok('GET /payment (pending) shows MB Bank 0782771712 VietQR & locked @username state',
      rPayPend.status === 200 && payPendHtml.includes('0782771712') && payPendHtml.includes('PHAN THANH DAT') && payPendHtml.includes('locked-gate') && !payPendHtml.includes('id="locketUserInput"')
    );

    const rProfUnpaid = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode, username: 'other_user_99' }),
    });
    ok('POST /api/profile BEFORE paying returns 402 Payment Required', rProfUnpaid.status === 402);

    const rWhBad = await fetch(`${base}/api/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Apikey wrong' },
      body: JSON.stringify({ transferType: 'in', transferAmount: 40000, content: orderCode }),
    });
    ok('POST /api/payment/webhook rejects wrong secret (401)', rWhBad.status === 401);

    const rWhOk = await fetch(`${base}/api/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Apikey selftest-mb-webhook-sec' },
      body: JSON.stringify({ transferType: 'in', transferAmount: 40000, content: `Thanh toan ${orderCode}`, referenceCode: 'FT998877' }),
    });
    const whJson = await rWhOk.json();
    ok('POST /api/payment/webhook matches MB Bank transfer & unlocks order', rWhOk.status === 200 && whJson.success && whJson.matched.includes(orderCode));

    const rPayPaid = await fetch(`${base}/payment?order=${orderCode}`, { headers: { Cookie: regCookie } });
    const payPaidHtml = await rPayPaid.text();
    ok('GET /payment (paid) unlocks @username input', rPayPaid.status === 200 && payPaidHtml.includes('id="locketUserInput"'));

    const rProfPaid = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode, username: 'other_user_99' }),
    });
    const profJson = await rProfPaid.json();
    const paidTok = profJson.token || '';
    ok('POST /api/profile AFTER paying binds @other_user_99 & signs token', rProfPaid.status === 200 && profJson.ok && profJson.plan === 'full' && Boolean(paidTok));

    const rProfRedownload = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode, username: 'other_user_99' }),
    });
    const rProfSecond = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode, username: 'second_user' }),
    });
    ok('Order slot enforcement allows re-download & blocks 2nd username (409)', rProfRedownload.status === 200 && rProfSecond.status === 409);

    const rStatus = await fetch(`${base}/api/status`);
    const st = await rStatus.json();
    ok('GET /api/status sanitized publicly (no raw IP/intercept_hosts leak)', rStatus.status === 200 && st.ok === true && !st.default_mitm_ip && !st.intercept_hosts);

    const rProf = await fetch(`${base}/profile/${encodeURIComponent(paidTok)}.mobileconfig`);
    const xml = await rProf.text();
    const xmlStd = buildMobileconfig({ token: tok, username: 'std_user', mitmIp: '203.0.113.25', dohMode: 'mitm', origin: base, plan: 'standard' });
    ok('GET /profile/<token>.mobileconfig fixed PayloadIdentifier & SupplementalMatchDomains split-DNS',
      rProf.status === 200 &&
      xml.includes('<string>vn.locketgold.profile</string>') &&
      xml.includes('<string>vn.locketgold.dns</string>') &&
      xml.includes('<key>SupplementalMatchDomains</key>') &&
      xml.includes('<string>firebasestorage.googleapis.com</string>') &&
      xmlStd.includes('<key>SupplementalMatchDomains</key>') &&
      !xmlStd.includes('<string>firebasestorage.googleapis.com</string>')
    );

    const makeDnsQuery = (host, qtype = 1) => {
      const q = Buffer.alloc(128);
      q.writeUInt16BE(0x4321, 0); q.writeUInt16BE(0x0100, 2); q.writeUInt16BE(1, 4);
      let off = 12;
      for (const lbl of host.split('.')) {
        q[off++] = lbl.length; q.write(lbl, off, 'ascii'); off += lbl.length;
      }
      q[off++] = 0; q.writeUInt16BE(qtype, off); q.writeUInt16BE(1, off + 2);
      return q.subarray(0, off + 4);
    };

    const dnsRc = makeDnsQuery('api.revenuecat.com', 1);
    const rDoh = await fetch(`${base}/dns-query/${encodeURIComponent(tok)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/dns-message' },
      body: dnsRc,
    });
    const dohBuf = Buffer.from(await rDoh.arrayBuffer());
    ok('POST /dns-query/<token> intercepts api.revenuecat.com -> MITM IP',
      rDoh.status === 200 && dohBuf.readUInt16BE(6) === 1 && dohBuf.subarray(dohBuf.length - 4).join('.') === '203.0.113.25');

    const dnsFs = makeDnsQuery('firebasestorage.googleapis.com', 1);
    const rDohFsFull = await fetch(`${base}/dns-query/${encodeURIComponent(paidTok)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/dns-message' },
      body: dnsFs,
    });
    const dohFsBuf = Buffer.from(await rDohFsFull.arrayBuffer());
    ok('POST /dns-query/<fullToken> intercepts firebasestorage.googleapis.com',
      rDohFsFull.status === 200 && dohFsBuf.readUInt16BE(6) === 1 && dohFsBuf.subarray(dohFsBuf.length - 4).join('.') === '13.214.140.217');

    const rDohFsStd = await fetch(`${base}/dns-query/${encodeURIComponent(tok)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/dns-message' },
      body: dnsFs,
    });
    const dohFsStdBuf = Buffer.from(await rDohFsStd.arrayBuffer());
    ok('POST /dns-query/<standardToken> bypasses firebasestorage.googleapis.com for fast media CDN',
      rDohFsStd.status === 200 && dohFsStdBuf.subarray(dohFsStdBuf.length - 4).join('.') !== '203.0.113.25');

    const rDohBad = await fetch(`${base}/dns-query/badtoken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/dns-message' },
      body: dnsRc,
    });
    ok('POST /dns-query/badtoken returns 403', rDohBad.status === 403);

    const rAsset = await fetch(`${base}/lg-assets/real/pb-map.json`);
    const pbMap = await rAsset.json();
    ok('GET /lg-assets/real/pb-map.json', rAsset.status === 200 && Object.keys(pbMap.frames || {}).length >= 20);

    const rCaPaid = await fetch(`${base}/profile/ca.mobileconfig`, { headers: { Cookie: regCookie } });
    const caXml = await rCaPaid.text();
    ok('GET /profile/ca.mobileconfig allowed after payment without DoH', rCaPaid.status === 200 && caXml.includes('LocketGold Root CA') && !caXml.includes('dnsSettings'));

    const rClash = await fetch(`${base}/sub/clash?host=demo.onrender.com&token=${encodeURIComponent(paidTok)}`);
    const clashYaml = await rClash.text();
    ok('GET /sub/clash splits only Locket domains via Render WS (verified TLS)',
      rClash.status === 200 && clashYaml.includes('type: vless') && clashYaml.includes('skip-cert-verify: false') && clashYaml.includes('path: "/lg-ws"') && clashYaml.includes('DOMAIN,api.revenuecat.com,LocketGold') && clashYaml.includes('MATCH,DIRECT'));

    const rSb = await fetch(`${base}/sub/singbox?host=demo.onrender.com&lite=1&token=${encodeURIComponent(paidTok)}`);
    const sbJson = await rSb.json();
    const sbRules = (sbJson.route && sbJson.route.rules) || [];
    const sbRuleDomains = sbRules.find((x) => Array.isArray(x.domain) && x.outbound === 'LocketGold-Proxy')?.domain || [];
    const sbQuicRule = sbRules.find((x) => x.protocol === 'quic' && x.action === 'reject');
    const sbPrivRule = sbRules.find((x) => x.ip_is_private === true && x.outbound === 'direct');
    const sbTunExclude = sbJson.inbounds?.[0]?.route_exclude_address || [];
    ok('GET /sub/singbox valid JSON + QUIC reject + LAN bypass + lite omits firebasestorage',
      rSb.status === 200 && sbJson.route.final === 'direct' && sbJson.dns.strategy === 'prefer_ipv4' && Boolean(sbQuicRule) && Boolean(sbPrivRule) && sbTunExclude.includes('192.168.0.0/16') && sbRuleDomains.includes('api.locketcamera.com') && !sbRuleDomains.includes('firebasestorage.googleapis.com'));

    const rVless = await fetch(`${base}/sub/vless?host=demo.onrender.com&token=${encodeURIComponent(paidTok)}`);
    const vlessUri = await rVless.text();
    ok('GET /sub/vless returns matching deterministic UUID', rVless.status === 200 && vlessUri.startsWith(`vless://${deriveVlessUuid(ca.der)}@demo.onrender.com:443`) && !vlessUri.includes('allowInsecure=1'));

    // 4) Admin Auth + 4-tab console + Order revoke immediately kicks profile
    const rAdmForm = await fetch(`${base}/admin/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `username=${encodeURIComponent(ADMIN_USER)}&password=${encodeURIComponent(process.env.SELFTEST_ADMIN_PW || '000000')}`,
    });
    const admFormCookie = (rAdmForm.headers.get('set-cookie') || '').split(';')[0];
    ok('POST /admin/login form-urlencoded redirects 302 with lg_adm cookie', rAdmForm.status === 302 && admFormCookie.startsWith('lg_adm='));

    const rAdmLogin = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USER, password: process.env.SELFTEST_ADMIN_PW || '000000' }),
    });
    const admCookie = (rAdmLogin.headers.get('set-cookie') || '').split(';')[0];
    ok('POST /api/admin/login issues hardened lg_adm cookie', rAdmLogin.status === 200 && admCookie.startsWith('lg_adm='));

    const rAdmPage = await fetch(`${base}/admin`, { headers: { Cookie: admCookie } });
    const admHtml = await rAdmPage.text();
    ok('GET /admin renders 4-tab console with properly scripted Caption Studio & noindex',
      rAdmPage.status === 200 && admHtml.includes('tab-orders') && admHtml.includes('customCapCard') && admHtml.includes('tab-tools') && admHtml.includes('var DEFAULT_RENDER_HOST') && (rAdmPage.headers.get('x-robots-tag') || '').includes('noindex')
    );

    const rAdmOrders = await fetch(`${base}/api/admin/orders`, { headers: { Cookie: admCookie } });
    const admOrdJson = await rAdmOrders.json();
    ok('GET /api/admin/orders reports real revenue stats', rAdmOrders.status === 200 && admOrdJson.stats?.totalRevenue === 40000 && admOrdJson.stats?.paidCount === 1);

    // 5) Wallet Balance, 5-Min Auto-Rotating QR, Idempotency, Webhook Deduplication, SQLi Rejection & Admin Password DB
    const rSqli = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: "' OR '1'='1", password: 'Password123!' }),
    });
    ok('SQLi payload username rejected (400)', rSqli.status === 400);

    const rAdj1 = await fetch(`${base}/api/admin/wallet-adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie },
      body: JSON.stringify({ username: 'khach_test', mode: 'credit', amount: 25000, idempotencyKey: 'adm-k1' }),
    });
    const rAdj2 = await fetch(`${base}/api/admin/wallet-adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie },
      body: JSON.stringify({ username: 'khach_test', mode: 'credit', amount: 25000, idempotencyKey: 'adm-k1' }),
    });
    const adj1 = await rAdj1.json();
    const adj2 = await rAdj2.json();
    ok('Admin wallet credit + idempotencyKey prevents duplicate charge (25000 once)',
      rAdj1.status === 200 && adj1.balanceAfter === 25000 && rAdj2.status === 200 && adj2.idempotentHit === true && adj2.balanceAfter === 25000
    );

    const rTop1 = await fetch(`${base}/api/wallet/topup-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ amount: 40000, idempotencyKey: 'tp-req-1' }),
    });
    const tp1 = await rTop1.json();
    const rTopRot = await fetch(`${base}/api/wallet/refresh-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ topupCode: tp1.topup?.topupCode, force: true }),
    });
    const tpRot = await rTopRot.json();
    const napCode = tpRot.topup?.topupCode || '';
    ok('5-min topup QR auto-rotates to fresh NAP code with 5m expiry',
      rTop1.status === 200 && /^NAP[A-Z0-9]{6}$/.test(tp1.topup?.topupCode || '') &&
      rTopRot.status === 200 && tpRot.rotated === true && napCode !== tp1.topup?.topupCode &&
      Date.parse(tpRot.topup?.qrExpiresAt || '') > Date.now() + 240000
    );

    const rWhNap1 = await fetch(`${base}/api/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Apikey selftest-mb-webhook-sec' },
      body: JSON.stringify({ transferType: 'in', transferAmount: 40000, content: `Nap tien ${napCode}`, referenceCode: 'FT_NAP_1' }),
    });
    const rWhNap2 = await fetch(`${base}/api/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Apikey selftest-mb-webhook-sec' },
      body: JSON.stringify({ transferType: 'in', transferAmount: 40000, content: `Nap tien ${napCode}`, referenceCode: 'FT_NAP_1' }),
    });
    const whNap1 = await rWhNap1.json();
    const whNap2 = await rWhNap2.json();
    ok('MB Bank webhook auto-credits NAP wallet & deduplicates duplicate bankTxId',
      rWhNap1.status === 200 && whNap1.matched.includes(napCode) &&
      rWhNap2.status === 200 && whNap2.matched.length === 0 && whNap2.duplicates.includes(napCode)
    );

    const rBuyBal1 = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ plan: 'full', payWithBalance: true, idempotencyKey: 'buy-bal-1' }),
    });
    const rBuyBal2 = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ plan: 'full', payWithBalance: true, idempotencyKey: 'buy-bal-1' }),
    });
    const buyBal1 = await rBuyBal1.json();
    const buyBal2 = await rBuyBal2.json();
    ok('Idempotent balance order deducts 40000 once (65000->25000) & unlocks immediately',
      rBuyBal1.status === 200 && buyBal1.order?.status === 'paid' && buyBal1.balanceAfter === 25000 &&
      rBuyBal2.status === 200 && buyBal2.idempotentHit === true && buyBal2.order?.orderCode === buyBal1.order?.orderCode
    );

    const rOrdQrRef = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ plan: 'standard', payWithBalance: false, idempotencyKey: 'qr-ref-1' }),
    });
    const ordQr = await rOrdQrRef.json();
    const rOrdRef = await fetch(`${base}/api/orders/refresh-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode: ordQr.order?.orderCode, force: true }),
    });
    const ordRefJson = await rOrdRef.json();
    ok('Pending order 5-min QR refresh bumps qrNonce & extends expiry',
      rOrdRef.status === 200 && ordRefJson.refreshed === true && ordRefJson.order?.qrNonce === 2
    );

    const rTopPage = await fetch(`${base}/topup`, { headers: { Cookie: regCookie } });
    const topPageHtml = await rTopPage.text();
    ok('GET /topup renders wallet topup QR + 5-min countdown', rTopPage.status === 200 && topPageHtml.includes('topupCountdown') && topPageHtml.includes('0782771712'));

    const rOrdWeb2m = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ plan: 'standard', payWithBalance: false, idempotencyKey: 'web2m-ord-1' }),
    });
    const ordW2m = await rOrdWeb2m.json();
    const w2mCode = ordW2m.order?.orderCode || '';
    const rWhWeb2m = await fetch(`${base}/api/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Apikey selftest-mb-webhook-sec' },
      body: JSON.stringify({
        status: true,
        transactions: [{ type: 'IN', transactionID: 'W2M998811', amount: 20000, description: `MBVCB ${w2mCode}` }],
      }),
    });
    const w2mJson = await rWhWeb2m.json();
    ok('POST /api/payment/webhook accepts Web2M transactions[] payload', rWhWeb2m.status === 200 && w2mJson.success && w2mJson.matched.includes(w2mCode));
    const rCrossDiffUser = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regCookie },
      body: JSON.stringify({ orderCode: w2mCode, username: 'third_diff_user' }),
    });
    ok('1 web account locked to 1 Locket username across all orders (409)', rCrossDiffUser.status === 409);

    // Hashed session revocation & Admin password update in DB
    const rAdmPass = await fetch(`${base}/api/admin/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie },
      body: JSON.stringify({ newPassword: 'NewAdmPass99!' }),
    });
    const rAdmOldAfter = await fetch(`${base}/api/admin/orders`, { headers: { Cookie: admCookie } });
    const rAdmNewLogin = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USER, password: 'NewAdmPass99!' }),
    });
    const newAdmCookie = (rAdmNewLogin.headers.get('set-cookie') || '').split(';')[0];
    ok('POST /api/admin/password updates DB hash, revokes old hashed token, accepts new pw',
      rAdmPass.status === 200 && rAdmOldAfter.status === 401 && rAdmNewLogin.status === 200 && newAdmCookie.startsWith('lg_adm=')
    );

    const rAdmCancel = await fetch(`${base}/api/admin/order-cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: newAdmCookie },
      body: JSON.stringify({ orderCode, remove: false }),
    });
    const rProfAfterRevoke = await fetch(`${base}/profile/${encodeURIComponent(paidTok)}.mobileconfig`);
    ok('POST /api/admin/order-cancel revokes bound user & blocks profile download (403)', rAdmCancel.status === 200 && rProfAfterRevoke.status === 403);
  } finally {
    setInMemoryTestDb(null);
    if (prevWebhookSec === undefined) delete process.env.LOCKETGOLD_WEBHOOK_SECRET;
    else process.env.LOCKETGOLD_WEBHOOK_SECRET = prevWebhookSec;
    await new Promise((r) => srv.close(r));
  }

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  process.exitCode = fail ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  if (process.argv.includes('--selftest')) {
    runSelftest();
  } else if (process.argv.includes('--serve')) {
    const port = Number(process.env.PORT || 3000);
    http.createServer((req, res) => handler(req, res)).listen(port, '0.0.0.0', () => {
      console.log(`[vercel-preview] http://127.0.0.1:${port}`);
    });
  }
}
