#!/usr/bin/env node
// language: JavaScript (ESM), file: locketgold.mjs, target: Node >= 20, zero dependencies
// Single-file Locket Gold auto-upgrade server: CA + DoH + TLS MITM + control UI.
// Chay local:  node locketgold.mjs
// Chay VPS:    node locketgold.mjs --ip <IP VPS>
// Test:        node locketgold.mjs --selftest
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns';
import tls from 'node:tls';
import { execFile } from 'node:child_process';
import { Duplex } from 'node:stream';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.LOCKETGOLD_DATA || path.join(HERE, 'locketgold-data');
const DEBUG_LOGS = process.env.LOCKETGOLD_DEBUG === '1';
const DOH_HOST = 'dns.locketgold.local';
const FIREBASE_STORAGE_HOST = 'firebasestorage.googleapis.com';
const INTERCEPT = new Set([
  'api.revenuecat.com',
  'api.locketcamera.com',
  'firebaseremoteconfig.googleapis.com',
  'firebaseremoteconfigrealtime.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'us-central1-locket-4252a.cloudfunctions.net',
  FIREBASE_STORAGE_HOST,
]);
// Worker AI Filter/Photobooth cua Nightmarket (script locket_pb_req.js): nhan request generateFilteredImage.
const PB_WORKER_HOST = 'locket-vip.mhiep20077.workers.dev';
// RC realtime stream: ta tu tra ConfigUpdate voi target version = RC_TARGET_VERSION (khop patched RC)
// de app luon auto-fetch ban config da patch (Photobooth, 60s, mic...).
const REALTIME_RC_HOST = 'firebaseremoteconfigrealtime.googleapis.com';
let RC_TARGET_VERSION = String(Date.now());
// Fallback mac dinh; thuc te moi username/UID dang ky qua /api/profile hoac JWT/RevenueCat deu duoc tu dong them vao goldUids/goldUsernames.
const SELF_UID = 'i4bCKsJ3OqbBwlmvvJPP8jbLyr72';
const SELF_USERNAMES = ['tdat1601'];
const AUTH_TTL = 365 * 24 * 60 * 60 * 1000; // Vinh vien (365 ngay, tu gia han moi lan ket noi)

const goldUids = new Set([SELF_UID]);
const goldUsernames = new Set(SELF_USERNAMES.map((u) => u.toLowerCase()));
const clientUidByIp = new Map(); // ip -> uid

function setCappedMap(map, key, val, maxSize = 4000) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= maxSize) {
    const first = map.keys().next();
    if (!first.done) map.delete(first.value);
  }
  map.set(key, val);
}

function registerGoldUser({ uid, username, ip } = {}) {
  let added = false;
  if (typeof uid === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(uid.trim())) {
    const cleanUid = uid.trim();
    if (!goldUids.has(cleanUid)) { goldUids.add(cleanUid); added = true; }
    const cleanIp = String(ip || '').replace(/^::ffff:/, '');
    if (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1') setCappedMap(clientUidByIp, cleanIp, cleanUid, 5000);
  }
  if (typeof username === 'string' && username.trim()) {
    const cleanU = username.trim().replace(/^@/, '').toLowerCase();
    if (cleanU && !goldUsernames.has(cleanU)) { goldUsernames.add(cleanU); added = true; }
  }
  return added;
}

function extractUidFromAuthHeader(authHeader) {
  try {
    const s = String(authHeader || '').trim();
    const m = s.match(/^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i);
    if (!m) return null;
    const payload = JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString('utf8'));
    const uid = payload && (payload.user_id || payload.sub || payload.uid);
    return (typeof uid === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(uid)) ? uid : null;
  } catch { return null; }
}

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes('--' + name);

// ===================== DER / X.509 (pure node:crypto) =====================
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

const ipToBytes = (ip) => Buffer.from(ip.split('.').map(Number));

function buildCert({ subjectCn, issuerDn, publicKey, signerKey, isCA, days, sanDns = [], sanIps = [], issuerKeyId }) {
  const spki = crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  const keyId = crypto.createHash('sha1').update(spki).digest();
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const now = Date.now();
  const validity = dSeq(dUtcTime(new Date(now - 86400000)), dUtcTime(new Date(now + days * 86400000)));
  const subject = dSeq(
    attr('2.5.4.3', subjectCn),
    attr('2.5.4.10', 'LocketGold'),
    attr('2.5.4.6', 'VN', 0x13),
  );

  const exts = [];
  const ext = (oid, critical, value) =>
    dSeq(encOid(oid), ...(critical ? [dBool(true)] : []), dOctet(value));

  exts.push(ext('2.5.29.19', true, isCA ? dSeq(dBool(true)) : dSeq()));
  // CA: digitalSignature + keyCertSign + cRLSign -> bits 0,5,6 = 0x86, unused 1
  // Leaf: digitalSignature + keyEncipherment -> bits 0,2 = 0xA0, unused 5
  exts.push(ext('2.5.29.15', true, isCA ? dBits(Buffer.from([0x86]), 1) : dBits(Buffer.from([0xa0]), 5)));
  if (!isCA) exts.push(ext('2.5.29.37', false, dSeq(encOid('1.3.6.1.5.5.7.3.1'))));
  if (sanDns.length || sanIps.length) {
    const names = [
      ...sanDns.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))),
      ...sanIps.map((ip) => tlv(0x87, ipToBytes(ip))),
    ];
    exts.push(ext('2.5.29.17', false, dSeq(...names)));
  }
  exts.push(ext('2.5.29.14', false, dOctet(keyId)));
  exts.push(ext('2.5.29.35', false, dSeq(tlv(0x80, issuerKeyId))));

  const tbs = dSeq(
    tlv(0xa0, dInt(2)),
    dInt(serial),
    SHA256_RSA,
    issuerDn,
    validity,
    subject,
    spki,
    tlv(0xa3, dSeq(...exts)),
  );
  const sig = crypto.sign('sha256', tbs, signerKey);
  const certDer = dSeq(tbs, SHA256_RSA, dBits(sig, 0));
  return { der: certDer, pem: toPem('CERTIFICATE', certDer), keyId };
}

const toPem = (label, derBuf) => {
  const b64 = derBuf.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
};

// ===================== CA + LEAF CACHE =====================
const CA_KEY = path.join(DATA_DIR, 'ca.key.pem');
const CA_PEM = path.join(DATA_DIR, 'ca.crt.pem');
const CA_DER = path.join(DATA_DIR, 'ca.der');

let ca = null;
const leafCache = new Map();

function ensureCA() {
  if (ca) return ca;
  fs.mkdirSync(DATA_DIR, { recursive: true });

  // Ho tro nap CA tu env secret (Fly.io / Docker) ma khong can luu ca.key.pem trong Git
  if (!fs.existsSync(CA_KEY) && process.env.LOCKETGOLD_CA_KEY_B64) {
    try { fs.writeFileSync(CA_KEY, Buffer.from(process.env.LOCKETGOLD_CA_KEY_B64.trim(), 'base64'), { mode: 0o600 }); } catch { /* bo qua */ }
  }
  if (!fs.existsSync(CA_PEM) && process.env.LOCKETGOLD_CA_PEM_B64) {
    try { fs.writeFileSync(CA_PEM, Buffer.from(process.env.LOCKETGOLD_CA_PEM_B64.trim(), 'base64')); } catch { /* bo qua */ }
  }

  if (fs.existsSync(CA_KEY) && fs.existsSync(CA_PEM)) {
    const keyPem = fs.readFileSync(CA_KEY, 'utf8');
    const certPem = fs.readFileSync(CA_PEM, 'utf8');
    const x = new crypto.X509Certificate(certPem);
    const pub = crypto.createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
    ca = { keyPem, certPem, der: x.raw, keyId: crypto.createHash('sha1').update(pub).digest() };
    return ca;
  }

  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyId = crypto.createHash('sha1')
    .update(crypto.createPublicKey(pair.publicKey).export({ type: 'spki', format: 'der' }))
    .digest();
  const cert = buildCert({
    subjectCn: 'LocketGold Root CA',
    issuerDn: CA_DN,
    publicKey: pair.publicKey,
    signerKey: pair.privateKey,
    isCA: true,
    days: 3650,
    issuerKeyId: keyId,
  });

  fs.writeFileSync(CA_KEY, pair.privateKey, { mode: 0o600 });
  fs.writeFileSync(CA_PEM, cert.pem);
  fs.writeFileSync(CA_DER, cert.der);
  ca = { keyPem: pair.privateKey, certPem: cert.pem, der: cert.der, keyId: cert.keyId };
  return ca;
}

const TLS_TICKET_KEYS = crypto.randomBytes(48);
const tlsCtxCache = new Map();
function secureCtxFor(host) {
  const name = String(host || '').toLowerCase() || 'api.locketcamera.com';
  const hit = tlsCtxCache.get(name);
  if (hit) return hit;
  const leaf = leafFor(name);
  const ctx = tls.createSecureContext({
    key: leaf.key,
    cert: leaf.cert,
    ticketKeys: TLS_TICKET_KEYS,
    sessionTimeout: 600,
  });
  tlsCtxCache.set(name, ctx);
  return ctx;
}
function leafFor(host, extraIps = []) {
  const key = host + '|' + extraIps.join(',');
  if (leafCache.has(key)) return leafCache.get(key);
  const c = ensureCA();
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const cert = buildCert({
    subjectCn: host,
    issuerDn: CA_DN,
    publicKey: pair.publicKey,
    signerKey: c.keyPem,
    isCA: false,
    days: 397,
    sanDns: [host],
    sanIps: extraIps,
    issuerKeyId: c.keyId,
  });
  const out = { key: pair.privateKey, cert: cert.pem };
  leafCache.set(key, out);
  return out;
}

// ===================== PATCHERS =====================
const LIFETIME = 'locket_gold_lifetime';
// Bản chuẩn của locketgoldvn.cloud (đã mổ MITM 103.116.52.36): 197 entitlement key,
// expired 2054-04-25, product locket_2400_1y. App check entitlement["Gold"] + các tên
// filter/video/caption/... nên nhồi đủ bộ để mọi nhánh code đều thấy "đã mua".
const ENTITLEMENT_KEYS = [
  'Gold', 'gold', 'locket_gold', 'filters', 'filter', 'Filters', 'Filter',
  'camera_filters', 'camera_filter', 'camera_filter_sheet', 'all_filters', 'effects',
  'ai_filters', 'ai_filter', 'custom_filters', 'custom_filter', 'dazz_camera', 'digicam',
  'vintage_cameras', 'film_cameras', 'retro_cameras', 'camera_viewfinder_controls',
  'video', 'video_upload', 'camera_roll_video', 'extended_video', 'longer_video',
  'longer_videos', 'video_15s', 'video_30s', 'video_60s', 'video_duration',
  'longer_video_30s', 'longer_video_60s', 'camera_roll_video_30s', 'camera_roll_video_60s',
  'video_upload_30s', 'video_upload_60s', 'upload_video_30s', 'upload_video_60s',
  'upload_video', 'longer_video_upload', 'extended_video_upload', 'upload_longer_video',
  'upload_extended_video', 'camera_roll_longer_video', 'camera_roll_extended_video',
  'camera_roll_30s', 'camera_roll_15s', 'camera_roll_60s', 'allow_30s_video',
  'allow_60s_video', 'allow_longer_video', '30s_video', '60s_video', '30s_video_upload',
  '60s_video_upload', '30s_camera_roll', '60s_camera_roll', 'can_upload_60s_video',
  'can_record_60s_video', 'video_trim', 'video_trimming', 'video_trimmer', 'camera_roll_trim',
  'camera_roll_video_trim', 'gallery_video', 'gallery_video_30s', 'gallery_video_60s',
  'gallery_upload', 'library_video', 'library_video_30s', 'library_video_60s',
  'photo_library_video', 'photo_library_video_30s', 'photo_library_video_60s',
  'gold_camera_roll', 'gold_camera_roll_video', 'gold_video_upload', 'gold_video_30s',
  'gold_video_60s', 'gold_video_15s', 'gold_longer_video', 'gold_extended_video',
  'captions', 'caption', 'custom_captions', 'custom_caption', 'extended_captions',
  'extended_caption', 'long_captions', 'long_caption', 'dynamic_captions', 'dynamic_caption',
  'caption_styles', 'caption_icons', 'caption_options', 'caption_prompts', 'zodiac_captions',
  'holiday_captions', 'quote_captions', 'breaking_news', 'breaking_news_caption',
  'color_palette', 'music_caption', 'link_caption', 'poll_caption', 'weather_caption',
  'location_caption', 'time_caption', 'review_caption', 'streak_caption',
  'locket_count_caption', 'unlimited_captions', 'all_captions', 'all_overlays', 'overlays',
  'overlay', 'overlay_picker', 'overlay_items', 'overlay_navigator', 'music', 'poll', 'links',
  'link', 'comments', 'comment', 'rollcall', 'private_mode', 'viewer_mode', 'private_viewing',
  'close_friends', 'best_friends', 'privacy', 'unlimited_friends', 'custom_widget_frames',
  'widget_frames', 'custom_frames', 'widget_frame', 'frames', 'custom_widget_frame', 'widget',
  'widgets', 'streak_recovery', 'streakRecovery', 'app_icon_picker', 'app_icons',
  'custom_app_icons', 'app_icon', 'camera_roll', 'camera_roll_enabled', 'camera_theme',
  'camera_themes', 'themes', 'theme', 'locket_views', 'moment_views', 'locket_view',
  'moment_view', 'moment_viewers', 'moment_views_v2', 'activity_bar', 'profile_badge',
  'profileBadge', 'gold_since_badge', 'goldSinceBadge', 'gold_badge_profile_menu', 'gold_badge',
  'badge', 'crown', 'gold_crown', 'crown_badge', 'gold_profile_badge', 'profile_gold_badge',
  'gold_crown_badge', 'vip_badge', 'subscriber_badge', 'membership_badge', 'gold_member',
  'gold_status', 'profile_badge_enabled', 'badge_enabled', 'gold_badge_enabled', 'locket_badge',
  'locket_crown', 'locket_gold_badge', 'remove_ads', 'groups', 'qr_code', 'user_qr', 'qr_user',
  'direct_message_camera', 'dm_camera', 'photo_reply', 'reply_moment_photo',
  'review_caption_location', 'send_to_self',
];
// moc thoi gian giong template cua ho (2054-04-25), product locket_2400_1y
const RC_PURCHASE = '2004-05-03T00:00:00Z';
const RC_EXPIRES = '2054-04-25T09:22:06Z';
const RC_PRODUCT = 'locket_2400_1y';
const REAL_GOLD_PRODUCTS = [
  'locket_299_1m', 'locket_299_1m_only', 'locket_2400_1y',
  'locket_199_1m', 'locket_199_1m_only', 'locket_1600_1y',
  'locket_399_1m', 'locket_399_1m_only', 'locket_3600_1y', 'locket_3600_1y_yearly_trial',
  'locket_399_1m_yearly_trial', 'locket_499_1m', 'locket_499_1m_only', 'locket_4800_1y',
  'locket_599_1m', 'locket_599_1m_only', 'locket_6000_1y',
  'locket_099_1m', 'locket_099_1m_only', 'locket_800_1y',
  'locket_1000_1y_only', 'locket_1500_1y_only', 'locket_2000_1y_only',
];
const PRODUCT_IDS = [
  LIFETIME, 'locket_gold', 'locket_gold_plus', 'locket_gold_premium',
  'locket_gold_pro', 'locket_gold_ultra', 'locket_gold_monthly', 'locket_gold_annual',
  'locket_gold_yearly', 'locket_gold_3s', 'locket_gold_15s', 'locket_gold_30s',
];

function make_sub(id) {
  return {
    auto_resume_date: null,
    billing_issues_detected_at: null,
    expires_date: RC_EXPIRES,
    grace_period_expires_date: null,
    is_sandbox: false,
    original_purchase_date: RC_PURCHASE,
    ownership_type: 'PURCHASED',
    period_type: 'normal',
    product_plan_identifier: null,
    purchase_date: RC_PURCHASE,
    refunded_at: null,
    store: 'app_store',
    unsubscribe_detected_at: null,
  };
}

// Patch RevenueCat day du (Gold + 197 entitlement keys + ca locket_2400_1y va locket_1600_1y) de mo khoa 100% tinh nang.
const NM_GOLD_PRODUCT = 'locket_1600_1y';
const NM_ALT_PRODUCT = 'locket_2400_1y';
const NM_PURCHASE = '2024-09-21T08:56:07Z';
const NM_ORIG_PURCHASE = '2024-09-21T08:56:07Z';
const NM_EXPIRES_TTL_MS = 4 * 3600 * 1000; // Hạn ngắn hạn 4h tự gia hạn mỗi lần qua MITM, tránh khách tắt DNS dùng cache tới năm 2099
function patchRevenueCat(json) {
  const sub = json?.subscriber;
  if (!sub || typeof sub !== 'object') return json;
  const rollingExpires = new Date(Date.now() + NM_EXPIRES_TTL_MS).toISOString();
  sub.entitlements = sub.entitlements && typeof sub.entitlements === 'object' ? sub.entitlements : {};
  const entObj = (prod) => ({
    grace_period_expires_date: null,
    purchase_date: NM_PURCHASE,
    product_identifier: prod,
    expires_date: rollingExpires,
  });
  sub.entitlements.Gold = entObj(NM_GOLD_PRODUCT);
  for (const k of ENTITLEMENT_KEYS) {
    if (k === 'Gold') continue;
    sub.entitlements[k] = entObj(NM_ALT_PRODUCT);
  }
  sub.subscriptions = sub.subscriptions && typeof sub.subscriptions === 'object' ? sub.subscriptions : {};
  for (const prod of [NM_GOLD_PRODUCT, NM_ALT_PRODUCT]) {
    sub.subscriptions[prod] = {
      auto_resume_date: null,
      display_name: prod,
      is_sandbox: false,
      ownership_type: 'PURCHASED',
      billing_issues_detected_at: null,
      management_url: 'https://apps.apple.com/account/subscriptions',
      period_type: 'normal',
      price: { amount: 399000.0, currency: 'VND' },
      expires_date: rollingExpires,
      grace_period_expires_date: null,
      refunded_at: null,
      unsubscribe_detected_at: null,
      original_purchase_date: NM_ORIG_PURCHASE,
      purchase_date: NM_PURCHASE,
      store: 'app_store',
      store_transaction_id: '2000001108724193',
    };
  }
  if (!sub.original_purchase_date) sub.original_purchase_date = NM_ORIG_PURCHASE;
  if (!sub.first_seen) sub.first_seen = NM_ORIG_PURCHASE;
  sub.last_seen = new Date().toISOString();
  return json;
}

// Trang thai toggle "Locket Gold badge" theo tung UID (mac dinh bat = true cho moi username).
const BADGE_STATE_FILE = path.join(DATA_DIR, 'badge-state.json');
let badgeState; // fallback mac dinh = true
const badgeStateByUid = new Map();
try {
  const saved = JSON.parse(fs.readFileSync(BADGE_STATE_FILE, 'utf8'));
  badgeState = saved.enabled;
  if (saved && saved.byUid && typeof saved.byUid === 'object') {
    for (const [k, v] of Object.entries(saved.byUid)) {
      if (typeof v === 'boolean') badgeStateByUid.set(k, v);
    }
  }
} catch { badgeState = undefined; }
function getBadgeState(uid = null) {
  if (uid) return badgeStateByUid.has(uid) ? badgeStateByUid.get(uid) : true;
  return badgeState !== undefined ? badgeState : true;
}
let badgeSaveTimer = null;
function setBadgeState(on, uid = null) {
  if (uid) badgeStateByUid.set(uid, Boolean(on));
  else badgeState = Boolean(on);
  if (badgeSaveTimer) return;
  badgeSaveTimer = setTimeout(() => {
    badgeSaveTimer = null;
    const payload = JSON.stringify({
      enabled: badgeState !== undefined ? badgeState : true,
      byUid: Object.fromEntries(badgeStateByUid),
    });
    fs.promises.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.promises.writeFile(BADGE_STATE_FILE, payload))
      .catch(() => {});
  }, 500);
}
const BADGE_REQ_KEYS = new Set([
  'badge', 'profile_badge', 'profileBadge', 'show_badge', 'showBadge', 'gold_badge', 'goldBadge',
  'profile_badge_enabled', 'badge_enabled', 'gold_badge_enabled', 'badge_visible',
  'profile_badge_visible', 'showProfileBadge', 'show_profile_badge',
  'show_gold_badge', 'showGoldBadge', 'locket_gold_badge', 'locketGoldBadge',
  'badge_type', 'badgeType', 'profile_badge_type', 'profileBadgeType', 'selected_badge', 'selectedBadge',
]);
// Doc y dinh bat/tat badge tu request body (Settings toggle) — undefined neu request khong lien quan.
function readBadgeHint(bodyBuf) {
  if (!bodyBuf || !bodyBuf.length) return undefined;
  try {
    const walk = (o, depth, insideBadge = false) => {
      if (!o || typeof o !== 'object' || depth > 5) return undefined;
      for (const k of Object.keys(o)) {
        const isBadgeKey = BADGE_REQ_KEYS.has(k) || /badge/i.test(k);
        const isChildStateKey = insideBadge && /^(enabled|active|show|visible|value|id|type)$/i.test(k);
        const v = o[k];
        if (isBadgeKey || isChildStateKey) {
          if (v === true || v === 1 || v === 'locket_gold' || v === 'gold' || v === 'gold_badge' || v === 'enabled') return true;
          if (v === false || v === 0 || v === null || v === '' || v === 'none' || v === 'off' || v === 'disabled') return false;
          if (v && typeof v === 'object') {
            const r = walk(v, depth + 1, true);
            if (r !== undefined) return r;
          }
        }
      }
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === 'object') {
          const r = walk(v, depth + 1, insideBadge || BADGE_REQ_KEYS.has(k) || /badge/i.test(k));
          if (r !== undefined) return r;
        }
      }
      return undefined;
    };
    return walk(JSON.parse(bodyBuf.toString('utf8')), 0, false);
  } catch { return undefined; }
}
const SELF_EMAILS = ['datphan1612002@gmail.com'];
function isSelfUser(u, reqUid = null) {
  if (!u || typeof u !== 'object') return false;
  const uid = typeof u.uid === 'string' ? u.uid : (typeof u.user_id === 'string' ? u.user_id : null);
  if (reqUid && uid && uid === reqUid) return true;
  if (uid && goldUids.has(uid)) return true;
  if (typeof u.username === 'string' && goldUsernames.has(u.username.toLowerCase())) {
    if (uid) registerGoldUser({ uid, username: u.username });
    return true;
  }
  if (typeof u.email === 'string' && SELF_EMAILS.includes(u.email.toLowerCase())) {
    if (uid) registerGoldUser({ uid });
    return true;
  }
  return false;
}

function patchLocket(json, onOverride, reqUid = null, forceSelf = false) {
  const on = onOverride !== undefined ? onOverride : getBadgeState(reqUid);
  const fill = (u) => {
    const uid = typeof u.uid === 'string' ? u.uid : (typeof u.user_id === 'string' ? u.user_id : null);
    if (uid) registerGoldUser({ uid, username: typeof u.username === 'string' ? u.username : undefined });
    // Flag Gold du cho app UI + logic (badge toggle, gold badge, subscription state).
    u.badge = on ? 'locket_gold' : null;
    u.badge_tier = on ? 'gold' : null;
    u.profile_badge = on ? 'locket_gold' : null;
    u.profileBadge = on ? 'locket_gold' : null;
    u.show_badge = on;
    u.profile_badge_enabled = on;
    u.profileBadgeEnabled = on;
    u.gold_badge_enabled = on;
    u.badge_enabled = on;
    u.is_gold = true;
    u.has_gold = true;
    u.gold = true;
    u.gold_subscription = true;
    u.has_gold_subscription = true;
    u.tier = 'gold';
    u.subscription_status = 'active';
    u.can_use_filters = true;
    u.can_use_gold_features = true;
    u.can_generate_filtered_image = true;
    u.can_create_filtered_image = true;
    u.has_ai_access = true;
    u.filter_access = true;
    for (const k of ['isGold', 'hasGold', 'is_premium', 'isPremium', 'premium']) {
      if (k in u) u[k] = true;
    }
    if ('plan' in u && !u.plan) u.plan = 'gold';
  };
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    const hasUserKeys = typeof o.uid === 'string' || typeof o.user_id === 'string' || typeof o.username === 'string' || 'badge' in o || 'profile_badge' in o || 'is_gold' in o;
    if (hasUserKeys && (forceSelf || isSelfUser(o, reqUid))) fill(o);
    for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v, depth + 1);
  };
  walk(json, 0);
  return json;
}

// Strip toan bo trang thai Gold/badge/quyen loi ve Free cho user bi khoa (khong goi registerGoldUser).
function stripLocketGold(json, reqUid = null, forceSelf = false) {
  const clear = (u) => {
    u.badge = null;
    u.badge_tier = null;
    u.profile_badge = null;
    u.profileBadge = null;
    u.show_badge = false;
    u.show_gold_badge = false;
    u.profile_badge_enabled = false;
    u.profileBadgeEnabled = false;
    u.gold_badge_enabled = false;
    u.badge_enabled = false;
    u.is_gold = false;
    u.has_gold = false;
    u.gold = false;
    u.gold_subscription = false;
    u.has_gold_subscription = false;
    u.tier = 'free';
    u.subscription_status = 'none';
    u.can_use_filters = false;
    u.can_use_gold_features = false;
    u.can_generate_filtered_image = false;
    u.can_create_filtered_image = false;
    u.has_ai_access = false;
    u.filter_access = false;
    for (const k of ['isGold', 'hasGold', 'is_premium', 'isPremium', 'premium']) {
      if (k in u) u[k] = false;
    }
    if ('plan' in u) u.plan = 'free';
  };
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    const hasUserKeys = typeof o.uid === 'string' || typeof o.user_id === 'string' || typeof o.username === 'string' || 'badge' in o || 'profile_badge' in o || 'is_gold' in o;
    if (hasUserKeys && (forceSelf || isSelfUser(o, reqUid))) clear(o);
    for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v, depth + 1);
  };
  walk(json, 0);
  return json;
}

// PostMomentV2: KHONG chen field la vao payload — chi lat co muted/is_muted/video_muted -> false neu client da gui san trong payload.
function unmuteExistingFields(o, depth = 0) {
  let changed = false;
  if (!o || typeof o !== 'object' || depth > 8) return false;
  if (Array.isArray(o)) {
    for (const item of o) if (unmuteExistingFields(item, depth + 1)) changed = true;
    return changed;
  }
  for (const k of Object.keys(o)) {
    if (/^(?:muted|is_muted|video_muted|audio_muted|mute_video|isMuted|videoMuted|audioMuted)$/i.test(k) && o[k] === true) {
      o[k] = false;
      changed = true;
    } else if (/^(?:has_audio|hasAudio|sound_enabled|soundEnabled|audio_enabled|audioEnabled)$/i.test(k) && o[k] === false) {
      o[k] = true;
      changed = true;
    } else if (o[k] && typeof o[k] === 'object') {
      if (unmuteExistingFields(o[k], depth + 1)) changed = true;
    }
  }
  return changed;
}

function patchLocketRequest(urlPath, body) {
  if (!/^\/postMoment(?:V2|V3)?(\?|$)/i.test(String(urlPath || ''))) return body;
  try {
    const j = JSON.parse(body.toString('utf8'));
    const d = j && j.data && typeof j.data === 'object' ? j.data : j;
    if (d && typeof d === 'object') {
      const muteFlags = {};
      for (const k of Object.keys(d)) {
        if (/mute|audio|sound|video|duration/i.test(k)) muteFlags[k] = d[k];
      }
      console.log(`[postMoment-req] keys=${Object.keys(d).join(',')} audioFlags=${JSON.stringify(muteFlags).slice(0, 220)}`);
    }
    if (unmuteExistingFields(j)) return Buffer.from(JSON.stringify(j));
  } catch { /* giu nguyen body neu khong phai JSON */ }
  return body;
}

// ===================== MUSIC PREVIEW AUTO-REPAIR (SPOTIFY EMBED + ITUNES FALLBACK) =====================
const musicPreviewCache = new Map();
const MUSIC_PREVIEW_HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MUSIC_PREVIEW_MISS_TTL_MS = 10 * 60 * 1000;

function normalizeMusicText(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:feat|ft|prod)\.?\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getCachedMusicPreview(key) {
  const hit = musicPreviewCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.exp) { musicPreviewCache.delete(key); return undefined; }
  return hit.url;
}

function setCachedMusicPreview(key, url) {
  if (musicPreviewCache.size >= 500) {
    const firstKey = musicPreviewCache.keys().next().value;
    if (firstKey !== undefined) musicPreviewCache.delete(firstKey);
  }
  musicPreviewCache.set(key, {
    url: url || null,
    exp: Date.now() + (url ? MUSIC_PREVIEW_HIT_TTL_MS : MUSIC_PREVIEW_MISS_TTL_MS),
  });
}

function extractTiktokUrlFromOverlay(ov) {
  if (!ov || typeof ov !== 'object') return '';
  const p = ov.data?.payload || ov.payload || ov.caption || ov;
  const candidates = [p?.url, p?.link_url, p?.href, ov.data?.url, ov.url];
  for (const c of candidates) {
    const m = String(c || '').match(/https?:\/\/(?:(?:vt|vm|www|m)\.)?tiktok\.com\/[^\s"'<>]+/i);
    if (m) return m[0];
  }
  return '';
}

async function resolveTiktokAudioMeta(tiktokUrl) {
  const cleanUrl = String(tiktokUrl || '').trim();
  if (!cleanUrl) return null;
  const cacheKey = `tt:${cleanUrl}`;
  const cached = getCachedMusicPreview(cacheKey);
  if (cached !== undefined) return cached;
  try {
    const r = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(cleanUrl)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15' },
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) { setCachedMusicPreview(cacheKey, null); return null; }
    const j = await r.json();
    const d = j && j.data;
    const audioUrl = String(d?.music || d?.music_info?.play || '').trim();
    if (!/^https?:\/\//i.test(audioUrl)) { setCachedMusicPreview(cacheKey, null); return null; }
    const meta = {
      preview_url: audioUrl,
      song_title: String(d?.music_info?.title || d?.title || 'TikTok Sound').replace(/\s+/g, ' ').trim().slice(0, 120),
      artist: String(d?.music_info?.author || d?.author?.nickname || d?.author?.unique_id || 'TikTok').replace(/\s+/g, ' ').trim().slice(0, 80),
      image_url: String(d?.music_info?.cover || d?.cover || '').trim(),
      duration: Number(d?.music_info?.duration || d?.duration || 0) || 0,
    };
    setCachedMusicPreview(cacheKey, meta);
    return meta;
  } catch {
    setCachedMusicPreview(cacheKey, null);
    return null;
  }
}

function applyMusicToLinkOverlay(ov, meta) {
  if (!ov || typeof ov !== 'object' || !meta || !meta.preview_url) return false;
  ov.overlay_id = 'caption:music';
  ov.overlay_type = 'caption';
  ov.alt_text = `${meta.song_title} - ${meta.artist}`;
  if (!ov.data || typeof ov.data !== 'object') ov.data = {};
  ov.data.type = 'music';
  const prevPayload = (ov.data.payload && typeof ov.data.payload === 'object') ? ov.data.payload : {};
  const nextPayload = {
    ...prevPayload,
    preview_url: meta.preview_url,
    song_title: meta.song_title,
    artist: meta.artist,
    is_playing: false,
  };
  if (meta.image_url) {
    nextPayload.image_url = meta.image_url;
    nextPayload.album_art_url = meta.image_url;
  }
  if (meta.duration > 0) nextPayload.duration_ms = Math.round(meta.duration * 1000);
  delete nextPayload.url;
  delete nextPayload.link_url;
  delete nextPayload.link_text;
  ov.data.payload = nextPayload;
  return true;
}

async function fetchSpotifyEmbedPreview(trackId) {
  if (!trackId) return null;
  try {
    const r = await fetch(`https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15' },
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return null;
    const html = await r.text();
    const m = html.match(/"audioPreview":\s*\{\s*"url"\s*:\s*"(https:[^"]+)"/);
    return m ? m[1].replace(/\\u002F/g, '/') : null;
  } catch {
    return null;
  }
}

async function fetchItunesPreview(songTitle, artist) {
  const titleNorm = normalizeMusicText(songTitle);
  const artistNorm = normalizeMusicText(String(artist || '').split(',')[0]);
  if (!titleNorm) return null;
  const term = `${songTitle || ''} ${String(artist || '').split(',')[0] || ''}`.trim();
  for (const country of ['VN', 'US']) {
    try {
      const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=6&country=${country}`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const results = Array.isArray(j?.results) ? j.results : [];
      let best = null;
      let bestScore = 0;
      for (const item of results) {
        if (!item?.previewUrl) continue;
        const tn = normalizeMusicText(item.trackName);
        const an = normalizeMusicText(item.artistName);
        let score = 0;
        if (tn === titleNorm) score += 5;
        else if (tn.includes(titleNorm) || titleNorm.includes(tn)) score += 3;
        if (artistNorm && (an.includes(artistNorm) || artistNorm.includes(an))) score += 3;
        if (score > bestScore) { bestScore = score; best = item.previewUrl; }
      }
      if (best && bestScore >= 3) return best;
    } catch { /* thu country tiep */ }
  }
  return null;
}

function extractSpotifyTrackId(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const candidates = [
    obj.spotify_url,
    obj.url,
    obj.uri,
    obj.external_urls && obj.external_urls.spotify,
  ];
  for (const c of candidates) {
    const s = String(c || '');
    const m = s.match(/(?:open\.spotify\.com\/track\/|spotify:track:)([A-Za-z0-9]+)/i);
    if (m) return m[1];
  }
  return '';
}

async function resolveMusicPreviewUrl(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const existing = String(payload.preview_url || '').trim();
  if (/^https?:\/\//i.test(existing)) return existing;
  const trackId = extractSpotifyTrackId(payload);
  const songTitle = String(payload.song_title || payload.title || payload.name || '').trim();
  const artist = String(
    payload.artist
    || payload.artist_name
    || (Array.isArray(payload.artists) ? payload.artists.map((a) => a?.name || a).filter(Boolean).join(', ') : '')
    || ''
  ).trim();
  if (!trackId && !songTitle) return null;

  const cacheKey = trackId ? `sp:${trackId}` : `q:${normalizeMusicText(songTitle)}|${normalizeMusicText(artist)}`;
  const cached = getCachedMusicPreview(cacheKey);
  if (cached !== undefined) return cached;

  let url = await fetchSpotifyEmbedPreview(trackId);
  if (!url && songTitle) url = await fetchItunesPreview(songTitle, artist);
  setCachedMusicPreview(cacheKey, url || null);
  return url || null;
}

function collectMissingMusicOverlays(node, out = [], depth = 0, includeSpotifyTrackObj = false, linkTargets = null) {
  if (!node || typeof node !== 'object' || depth > 7) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectMissingMusicOverlays(item, out, depth + 1, includeSpotifyTrackObj, linkTargets);
    return out;
  }
  if (Array.isArray(node.overlays)) {
    for (const ov of node.overlays) {
      const p = ov?.data?.payload;
      if (p && typeof p === 'object'
          && (ov.overlay_id === 'caption:music' || ov.data?.type === 'music')
          && !String(p.preview_url || '').trim()
          && (extractSpotifyTrackId(p) || p.song_title || p.title)) {
        out.push(p);
      } else if (linkTargets && (ov?.overlay_id === 'caption:link' || ov?.data?.type === 'link')) {
        const ttUrl = extractTiktokUrlFromOverlay(ov);
        if (ttUrl) linkTargets.push({ ov, ttUrl });
      }
    }
  }
  if (includeSpotifyTrackObj
      && Object.prototype.hasOwnProperty.call(node, 'preview_url')
      && !String(node.preview_url || '').trim()
      && (extractSpotifyTrackId(node) || node.song_title || node.name)) {
    out.push(node);
  }
  for (const k of ['result', 'data', 'track', 'tracks', 'items', 'item']) {
    if (node[k] && typeof node[k] === 'object') collectMissingMusicOverlays(node[k], out, depth + 1, includeSpotifyTrackObj, linkTargets);
  }
  return out;
}

async function enrichMusicOverlaysInBody(urlPath, body, isPostReq = false) {
  const pathStr = String(urlPath || '');
  const isSpotifyEndpoint = /spotify/i.test(pathStr);
  const re = isPostReq
    ? /^\/postMoment(?:V2|V3)?(\?|$)/i
    : /^\/(?:getLatestMomentV2|getMomentV2|getMoments(?:V2)?|postMoment(?:V2|V3)?|getSpotify.*|searchSpotify.*)(\?|$)/i;
  if (!re.test(pathStr)) return body;
  try {
    const j = JSON.parse(body.toString('utf8'));
    const linkTargets = [];
    const targets = collectMissingMusicOverlays(j, [], 0, !isPostReq && isSpotifyEndpoint, linkTargets);
    if (!targets.length && !linkTargets.length) return body;
    let changed = false;
    await Promise.all([
      ...targets.map(async (p) => {
        const url = await resolveMusicPreviewUrl(p);
        if (url) { p.preview_url = url; changed = true; }
      }),
      ...linkTargets.map(async ({ ov, ttUrl }) => {
        const meta = await resolveTiktokAudioMeta(ttUrl);
        if (!isPostReq && meta && applyMusicToLinkOverlay(ov, meta)) changed = true;
      }),
    ]);
    if (changed) {
      console.log(`[music-preview] injected preview_url/tiktok for ${targets.filter((t) => t.preview_url).length}/${targets.length} spotify, ${linkTargets.length} tiktok on ${pathStr}`);
      return Buffer.from(JSON.stringify(j));
    }
  } catch { /* giu nguyen body neu khong phai JSON */ }
  return body;
}

// ===================== PATCH TOGGLES (patch-config.json) =====================
// rc=false  -> tat patch RevenueCat (can khi dung IPA MOD co san RevenueCatBypass hook trong app;
//              patch qua MITM se lam hong x-signature Trusted Entitlements -> SDK reject CustomerInfo).
// locket=false -> tat patch badge/field tren api.locketcamera.com.
const PATCH_CONFIG_FILE = path.join(DATA_DIR, 'patch-config.json');

function patchFlags() {
  try {
    const j = JSON.parse(fs.readFileSync(PATCH_CONFIG_FILE, 'utf8'));
    return { rc: j.rc !== false, locket: j.locket !== false, cfg: j.cfg !== false };
  } catch {
    return { rc: true, locket: true, cfg: true };
  }
}

function setPatchFlags(patch) {
  const cur = patchFlags();
  const next = {
    rc: typeof patch.rc === 'boolean' ? patch.rc : cur.rc,
    locket: typeof patch.locket === 'boolean' ? patch.locket : cur.locket,
    cfg: typeof patch.cfg === 'boolean' ? patch.cfg : cur.cfg,
  };
  fs.writeFileSync(PATCH_CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}

// Remote Config (Firebase) — lop 2: feature gates + co camera.
// App doc entries: key -> chuoi gia tri (vd "true", "60", JSON string).
// feature_gates: "disabled" | "enabled" | "subscriber"  -> ep het thanh "enabled"
// (khong can entitlement Gold cung mo: longer_video 60s, camera_roll, locket_views, ...).
//
// rc-boost.json = overlay 759 key rut tu template cua locketgoldvn.cloud (da doi 30s -> 60s):
// gold_max_duration nam TRONG JSON entry "camera" (Recorder.swift decode CameraConfig tu day,
// snake_case), khong phai chi key phang goldMaxDuration. Thieu key trong "camera" JSON thi
// app roi ve default 10s du feature_gates co enabled.
const RC_CAMERA_FORCE = {
  camera_styles_enabled: 'true',
  camera_filters_enabled: 'true',
  camera_filter_enabled: 'true',
  camera_filter_sheet_enabled: 'true',
  camera_filter_picker_enabled: 'true',
  camera_filter_sheet_selection_enabled: 'true',
  sheet_filters_selectable: 'true',
  camera_filter_button_enabled: 'true',
  camera_filter_v2_enabled: 'true',
  camera_filter_creation_enabled: 'true',
  camera_filter_fetch_cache_max_age_seconds: '0',
  cache_ttl_seconds: '0',
  client_cache_ttl_sec: '0',
  show_filter_button: 'true',
  showFilterButton: 'true',
  create_look_button_enabled: 'true',
  createLookButtonEnabled: 'true',
  allows_custom_filters: 'true',
  allowsCustomFilters: 'true',
  custom_filters_enabled: 'true',
  all_filters_free: 'true',
  free_filters_enabled: 'true',
  holiday_filters_enabled: 'true',
  can_use_filters: 'true',
  can_apply_filters: 'true',
  camera_filter_unlocked: 'true',
  camera_filters_unlocked: 'true',
  camera_filter_requires_gold: 'false',
  camera_filters_requires_gold: 'false',
  filter_requires_gold: 'false',
  filters_require_gold: 'false',
  filtered_image_requires_gold: 'false',
  filter_selection_enabled: 'true',
  ai_filters_enabled: 'true',
  locket_looks_enabled: 'true',
  photobooth_enabled: 'true',
  quality_mbps: '8.0',
  video_quality_mbps: '8.0',
  camera_quality_mbps: '8.0',
  camera_roll_quality_mbps: '8.0',
  camera_fps: '60',
  video_fps: '60',
  max_video_fps: '60',
  camera_microphone_enabled: 'true',
  microphone_enabled: 'true',
  camera_audio_enabled: 'true',
  audio_recording_enabled: 'true',
  video_audio_enabled: 'true',
  video_sound_enabled: 'true',
  voice_note_enabled: 'true',
  voice_notes_enabled: 'true',
  voice_message_enabled: 'true',
  voice_recording_enabled: 'true',
  default_video_muted: 'false',
  video_muted_by_default: 'false',
  internal_camera_roll_video_upload_enabled: 'true',
  camera_pause_when_offscreen_enabled: 'true',
  camera_volume_button_enabled: 'true',
  camera_viewfinder_shop_button_hidden: 'false',
  camera_roll_preview_enabled: 'true',
  camera_roll_video_trimming_enabled: 'true',
  goldMaxDuration: '60',
  gold_max_duration: '60',
  max_video_duration: '60',
  video_max_duration: '60',
  max_friends_count: '9999',
  signup_max_friends_count: '9999',
  soft_friend_limit_threshold_count: '9999',
  show_friend_limit_on_cam: 'false',
  friend_limit_mode: '0',
  moment_views_enabled: 'true',
  moment_views_v2: 'true',
  record_moment_views: 'true',
  notify_moment_views: 'true',
  history_ads_mode: 'disabled',
  history_ads_dynamic_insertion: 'false',
  captions_enabled: 'true',
  overlay_navigator_enabled: 'true',
  link_caption_link_enabled: 'true',
  music_caption_enabled: 'true',
  music_caption_song_preview_enabled: 'true',
  reply_moment_photo_enabled: 'true',
  reply_prototype_enabled: 'true',
  activity_bar_enabled: 'true',
  groups_enabled: 'true',
  profile_badge_visible: 'true',
  app_icon_enabled: 'true',
  camera_theme_enabled: 'true',
  custom_widget_frames_enabled: 'true',
};
const RC_EXTRA_GATES = [
  'longer_video', 'longer_video_60s', 'longer_videos', 'longer_videos_60s',
  'extended_video', 'extended_video_60s', 'longer_video_upload_60s',
  'camera_roll', 'camera_roll_video', 'camera_roll_video_60s', 'camera_roll_video_upload_60s',
  'camera_roll_longer_video_60s', 'photo_library_video_60s', 'gallery_video_60s',
  'video', 'video_upload_60s', 'can_record_60s_video', 'can_upload_60s_video',
  'camera_viewfinder_controls', 'camera_filters', 'camera_filter', 'camera_filter_sheet',
  'camera_filter_create', 'camera_filter_creation', 'camera_style', 'camera_styles',
  'ai_filters', 'ai_filter', 'locket_looks', 'looks', 'photobooth',
  'camera_microphone', 'microphone', 'video_audio', 'video_sound', 'audio_recording',
  'voice_note', 'voice_notes', 'voice_message', 'voice_messages', 'voice_recording',
  'audio_caption', 'voice_caption', 'record_audio', 'video_with_sound', 'mic_toggle',
  'video_trimming', 'video_upload', 'profile_badge', 'gold_badge',
  'app_icon_picker', 'camera_theme', 'unlimited_friends', 'locket_views',
  'long_captions', 'custom_captions', 'color_palette', 'captions', 'overlays',
  'custom_widget_frames', 'remove_ads', 'streak_recovery', 'private_mode', 'close_friends',
];
const RC_MAX_DURATION = 60;

let RC_BOOST = {};
try {
  // Uu tien overlay day du tu Nightmarket locketfix.js (230 key, co camera_filter_config Photobooth),
  // fallback rc-boost.json (67 key tu package 3105).
  const candidates = ['rc-nightmarket.json', 'rc-boost.json'].map((f) => path.join(DATA_DIR, f));
  const boostFile = candidates.find((f) => fs.existsSync(f));
  if (boostFile) {
    const j = JSON.parse(fs.readFileSync(boostFile, 'utf8'));
    if (j && typeof j === 'object') RC_BOOST = j;
  }
} catch { RC_BOOST = {}; }

// Chi tang cac key MAX duration cua video/camera/trim — TUYET DOI KHONG ghi de min_duration, hold_duration, buffer_duration, animation_duration (lam hong ghi am / quay video).
const DUR_RE = /(gold.?max.?duration|max.?video.?duration|video.?max.?duration|trim.?max.?duration|camera.?roll.?max.?duration|upload.?max.?duration|longer.?video.?duration|extended.?video.?duration|record(?:ing)?.?max.?duration|max.?record(?:ing)?.?duration|camera.?max.?duration|gold.?video.?duration|video.?duration.?limit|max.?duration.?sec|^max.?duration$|longer_videos$)/i;
const DUR_SKIP_RE = /(min|hold|press|tap|buffer|delay|cooldown|fade|cache|ttl|age|interval|timeout|widget|indicator|animation|expiration|retry|retries|debounce|poll|breadcrumb|fps|frame.?rate|size|bytes|_mb|bitrate|sample_rate|channels|width|height|dimension|resolution|codec|preset|crop|compress|transcode|hevc|fast.?start|network.?use|optimize|muted|mute|flash|volume|quality|color|stabiliz)/i;
const isDurKey = (k) => DUR_RE.test(k) && !DUR_SKIP_RE.test(k);
const isDurValue = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 && v <= 600;
  if (typeof v === 'string') return /^\s*\d+(\.\d+)?\s*$/.test(v) && Number(v) > 0 && Number(v) <= 600;
  return false;
};
const normDurStr = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return String(RC_MAX_DURATION);
  if (n >= 1000) return String(RC_MAX_DURATION * 1000);
  return String(RC_MAX_DURATION);
};
const normDurNum = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return RC_MAX_DURATION;
  if (n >= 1000) return RC_MAX_DURATION * 1000;
  return RC_MAX_DURATION;
};

function fixDurationDeep(v) {
  if (Array.isArray(v)) return v.map(fixDurationDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (isDurKey(k) && isDurValue(x)) o[k] = typeof x === 'number' ? normDurNum(x) : normDurStr(x);
      else o[k] = fixDurationDeep(x);
    }
    return o;
  }
  return v;
}

function fixDurationEntry(k, v) {
  if (typeof v !== 'string') v = String(v);
  if (isDurKey(k) && isDurValue(v)) return normDurStr(v);
  return v;
}

// Worker asset cu (Nightmarket) da chet -> tra asset local qua host da MITM (CA tin cay).
const ASSET_HOST_RE = /https?:\/\/(?:locket-vip\.mhiep20077\.workers\.dev|uplocket\.io\.vn)/g;
const ASSET_LOCAL_PREFIX = 'https://api.locketcamera.com/lg-assets';
function rewriteAssetHosts(v) {
  if (typeof v !== 'string') return v;
  if (!/workers\.dev|uplocket\.io\.vn/.test(v)) return v;
  // Gia tri co the la JSON string (da escape) hoac plain URL.
  return v.replace(/https?:\\?\/\\?\/(?:locket-vip\.mhiep20077\.workers\.dev|uplocket\.io\.vn)/g, 'https://api.locketcamera.com/lg-assets');
}

let defaultCameraFilterConfigCache = null;
function buildDefaultCameraFilterConfig() {
  if (defaultCameraFilterConfigCache !== null) return defaultCameraFilterConfigCache;
  try {
    const pb = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'assets', 'real', 'pb-map.json'), 'utf8'));
    const frames = pb.frames || {};
    const fourcut = pb.fourcut || {};
    const multicut = pb.multicut || {};
    const single = pb.single || {};
    const stickers = pb.stickers || {};
    const tiktok = pb.tiktok || {};
    const filters = [];
    const seenIds = new Set();

    // Schema chuan snapshot Locket iOS: title PHAI la String (object {en,vi} lam crash JSONDecoder),
    // gon nhe de tong Firebase RC duoi 850KB (< 1MB Firebase / 4MB UserDefaults iOS).
    const makeFilterItem = ({ id, name, category, url, color1, color2, emoji, sfSymbol, prompt }) => ({
      uid: id,
      id,
      name,
      title: name,
      category,
      prompt: prompt || id,
      style: 'legacy',
      type: 'overlay',
      filterType: 'overlay',
      filter_type: 'overlay',
      is_overlay: true,
      overlay: true,
      enabled: true,
      imageUrl: url,
      overlayImageUrl: url,
      overlayImageURL: url,
      tintColor: color1,
      colors: [color1, color2],
      icon: {
        url,
        sfSymbol: sfSymbol || 'camera.viewfinder',
        emoji: emoji || '📸',
      },
      badge: 'NEW',
      is_ai: false,
      is_photobooth: false,
      is_premium: false,
      requires_gold: false,
      is_gold: false,
      unlocked: true,
      free: true,
    });

    const buckets = {
      photobooth: [],
      frames: [],
      korean_photobooth: [],
      cute_kawaii: [],
      couple: [],
      pastel: [],
      vintage: [],
      minimal: [],
      holiday: [],
      y2k: [],
      meme_trend: [],
      sticker: [],
      tiktok_color: [],
      tiktok_doodle: [],
    };

    const addFrameEntry = (fid, sid, kind) => {
      if (!fid || seenIds.has(fid)) return;
      const fr = sid ? frames[sid] : null;
      const relOv = fr && (fr.overlayPng || fr.overlayWebp);
      if (!relOv) return;
      seenIds.add(fid);
      const url = `${ASSET_LOCAL_PREFIX}/real/${relOv}`;
      const rawCat = String(fr.category || '').trim();
      const slotCount = Array.isArray(fr.slots) ? fr.slots.length : 1;

      let groupKey = 'photobooth';
      if (rawCat === 'meme_trend') groupKey = 'meme_trend';
      else if (rawCat === 'y2k') groupKey = 'y2k';
      else if (slotCount === 1 || kind === 'single') groupKey = 'frames';
      else if (rawCat === 'korean_photobooth') groupKey = 'korean_photobooth';
      else if (rawCat === 'cute_kawaii') groupKey = 'cute_kawaii';
      else if (rawCat === 'couple') groupKey = 'couple';
      else if (rawCat === 'pastel') groupKey = 'pastel';
      else if (rawCat === 'vintage') groupKey = 'vintage';
      else if (rawCat === 'minimal') groupKey = 'minimal';
      else if (rawCat === 'holiday') groupKey = 'holiday';

      const emojiByGroup = {
        photobooth: '📸',
        frames: '🖼️',
        korean_photobooth: '📸',
        cute_kawaii: '🎀',
        couple: '💌',
        pastel: '🎨',
        vintage: '📷',
        minimal: '🤍',
        holiday: '🎄',
        y2k: '💿',
        meme_trend: '🔥',
      };
      const sfBySlot = slotCount === 1 ? 'rectangle' : (slotCount === 4 ? 'camera.viewfinder' : 'rectangle.grid.2x2');
      const shortSlot = slotCount > 1 && slotCount !== 4 && !new RegExp(`\\b${slotCount}\\b`).test(fr.name || '')
        ? `${fr.name || fid} (${slotCount} Ô)`
        : (fr.name || fid);

      buckets[groupKey].push(fid);
      filters.push(makeFilterItem({
        id: fid,
        name: shortSlot,
        category: groupKey === 'frames' ? 'Frames' : 'Photobooth',
        url,
        color1: fr.accentColor || '#FFB6C1',
        color2: fr.borderColor || '#E05A7A',
        emoji: emojiByGroup[groupKey] || '📸',
        sfSymbol: sfBySlot,
        prompt: fid,
      }));
    };

    // Sap xep Life Four Cuts 2x2 xen ke (#01 cua tat ca 12 chu de truoc -> #02..#10) de hang dau da dang ngay
    const fourEntries = Object.entries(fourcut);
    const l4cBuckets = new Map();
    const otherFour = [];
    for (const [fid, sid] of fourEntries) {
      const m = sid.match(/^l4c-([a-z0-9]+)-(\d+)$/i);
      if (m) {
        const num = Number(m[2]);
        if (!l4cBuckets.has(num)) l4cBuckets.set(num, []);
        l4cBuckets.get(num).push([fid, sid]);
      } else {
        otherFour.push([fid, sid]);
      }
    }
    const orderedFour = [];
    for (const num of [...l4cBuckets.keys()].sort((a, b) => a - b)) orderedFour.push(...l4cBuckets.get(num));
    orderedFour.push(...otherFour);

    for (const [fid, sid] of orderedFour) addFrameEntry(fid, sid, 'fourcut');
    for (const [fid, sid] of Object.entries(single)) addFrameEntry(fid, sid, 'single');
    for (const [fid, sid] of Object.entries(multicut)) addFrameEntry(fid, sid, 'multicut');

    // Khoi phuc nhom Sticker ✨ (34 sticker AI/Snapchat that: pm2, looksmaxing, influencer, toothless, ...)
    for (const [sid, rel] of Object.entries(stickers)) {
      if (!sid || !rel || seenIds.has(sid)) continue;
      seenIds.add(sid);
      const shortName = sid.replace(/^stk_dio_/, '').replace(/_/g, ' ');
      buckets.sticker.push(sid);
      filters.push(makeFilterItem({
        id: sid,
        name: shortName,
        category: 'Sticker',
        url: `${ASSET_LOCAL_PREFIX}/real/${rel}`,
        color1: '#FF8FAB',
        color2: '#F472B6',
        emoji: '✨',
        sfSymbol: 'face.smiling',
        prompt: shortName,
      }));
    }

    for (const [tid, meta] of Object.entries(tiktok)) {
      if (!tid || !meta || !meta.rel || seenIds.has(tid)) continue;
      seenIds.add(tid);
      const gKey = meta.group === 'tiktok_doodle' ? 'tiktok_doodle' : 'tiktok_color';
      buckets[gKey].push(tid);
      filters.push(makeFilterItem({
        id: tid,
        name: meta.name || tid,
        category: gKey === 'tiktok_doodle' ? 'TikTok' : 'Film',
        url: `${ASSET_LOCAL_PREFIX}/real/${meta.rel}`,
        color1: meta.c1 || '#F6C453',
        color2: meta.c2 || '#D97706',
        emoji: meta.emoji || '✨',
        sfSymbol: gKey === 'tiktok_doodle' ? 'sparkles' : 'camera.filters',
        prompt: meta.name || tid,
      }));
    }
    if (!filters.length) return null;

    const makeGroup = (id, en, vi, ids) => ({
      id,
      uid: id,
      title: { en, vi, vn: vi },
      name: vi,
      filterIds: ids.slice(),
      filter_ids: ids.slice(),
      requires_gold: false,
      requiresGold: false,
      is_gold: false,
      isGold: false,
      unlocked: true,
      is_unlocked: true,
      isUnlocked: true,
      free: true,
    });
    const groups = [
      makeGroup('photobooth', 'Life Four Cuts 2×2 📸', 'Photobooth 4-Cut 📸', buckets.photobooth),
      makeGroup('tiktok_color', 'Film & Light 🎞️', 'Màu Film & Ánh Sáng 🎞️', buckets.tiktok_color),
      makeGroup('tiktok_doodle', 'TikTok & Doodle ✨', 'TikTok & Doodle ✨', buckets.tiktok_doodle),
      makeGroup('frames', 'Frames 🖼️', 'Khung Ảnh 1 Ô 🖼️', buckets.frames),
      makeGroup('korean_photobooth', 'Korean Photobooth 📸', 'Korean Photobooth 📸', buckets.korean_photobooth),
      makeGroup('cute_kawaii', 'Cute & Kawaii 🎀', 'Cute & Kawaii 🎀', buckets.cute_kawaii),
      makeGroup('couple', 'Couple 💌', 'Couple · Chụp Đôi 💌', buckets.couple),
      makeGroup('pastel', 'Pastel 🎨', 'Pastel 🎨', buckets.pastel),
      makeGroup('vintage', 'Vintage 📷', 'Vintage · Cổ Điển 📷', buckets.vintage),
      makeGroup('minimal', 'Minimal 🤍', 'Minimal 🤍', buckets.minimal),
      makeGroup('holiday', 'Holiday 🎄', 'Holiday 🎄', buckets.holiday),
      makeGroup('y2k', 'Y2K 💿', 'Y2K 💿', buckets.y2k),
      makeGroup('meme_trend', 'Meme & Trend 🔥', 'Meme & Trend 🔥', buckets.meme_trend),
      makeGroup('stickers', 'Stickers ✨', 'Sticker ✨', buckets.sticker),
    ].filter((g) => g.filter_ids.length > 0);
    const picker = groups.flatMap((g) => g.filterIds);

    const built = JSON.stringify({
      showFilterButton: true,
      createLookButtonEnabled: true,
      allowsCustomFilters: true,
      referenceImageAttachmentEnabled: true,
      sheetEnabled: true,
      openSheetImmediately: false,
      pickerFilters: picker,
      filterGroups: groups,
      sheetFilters: groups,
      remoteFilters: filters,
      filters,

      show_filter_button: true,
      create_look_button_enabled: true,
      allows_custom_filters: true,
      reference_image_attachment_enabled: true,
      sheet_enabled: true,
      open_sheet_immediately: false,
      picker_filters: picker,
      filter_groups: groups,
      sheet_filters: groups,

      enabled: true,
      can_use_all_filters: true,
      all_filters_free: true,
      is_subscriber: true,
      allow_saving_all: true,
      free_filters: ['all'],
      holiday_filters_enabled: true,
      holiday_filters_free: true,
      requires_gold: false,
      is_gold: false,
      unlocked: true,
      is_unlocked: true,
      free: true,
    });
    defaultCameraFilterConfigCache = built;
    return built;
  } catch {
    return null;
  }
}

function mergeCameraFilterConfig(upstreamStr, customStr) {
  if (!customStr) return upstreamStr || null;
  if (!upstreamStr) return customStr;
  let up, cu;
  try { up = typeof upstreamStr === 'string' ? JSON.parse(upstreamStr) : upstreamStr; } catch { up = null; }
  try { cu = typeof customStr === 'string' ? JSON.parse(customStr) : customStr; } catch { cu = null; }
  if (!cu || typeof cu !== 'object') return upstreamStr || null;
  if (!up || typeof up !== 'object') return typeof customStr === 'string' ? customStr : JSON.stringify(cu);

  const upGroupsRaw = up.filterGroups || up.filter_groups || up.sheetFilters || up.sheet_filters || [];
  const upTitleIsStr = Array.isArray(upGroupsRaw) && upGroupsRaw.some((g) => g && typeof g.title === 'string');

  const normGroup = (g) => {
    if (!g || typeof g !== 'object') return g;
    const out = { ...g };
    if (upTitleIsStr && out.title && typeof out.title === 'object') {
      out.title = out.name || out.title.vi || out.title.en || String(out.id || '');
    }
    out.requires_gold = false;
    out.is_gold = false;
    out.unlocked = true;
    out.free = true;
    return out;
  };

  const unlockFilter = (f) => (!f || typeof f !== 'object') ? f : ({
    ...f,
    enabled: true,
    is_premium: false,
    requires_gold: false,
    is_gold: false,
    unlocked: true,
    free: true,
  });

  const upFilters = [...(up.filters || []), ...(up.remoteFilters || []), ...(up.remote_filters || [])].map(unlockFilter);
  const cuFilters = [...(cu.filters || [])];
  const seenF = new Set();
  const mergedFilters = [];
  for (const f of [...cuFilters, ...upFilters]) {
    const key = f && (f.uid || f.id);
    if (!key || seenF.has(key)) continue;
    seenF.add(key);
    mergedFilters.push(f);
  }

  const seenG = new Set();
  const mergedGroups = [];
  for (const g of [...(cu.filterGroups || []), ...upGroupsRaw].map(normGroup)) {
    const key = g && (g.id || g.uid);
    if (!key || seenG.has(key)) continue;
    seenG.add(key);
    mergedGroups.push(g);
  }

  const seenP = new Set();
  const mergedPicker = [];
  for (const id of [...(cu.pickerFilters || []), ...(up.pickerFilters || []), ...(up.picker_filters || [])]) {
    if (!id || seenP.has(id)) continue;
    seenP.add(id);
    mergedPicker.push(id);
  }

  return JSON.stringify({
    ...up,
    ...cu,
    pickerFilters: mergedPicker,
    picker_filters: mergedPicker,
    filterGroups: mergedGroups,
    filter_groups: mergedGroups,
    sheetFilters: mergedGroups,
    sheet_filters: mergedGroups,
    remoteFilters: mergedFilters,
    filters: mergedFilters,
  });
}

let latestGetFilters = null;
try {
  const gfSaved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'get-filters-last.json'), 'utf8'));
  if (gfSaved && typeof gfSaved === 'object') latestGetFilters = gfSaved;
} catch { /* chua co file */ }

const STUDIO_EXTRA_CAPTIONS = [
  // 1) Hiệu Ứng Ảnh Động (10 hiệu ứng toàn màn hình + khung động chớp sao)
  { id: 'caption:lg_anim_bubble', emoji: '🫧', vi: 'Bong bóng mơ màng', en: 'Dreamy bubbles', category: 'Hiệu Ứng Ảnh Động', fx: 'bubble_dream', bg: ['#312E81', '#6D28D9'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_clouds', emoji: '☁️', vi: 'Mây trôi chill ghê', en: 'Chilling clouds', category: 'Hiệu Ứng Ảnh Động', fx: 'clouds_chill', bg: ['#7DD3FC', '#E0F2FE'], tc: '#1E293BFF' },
  { id: 'caption:lg_anim_koi', emoji: '🎏', vi: 'Cá koi dạo hồ sen', en: 'Koi & lotus', category: 'Hiệu Ứng Ảnh Động', fx: 'koi_lotus', bg: ['#0F4C5C', '#115E59'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_birds', emoji: '🕊️', vi: 'Đàn chim bay ngang trời', en: 'Flying birds', category: 'Hiệu Ứng Ảnh Động', fx: 'birds_sky', bg: ['#581C87', '#DB2777'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_fish', emoji: '🐠', vi: 'Đàn cá bay tung tăng', en: 'Swimming fish', category: 'Hiệu Ứng Ảnh Động', fx: 'fish_swim', bg: ['#0F1742', '#1E40AF'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_idol', emoji: '🎤', vi: 'Idol ló đầu chào nè', en: 'Idol greeting', category: 'Hiệu Ứng Ảnh Động', fx: 'idol_peek', bg: ['#A78BFA', '#F472B6'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_luck', emoji: '🍀', vi: 'koi về, lộc tới', en: 'Lucky koi', category: 'Nền Động Chill', fx: 'koi_luck', bg: ['#064E3B', '#0F172A'], tc: '#A7F3D0FF' },
  { id: 'caption:lg_anim_snow', emoji: '❄️', vi: 'Tuyết rơi đêm đông', en: 'Snowfall night', category: 'Nền Động Chill', fx: 'snow_fall', bg: ['#0C2444', '#38BDF8'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_sakura', emoji: '🌸', vi: 'Mưa hoa anh đào', en: 'Sakura shower', category: 'Nền Động Chill', fx: 'sakura_fall', bg: ['#9D174D', '#F472B6'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_anim_hearts', emoji: '💖', vi: 'Mưa tim đáng yêu', en: 'Floating hearts', category: 'Nền Động Chill', fx: 'hearts_fly', bg: ['#BE123C', '#FB7185'], tc: '#FFFFFFFF' },
  // 2) Toàn bộ 18 mẫu TikTok Nền Hiệu Ứng từ website (/admin)
  { id: 'caption:lg_tt_jack97', emoji: '✨', vi: 'jack 97', en: 'jack 97', category: 'TikTok Nền Hiệu Ứng', fx: 'stars', bg: ['#0B102A', '#262058'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_lanhthe', emoji: '❄️', vi: 'Lạnh thế', en: 'So cold', category: 'TikTok Nền Hiệu Ứng', fx: 'snow', bg: ['#0C2444', '#1E407D'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_trolanh', emoji: '❄️', vi: 'Trời trở lạnh rồi đó nha', en: 'Getting chilly', category: 'TikTok Nền Hiệu Ứng', fx: 'ice', bg: ['#0F3056', '#38BDF8'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_nal', emoji: '✨', vi: 'NAL', en: 'NAL', category: 'TikTok Nền Hiệu Ứng', fx: 'pink_glow', bg: ['#F43F5E', '#FB92A0'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_laiphailo', emoji: '💔', vi: 'lại phải lọ', en: 'Late night mood', category: 'TikTok Nền Hiệu Ứng', fx: 'neon_purple', bg: ['#BE185D', '#7C3AED'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_nhanma', emoji: '♐', vi: 'Mùa Nhân Mã', en: 'Sagittarius season', category: 'TikTok Nền Hiệu Ứng', fx: 'galaxy', bg: ['#4C1D95', '#C026D3'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_besties', emoji: '✨', vi: 'Back to school with besties', en: 'Back to school with besties', category: 'TikTok Nền Hiệu Ứng', fx: 'stars', bg: ['#0B102A', '#262058'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_upvid', emoji: '🎬', vi: 'ấn vào caption để gửi video', en: 'Tap caption to send video', category: 'TikTok Nền Hiệu Ứng', bg: ['#22C55E', '#16A34A'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_yeudoi', emoji: '🌈', vi: 'Yêu đời quá đi', en: 'Loving life', category: 'TikTok Nền Hiệu Ứng', fx: 'rainbow', bg: ['#FFB3BA', '#BAE1FF'], tc: '#1E293BFF' },
  { id: 'caption:lg_tt_muaroi', emoji: '🌧️', vi: 'Mưa rơi ngoài hiên', en: 'Rain outside', category: 'TikTok Nền Hiệu Ứng', fx: 'rain', bg: ['#0F172A', '#334155'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_vansunhuy', emoji: '🧧', vi: 'Vạn sự như ý', en: 'Best wishes', category: 'TikTok Nền Hiệu Ứng', fx: 'tet', bg: ['#991B1B', '#DC2626'], tc: '#FEF08AFF' },
  { id: 'caption:lg_tt_pbcheck', emoji: '📸', vi: 'photobooth check.', en: 'photobooth check.', category: 'TikTok Nền Hiệu Ứng', fx: 'sparkle', bg: ['#92400E', '#F59E0B'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_thanhxuan', emoji: '🫶', vi: 'thanh xuân trong một khung hình', en: 'Youth in a frame', category: 'TikTok Nền Hiệu Ứng', fx: 'pink_glow', bg: ['#F43F5E', '#FB92A0'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_xmas', emoji: '🎄', vi: 'Merry Christmas', en: 'Merry Christmas', category: 'TikTok Nền Hiệu Ứng', fx: 'snow', bg: ['#DC2626', '#15803D'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_noelamap', emoji: '❄️', vi: 'Noel ấm áp nha', en: 'Warm Christmas', category: 'TikTok Nền Hiệu Ứng', fx: 'snow', bg: ['#0284C7', '#38BDF8'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_noelcocau', emoji: '🎁', vi: 'Noel này có cậu', en: 'Christmas with you', category: 'TikTok Nền Hiệu Ứng', fx: 'snow', bg: ['#B91C1C', '#F43F5E'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_newyear', emoji: '🎆', vi: 'Chúc Mừng Năm Mới', en: 'Happy New Year', category: 'TikTok Nền Hiệu Ứng', fx: 'sparkle', bg: ['#DC2626', '#F59E0B'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_tt_hbd', emoji: '🎂', vi: 'Happy Birthday!', en: 'Happy Birthday!', category: 'TikTok Nền Hiệu Ứng', fx: 'galaxy', bg: ['#EC4899', '#8B5CF6'], tc: '#FFFFFFFF' },
  // 3) Toàn bộ 16+ mẫu Hot Trend từ website (/admin)
  { id: 'caption:lg_ht_quaythoi', emoji: '🪩', vi: 'Quẩy thôi!', en: 'Party time!', category: 'Mẫu Hot Trend', bg: ['#A8EDEA', '#D9FF70'], tc: '#1E293BFF' },
  { id: 'caption:lg_ht_ootd', emoji: '🕶️', vi: 'OOTD', en: 'OOTD', category: 'Mẫu Hot Trend', bg: ['#FFFFFF', '#E5E7EB'], tc: '#111827FF' },
  { id: 'caption:lg_ht_nhoquatroi', emoji: '🥰', vi: 'Nhớ quá trờiii', en: 'Miss you so much', category: 'Mẫu Hot Trend', bg: ['#EF4444', '#DC2626'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_chill', emoji: '🎧', vi: 'Đang chill nhẹ', en: 'Chilling', category: 'Mẫu Hot Trend', bg: ['#A8EDEA', '#FED6E3'], tc: '#3A2E2BFF' },
  { id: 'caption:lg_coffee', emoji: '☕', vi: 'Cà phê thôi!', en: 'Coffee time!', category: 'Mẫu Hot Trend', bg: ['#F6D365', '#FDA085'], tc: '#3A2418FF' },
  { id: 'caption:lg_love', emoji: '💗', vi: 'Nhớ cậu quá ♡', en: 'Miss you ♡', category: 'Mẫu Hot Trend', bg: ['#FFB6C1', '#FFE5EC'], tc: '#6E2339FF' },
  { id: 'caption:lg_foodie', emoji: '🍜', vi: 'Ăn ngon nha!', en: 'Yummy!', category: 'Mẫu Hot Trend', bg: ['#FFE58F', '#FFAD87'], tc: '#5C3317FF' },
  { id: 'caption:lg_ht_trasua', emoji: '🧋', vi: 'Trà sữa không nè?', en: 'Boba tea?', category: 'Mẫu Hot Trend', bg: ['#F5E6D3', '#D4A373'], tc: '#3E2723FF' },
  { id: 'caption:lg_study', emoji: '📚', vi: 'Chăm chỉ chạy deadline', en: 'Study mode', category: 'Mẫu Hot Trend', bg: ['#C2E9FB', '#E0C3FC'], tc: '#2C2A4AFF' },
  { id: 'caption:lg_vibe', emoji: '✨', vi: 'Hôm nay thật xinh', en: 'Good vibes ✨', category: 'Mẫu Hot Trend', bg: ['#FDE68A', '#FBCFE8'], tc: '#5A3A2EFF' },
  { id: 'caption:lg_pb', emoji: '📸', vi: 'Photobooth 4Cut ♡', en: 'Photobooth 4Cut ♡', category: 'Mẫu Hot Trend', bg: ['#FFF3C4', '#FFD6E0'], tc: '#65483DFF' },
  { id: 'caption:lg_sleep', emoji: '🌙', vi: 'Ngủ ngon nhé', en: 'Sweet dreams', category: 'Mẫu Hot Trend', bg: ['#312E81', '#1E1B4B'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_ht_hoimet', emoji: '🥹', vi: 'Hôm nay hơi mệt', en: 'A bit tired today', category: 'Mẫu Hot Trend', bg: ['#E0F2FE', '#93C5FD'], tc: '#1E3A8AFF' },
  { id: 'caption:lg_ht_leorank', emoji: '🎮', vi: 'Đang leo rank', en: 'Grinding rank', category: 'Mẫu Hot Trend', bg: ['#C084FC', '#7E22CE'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_ht_divivu', emoji: '🛵', vi: 'Đang đi vi vu', en: 'Out cruising', category: 'Mẫu Hot Trend', bg: ['#CCFBF1', '#5EEAD4'], tc: '#134E4AFF' },
  { id: 'caption:lg_ht_muabuon', emoji: '🌧️', vi: 'Trời mưa buồn quá', en: 'Rainy mood', category: 'Mẫu Hot Trend', bg: ['#27272A', '#09090B'], tc: '#FFFFFFFF' },
  { id: 'caption:lg_ht_cuoilen', emoji: '🫶', vi: 'Cười lên nào!', en: 'Smile!', category: 'Mẫu Hot Trend', bg: ['#FFE0EB', '#FFB6C1'], tc: '#6E2339FF' },
];

function defaultGeneralOverlayItems() {
  const types = ['standard', 'color_palette', 'review', 'music', 'location', 'weather', 'time', 'streak', 'star_sign'];
  return types.map((t, i) => ({
    overlay_id: `caption:${t}`,
    source: 'local',
    caption: { type: t },
    sort_order: i,
  }));
}

function normalizeCaptionTextColor(hexStr, fallback = '#3D2921FF') {
  const m = String(hexStr || '').trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (!m) return fallback;
  const h = m[1].toUpperCase();
  return '#' + (h.length === 6 ? h + 'FF' : h);
}

let studioCaptionSeedsCache = null;
function loadStudioCaptionSeeds() {
  if (studioCaptionSeedsCache) return studioCaptionSeedsCache;
  const seeds = [...STUDIO_EXTRA_CAPTIONS];
  try {
    const capFile = path.join(DATA_DIR, 'assets', 'real', 'captions.json');
    if (fs.existsSync(capFile)) {
      const capData = JSON.parse(fs.readFileSync(capFile, 'utf8'));
      for (const c of capData.captions || []) {
        if (!c || !c.id || !c.text) continue;
        const hexes = String(c.gradient || '').match(/#[0-9a-f]{6}/gi);
        const colors = (hexes && hexes.length >= 2) ? hexes.slice(0, 2) : [c.bgColor || '#FFF9EF', c.bgColor || '#FFE58F'];
        seeds.push({
          id: `caption:lg_${c.id}`,
          emoji: c.emoji || '✨',
          vi: String(c.text),
          en: String(c.text),
          category: c.category || '',
          bg: colors,
          tc: normalizeCaptionTextColor(c.textColor, '#3D2921FF'),
        });
      }
      studioCaptionSeedsCache = seeds;
    }
  } catch { /* giu nguyen extras neu chua co captions.json */ }
  return seeds;
}

function slugOverlayCategory(name) {
  const ascii = String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ascii ? `lg_${ascii}` : 'decorative';
}

function normalizeCaptionHex(hexStr, fallback = '#FFF3B8') {
  const m = String(hexStr || '').trim().match(/^#?([0-9a-f]{6})/i);
  return m ? ('#' + m[1].toUpperCase()) : fallback;
}

const CUSTOM_CAPTIONS_FILE = path.join(DATA_DIR, 'custom-captions.json');
const SERVER_BOOT_ID = crypto.randomBytes(6).toString('hex');
let customCaptions = { items: [], overrides: {}, hiddenIds: [], onlyCustom: false, updatedAt: '' };

function customCaptionsHasData(cc) {
  if (!cc || typeof cc !== 'object') return false;
  return Boolean(
    (Array.isArray(cc.items) && cc.items.length)
    || (cc.overrides && Object.keys(cc.overrides).length)
    || (Array.isArray(cc.hiddenIds) && cc.hiddenIds.length)
    || cc.onlyCustom
  );
}

async function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(tmp, content, 'utf8');
  await fs.promises.rename(tmp, filePath);
}

function writeFileAtomicSync(filePath, content) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch { /* bo qua */ }
}

const CAP_BG_FX_ANIMATED = new Set(['bubble_dream', 'clouds_chill', 'koi_lotus', 'birds_sky', 'fish_swim', 'idol_peek', 'koi_luck', 'snow_fall', 'sakura_fall', 'hearts_fly']);
const CAP_BG_FX_ALLOWED = new Set(['stars', 'snow', 'pink_glow', 'galaxy', 'sakura', 'fire', 'sparkle', 'ocean', 'ice', 'neon_purple', 'sunset_gold', 'rainbow', 'rain', 'tet', ...CAP_BG_FX_ANIMATED]);

function sanitizeCapFx(rawFx) {
  const s = String(rawFx || '').trim().toLowerCase();
  return CAP_BG_FX_ALLOWED.has(s) ? s : '';
}

function sanitizeCapBgImage(rawUrl) {
  const s = String(rawUrl || '').trim();
  return /^https:\/\/[^\s"'<>]{6,400}$/i.test(s) ? s : '';
}

function resolveCapBgImageUrl(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.bgImage && /^https:\/\/[^\s"'<>]+$/i.test(item.bgImage)) return item.bgImage;
  const fx = sanitizeCapFx(item.fx);
  if (!fx) return '';
  const ext = CAP_BG_FX_ANIMATED.has(fx) ? 'webp' : 'png';
  return `https://api.locketcamera.com/lg-assets/cap-bg/${fx}.${ext}`;
}

function sanitizeCustomCaption(raw, fallbackId = null) {
  if (!raw || typeof raw !== 'object') return null;
  const text = String(raw.text || raw.vi || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
  if (!text) return null;
  const emoji = String(raw.emoji || '✨').trim().slice(0, 12) || '✨';
  let bg = ['#FFF3B8', '#FFE58F'];
  if (Array.isArray(raw.bg) && raw.bg.length >= 2) {
    bg = [normalizeCaptionHex(raw.bg[0], '#FFF3B8'), normalizeCaptionHex(raw.bg[1], '#FFE58F')];
  } else if (raw.bgColor || raw.bg1 || raw.bg2) {
    const b1 = normalizeCaptionHex(raw.bg1 || raw.bgColor, '#FFF3B8');
    const b2 = normalizeCaptionHex(raw.bg2 || raw.bgColor || b1, b1);
    bg = [b1, b2];
  }
  const tc = normalizeCaptionTextColor(raw.tc || raw.textColor, '#3D2921FF');
  const fx = sanitizeCapFx(raw.fx);
  const bgImage = sanitizeCapBgImage(raw.bgImage);
  let id = String(raw.id || fallbackId || ('caption:lg_u_' + crypto.randomBytes(4).toString('hex'))).trim();
  if (!/^caption:[A-Za-z0-9_-]{2,64}$/.test(id)) {
    id = 'caption:lg_u_' + crypto.randomBytes(4).toString('hex');
  }
  const out = { id, emoji, vi: text, en: String(raw.en || text).trim().slice(0, 80) || text, category: 'Tự tạo ✨', bg, tc };
  if (fx) out.fx = fx;
  if (bgImage) out.bgImage = bgImage;
  return out;
}

function loadCustomCaptions() {
  try {
    if (!fs.existsSync(CUSTOM_CAPTIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(CUSTOM_CAPTIONS_FILE, 'utf8').replace(/^\uFEFF/, ''));
    applyCustomCaptionsState(raw);
  } catch { /* bo qua */ }
}
function applyCustomCaptionsState(raw) {
  if (!raw || typeof raw !== 'object') return false;
  const nextItems = [];
  for (const it of (Array.isArray(raw.items) ? raw.items : [])) {
    const clean = sanitizeCustomCaption(it);
    if (clean) nextItems.push(clean);
    if (nextItems.length >= 120) break;
  }
  const nextOverrides = {};
  for (const [k, v] of Object.entries(raw.overrides || {})) {
    if (!/^caption:[A-Za-z0-9_-]{2,64}$/.test(k)) continue;
    const clean = sanitizeCustomCaption(v, k);
    if (clean) nextOverrides[k] = clean;
  }
  const nextHidden = [];
  for (const hid of (Array.isArray(raw.hiddenIds) ? raw.hiddenIds : [])) {
    const s = String(hid || '').trim();
    if (/^caption:[A-Za-z0-9_-]{2,64}$/.test(s) && !nextHidden.includes(s)) nextHidden.push(s);
  }
  const updatedAt = String(raw.updatedAt || customCaptions.updatedAt || '').trim();
  const prevSig = JSON.stringify(customCaptions);
  customCaptions = { items: nextItems, overrides: nextOverrides, hiddenIds: nextHidden, onlyCustom: Boolean(raw.onlyCustom), updatedAt };
  if (JSON.stringify(customCaptions) !== prevSig) {
    RC_TARGET_VERSION = String(Date.now());
    if (typeof patchedResCache !== 'undefined' && patchedResCache && typeof patchedResCache.clear === 'function') {
      patchedResCache.clear();
    }
  }
  return true;
}
loadCustomCaptions();

const CAPTION_SYNC_SOURCE = String(
  process.env.LOCKETGOLD_CAPTION_SYNC_URL
  || (process.env.FLY_APP_NAME ? 'https://locketgold-mitm.onrender.com/api/custom-captions' : '')
).trim();
let lastCaptionSyncAt = 0;
async function syncCustomCaptionsFromPrimary(force = false) {
  if (!CAPTION_SYNC_SOURCE) return false;
  const now = Date.now();
  if (!force && now - lastCaptionSyncAt < 30000) return false;
  lastCaptionSyncAt = now;
  try {
    const r = await fetch(CAPTION_SYNC_SOURCE, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    const j = await r.json();
    if (!j || !j.ok) return false;
    if (customCaptionsHasData(j) && (!customCaptionsHasData(customCaptions) || String(j.updatedAt || '') > String(customCaptions.updatedAt || ''))) {
      applyCustomCaptionsState(j);
      writeFileAtomic(CUSTOM_CAPTIONS_FILE, JSON.stringify(customCaptions)).catch(() => {});
      console.log(`[caption-sync] pulled ${customCaptions.items.length} custom, ${Object.keys(customCaptions.overrides).length} overrides from primary`);
      return true;
    }
  } catch { /* bo qua neu primary tam ban */ }
  return false;
}

let customCaptionsSaveTimer = null;
function customCaptionsResponseObj() {
  return {
    ok: true,
    boot_id: SERVER_BOOT_ID,
    updatedAt: customCaptions.updatedAt || '',
    onlyCustom: Boolean(customCaptions.onlyCustom),
    items: customCaptions.items,
    overrides: customCaptions.overrides,
    hiddenIds: Array.isArray(customCaptions.hiddenIds) ? customCaptions.hiddenIds : [],
  };
}
const GIST_ID = String(process.env.LOCKETGOLD_GIST_ID || '').trim();
const GIST_TOKEN = String(process.env.LOCKETGOLD_GIST_TOKEN || '').trim();
let gistSaveTimer = null;
let gistLastSyncAt = 0;
let gistLastErr = '';
let gistLastSaveAt = '';
let gistLoadedOnce = false;
let gistPreservedTopKeys = {};
const GIST_MANAGED_KEYS = new Set(['updatedAt', 'customCaptions', 'trackedUsers', 'revoked', 'userPlans']);

function extractExtraGistKeys(state) {
  const extra = {};
  if (!state || typeof state !== 'object') return extra;
  for (const [k, v] of Object.entries(state)) {
    if (!GIST_MANAGED_KEYS.has(k)) extra[k] = v;
  }
  return extra;
}

async function fetchRemoteGistState() {
  const r = await fetch(`https://api.github.com/gists/${encodeURIComponent(GIST_ID)}`, {
    headers: {
      Authorization: `Bearer ${GIST_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'locketgold-state',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return { ok: false, status: r.status, state: null };
  const j = await r.json();
  const content = j?.files?.['locketgold-state.json']?.content;
  if (!content) return { ok: true, status: 200, state: {} };
  const state = JSON.parse(content.replace(/^\uFEFF/, ''));
  return { ok: true, status: 200, state };
}

let gistSaveInFlight = null;
let gistLastLoggedSummary = '';

async function flushGistSaveOnce() {
  if (!GIST_ID || !GIST_TOKEN) return false;
  if (!gistLoadedOnce) return false; // Never overwrite Gist before initial load succeeds
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Re-read Gist right before PATCH so Vercel-owned keys (accounts, orders, siteConfig) and newer captions are preserved
      const pre = await fetchRemoteGistState();
      if (!pre.ok) {
        gistLastErr = `pre-read HTTP ${pre.status}`;
        console.log(`[gist] pre-read failed status=${pre.status}`);
        return false;
      }
      const remoteState = pre.state || {};
      const remoteExtra = extractExtraGistKeys(remoteState);
      if (Object.keys(remoteExtra).length) gistPreservedTopKeys = remoteExtra;

      let mergedCaptions = {
        items: customCaptions.items,
        overrides: customCaptions.overrides,
        hiddenIds: Array.isArray(customCaptions.hiddenIds) ? customCaptions.hiddenIds : [],
        onlyCustom: Boolean(customCaptions.onlyCustom),
        updatedAt: customCaptions.updatedAt || new Date().toISOString(),
      };
      const rCc = remoteState.customCaptions;
      if (rCc && shouldAcceptRemoteCaptions(rCc) && String(rCc.updatedAt || '') > String(mergedCaptions.updatedAt || '')) {
        mergedCaptions = {
          items: Array.isArray(rCc.items) ? rCc.items : mergedCaptions.items,
          overrides: rCc.overrides && typeof rCc.overrides === 'object' ? rCc.overrides : mergedCaptions.overrides,
          hiddenIds: Array.isArray(rCc.hiddenIds) ? rCc.hiddenIds : mergedCaptions.hiddenIds,
          onlyCustom: Boolean(rCc.onlyCustom),
          updatedAt: String(rCc.updatedAt),
        };
        applyCustomCaptionsState(mergedCaptions);
        writeFileAtomic(CUSTOM_CAPTIONS_FILE, JSON.stringify(customCaptions)).catch(() => {});
      }

      const mergedPlans = {};
      if (remoteState.userPlans && typeof remoteState.userPlans === 'object') {
        for (const [k, v] of Object.entries(remoteState.userPlans)) {
          if (k && (v === 'standard' || v === 'full')) {
            mergedPlans[k] = v;
            if (!userPlans.has(k)) setCappedMap(userPlans, k, v, 2000);
          }
        }
      }
      for (const [k, v] of userPlans.entries()) {
        if (k && (v === 'standard' || v === 'full')) mergedPlans[k] = v;
      }

      const stateObj = {
        ...gistPreservedTopKeys,
        ...remoteExtra,
        updatedAt: new Date().toISOString(),
        customCaptions: mergedCaptions,
        trackedUsers: [...trackedUsers.values()].slice(-500),
        revoked: [...revokedUsers.values()],
        userPlans: Object.fromEntries(Object.entries(mergedPlans).slice(-1000)),
      };
      const r = await fetch(`https://api.github.com/gists/${encodeURIComponent(GIST_ID)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${GIST_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'locketgold-state',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ files: { 'locketgold-state.json': { content: JSON.stringify(stateObj, null, 2) } } }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.status === 409 && attempt === 0) {
        await new Promise((res) => setTimeout(res, 350));
        continue;
      }
      if (!r.ok) {
        gistLastErr = `save HTTP ${r.status}`;
        console.log(`[gist] save failed status=${r.status}`);
        return false;
      }
      gistLastErr = '';
      gistLastSaveAt = new Date().toISOString();
      return true;
    } catch (e) {
      gistLastErr = e.message;
      console.log(`[gist] save err=${e.message}`);
      return false;
    }
  }
  return false;
}

async function flushGistSaveNow() {
  if (gistSaveTimer) {
    clearTimeout(gistSaveTimer);
    gistSaveTimer = null;
  }
  if (gistSaveInFlight) return gistSaveInFlight;
  gistSaveInFlight = flushGistSaveOnce().finally(() => { gistSaveInFlight = null; });
  return gistSaveInFlight;
}

function scheduleGistSave() {
  if (!GIST_ID || !GIST_TOKEN) return;
  if (!gistLoadedOnce) return; // Never overwrite Gist before initial load succeeds
  if (gistSaveTimer) return;
  gistSaveTimer = setTimeout(() => {
    gistSaveTimer = null;
    flushGistSaveNow().catch(() => {});
  }, 350);
}

function shouldAcceptRemoteCaptions(remoteCc) {
  if (!remoteCc || typeof remoteCc !== 'object') return false;
  const rHas = customCaptionsHasData(remoteCc);
  const lHas = customCaptionsHasData(customCaptions);
  if (!lHas && rHas) return true;
  const rTs = String(remoteCc.updatedAt || '');
  const lTs = String(customCaptions.updatedAt || '');
  if (rTs && lTs) return rTs >= lTs;
  if (rTs && !lTs && rHas) return true;
  return rHas && !lHas;
}

async function loadStateFromGist(force = false) {
  if (!GIST_ID || !GIST_TOKEN) return false;
  if (!force && gistLoadedOnce) return true;
  if (!force && Date.now() - gistLastSyncAt < 20000) return false;
  try {
    gistLastSyncAt = Date.now();
    const res = await fetchRemoteGistState();
    if (!res.ok) { gistLastErr = `load HTTP ${res.status}`; return false; }
    const state = res.state;
    if (!state || !Object.keys(state).length) { gistLoadedOnce = true; return false; }
    gistPreservedTopKeys = extractExtraGistKeys(state);
    if (state.customCaptions && shouldAcceptRemoteCaptions(state.customCaptions)) {
      const capPayload = { ...state.customCaptions, updatedAt: state.customCaptions.updatedAt || state.updatedAt || '' };
      applyCustomCaptionsState(capPayload);
      writeFileAtomic(CUSTOM_CAPTIONS_FILE, JSON.stringify(customCaptions)).catch(() => {});
    }
    if (Array.isArray(state.trackedUsers)) {
      for (const u of state.trackedUsers) {
        if (u && u.key && !trackedUsers.has(u.key)) setCappedMap(trackedUsers, u.key, u, 2000);
      }
      cleanTrackedUsersMap();
    }
    if (Array.isArray(state.revoked)) {
      for (const rv of state.revoked) {
        const clean = normalizeRevokedEntry(rv);
        if (clean) revokedUsers.set(clean.id, clean);
      }
    }
    if (state.userPlans && typeof state.userPlans === 'object') {
      for (const [k, v] of Object.entries(state.userPlans)) {
        if (k && (v === 'standard' || v === 'full')) setCappedMap(userPlans, k, v, 2000);
      }
    }
    gistLoadedOnce = true;
    gistLastErr = '';
    const summary = `${customCaptions.items.length}:${trackedUsers.size}:${revokedUsers.size}`;
    if (summary !== gistLastLoggedSummary) {
      gistLastLoggedSummary = summary;
      console.log(`[gist] loaded ${customCaptions.items.length} captions, ${trackedUsers.size} users, ${revokedUsers.size} revoked`);
    }
    return true;
  } catch (e) {
    gistLastErr = e.message;
    console.log(`[gist] load err=${e.message}`);
    return false;
  }
}

function saveCustomCaptions(syncGist = true, explicitUpdatedAt = '') {
  RC_TARGET_VERSION = String(Date.now());
  patchedResCache.clear();
  customCaptions.updatedAt = String(explicitUpdatedAt || new Date().toISOString());
  if (syncGist) scheduleGistSave();
  if (customCaptionsSaveTimer) return;
  customCaptionsSaveTimer = setTimeout(() => {
    customCaptionsSaveTimer = null;
    writeFileAtomic(CUSTOM_CAPTIONS_FILE, JSON.stringify(customCaptions)).catch(() => {});
  }, 200);
}

function effectiveStudioCaptionSeeds() {
  const seen = new Set();
  const hidden = new Set(Array.isArray(customCaptions.hiddenIds) ? customCaptions.hiddenIds : []);
  const out = [];
  for (const c of customCaptions.items) {
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  if (customCaptions.onlyCustom) return out;
  for (const s of loadStudioCaptionSeeds()) {
    if (hidden.has(s.id)) continue;
    const ov = customCaptions.overrides[s.id];
    const merged = ov ? {
      ...s,
      vi: ov.vi,
      en: ov.en,
      emoji: ov.emoji,
      bg: ov.bg,
      tc: ov.tc,
      ...(ov.fx ? { fx: ov.fx } : {}),
      ...(ov.bgImage ? { bgImage: ov.bgImage } : {}),
      category: 'Tự tạo ✨',
    } : s;
    if (seen.has(merged.id)) continue;
    seen.add(merged.id);
    out.push(merged);
  }
  return out;
}

function buildStudioOverlayItems(haveIds = new Set(), startSortOrder = 0, templateSample = null, categoryList = null) {
  const baseStart = Math.max(100, Number.isFinite(startSortOrder) ? startSortOrder : 100);
  let userSortBase = baseStart;
  let sortBase = baseStart + 200;
  const usesDataPayload = Boolean(templateSample && 'data' in templateSample && !('caption' in templateSample));
  const usesPlainId = Boolean(templateSample && 'id' in templateSample && !('overlay_id' in templateSample));
  const catKnown = new Set(Array.isArray(categoryList) ? categoryList.map((c) => c && c.id).filter(Boolean) : []);
  const out = [];
  for (const s of effectiveStudioCaptionSeeds()) {
    if (haveIds.has(s.id)) continue;
    haveIds.add(s.id);
    const isUserCustom = String(s.id || '').startsWith('caption:lg_u_') || Boolean(customCaptions.overrides[s.id]);
    const itemSort = isUserCustom ? userSortBase++ : sortBase++;
    const bgImgUrl = resolveCapBgImageUrl(s);
    const captionBody = {
      background: bgImgUrl ? { colors: s.bg, image_url: bgImgUrl } : { colors: s.bg },
      icon: { data: s.emoji, type: 'emoji' },
      max_lines: s.vi.length > 26 ? 2 : 1,
      text: s.vi,
      text_color: normalizeCaptionTextColor(s.tc),
      type: 'static_content',
    };
    if (usesDataPayload) {
      let catId = 'decorative';
      if (s.category && Array.isArray(categoryList)) {
        catId = slugOverlayCategory(s.category);
        if (!catKnown.has(catId)) {
          catKnown.add(catId);
          const catTitle = catId === 'lg_tu_tao'
            ? '💖 Caption của tôi'
            : (catId === 'lg_hieu_ung_anh_dong'
              ? '🪄 Hiệu Ứng Ảnh Động'
              : (catId === 'lg_nen_dong_chill'
                ? '🌊 Nền Động Chill'
                : (catId === 'lg_tiktok_nen_hieu_ung'
                  ? '✨ TikTok Nền Hiệu Ứng'
                  : (catId === 'lg_mau_hot_trend' ? '🎨 Mẫu Hot Trend' : String(s.category)))));
          categoryList.push({ id: catId, title: catTitle });
        }
      }
      const item = {
        alt_text: s.vi,
        data: captionBody,
        [usesPlainId ? 'id' : 'overlay_id']: s.id,
        overlay_type: 'caption',
        category: catId,
        sort_order: itemSort,
      };
      if (usesPlainId) item.overlay_id = s.id;
      out.push(item);
      if (isUserCustom && catId === 'lg_tu_tao' && !customCaptions.onlyCustom) {
        const decId = `${s.id}_d`;
        const decItem = { ...item, [usesPlainId ? 'id' : 'overlay_id']: decId, category: 'decorative', sort_order: userSortBase++ };
        if (usesPlainId) decItem.overlay_id = decId;
        out.push(decItem);
      }
    } else {
      const item = {
        [usesPlainId ? 'id' : 'overlay_id']: s.id,
        source: 'remote',
        sort_order: itemSort,
        caption: { ...captionBody, localized_text: { vi: s.vi, en: s.en } },
      };
      if (usesPlainId) item.overlay_id = s.id;
      out.push(item);
    }
  }
  // Khoa cung thu tu uu tien nhom caption ngay sau 'general'/'decorative' de Hieu Ung Anh Dong LUON nam tren cung!
  if (usesDataPayload && Array.isArray(categoryList) && categoryList.length) {
    const pinnedOrder = ['lg_hieu_ung_anh_dong', 'lg_nen_dong_chill', 'lg_tu_tao', 'lg_tiktok_nen_hieu_ung', 'lg_mau_hot_trend'];
    const pinnedObjs = [];
    for (const pid of pinnedOrder) {
      const idx = categoryList.findIndex((c) => c && c.id === pid);
      if (idx >= 0) {
        pinnedObjs.push(categoryList[idx]);
        categoryList.splice(idx, 1);
      }
    }
    if (pinnedObjs.length) {
      const anchorIdx = categoryList.findIndex((c) => c && /general|decorative/i.test(String(c.id || '')));
      if (anchorIdx >= 0) categoryList.splice(anchorIdx + 1, 0, ...pinnedObjs);
      else categoryList.unshift(...pinnedObjs);
    }
  }
  return out;
}

function applyCustomOverridesToList(list) {
  if (!Array.isArray(list)) return;
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const id = it.overlay_id || it.id;
    const ov = id ? customCaptions.overrides[id] : null;
    if (!ov) continue;
    const body = (it.data && typeof it.data === 'object') ? it.data : (it.caption && typeof it.caption === 'object' ? it.caption : null);
    if (!body) continue;
    const ovBgImg = resolveCapBgImageUrl(ov);
    body.background = ovBgImg ? { colors: ov.bg, image_url: ovBgImg } : { colors: ov.bg };
    body.icon = { data: ov.emoji, type: 'emoji' };
    body.max_lines = ov.vi.length > 26 ? 2 : 1;
    body.text = ov.vi;
    body.text_color = normalizeCaptionTextColor(ov.tc);
    if (body.localized_text && typeof body.localized_text === 'object') {
      body.localized_text = { vi: ov.vi, en: ov.en };
    }
    if ('alt_text' in it) it.alt_text = ov.vi;
  }
}

function mergeStudioOverlayList(list, templateSample = null, categoryList = null) {
  if (!Array.isArray(list)) return 0;
  const hidden = new Set(Array.isArray(customCaptions.hiddenIds) ? customCaptions.hiddenIds : []);
  if (hidden.size > 0) {
    for (let i = list.length - 1; i >= 0; i--) {
      const id = String(list[i]?.overlay_id || list[i]?.id || '');
      if (id && hidden.has(id)) list.splice(i, 1);
    }
  }
  if (customCaptions.onlyCustom && customCaptions.items.length > 0) {
    for (let i = list.length - 1; i >= 0; i--) {
      const it = list[i];
      if (!it || typeof it !== 'object') continue;
      const id = String(it.overlay_id || it.id || '');
      if (id.startsWith('caption:lg_u_')) continue;
      const isStatic = (it.data && it.data.type === 'static_content') || (it.caption && it.caption.type === 'static_content') || it.overlay_type === 'caption' || it.source === 'remote';
      if (isStatic) list.splice(i, 1);
    }
    if (Array.isArray(categoryList)) {
      for (let i = categoryList.length - 1; i >= 0; i--) {
        const cid = String(categoryList[i]?.id || '');
        if (cid !== 'general' && cid !== 'lg_tu_tao') categoryList.splice(i, 1);
      }
    }
  } else {
    applyCustomOverridesToList(list);
  }
  const have = new Set(list.map((x) => x && (x.overlay_id || x.id)).filter(Boolean));
  const sortBase = list.reduce((m, x) => Math.max(m, Number(x && x.sort_order) || 0), -1) + 1;
  const extraItems = buildStudioOverlayItems(have, sortBase, templateSample, categoryList);
  const userItems = [];
  const presetItems = [];
  for (const x of extraItems) {
    const id = String((x && (x.overlay_id || x.id)) || '');
    if (id.startsWith('caption:lg_u_') || customCaptions.overrides[id]) userItems.push(x);
    else presetItems.push(x);
  }
  if (userItems.length) list.unshift(...userItems);
  if (presetItems.length) list.push(...presetItems);
  return extraItems.length;
}

function isOverlayItemObj(x) {
  return Boolean(x && typeof x === 'object' && (x.caption || x.overlay_type === 'caption' || (x.data && x.data.type === 'static_content') || x.overlay_id || (typeof x.id === 'string' && /^caption:/i.test(x.id))));
}

function findOverlayContainer(root, depth = 0) {
  if (!root || typeof root !== 'object' || depth > 4) return null;
  if (Array.isArray(root)) {
    const looksLikeSectionList = root.some((s) => s && typeof s === 'object' && ('section' in s || 'items' in s || 'overlays' in s) && (Array.isArray(s.items) || Array.isArray(s.overlays) || Array.isArray(s.captions)));
    if (looksLikeSectionList) return { kind: 'sections', list: root };
    if (root.some(isOverlayItemObj)) return { kind: 'items', list: root };
    return null;
  }
  const sectionKeys = ['sections', 'overlay_items', 'overlayItems', 'categories', 'groups'];
  for (const k of sectionKeys) {
    if (Array.isArray(root[k]) && root[k].some((s) => s && typeof s === 'object' && (Array.isArray(s.items) || Array.isArray(s.overlays) || Array.isArray(s.captions)))) {
      return { kind: 'sections', list: root[k] };
    }
  }
  const itemKeys = ['overlay_items', 'overlayItems', 'overlays', 'captions', 'static_overlays', 'items'];
  for (const k of itemKeys) {
    const arr = root[k];
    if (!Array.isArray(arr)) continue;
    if (arr.some((s) => s && typeof s === 'object' && (Array.isArray(s.items) || Array.isArray(s.overlays)))) {
      return { kind: 'sections', list: arr };
    }
    if (arr.some(isOverlayItemObj)) {
      return { kind: 'items', list: arr, categories: Array.isArray(root.categories) ? root.categories : null };
    }
  }
  for (const decKey of ['Decorative', 'decorative']) {
    if (Array.isArray(root[decKey])) return { kind: 'items', list: root[decKey], categories: Array.isArray(root.categories) ? root.categories : null };
  }
  for (const k of ['sections', 'overlay_items', 'overlayItems']) {
    if (Array.isArray(root[k]) && root[k].length === 0) return { kind: 'sections', list: root[k] };
  }
  for (const k of ['overlays', 'captions', 'static_overlays']) {
    if (Array.isArray(root[k]) && root[k].length === 0) return { kind: 'items', list: root[k], categories: Array.isArray(root.categories) ? root.categories : null };
  }
  for (const v of Object.values(root)) {
    if (v && typeof v === 'object') {
      const hit = findOverlayContainer(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function patchGetMomentOverlayDataResponse(json) {
  if (!json || typeof json !== 'object') return null;
  if (DEBUG_LOGS) {
    fs.promises.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.promises.writeFile(path.join(DATA_DIR, 'get-moment-overlay-last.json'), JSON.stringify(json)))
      .catch(() => {});
  }

  const hasUpErr = Boolean(json.error) || Boolean(json.result && (json.result.error || json.result.errors || (typeof json.result.status === 'number' && (json.result.status === 304 || json.result.status >= 400))));
  if (hasUpErr) {
    console.log(`[overlayData] upstream status=${json.result?.status || '-'} keys=${Object.keys(json).join(',')}`);
    return null;
  }

  const out = JSON.parse(JSON.stringify(json));
  const root = (out.result && typeof out.result === 'object' && 'data' in out.result && out.result.data !== undefined)
    ? out.result.data
    : ((out.data !== undefined) ? out.data : out);
  const rootDesc = Array.isArray(root) ? `array:${root.length}` : (root && typeof root === 'object' ? Object.keys(root).join(',') : String(root));
  const target = findOverlayContainer(root);
  if (!target) {
    console.log(`[overlayData] unpatched shape root=${rootDesc} sample=${JSON.stringify(root).slice(0, 320)}`);
    return null;
  }

  const isMomentOverlayItemSample = (x) => Boolean(x && typeof x === 'object' && ((x.caption && x.caption.type === 'static_content') || (x.data && x.data.type === 'static_content') || x.overlay_type === 'caption'));
  let added = 0;
  if (target.kind === 'sections') {
    const sections = target.list;
    let decSec = sections.find((s) => s && /decorative/i.test(String(s.section || s.id || s.name || s.title || '')));
    if (!decSec) {
      decSec = sections.find((s) => s && (Array.isArray(s.items) || Array.isArray(s.overlays)) && (s.items || s.overlays).some(isMomentOverlayItemSample));
    }
    if (!decSec) {
      const refSec = sections.find((s) => s && typeof s === 'object') || {};
      const itemField = Array.isArray(refSec.overlays) ? 'overlays' : 'items';
      decSec = { section: 'Decorative', [itemField]: [] };
      sections.push(decSec);
    }
    const itemField = Array.isArray(decSec.overlays) ? 'overlays' : (Array.isArray(decSec.captions) ? 'captions' : 'items');
    if (!Array.isArray(decSec[itemField])) decSec[itemField] = [];
    const list = decSec[itemField];
    const sample = list.find(isMomentOverlayItemSample) || list[0] || null;
    added = mergeStudioOverlayList(list, sample, null);
  } else {
    const list = target.list;
    const sample = list.find(isMomentOverlayItemSample) || list[0] || null;
    added = mergeStudioOverlayList(list, sample, target.categories || null);
  }

  console.log(`[overlayData] root=${rootDesc} kind=${target.kind} added=${added}`);
  return out;
}

function extractFilterBundle(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const root = obj.result && obj.result.data && typeof obj.result.data === 'object'
    ? obj.result.data
    : (obj.data && typeof obj.data === 'object' ? obj.data : obj);
  const filters = root.filters || root.remoteFilters || root.remote_filters || [];
  const groups = root.filterGroups || root.filter_groups || root.sheetFilters || root.sheet_filters || root.sections || root.categories || [];
  const picker = root.pickerFilters || root.picker_filters || [];
  if (!Array.isArray(filters) || !filters.length) return null;
  return { filters, filterGroups: Array.isArray(groups) ? groups : [], pickerFilters: Array.isArray(picker) ? picker : [] };
}

function patchGetFiltersResponse(json) {
  if (!json || typeof json !== 'object') return null;
  try {
    const firstTime = !latestGetFilters;
    latestGetFilters = json;
    if (firstTime) {
      RC_TARGET_VERSION = String(Date.now());
      fs.promises.mkdir(DATA_DIR, { recursive: true })
        .then(() => fs.promises.writeFile(path.join(DATA_DIR, 'get-filters-last.json'), JSON.stringify(json)))
        .catch(() => {});
    }
  } catch { /* bo qua */ }

  const customStr = buildDefaultCameraFilterConfig();
  let cu = null;
  try { cu = customStr ? JSON.parse(customStr) : null; } catch { cu = null; }

  const out = JSON.parse(JSON.stringify(json));
  const root = out.result && out.result.data && typeof out.result.data === 'object'
    ? out.result.data
    : (out.data && typeof out.data === 'object' ? out.data : out);

  const unlockItem = (f) => {
    if (!f || typeof f !== 'object') return f;
    f.enabled = true;
    f.is_premium = false;
    f.isPremium = false;
    f.requires_gold = false;
    f.requiresGold = false;
    f.is_gold = false;
    f.isGold = false;
    f.unlocked = true;
    f.is_unlocked = true;
    f.isUnlocked = true;
    f.free = true;
    return f;
  };
  const walkUnlock = (o, d = 0) => {
    if (!o || typeof o !== 'object' || d > 5) return;
    if (Array.isArray(o)) { for (const x of o) walkUnlock(x, d + 1); return; }
    if ('is_premium' in o || 'requires_gold' in o || 'requiresGold' in o || 'isPremium' in o || 'is_gold' in o) unlockItem(o);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walkUnlock(v, d + 1);
  };
  walkUnlock(root);

  // KHONG nhoi 293 frame Photobooth vao /getFilters (vi Locket coi /getFilters.filters la muc "Cua ban" 1 hang);
  // chi mo khoa filter/friend_filter that tu upstream (neu co), con 12 nhom Photobooth/Frames/Stickers di qua RC camera_filter_config.
  const summaryCount = Array.isArray(root.filters) ? root.filters.length : (Array.isArray(root.remote_filters) ? root.remote_filters.length : 0);
  console.log(`[getFilters] rootKeys=${Object.keys(root || {}).join(',')} filters=${summaryCount}`);
  return out;
}

function patchRemoteConfig(json, plan = 'full') {
  const e = json && json.entries;
  if (!e || typeof e !== 'object') return null;
  if (plan === 'standard') {
    const stdFlags = {
      profile_badge_visible: 'true',
      app_icon_enabled: 'true',
      camera_theme_enabled: 'true',
      custom_widget_frames_enabled: 'true',
      moment_views_enabled: 'true',
      moment_views_v2: 'true',
      record_moment_views: 'true',
      notify_moment_views: 'true',
      max_friends_count: '9999',
      signup_max_friends_count: '9999',
      soft_friend_limit_threshold_count: '9999',
      show_friend_limit_on_cam: 'false',
      friend_limit_mode: '0',
      history_ads_mode: 'disabled',
      history_ads_dynamic_insertion: 'false',
      captions_enabled: 'true',
      link_caption_link_enabled: 'true',
    };
    for (const [k, v] of Object.entries(stdFlags)) e[k] = v;
    e.upsell_features = JSON.stringify({
      app_icon_picker: false, camera_roll: false, camera_theme: false,
      locket_views: false, remove_ads: false, custom_widget_frames: false,
    });
    e.history_gold_upsell_slot_config = JSON.stringify({ appearance_probability: 0, show_first_probability: 0, interval: 0 });
    const gates = {};
    try { Object.assign(gates, JSON.parse(e.feature_gates || '{}')); } catch { /* bo qua */ }
    for (const k of ['profile_badge', 'gold_badge', 'app_icon_picker', 'camera_theme', 'unlimited_friends', 'locket_views', 'long_captions', 'remove_ads', 'streak_recovery', 'close_friends', 'camera_roll', 'custom_widget_frames']) {
      gates[k] = 'enabled';
    }
    gates.photobooth = 'disabled';
    gates.camera_roll_video = 'disabled';
    gates.video_upload = 'disabled';
    gates.camera_filters = 'disabled';
    e.feature_gates = JSON.stringify(gates);
    const ovGates = {};
    try { Object.assign(ovGates, JSON.parse(e.feature_gates_override || '{}')); } catch { /* bo qua */ }
    Object.assign(ovGates, gates);
    e.feature_gates_override = JSON.stringify(ovGates);
    try {
      const cam = (typeof e.camera === 'string') ? JSON.parse(e.camera) : (e.camera || {});
      cam.gold_max_duration = 3;
      cam.max_duration = 3;
      e.camera = JSON.stringify(cam);
    } catch { /* bo qua */ }
    try {
      const roll = (typeof e.camera_roll === 'string') ? JSON.parse(e.camera_roll) : (e.camera_roll || {});
      roll.enabled = true;
      roll.video_enabled = false;
      roll.video_upload_enabled = false;
      roll.gold_max_duration = 3;
      roll.max_duration = 3;
      e.camera_roll = JSON.stringify(roll);
    } catch { /* bo qua */ }
    json.state = 'UPDATE';
    json.vip = true;
    json.is_gold = true;
    json.enable_gold = true;
    const oldTv = Number(json.templateVersion) || 0;
    json.templateVersion = Number(RC_TARGET_VERSION) > oldTv ? RC_TARGET_VERSION : String(oldTv + 1);
    return json;
  }
  const keepStylesConfig = e.camera_styles_config;
  const keepStylesPremium = e.camera_styles_premium;
  const keepOverride = e.feature_gates_override;
  // 1) overlay day du tu locketfix.js (neu co) — gom camera_filter_config Photobooth, overlay_items, ...
  for (const [k, v] of Object.entries(RC_BOOST)) e[k] = rewriteAssetHosts(fixDurationEntry(k, String(v)));
  // 2) khong de overlay ghi de catalog style goc cua server
  if (keepStylesConfig !== undefined) e.camera_styles_config = keepStylesConfig;
  if (keepStylesPremium !== undefined) e.camera_styles_premium = keepStylesPremium;
  // 2b) Hop nhat Photobooth 4-Cut + Khung Anh voi filter goc (tu upstream RC hoac /getFilters) de KHONG lam mat filter Snapchat/AI goc
  const gfBundle = !e.camera_filter_config ? extractFilterBundle(latestGetFilters) : null;
  const upstreamCfc = e.camera_filter_config || gfBundle;
  const builtCfc = mergeCameraFilterConfig(upstreamCfc, buildDefaultCameraFilterConfig());
  if (builtCfc) {
    e.camera_filter_config = builtCfc;
  }
  delete e.camera_filters;
  delete e.camera_filters_config;
  delete e.celebrity_filter_config;
  // 3) JSON "camera" = CameraConfig (giu sach dung schema that cua Locket + quality_mbps=4.5 de quay 60s sac net)
  try {
    const cam = (typeof e.camera === 'string') ? JSON.parse(e.camera) : (e.camera || {});
    const outCam = fixDurationDeep(cam);
    Object.assign(outCam, {
      gold_max_duration: RC_MAX_DURATION,
      max_duration: RC_MAX_DURATION,
      video_max_duration: RC_MAX_DURATION,
      recording_max_duration: RC_MAX_DURATION,
      max_recording_duration: RC_MAX_DURATION,
      quality_mbps: 8.0,
      fps: 60,
      max_fps: 60,
      video_fps: 60,
      image_quality: 1.0,
      photo_quality: 1.0,
      jpeg_quality: 1.0,
      max_image_resolution: 4096,
      ultra_wide: true,
      volume_button: true,
      flash_button: true,
      telephoto: true,
      srgb: true,
      lanczos: true,
      hevc: true,
      fast_start: true,
      optimize_for_network_use: true,
      microphone_enabled: true,
      microphoneEnabled: true,
      camera_microphone_enabled: true,
      cameraMicrophoneEnabled: true,
      audio_enabled: true,
      audioEnabled: true,
      video_sound_enabled: true,
      videoSoundEnabled: true,
      record_audio: true,
      recordAudio: true,
      voice_note_enabled: true,
      voice_recording_enabled: true,
      audio_recording_enabled: true,
      mute_by_default: false,
      muted: false,
      default_muted: false,
      defaultMuted: false,
      camera_styles_enabled: true,
      camera_pause_when_offscreen_enabled: true,
      camera_volume_button_enabled: true,
    });
    e.camera = JSON.stringify(outCam);
  } catch {
    e.camera = JSON.stringify({ gold_max_duration: RC_MAX_DURATION, max_duration: RC_MAX_DURATION, quality_mbps: 8.0, fps: 60, max_fps: 60, image_quality: 1.0, photo_quality: 1.0, ultra_wide: true, lanczos: true, hevc: true, fast_start: true, optimize_for_network_use: true, microphone_enabled: true, camera_microphone_enabled: true, audio_enabled: true, video_sound_enabled: true, record_audio: true });
  }
  // 4) camera_roll: video tu thu vien + quay tu camera, 60s + co tieng + chat luong cao
  try {
    const roll = (typeof e.camera_roll === 'string') ? JSON.parse(e.camera_roll) : (e.camera_roll || {});
    const outRoll = fixDurationDeep(roll);
    Object.assign(outRoll, {
      flash_button: true,
      enabled: true,
      video_enabled: true,
      video_upload_enabled: true,
      crop: true,
      preview_enabled: true,
      quality_mbps: 8.0,
      fps: 60,
      max_fps: 60,
      image_quality: 1.0,
      photo_quality: 1.0,
      jpeg_quality: 1.0,
      max_image_resolution: 4096,
      lanczos: true,
      hevc: true,
      fast_start: true,
      optimize_for_network_use: true,
      gold_max_duration: RC_MAX_DURATION,
      max_duration: RC_MAX_DURATION,
      video_max_duration: RC_MAX_DURATION,
      trim_max_duration: RC_MAX_DURATION,
      camera_roll_max_duration: RC_MAX_DURATION,
      upload_max_duration: RC_MAX_DURATION,
      audio_enabled: true,
      microphone_enabled: true,
      video_sound_enabled: true,
    });
    e.camera_roll = JSON.stringify(outRoll);
  } catch { /* bo qua */ }
  // 4b) Caption sac mau + bo sung Decorative captions Viet/Anh + xoa quang cao/upsell
  e.overlay_dynamic_captions = JSON.stringify([
    'standard', 'color_palette', 'review', 'music', 'location',
    'weather', 'time', 'streak', 'star_sign', 'locket_count', 'poll', 'link',
  ]);
  try {
    const items = JSON.parse(e.overlay_items || '[]');
    if (Array.isArray(items)) {
      if (!items.some((s) => s && /general/i.test(String(s.section || '')))) {
        items.unshift({ section: 'General', items: defaultGeneralOverlayItems() });
      }
      let decSec = items.find((s) => s && /decorative/i.test(String(s.section || '')));
      if (!decSec) {
        decSec = { section: 'Decorative', items: [] };
        items.push(decSec);
      }
      if (!Array.isArray(decSec.items)) decSec.items = [];
      mergeStudioOverlayList(decSec.items, null, null);
      e.overlay_items = JSON.stringify(items);
    }
  } catch { /* giu nguyen overlay_items goc */ }
  e.upsell_features = JSON.stringify({
    app_icon_picker: false, camera_roll: false, camera_theme: false,
    locket_views: false, remove_ads: false, custom_widget_frames: false,
  });
  e.history_gold_upsell_slot_config = JSON.stringify({ appearance_probability: 0, show_first_probability: 0, interval: 0 });
  // 5) feature_gates + feature_gates_override: GIU NGUYEN camera_viewfinder_controls goc + mo khoa tat ca
  const gates = {};
  try { Object.assign(gates, JSON.parse(e.feature_gates || '{}')); } catch { /* bo qua */ }
  for (const k of Object.keys(gates)) gates[k] = 'enabled';
  for (const k of [...Object.keys(gates)]) {
    if (/_(10|15|30|40|45)s$/.test(k)) gates[k.replace(/_(10|15|30|40|45)s$/, '_60s')] = 'enabled';
  }
  for (const k of RC_EXTRA_GATES) gates[k] = 'enabled';
  gates.camera_viewfinder_controls = 'enabled';
  gates.camera_filters = 'enabled';
  gates.photobooth = 'enabled';
  e.feature_gates = JSON.stringify(gates);
  const ovGates = {};
  try { Object.assign(ovGates, JSON.parse(keepOverride || '{}')); } catch { /* bo qua */ }
  Object.assign(ovGates, gates);
  ovGates.camera_viewfinder_controls = 'enabled';
  e.feature_gates_override = JSON.stringify(ovGates);
  // 6) co camera phang + mic + badge
  for (const [k, v] of Object.entries(RC_CAMERA_FORCE)) e[k] = String(v);
  e.camera_microphone_enabled = 'true';
  e.microphone_enabled = 'true';
  e.video_sound_enabled = 'true';
  e.default_video_muted = 'false';
  e.profile_badge_visible = 'true';
  e.camera_styles_enabled = 'true';
  e.camera_styles_premium = '[]';
  // 7) quet lai cac key duration con so 30/45 -> 60 (tranh widget/cache/min duration)
  for (const k of Object.keys(e)) e[k] = rewriteAssetHosts(fixDurationEntry(k, e[k]));
  // 8) Dung dung RC_TARGET_VERSION de app khop voi ConfigUpdate tu realtime stream.
  json.state = 'UPDATE';
  json.vip = true;
  json.is_gold = true;
  json.enable_gold = true;
  const oldTv = Number(json.templateVersion) || 0;
  json.templateVersion = Number(RC_TARGET_VERSION) > oldTv ? RC_TARGET_VERSION : String(oldTv + 1);
  return json;
}

const patchedResCache = new Map();
function getCachedPatchedRes(key) {
  const hit = patchedResCache.get(key);
  if (!hit || Date.now() - hit.at > 300000) {
    if (hit) patchedResCache.delete(key);
    return null;
  }
  return hit.buf;
}
function setCachedPatchedRes(key, buf) {
  setCappedMap(patchedResCache, key, { buf, at: Date.now() }, 64);
  return buf;
}

function patchCacheCapVersion() {
  return `${RC_TARGET_VERSION}:${customCaptions.updatedAt || ''}:${customCaptions.onlyCustom ? 1 : 0}:${customCaptions.items.length}:${customCaptions.items[0]?.vi || ''}:${Object.keys(customCaptions.overrides).length}:${(customCaptions.hiddenIds || []).length}`;
}

function patchResponse(host, method, urlPath, body, reqBody, reqUid = null, plan = 'full') {
  const flags = patchFlags();
  let json;
  if (host === 'firebaseremoteconfig.googleapis.com' && flags.cfg && Buffer.isBuffer(body)) {
    const cacheKey = `rc:${plan}:${patchCacheCapVersion()}:${crypto.createHash('sha1').update(body).digest('hex')}`;
    const cached = getCachedPatchedRes(cacheKey);
    if (cached) return cached;
    try { json = JSON.parse(body.toString('utf8')); } catch { json = null; }
    const patched = patchRemoteConfig(json, plan);
    if (patched) {
      const buf = Buffer.from(JSON.stringify(patched));
      if (DEBUG_LOGS) {
        fs.promises.mkdir(DATA_DIR, { recursive: true })
          .then(() => fs.promises.writeFile(path.join(DATA_DIR, 'firebase-rc-patched-last.json'), buf))
          .catch(() => {});
      }
      return setCachedPatchedRes(cacheKey, buf);
    }
    return null;
  }
  try { json = JSON.parse(body.toString('utf8')); } catch { json = null; }
  if (host === 'api.revenuecat.com' && flags.rc) {
    if (!json) return null;
    // Chi patch dung /v1/subscribers/<id> — KHONG patch /offerings /attributes /product_entitlement_mapping
    // (offerings co x-signature; reserialize lam hong chu ky -> SDK co the reject).
    if (method === 'GET' && /^\/v1\/subscribers\/[^/?#]+(\?|$)/.test(urlPath)) return Buffer.from(JSON.stringify(patchRevenueCat(json)));
    if (method === 'POST' && (urlPath.startsWith('/v1/receipts') || urlPath.startsWith('/v1/purchase'))) return Buffer.from(JSON.stringify(patchRevenueCat(json)));
  }
  if ((host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net') && method === 'POST' && flags.locket) {
    // Toggle badge trong Settings: request co field badge bool -> ghi nho + echo lai dung y dinh
    // (server that tu choi user khong co Gold -> app tu bat lai toggle ve off).
    const hint = readBadgeHint(reqBody);
    const isSelfOnlyEndpoint = /(?:^|\/)(?:getAccountInfo|getAccountInfoV2|fetchAccount|changeProfileInfo|changeProfileInfoV2|updateProfile|updateProfileInfo|updateUser|updateUserProfile|updateAccountInfo|changeAccountInfo|setProfileBadge|removeProfileBadge|setBadge|setGoldBadge|setUserBadge|updateBadge|updateProfileBadge|enableProfileBadge|disableProfileBadge|toggleProfileBadge|getUser)(\?|$)/i.test(urlPath);
    if (hint !== undefined || /(?:^|\/)(?:setProfileBadge|removeProfileBadge|setBadge|setGoldBadge|setUserBadge|updateBadge|updateProfileBadge|enableProfileBadge|disableProfileBadge|toggleProfileBadge)(\?|$)/i.test(urlPath)) {
      const effectiveHint = /removeProfileBadge|disableProfileBadge/i.test(urlPath) ? false : (hint !== undefined ? hint : true);
      setBadgeState(effectiveHint, reqUid);
      const hasUpErr = !json || typeof json !== 'object' || Boolean(json.error) || Boolean(json.result && (json.result.error || json.result.errors || (typeof json.result.status === 'number' && json.result.status >= 400)));
      const patched = hasUpErr ? {} : patchLocket(json, effectiveHint, reqUid, true);
      if (!patched.result || typeof patched.result !== 'object') patched.result = {};
      if (!patched.result.data || typeof patched.result.data !== 'object') patched.result.data = { uid: reqUid || [...goldUids][goldUids.size - 1] || SELF_UID };
      patched.result.status = 200;
      patchLocket(patched, effectiveHint, reqUid, true);
      console.log(`[badge] ${new Date().toLocaleTimeString()} toggle -> ${effectiveHint ? 'ON' : 'OFF'} (${urlPath})`);
      return Buffer.from(JSON.stringify(patched));
    }
    if (json && typeof json === 'object' && /^\/getFilters(\?|$)/i.test(urlPath)) {
      if (plan === 'standard') return null;
      const cacheKey = `gf:${RC_TARGET_VERSION}:${Buffer.isBuffer(body) ? crypto.createHash('sha1').update(body).digest('hex') : '0'}`;
      const cached = getCachedPatchedRes(cacheKey);
      if (cached) return cached;
      const gf = patchGetFiltersResponse(json);
      if (gf) return setCachedPatchedRes(cacheKey, Buffer.from(JSON.stringify(gf)));
    }
    if (json && typeof json === 'object' && /^\/getMomentOverlayData(\?|$)/i.test(urlPath)) {
      if (plan === 'standard') return null;
      const cacheKey = `ov:${patchCacheCapVersion()}:${Buffer.isBuffer(body) ? crypto.createHash('sha1').update(body).digest('hex') : '0'}`;
      const cached = getCachedPatchedRes(cacheKey);
      if (cached) return cached;
      const ov = patchGetMomentOverlayDataResponse(json);
      if (ov) return setCachedPatchedRes(cacheKey, Buffer.from(JSON.stringify(ov)));
    }
    if (json && typeof json === 'object' && (isSelfOnlyEndpoint || /(?:^|\/)(?:fetchUserV2|getUserV2|getUserByUsername|getLatestMomentV2|getMomentsV2|postMomentV2|postMoment|postMomentV3|fetchUserForInviteToken)/i.test(urlPath))) {
      if (plan !== 'standard' && /postMoment|getLatestMoment|getMoments/i.test(urlPath)) unmuteExistingFields(json);
      return Buffer.from(JSON.stringify(patchLocket(json, undefined, reqUid, isSelfOnlyEndpoint)));
    }
  }
  return null;
}

// ===================== DNS WIRE (minimal, RFC 1035) =====================
function parseDnsQuery(buf) {
  if (buf.length < 12) return null;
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

function forwardUdp(queryBuf, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const done = (err, msg) => {
      clearTimeout(timer);
      try { sock.close(); } catch { /* da dong */ }
      err ? reject(err) : resolve(msg);
    };
    const timer = setTimeout(() => done(new Error('dns timeout')), timeout);
    sock.once('message', (msg) => done(null, msg));
    sock.once('error', (e) => done(e));
    sock.send(queryBuf, 53, '1.1.1.1', (e) => { if (e) done(e); });
  });
}

// ===================== AUTH / STATE =====================
const stats = { doh_intercept: 0, doh_bad_token: 0, mitm: 0, patched: 0, last_patch: null, last_mitm: null };
const dohSeen = new Map();

const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
let profiles = {};
try {
  profiles = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
  for (const p of Object.values(profiles)) {
    if (p && typeof p === 'object') registerGoldUser({ uid: p.uid, username: p.username });
  }
} catch { profiles = {}; }

const saveProfiles = () => {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2)); } catch { /* bo qua */ }
};

const AUTH_FILE = path.join(DATA_DIR, 'authorized-clients.json');
const authorized = new Map(); // ip -> expiry ts
try {
  const saved = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  for (const [ip, exp] of Object.entries(saved)) {
    if (typeof exp === 'number' && exp > Date.now()) authorized.set(ip, exp);
  }
} catch { /* chua co file */ }

let authSaveTimer = null;
function saveAuthorized() {
  if (authSaveTimer) return;
  authSaveTimer = setTimeout(() => {
    authSaveTimer = null;
    const now = Date.now();
    const obj = {};
    for (const [ip, exp] of authorized.entries()) if (exp > now) obj[ip] = exp;
    const payload = JSON.stringify(obj);
    fs.promises.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.promises.writeFile(AUTH_FILE, payload))
      .catch(() => {});
  }, 3000);
}

// Mac dinh mo auth cho client da dinh tuyen qua Cloud DoH (Vercel) -> khong can --open-auth thu cong.
// Dung --strict-auth neu muon bat buoc client di qua DoH local.
const OPEN_AUTH = !has('strict-auth') && process.env.LOCKETGOLD_STRICT_AUTH !== '1';

function verifyStatelessToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'lg1') return null;
  const [, payloadB64, sigB64] = parts;
  const secret = process.env.LOCKETGOLD_SECRET ||
    ('lg-stateless-' + crypto.createHash('sha256').update(ensureCA().der).digest('hex').slice(0, 32));
  const expected = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url').slice(0, 24);
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    return (obj && typeof obj.u === 'string') ? { username: obj.u, uid: typeof obj.id === 'string' ? obj.id : '', plan: obj.pl === 'standard' ? 'standard' : 'full' } : null;
  } catch {
    return null;
  }
}

function resolveProfileToken(token) {
  if (Object.prototype.hasOwnProperty.call(profiles, token)) return profiles[token];
  return verifyStatelessToken(token);
}

function isValidProfileToken(token) {
  return Boolean(resolveProfileToken(token));
}

function touchClient(ip) {
  const clean = String(ip || '').replace(/^::ffff:/, '');
  const now = Date.now();
  const prev = authorized.get(clean) || 0;
  setCappedMap(authorized, clean, now + AUTH_TTL, 5000);
  if (prev < now + AUTH_TTL - 10 * 60 * 1000) saveAuthorized();
  return clean;
}
function isAuthorized(ip) {
  if (OPEN_AUTH) return true;
  const clean = String(ip || '').replace(/^::ffff:/, '');
  const exp = authorized.get(clean);
  if (!exp) return false;
  if (exp < Date.now()) { authorized.delete(clean); return false; }
  return true;
}

// ===================== ADMIN TRACKING & REVOCATION =====================
const REVOKED_FILE = path.join(DATA_DIR, 'revoked-users.json');
const trackedUsers = new Map(); // key -> { key, uid, username, ip, lastSeen, hits, source }
const revokedUsers = new Map(); // key ('uid:<id>' | 'user:<name>' | 'ip:<ip>') -> { id, uid, username, ip, reason, revokedAt }
const dohIdentityByIp = new Map(); // ip -> { uid, username, at }

function setDohIdentity(ip, uid, username) {
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  const cleanUid = isValidTrackedUid(uid) ? String(uid).trim() : '';
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  if (!cleanIp || (!cleanUid && !cleanU)) return;
  const prev = dohIdentityByIp.get(cleanIp);
  setCappedMap(dohIdentityByIp, cleanIp, {
    uid: cleanUid || (prev && prev.username === cleanU ? prev.uid : '') || '',
    username: cleanU || (prev && prev.uid === cleanUid ? prev.username : '') || '',
    at: Date.now(),
  }, 2000);
}

function isMismatchedDoHIdentity(ip, reqUid = '', reqUsername = '') {
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  const dohId = cleanIp ? dohIdentityByIp.get(cleanIp) : null;
  if (!dohId || Date.now() - dohId.at > 20 * 60 * 1000) return false;
  const cleanReqUid = isValidTrackedUid(reqUid) ? String(reqUid).trim() : '';
  const cleanReqU = String(reqUsername || '').trim().replace(/^@/, '').toLowerCase();
  if (cleanReqUid && trackedUsers.has(`uid:${cleanReqUid}`) && !isUserRevoked({ uid: cleanReqUid })) return false;
  if (cleanReqU && [...trackedUsers.values()].some((u) => u && u.username === cleanReqU) && !isUserRevoked({ username: cleanReqU })) return false;
  if (dohId.uid && cleanReqUid && cleanReqUid !== dohId.uid) return true;
  if (dohId.username && cleanReqU && cleanReqU !== dohId.username) return true;
  return false;
}

function getAdminApiKey() {
  const envKey = String(process.env.LOCKETGOLD_ADMIN_API_KEY || '').trim();
  if (envKey) return envKey;
  const ca = ensureCA();
  return crypto.createHash('sha256').update(String(ca.keyPem || '') + ':lg-admin-api-v1').digest('hex');
}

function verifyAdminApiAuth(req) {
  const got = String((req && req.headers && req.headers['x-lg-admin-key']) || '').trim();
  const expected = getAdminApiKey();
  if (!got || !expected || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(expected, 'utf8'));
}

function normalizeRevokedEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = String(raw.uid || '').trim();
  const username = String(raw.username || '').trim().replace(/^@/, '').toLowerCase();
  const ip = String(raw.ip || '').replace(/^::ffff:/, '').trim();
  if (!uid && !username && !ip) return null;
  const id = String(raw.id || (uid ? `uid:${uid}` : (username ? `user:${username}` : `ip:${ip}`))).trim();
  return {
    id,
    uid: uid || '',
    username: username || '',
    ip: ip || '',
    reason: String(raw.reason || 'Thu hồi bởi Admin').slice(0, 120),
    revokedAt: String(raw.revokedAt || new Date().toISOString()),
  };
}

function loadRevokedUsers() {
  try {
    if (!fs.existsSync(REVOKED_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(REVOKED_FILE, 'utf8'));
    revokedUsers.clear();
    for (const item of (Array.isArray(raw?.revoked) ? raw.revoked : [])) {
      const clean = normalizeRevokedEntry(item);
      if (clean) revokedUsers.set(clean.id, clean);
    }
  } catch { /* bo qua */ }
}
loadRevokedUsers();

let revokedSaveTimer = null;
function saveRevokedUsers() {
  scheduleGistSave();
  if (revokedSaveTimer) return;
  revokedSaveTimer = setTimeout(() => {
    revokedSaveTimer = null;
    const payload = JSON.stringify({ revoked: [...revokedUsers.values()] });
    fs.promises.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.promises.writeFile(REVOKED_FILE, payload))
      .catch(() => {});
  }, 300);
}

function isUserRevoked({ uid, username, ip } = {}) {
  if (!revokedUsers.size) return false;
  const cleanUid = String(uid || '').trim();
  let cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  if (!cleanU && cleanUid && trackedUsers.has(`uid:${cleanUid}`)) {
    cleanU = String(trackedUsers.get(`uid:${cleanUid}`)?.username || '').trim().toLowerCase();
  }
  if (!cleanU && cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1') {
    for (const tu of trackedUsers.values()) {
      if (tu?.ip === cleanIp && tu?.username) { cleanU = String(tu.username).trim().toLowerCase(); break; }
    }
  }
  for (const r of revokedUsers.values()) {
    if (cleanUid && r.uid && r.uid === cleanUid) return true;
    if (cleanU && r.username && r.username === cleanU) return true;
    if (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1' && r.ip && r.ip === cleanIp) return true;
  }
  return false;
}

const userPlans = new Map();
function setUserPlan({ uid, username, ip, plan } = {}) {
  const p = plan === 'standard' ? 'standard' : (plan === 'full' ? 'full' : '');
  if (!p) return;
  const cleanUid = String(uid || '').trim();
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  let changed = false;
  for (const k of [cleanUid ? `uid:${cleanUid}` : '', cleanU ? `user:${cleanU}` : '', (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1') ? `ip:${cleanIp}` : '']) {
    if (k && userPlans.get(k) !== p) {
      setCappedMap(userPlans, k, p, 2000);
      changed = true;
    }
  }
  if (changed) scheduleGistSave();
}
function resolveClientPlan({ uid, username, ip } = {}) {
  const cleanUid = String(uid || '').trim();
  if (cleanUid) {
    if (userPlans.has(`uid:${cleanUid}`)) return userPlans.get(`uid:${cleanUid}`);
    if (userPlans.has(cleanUid)) return userPlans.get(cleanUid);
  }
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  if (cleanU) {
    if (userPlans.has(`user:${cleanU}`)) return userPlans.get(`user:${cleanU}`);
    if (userPlans.has(cleanU)) return userPlans.get(cleanU);
  }
  if (cleanUid && trackedUsers.has(`uid:${cleanUid}`)) {
    const tu = trackedUsers.get(`uid:${cleanUid}`);
    const tuName = String(tu?.username || '').toLowerCase();
    if (tuName && userPlans.has(`user:${tuName}`)) return userPlans.get(`user:${tuName}`);
    if (tuName && userPlans.has(tuName)) return userPlans.get(tuName);
    if (tu?.plan === 'standard' || tu?.plan === 'full') return tu.plan;
  }
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  if (cleanIp) {
    if (userPlans.has(`ip:${cleanIp}`)) return userPlans.get(`ip:${cleanIp}`);
    if (userPlans.has(cleanIp)) return userPlans.get(cleanIp);
  }
  return 'full';
}

function isValidTrackedUid(uid) {
  const s = typeof uid === 'string' ? uid.trim() : '';
  return Boolean(s && !s.startsWith('$RCAnonymousID:') && /^[A-Za-z0-9_-]{12,64}$/.test(s));
}

function cleanTrackedUsersMap() {
  const byUser = new Map();
  for (const [k, v] of [...trackedUsers.entries()]) {
    if (!v || typeof v !== 'object') { trackedUsers.delete(k); continue; }
    const uname = String(v.username || '').trim().replace(/^@/, '').toLowerCase();
    const uid = isValidTrackedUid(v.uid) ? String(v.uid).trim() : '';
    if (!uname && !uid) { trackedUsers.delete(k); continue; }
    if (!uname) continue;
    const prev = byUser.get(uname);
    if (!prev) {
      byUser.set(uname, { key: k, uid, item: v });
      continue;
    }
    const keepCurrent = Boolean(uid && !prev.uid) || (Boolean(uid) === Boolean(prev.uid) && String(v.lastSeen || '') > String(prev.item.lastSeen || ''));
    const winner = keepCurrent ? { key: k, uid, item: v } : prev;
    const loser = keepCurrent ? prev : { key: k, uid, item: v };
    winner.item.hits = Number(winner.item.hits || 0) + Number(loser.item.hits || 0);
    if (String(loser.item.lastSeen || '') > String(winner.item.lastSeen || '')) winner.item.lastSeen = loser.item.lastSeen;
    if (!winner.item.ip && loser.item.ip) winner.item.ip = loser.item.ip;
    if (!winner.item.plan && loser.item.plan) winner.item.plan = loser.item.plan;
    trackedUsers.delete(loser.key);
    byUser.set(uname, winner);
  }
}

function recordActiveUser({ uid, username, ip, source, plan } = {}) {
  const cleanUid = isValidTrackedUid(uid) ? uid.trim() : '';
  const cleanU = (typeof username === 'string' && username.trim()) ? username.trim().replace(/^@/, '').toLowerCase() : '';
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  const isLocal = !cleanIp || cleanIp === '127.0.0.1' || cleanIp === '::1';
  if (!cleanUid && !cleanU) return;

  let existing = null;
  if (cleanUid && trackedUsers.has(`uid:${cleanUid}`)) existing = trackedUsers.get(`uid:${cleanUid}`);
  else if (cleanU) {
    for (const v of trackedUsers.values()) {
      if (v.username === cleanU && (!cleanUid || !v.uid || v.uid === cleanUid)) { existing = v; break; }
    }
  }
  if (!existing && !isLocal && !cleanU) {
    for (const v of trackedUsers.values()) {
      if (v.ip === cleanIp && !v.uid && !v.username) { existing = v; break; }
    }
  }

  const key = existing ? existing.key : (cleanUid ? `uid:${cleanUid}` : `user:${cleanU}`);
  const isNewOrUpdatedIdentity = !existing || (cleanUid && !existing.uid) || (cleanU && !existing.username);
  const prevSeenMs = existing && existing.lastSeen ? Date.parse(existing.lastSeen) : 0;
  const next = existing ? { ...existing } : { key, uid: '', username: '', ip: '', lastSeen: '', hits: 0, source: '' };
  if (cleanUid) next.uid = cleanUid;
  if (cleanU) next.username = cleanU;
  if (!isLocal) next.ip = cleanIp;
  if (source) next.source = source;
  if (plan === 'standard' || plan === 'full') next.plan = plan;
  next.lastSeen = new Date().toISOString();
  next.hits = (next.hits || 0) + 1;

  if (cleanUid && existing && existing.key !== `uid:${cleanUid}`) {
    trackedUsers.delete(existing.key);
    next.key = `uid:${cleanUid}`;
  }
  if (cleanU) {
    for (const [dk, dv] of [...trackedUsers.entries()]) {
      if (dk !== next.key && dv && dv.username === cleanU && !dv.uid) {
        next.hits += Number(dv.hits || 0);
        if (!next.plan && dv.plan) next.plan = dv.plan;
        trackedUsers.delete(dk);
      }
    }
  }
  setCappedMap(trackedUsers, next.key, next, 2000);
  if (plan === 'standard' || plan === 'full') setUserPlan({ uid: cleanUid, username: cleanU, ip: cleanIp, plan });
  if (isNewOrUpdatedIdentity || Date.now() - prevSeenMs > 300000) scheduleGistSave();
}

function revokeTarget({ uid, username, ip, reason } = {}) {
  let cleanUid = String(uid || '').trim();
  let cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  let cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  for (const u of trackedUsers.values()) {
    if ((cleanUid && u.uid === cleanUid) || (cleanU && u.username === cleanU) || (cleanIp && u.ip === cleanIp)) {
      if (!cleanUid && u.uid) cleanUid = u.uid;
      if (!cleanU && u.username) cleanU = u.username;
      if (!cleanIp && u.ip) cleanIp = u.ip;
    }
  }
  const entry = normalizeRevokedEntry({ uid: cleanUid, username: cleanU, ip: cleanIp, reason });
  if (!entry) return null;
  revokedUsers.set(entry.id, entry);
  if (cleanIp) { authorized.delete(cleanIp); saveAuthorized(); }
  patchedResCache.clear();
  RC_TARGET_VERSION = String(Date.now());
  saveRevokedUsers();
  pushRealtimeRcInvalidation({ uid: cleanUid, ip: cleanIp });
  return entry;
}

function restoreTarget({ id, uid, username, ip } = {}) {
  const cleanId = String(id || '').trim();
  const cleanUid = String(uid || '').trim();
  const cleanU = String(username || '').trim().replace(/^@/, '').toLowerCase();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  let removed = 0;
  for (const [k, r] of [...revokedUsers.entries()]) {
    if ((cleanId && k === cleanId)
        || (cleanUid && r.uid === cleanUid)
        || (cleanU && r.username === cleanU)
        || (cleanIp && r.ip === cleanIp)) {
      recordActiveUser({ uid: r.uid, username: r.username, ip: r.ip, source: 'restored' });
      revokedUsers.delete(k);
      removed++;
    }
  }
  if (removed) {
    saveRevokedUsers();
    RC_TARGET_VERSION = String(Date.now());
    pushRealtimeRcInvalidation({ uid: cleanUid, ip: cleanIp });
  }
  return removed;
}

let lastRevokedSyncAt = 0;
async function syncRevokedFromPrimary(force = false) {
  if (!CAPTION_SYNC_SOURCE) return false;
  const now = Date.now();
  if (!force && now - lastRevokedSyncAt < 45000) return false;
  lastRevokedSyncAt = now;
  try {
    const syncUrl = CAPTION_SYNC_SOURCE.replace(/\/api\/custom-captions$/, '/api/admin/users');
    const r = await fetch(syncUrl, {
      headers: { 'X-LG-Admin-Key': getAdminApiKey() },
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return false;
    const j = await r.json();
    if (!j || !j.ok || !Array.isArray(j.revoked)) return false;
    revokedUsers.clear();
    for (const item of j.revoked) {
      const clean = normalizeRevokedEntry(item);
      if (clean) revokedUsers.set(clean.id, clean);
    }
    return true;
  } catch { return false; }
}

// ===================== DoH HANDLER =====================
function readStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

async function handleDoh(req, res, ip) {
  const u = new URL(req.url, 'https://' + DOH_HOST);
  const token = (u.pathname.split('/')[2] || u.searchParams.get('token') || '').trim();

  let query;
  if (req.method === 'POST') {
    query = await readStream(req);
  } else if (req.method === 'GET' && u.searchParams.get('dns')) {
    query = Buffer.from(u.searchParams.get('dns'), 'base64url');
  } else {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('bad doh request');
  }

  const q = parseDnsQuery(query);
  if (!q) { res.writeHead(400); return res.end(); }

  let intercepted = INTERCEPT.has(q.qname);
  if (!intercepted) {
    // log ten mien app hoi (dedup 5 phut) de biet app con goi host config nao khac khong
    const last = dohSeen.get(q.qname) || 0;
    if (Date.now() - last > 300000) {
      setCappedMap(dohSeen, q.qname, Date.now(), 2000);
      if (DEBUG_LOGS) console.log(`[doh-q] ${new Date().toLocaleTimeString()} ${q.qname} type=${q.qtype}`);
    }
  }
  if (intercepted) {
    const prof = resolveProfileToken(token);
    if (!prof) {
      stats.doh_bad_token++;
      console.log(`[doh] ${new Date().toLocaleTimeString()} INVALID token from ${ip} (q=${q.qname})`);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid token' }));
    }
    if (prof.uid && ip) setCappedMap(clientUidByIp, ip, prof.uid, 2000);
    setDohIdentity(ip, prof.uid, prof.username);
    if (CAPTION_SYNC_SOURCE && !revokedUsers.size) await syncRevokedFromPrimary();
    if (isUserRevoked({ uid: prof.uid, username: prof.username, ip }) && q.qname === FIREBASE_STORAGE_HOST) {
      console.log(`[doh] ${new Date().toLocaleTimeString()} REVOKED storage bypass -> @${prof.username || prof.uid || ip} (${q.qname})`);
      intercepted = false;
    } else if (q.qname === FIREBASE_STORAGE_HOST && prof.plan === 'standard') {
      // Goi Chinh Chu (standard) khong upload video 60s -> cho tai anh/video feed thang qua Google CDN, khong qua proxy!
      recordActiveUser({ uid: prof.uid, username: prof.username, ip, source: 'doh', plan: prof.plan });
      intercepted = false;
    } else {
      registerGoldUser({ uid: prof.uid, username: prof.username, ip });
      recordActiveUser({ uid: prof.uid, username: prof.username, ip, source: 'doh', plan: prof.plan });
      if (!prof.uid && prof.username && !goldUsernames.has('__lookup:' + prof.username.toLowerCase())) {
        goldUsernames.add('__lookup:' + prof.username.toLowerCase());
        lookupLocket(prof.username).then((f) => {
          if (f && f.uid) {
            setDohIdentity(ip, f.uid, prof.username);
            registerGoldUser({ uid: f.uid, username: prof.username, ip });
            recordActiveUser({ uid: f.uid, username: prof.username, ip, source: 'doh', plan: prof.plan });
          }
        }).catch(() => {});
      }
      stats.doh_intercept++;
      touchClient(ip);
      if (DEBUG_LOGS) console.log(`[doh] ${new Date().toLocaleTimeString()} ok from ${ip} (@${prof.username || '?'}) (${q.qname})`);
    }
  }

  let answer;
  if (intercepted) {
    if (q.qtype === 1) {
      answer = buildDnsResponse(query, [{ type: 1, ttl: 30, rdata: ipToBytes(getIp()) }]);
    } else {
      answer = buildDnsResponse(query, []);
    }
  } else {
    answer = await forwardUdpCached(query, q);
  }

  res.writeHead(200, {
    'Content-Type': 'application/dns-message',
    'Content-Length': answer.length,
    'Cache-Control': intercepted ? 'private, max-age=30' : 'private, max-age=60',
  });
  res.end(answer);
}

const dohForwardCache = new Map();
async function forwardUdpCached(query, q) {
  const ckey = `${q.qname}:${q.qtype}`;
  const now = Date.now();
  const hit = dohForwardCache.get(ckey);
  if (hit && hit.exp > now && hit.buf && hit.buf.length >= 12) {
    const cloned = Buffer.from(hit.buf);
    query.copy(cloned, 0, 0, 2);
    return cloned;
  }
  try {
    const msg = await forwardUdp(query);
    if (msg && msg.length >= 12) setCappedMap(dohForwardCache, ckey, { buf: Buffer.from(msg), exp: now + 120000 }, 2000);
    return msg;
  } catch {
    return buildDnsResponse(query, [], 2);
  }
}

// ===================== MITM HANDLER =====================
const resolver = new dns.promises.Resolver();
resolver.setServers(['1.1.1.1', '8.8.8.8']);

const PING_PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const upstreamAgent = new https.Agent({ keepAlive: true, maxSockets: 512, maxFreeSockets: 96, keepAliveMsecs: 30000, scheduling: 'fifo' });
upstreamAgent.on('free', (sock) => { sock.__lgFreeAt = Date.now(); });
setInterval(() => {
  const cutoff = Date.now() - 55000;
  for (const list of Object.values(upstreamAgent.freeSockets || {})) {
    for (const sock of list || []) {
      if (sock && sock.__lgFreeAt && sock.__lgFreeAt < cutoff) {
        try { sock.destroy(); } catch { /* bo qua */ }
      }
    }
  }
}, 15000).unref();

function isTransientNetErr(err, reused = false) {
  const code = String((err && err.code) || '');
  const msg = String((err && err.message) || '');
  return Boolean(reused) || code === 'ECONNRESET' || code === 'EPIPE' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN'
    || /socket hang up|ECONNRESET|EPIPE|TLS connection|client disconnect/i.test(msg);
}

const LOG_MAX_BYTES = 2 * 1024 * 1024;
function appendCappedJsonl(file, obj) {
  const line = (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n';
  fs.promises.mkdir(path.dirname(file), { recursive: true })
    .then(() => fs.promises.stat(file).then((st) => st.size > LOG_MAX_BYTES ? fs.promises.rename(file, file + '.prev').catch(() => {}) : null).catch(() => {}))
    .then(() => fs.promises.appendFile(file, line))
    .catch(() => {});
}

function pruneOldFiles(dir, maxAgeMs, skipPrefix = null) {
  try {
    if (!fs.existsSync(dir)) return 0;
    const now = Date.now();
    let deleted = 0;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      if (skipPrefix && ent.name.startsWith(skipPrefix)) continue;
      const fp = path.join(dir, ent.name);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > maxAgeMs) { fs.unlinkSync(fp); deleted++; }
      } catch { /* bo qua */ }
    }
    return deleted;
  } catch { return 0; }
}

const upstreamDnsCache = new Map();
function upstreamLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  const now = Date.now();
  const hit = upstreamDnsCache.get(hostname);
  const respond = (addrs) => {
    if (options && options.all) return cb(null, addrs.map((a) => ({ address: a, family: 4 })));
    cb(null, addrs[0], 4);
  };
  if (hit && hit.exp > now && hit.addrs.length) return respond(hit.addrs);
  resolver.resolve4(hostname).then((addrs) => {
    if (!addrs.length) return cb(new Error('no A record'));
    setCappedMap(upstreamDnsCache, hostname, { addrs, exp: Date.now() + 300000 }, 512);
    respond(addrs);
  }).catch((e) => {
    if (hit && hit.addrs.length) return respond(hit.addrs);
    cb(e);
  });
}

function forwardUpstream({ host, method, urlPath, headers, body }) {
  const clean = {};
  for (const [k, v] of Object.entries(headers)) {
    if (['connection', 'proxy-connection', 'keep-alive', 'transfer-encoding', 'accept-encoding', 'content-length', 'upgrade', 'host', 'expect'].includes(k)) continue;
    clean[k] = v;
  }
  clean.host = host;
  clean['accept-encoding'] = 'identity';
  if (body.length) clean['content-length'] = String(body.length);

  const attempt = (useAgent) => new Promise((resolve, reject) => {
    let settled = false;
    const req = https.request({
      hostname: host, port: 443, method, path: urlPath, headers: clean,
      servername: host, lookup: upstreamLookup, agent: useAgent ? upstreamAgent : false, timeout: 60000,
    }, async (up) => {
      try {
        const resBody = await readStream(up);
        if (!settled) { settled = true; resolve({ status: up.statusCode || 502, headers: up.headers, body: resBody }); }
      } catch (e) {
        if (!settled) { settled = true; e.__reused = Boolean(req.reusedSocket); reject(e); }
      }
    });
    req.on('socket', (s) => { if (typeof s.setNoDelay === 'function') s.setNoDelay(true); });
    req.on('timeout', () => req.destroy(new Error('upstream timeout')));
    req.on('error', (e) => {
      if (!settled) { settled = true; e.__reused = Boolean(req.reusedSocket); reject(e); }
    });
    if (body.length) req.write(body);
    req.end();
  });

  return attempt(true).catch((err) => {
    if (isTransientNetErr(err, err && err.__reused)) return attempt(false);
    throw err;
  });
}

function recordSample(host, method, urlPath, status, body, headers = {}, resHeaders = {}) {
  // Firebase Remote Config / Installations: ghi khong dong bo (chi ghi day du khi DEBUG_LOGS=1 de chiu tai N nguoi dung)
  if (/firebaseremoteconfig|firebaseinstallations/.test(host)) {
    if (DEBUG_LOGS) {
      const isConfig = host.includes('remoteconfig');
      const binName = isConfig ? 'firebase-rc-last.bin' : 'firebase-fis-last.bin';
      const text = body.slice(0, 8000).toString('latin1');
      fs.promises.mkdir(DATA_DIR, { recursive: true })
        .then(() => fs.promises.writeFile(path.join(DATA_DIR, binName), body))
        .catch(() => {});
      appendCappedJsonl(path.join(DATA_DIR, 'firebase-samples.jsonl'), {
        at: new Date().toISOString(), host, method, path: urlPath, status,
        reqHeaders: headers, resHeaders, bodyLen: body.length,
        bodyAscii: text.replace(/[^\x20-\x7e]/g, '.'),
      });
    }
    if (DEBUG_LOGS || host.includes('remoteconfig')) {
      console.log(`[firebase] ${new Date().toLocaleTimeString()} ${host} ${method} ${urlPath} -> ${status} (${body.length} bytes)`);
    }
    return;
  }
  const isRc = host === 'api.revenuecat.com';
  const isUser = host === 'api.locketcamera.com' &&
    /^\/(fetchUserV2|getUserByUsername|getUserV2|fetchUserForInviteToken|getLatestMomentV2)/.test(urlPath);
  if (!isRc && !isUser) return;
  if (!DEBUG_LOGS) return;
  try {
    let text = body.toString('utf8');
    let printable = true;
    try { JSON.parse(text); } catch {
      // body khong phai JSON (vd /v1/config/app tra binary) -> chi luu do dai
      printable = false;
    }
    if (!printable) text = `[binary ${body.length} bytes]`;
    text = text.slice(0, 16000);
    const keyHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      if (/authorization|api-key|api_key|x-|user-agent|accept|content-type/i.test(k)) keyHeaders[k] = v;
    }
    const keyResHeaders = {};
    for (const [k, v] of Object.entries(resHeaders)) {
      if (/signature|etag|content-type|content-encoding|x-revenuecat|x-rc|server/i.test(k)) keyResHeaders[k] = v;
    }
    const record = { at: new Date().toISOString(), host, method, path: urlPath, status, headers: keyHeaders, res_headers: keyResHeaders, body: text };
    fs.promises.mkdir(DATA_DIR, { recursive: true }).then(() => {
      fs.promises.writeFile(
        path.join(DATA_DIR, isRc ? 'sample-revenuecat.json' : 'sample-locket.json'),
        JSON.stringify(record, null, 2),
      ).catch(() => {});
      if (isRc && /product_entitlement_mapping|offerings/.test(urlPath)) {
        const name = urlPath.includes('product_entitlement_mapping') ? 'rc-product-entitlement-mapping.json' : 'rc-offerings.json';
        fs.promises.writeFile(path.join(DATA_DIR, name), JSON.stringify(record, null, 2)).catch(() => {});
      }
    }).catch(() => {});
    appendCappedJsonl(path.join(DATA_DIR, 'samples.jsonl'), record);
    stats.last_sample = { host, method, path: urlPath, status, headers: keyHeaders, res_headers: keyResHeaders, body: text.slice(0, 2000) };
    console.log(`[sample] ${isRc ? 'RevenueCat' : 'Locket'} ${method} ${urlPath} -> ${status}: ${text.slice(0, 500).replace(/\s+/g, ' ')}`);
  } catch { /* bo qua loi ghi file */ }
}

// ===================== PHOTOBOOTH / AI FILTER LOCAL =====================
// Worker Nightmarket da chet (403) + asset 404 -> tu xu ly generateFilteredImage + tra frame local.
const PB_ASSETS_DIR = path.join(DATA_DIR, 'assets');
const PB_OUT_DIR = path.join(DATA_DIR, 'out');
const PB_TMP_DIR = path.join(DATA_DIR, 'tmp');
const PB_IMAGE_SCRIPT = path.join(HERE, 'locketgold-image.ps1');
const PB_OUT_PREFIX = 'https://api.locketcamera.com/lg-out/';
const PB_ASSET_PREFIX = 'https://api.locketcamera.com/lg-assets';
let PB_FILTERS = {};
try {
  let cfcStr = '';
  const nmPath = path.join(DATA_DIR, 'rc-nightmarket.json');
  if (fs.existsSync(nmPath)) {
    const nm = JSON.parse(fs.readFileSync(nmPath, 'utf8'));
    cfcStr = nm.camera_filter_config || '';
  }
  if (!cfcStr) cfcStr = buildDefaultCameraFilterConfig() || '{}';
  const cfc = JSON.parse(cfcStr);
  for (const f of [...(cfc.filters || []), ...(cfc.remoteFilters || []), ...(cfc.remote_filters || [])]) {
    if (!f || !f.uid) continue;
    const rawUrl = String(f.overlayImageUrl || f.overlayImageURL || f.imageUrl || '');
    const rel = rawUrl.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+/, '');
    PB_FILTERS[f.uid] = {
      rel,
      prompt: String(f.prompt || ''),
      tint: String(f.tintColor || (Array.isArray(f.colors) && f.colors[0]) || '#FFB6C1'),
      category: String(f.category || ''),
    };
  }
} catch { PB_FILTERS = {}; }

const MIME_BY_EXT = { '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8' };
const pbOvPending = new Map();
function serveLocalFile(req, res, baseDir, relEncoded) {
  let rel;
  try { rel = decodeURIComponent(relEncoded); } catch { rel = relEncoded; }
  rel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.includes('..') || rel.includes('\0')) { res.writeHead(400); return res.end('bad path'); }
  const file = path.resolve(baseDir, rel);
  if (!file.startsWith(path.resolve(baseDir) + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  const sendFile = (targetFile) => {
    fs.stat(targetFile, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
      const ext = path.extname(targetFile).toLowerCase();
      const h = {
        'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
        'Content-Length': String(st.size),
        'Cache-Control': 'public, max-age=86400',
      };
      res.writeHead(200, h);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(targetFile).pipe(res);
    });
  };
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return sendFile(file);
    // Neu request real/overlay/<sid>.png ma chi co real/webp/<sid>.webp -> chuyen sang PNG qua ffmpeg & cache (coalesced)
    const mWebp = rel.match(/^real\/overlay\/([^/]+)\.png$/i);
    if (mWebp) {
      const webpFile = path.join(baseDir, 'real', 'webp', mWebp[1] + '.webp');
      if (fs.existsSync(webpFile)) {
        fs.mkdirSync(PB_TMP_DIR, { recursive: true });
        const cachedPng = path.join(PB_TMP_DIR, 'ovl_' + mWebp[1] + '.png');
        if (fs.existsSync(cachedPng)) return sendFile(cachedPng);
        let p = pbOvPending.get(cachedPng);
        if (!p) {
          const tmpPng = cachedPng + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp.png';
          p = pbFfmpegToPng(webpFile, tmpPng)
            .then(() => { fs.renameSync(tmpPng, cachedPng); return cachedPng; })
            .finally(() => { pbOvPending.delete(cachedPng); try { fs.unlinkSync(tmpPng); } catch { /* ignore */ } });
          pbOvPending.set(cachedPng, p);
        }
        return p.then(() => sendFile(cachedPng)).catch(() => {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('not found');
        });
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
}

function fetchUrlBuffer(url, maxBytes = 20 * 1024 * 1024, redirects = 3) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const mod = u.protocol === 'http:' ? http : https;
    const reqOpts = {
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method: 'GET',
      headers: { 'User-Agent': 'Locket/6234 CFNetwork/3860.700.1 Darwin/25.6.0', 'Accept': '*/*' },
      timeout: 12000,
    };
    if (u.protocol === 'https:' && !net.isIP(u.hostname)) reqOpts.lookup = upstreamLookup;
    const req = mod.request(reqOpts, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location && redirects > 0) {
        resp.resume();
        return fetchUrlBuffer(new URL(resp.headers.location, url).toString(), maxBytes, redirects - 1).then(resolve, reject);
      }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error('http ' + resp.statusCode)); }
      const chunks = []; let total = 0;
      resp.on('data', (c) => { total += c.length; if (total > maxBytes) { req.destroy(); reject(new Error('too large')); } else chunks.push(c); });
      resp.on('end', () => resolve(Buffer.concat(chunks)));
      resp.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.end();
  });
}

function findStrings(obj, out = [], depth = 0) {
  if (depth > 8 || out.length > 400) return out;
  if (typeof obj === 'string') { out.push(obj); return out; }
  if (Array.isArray(obj)) { for (const v of obj) findStrings(v, out, depth + 1); return out; }
  if (obj && typeof obj === 'object') { for (const v of Object.values(obj)) findStrings(v, out, depth + 1); }
  return out;
}

// ===================== PHOTOBOOTH 4-SHOT / REAL FRAME PIPELINE =====================
// Frame that tu studio locketgoldvn.cloud (build-pb-assets.mjs -> assets/real/pb-map.json).
// - Photobooth 4 o: state machine theo filter_id, moi tam 1..3 tra card "tam x/4" (anh vua chup + thumbnail),
//   tam 4 ghep du 4 anh vao khung that (overlay PNG + slot geometry) -> khong con 4 o lap cung 1 anh.
// - Khung don (Frames): ghep anh vao slot cua khung that roi phu overlay.
// - AI sticker: phu sticker PNG that (uplocket.io.vn); khong co sticker thi tra anh goc sach (khong tint xau).
const PB_REAL_DIR = path.join(PB_ASSETS_DIR, 'real');
let PB_REAL = { frames: {}, fourcut: {}, single: {}, stickers: {} };
try { PB_REAL = JSON.parse(fs.readFileSync(path.join(PB_REAL_DIR, 'pb-map.json'), 'utf8')); } catch { /* chua build asset */ }
const PB_FFMPEG = process.env.FFMPEG || 'ffmpeg';
const PB_SESSION_TTL_MS = 20 * 60 * 1000;
const PB_SHOT_GAP_MS = 10 * 60 * 1000;
const PB_TOTAL_SHOTS = 4;
const PB_SESSIONS_FILE = path.join(DATA_DIR, 'pb-sessions.json');
const pbSessions = new Map();   // userKey:filterId -> { id, shots:[{key,path,url,at}], updatedAt, lastKey, lastStepOutUrl }
const pbFinalCache = new Map(); // userKey:filterId -> { key, outUrl, at }

let pbSaveTimer = null;
function savePbSessions() {
  if (pbSaveTimer) return;
  pbSaveTimer = setTimeout(() => {
    pbSaveTimer = null;
    const now = Date.now();
    const out = {};
    for (const [k, s] of pbSessions) {
      if (!s || now - s.updatedAt > PB_SESSION_TTL_MS) { pbSessions.delete(k); continue; }
      out[k] = s;
    }
    const payload = JSON.stringify(out);
    const tmp = PB_SESSIONS_FILE + '.' + process.pid + '.tmp';
    fs.promises.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.promises.writeFile(tmp, payload))
      .then(() => fs.promises.rename(tmp, PB_SESSIONS_FILE))
      .catch(() => {});
  }, 1500);
}

function loadPbSessions() {
  try {
    if (!fs.existsSync(PB_SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(PB_SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const [k, s] of Object.entries(raw || {})) {
      if (!s || !Array.isArray(s.shots) || !s.shots.length || now - (s.updatedAt || 0) > PB_SESSION_TTL_MS) continue;
      if (s.shots.every((x) => x && x.path && fs.existsSync(x.path))) pbSessions.set(k, s);
    }
  } catch { /* bo qua */ }
}
loadPbSessions();

function pbRealFrame(sid) {
  const fr = sid && PB_REAL && PB_REAL.frames ? PB_REAL.frames[sid] : null;
  if (!fr) return null;
  let overlayAbs = null;
  if (fr.overlayPng) {
    const p = path.join(PB_REAL_DIR, fr.overlayPng);
    if (fs.existsSync(p)) overlayAbs = p;
  }
  if (!overlayAbs && fr.overlayWebp) {
    const wp = path.join(PB_REAL_DIR, fr.overlayWebp);
    if (fs.existsSync(wp)) overlayAbs = wp;
  }
  return { ...fr, overlayAbs };
}

function pbDetectExt(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return '.png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.length > 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return '.heic';
  return '.bin';
}

const IS_LOW_MEM_PAAS = Boolean(
  process.env.RENDER ||
  process.env.FLY_APP_NAME ||
  (process.env.PORT && process.env.LOCKETGOLD_FAST_CPU !== '1') ||
  os.cpus().length <= 2 ||
  os.totalmem() < 1536 * 1024 * 1024
);
// Gioi han so tien trinh ffmpeg chay dong thoi -> nhieu nguoi chup 4-cut / quay 60s cung luc khong treo CPU/RAM.
const FFMPEG_MAX_CONCURRENCY = Math.max(1, Number(process.env.LOCKETGOLD_FFMPEG_CONCURRENCY) || (IS_LOW_MEM_PAAS ? 1 : 2));
let ffmpegRunning = 0;
const ffmpegQueue = [];
function enqueueFfmpeg(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      ffmpegRunning++;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => {
        ffmpegRunning--;
        const next = ffmpegQueue.shift();
        if (next) next();
      });
    };
    if (ffmpegRunning < FFMPEG_MAX_CONCURRENCY) run();
    else ffmpegQueue.push(run);
  });
}

function pbFfmpegToPng(inFile, outFile) {
  return enqueueFfmpeg(() => new Promise((resolve, reject) => {
    execFile(PB_FFMPEG, ['-y', '-loglevel', 'error', '-i', inFile, outFile], { timeout: 30000, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) return reject(new Error('ffmpeg: ' + err.message + ' ' + String(stderr || '').slice(0, 160)));
      resolve();
    });
  }));
}

// Luu buffer thanh file GDI+ doc duoc (jpg/png truc tiep; webp/heic -> png qua ffmpeg).
async function pbSaveGdiImage(buf, baseName) {
  const ext = pbDetectExt(buf);
  const raw = path.join(PB_TMP_DIR, baseName + '.in' + ext);
  fs.writeFileSync(raw, buf);
  if (ext === '.jpg' || ext === '.png') return raw;
  const png = path.join(PB_TMP_DIR, baseName + '.gdi.png');
  await pbFfmpegToPng(raw, png);
  return png;
}

function runFfmpegArgs(args, timeoutMs = 45000) {
  return enqueueFfmpeg(() => new Promise((resolve, reject) => {
    execFile(PB_FFMPEG, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error('ffmpeg: ' + err.message + ' ' + String(stderr || '').slice(0, 220)));
      resolve(String(stdout || '').trim());
    });
  }));
}

function readPngDims(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(24);
    const n = fs.readSync(fd, b, 0, 24, 0);
    fs.closeSync(fd);
    if (n < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
    if (b.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  } catch { return null; }
}

const PB_FONT_PATH = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  'C:/Windows/Fonts/segoeuib.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
].find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
const PB_FONT_OPT = PB_FONT_PATH ? `fontfile='${PB_FONT_PATH.replace(/:/g, '\\:')}':` : '';

// Linux / Docker / VPS compositor bang ffmpeg (tu dong xu ly EXIF orientation + safe 1:1 card + overlay alpha).
export async function runImageJobLinux(job, timeoutMs = 45000) {
  const mode = String(job.mode || 'natural');
  const outFile = String(job.outFile);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const photos = (Array.isArray(job.photos) ? job.photos : []).filter((p) => p && fs.existsSync(p));
  if (!photos.length) throw new Error('no input photo');
  const bgHex = '0x' + String(job.bgColor || '#FFFFFF').replace(/^#/, '').slice(-6).padStart(6, 'F');
  const edgeHex = '0x' + String(job.edgeColor || job.bgColor || '#FFFFFF').replace(/^#/, '').slice(-6).padStart(6, 'F');
  const W = Number(job.canvasW) || 1080;
  const H = Number(job.canvasH) || W;
  const hasOverlay = Boolean(job.overlay && fs.existsSync(job.overlay));
  const isWebpOv = /\.webp$/i.test(String(job.overlay || ''));
  const slots = Array.isArray(job.slots) ? job.slots : [];

  if (mode === 'collage' || mode === 'single') {
    const totalSlots = mode === 'collage' ? Math.max(1, slots.length) : 1;
    const filledCount = mode === 'collage' ? Math.min(photos.length, totalSlots) : 1;
    const isStep = mode === 'collage' && filledCount < totalSlots;
    const maxDim = Math.max(W, H);
    const scaleF = (isStep && maxDim > 900) ? (900 / maxDim) : 1;
    const outW = Math.max(2, Math.round((W * scaleF) / 2) * 2);
    const outH = Math.max(2, Math.round((H * scaleF) / 2) * 2);
    const needSquarePad = mode === 'collage' && (outW !== outH || Boolean(job.safePad));
    const cardS = isStep ? 900 : Math.max(outW, outH, 1080);

    const inputs = ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${bgHex}:s=${outW}x${outH}:d=1`];
    for (let i = 0; i < filledCount; i++) inputs.push('-i', photos[i]);
    let nextInputIdx = filledCount + 1;
    const waitBadgeInputs = {};
    if (mode === 'collage') {
      for (let i = filledCount; i < totalSlots; i++) {
        const badgeFile = path.join(PB_REAL_DIR, 'wait', `slot-${i + 1}.png`);
        if (fs.existsSync(badgeFile)) {
          inputs.push('-i', badgeFile);
          waitBadgeInputs[i] = nextInputIdx++;
        }
      }
    }
    const ovIdx = hasOverlay ? nextInputIdx++ : -1;
    if (hasOverlay) inputs.push('-i', job.overlay);
    let stepPillIdx = -1;
    if (isStep) {
      const stepFile = path.join(PB_REAL_DIR, 'wait', `step-${Math.min(7, filledCount)}.png`);
      if (fs.existsSync(stepFile)) {
        inputs.push('-i', stepFile);
        stepPillIdx = nextInputIdx++;
      }
    }

    const fc = [];
    let cur = '[0:v]';
    const accentHex = '0x' + String(job.accent || '#FFB6C1').replace(/^#/, '').slice(-6).padStart(6, 'F');
    const textHex = '0x' + String(job.textColor || '#6E354B').replace(/^#/, '').slice(-6).padStart(6, 'F');
    const isRoundedL4c = mode === 'collage' && hasOverlay && !isWebpOv && slots.length > 1 && slots.every((x) => x && x.mask === 'rounded');
    for (let i = 0; i < totalSlots; i++) {
      const s = slots[i] || { x: 0, y: 0, w: 1, h: 1 };
      const sx0 = Math.max(0, Math.min(1, Number(s.x) || 0));
      const sy0 = Math.max(0, Math.min(1, Number(s.y) || 0));
      const sw0 = Math.max(0.01, Math.min(1 - sx0, Number(s.w) || 1));
      const sh0 = Math.max(0.01, Math.min(1 - sy0, Number(s.h) || 1));
      let dx, dy, dw, dh;
      if (mode === 'single' && hasOverlay && sx0 <= 0.04 && sy0 <= 0.04 && sw0 >= 0.92 && sh0 >= 0.92) {
        dx = 0; dy = 0; dw = outW; dh = outH;
      } else {
        const bx = isRoundedL4c ? Math.min(0.002, sw0 * 0.01) : 0;
        const by = isRoundedL4c ? Math.min(0.002, sh0 * 0.01) : 0;
        const nx = Math.max(0, sx0 - bx), ny = Math.max(0, sy0 - by);
        dx = Math.round(nx * outW); dy = Math.round(ny * outH);
        dw = Math.max(2, Math.round(Math.min(1 - nx, sw0 + bx * 2) * outW));
        dh = Math.max(2, Math.round(Math.min(1 - ny, sh0 + by * 2) * outH));
      }
      const next = `[b${i}]`;
      if (i < filledCount) {
        fc.push(`[${i + 1}:v]scale=${dw}:${dh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${dw}:${dh}[p${i}]`);
        fc.push(`${cur}[p${i}]overlay=${dx}:${dy}${next}`);
      } else {
        const pad = Math.max(4, Math.round(Math.min(dw, dh) * 0.03));
        const waitBg = `[wb${i}]`;
        const bIdx = waitBadgeInputs[i];
        if (bIdx !== undefined) {
          const bw = Math.max(40, Math.round(dw * 0.78));
          const bh = Math.max(20, Math.round(bw * 140 / 360));
          const bxPos = dx + Math.round((dw - bw) / 2);
          const byPos = dy + Math.round((dh - bh) / 2);
          fc.push(`${cur}drawbox=x=${dx}:y=${dy}:w=${dw}:h=${dh}:color=0xFFFDF8@0.94:t=fill,drawbox=x=${dx + pad}:y=${dy + pad}:w=${Math.max(2, dw - pad * 2)}:h=${Math.max(2, dh - pad * 2)}:color=${accentHex}@0.38:t=3${waitBg}`);
          fc.push(`[${bIdx}:v]scale=${bw}:${bh}:flags=lanczos[wbadge${i}]`);
          fc.push(`${waitBg}[wbadge${i}]overlay=${bxPos}:${byPos}${next}`);
        } else {
          const slotFs = Math.max(20, Math.round(Math.min(dw, dh) * 0.20));
          const dt = PB_FONT_OPT
            ? `,drawtext=${PB_FONT_OPT}text='${i + 1}/${totalSlots}':fontcolor=${textHex}@0.8:fontsize=${slotFs}:x=${dx}+(${dw}-text_w)/2:y=${dy}+(${dh}-text_h)/2`
            : '';
          fc.push(`${cur}drawbox=x=${dx}:y=${dy}:w=${dw}:h=${dh}:color=0xFFFDF8@0.94:t=fill,drawbox=x=${dx + pad}:y=${dy + pad}:w=${Math.max(2, dw - pad * 2)}:h=${Math.max(2, dh - pad * 2)}:color=${accentHex}@0.38:t=3${dt}${next}`);
        }
      }
      cur = next;
    }
    if (hasOverlay) {
      const ovDims = readPngDims(job.overlay);
      let ovLbl = `[${ovIdx}:v]`;
      if (!ovDims || ovDims.w !== outW || ovDims.h !== outH) {
        fc.push(`[${ovIdx}:v]scale=${outW}:${outH}:flags=lanczos[ov]`);
        ovLbl = '[ov]';
      }
      fc.push(`${cur}${ovLbl}overlay=0:0[ovout]`);
      cur = '[ovout]';
    }

    let finalW = outW, finalH = outH;
    if (needSquarePad) {
      const ratio = outW !== outH ? 0.94 : 0.935;
      const box = Math.max(2, Math.round((cardS * ratio) / 2) * 2);
      fc.push(`${cur}scale=${box}:${box}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${cardS}:${cardS}:(ow-iw)/2:(oh-ih)/2:color=${edgeHex}[cardout]`);
      cur = '[cardout]';
      finalW = cardS;
      finalH = cardS;
    }

    if (isStep) {
      if (stepPillIdx >= 0) {
        const sw = Math.min(540, Math.max(240, Math.round(finalW * 0.60)));
        const sh = Math.max(24, Math.round((sw * 66) / 540));
        const sx = Math.round((finalW - sw) / 2);
        const sy = Math.max(4, finalH - sh - Math.max(4, Math.round(finalH * 0.007)));
        fc.push(`[${stepPillIdx}:v]scale=${sw}:${sh}:flags=lanczos[spill]`);
        fc.push(`${cur}[spill]overlay=${sx}:${sy}[stepout]`);
        cur = '[stepout]';
      } else if (PB_FONT_OPT) {
        const bannerH = Math.max(36, Math.round(finalH * 0.052));
        const msg = `Da chup ${filledCount}/${totalSlots} - Bam X chup o ${filledCount + 1}`;
        const fsz = Math.max(16, Math.min(28, Math.round(finalW * 0.026)));
        const by = finalH - bannerH;
        fc.push(`${cur}drawbox=x=0:y=${by}:w=${finalW}:h=${bannerH}:color=0x2D1B18@0.88:t=fill,drawtext=${PB_FONT_OPT}text='${msg}':fontcolor=0xFFFFFF:fontsize=${fsz}:x=(w-text_w)/2:y=${by}+(${bannerH}-text_h)/2[stepout]`);
        cur = '[stepout]';
      }
    }
    await runFfmpegArgs([...inputs, '-filter_complex', fc.join(';'), '-map', cur, '-frames:v', '1', '-q:v', isStep ? '3' : '2', outFile], timeoutMs);
    return `OK ${mode} ${finalW} x ${finalH}`;
  }

  if (mode === 'sticker' && job.sticker && fs.existsSync(job.sticker)) {
    const sw = Math.round(1200 * 0.40);
    const pad = Math.round(1200 * 0.045);
    const fc = `[0:v]scale=1200:1200:force_original_aspect_ratio=increase:flags=lanczos,crop=1200:1200[bg];[1:v]scale=${sw}:${sw}:flags=lanczos[st];[bg][st]overlay=${1200 - sw - pad}:${1200 - sw - pad}[outv]`;
    await runFfmpegArgs(['-y', '-loglevel', 'error', '-i', photos[0], '-i', job.sticker, '-filter_complex', fc, '-map', '[outv]', '-frames:v', '1', '-q:v', '2', outFile], timeoutMs);
    return 'OK sticker';
  }

  if (mode === 'step') {
    const borderHex = '0x' + String(job.border || '#E05A7A').replace(/^#/, '').slice(-6).padStart(6, 'F');
    const accentHex = '0x' + String(job.accent || '#FFB6C1').replace(/^#/, '').slice(-6).padStart(6, 'F');
    const stepNo = Math.max(1, Number(job.step) || 1);
    const total = Math.max(stepNo, Number(job.total) || 4);
    const barW = Math.round((800 * stepNo) / total);
    const vf = `scale=840:840:force_original_aspect_ratio=increase:flags=lanczos,crop=840:840,pad=900:900:30:30:color=${bgHex},drawbox=x=15:y=15:w=870:h=870:color=${borderHex}:t=6,drawbox=x=50:y=860:w=800:h=16:color=${borderHex}@0.25:t=fill,drawbox=x=50:y=860:w=${barW}:h=16:color=${accentHex}:t=fill`;
    await runFfmpegArgs(['-y', '-loglevel', 'error', '-i', photos[photos.length - 1], '-vf', vf, '-frames:v', '1', '-q:v', '3', outFile], timeoutMs);
    return `OK step ${stepNo}/${total}`;
  }

  // natural fallback: clean square/portrait export
  await runFfmpegArgs(['-y', '-loglevel', 'error', '-i', photos[photos.length - 1], '-vf', 'scale=1200:1200:force_original_aspect_ratio=increase:flags=lanczos,crop=1200:1200', '-frames:v', '1', '-q:v', '2', outFile], timeoutMs);
  return `OK ${mode}`;
}

async function runImageJob(job, timeoutMs = 45000) {
  if (process.platform !== 'win32') return runImageJobLinux(job, timeoutMs);
  const runJob = { ...job };
  if (runJob.overlay && /\.webp$/i.test(String(runJob.overlay)) && fs.existsSync(runJob.overlay)) {
    fs.mkdirSync(PB_TMP_DIR, { recursive: true });
    const pngCache = path.join(PB_TMP_DIR, 'ovl_' + path.basename(runJob.overlay, '.webp') + '.png');
    if (!fs.existsSync(pngCache)) {
      let p = pbOvPending.get(pngCache);
      if (!p) {
        const tmpPng = pngCache + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp.png';
        p = pbFfmpegToPng(runJob.overlay, tmpPng)
          .then(() => { fs.renameSync(tmpPng, pngCache); return pngCache; })
          .finally(() => { pbOvPending.delete(pngCache); try { fs.unlinkSync(tmpPng); } catch { /* ignore */ } });
        pbOvPending.set(pngCache, p);
      }
      await p;
    }
    runJob.overlay = pngCache;
  }
  return new Promise((resolve, reject) => {
    fs.mkdirSync(PB_TMP_DIR, { recursive: true });
    const jobFile = path.join(PB_TMP_DIR, 'job_' + crypto.randomBytes(6).toString('hex') + '.json');
    try { fs.writeFileSync(jobFile, JSON.stringify(runJob)); } catch (e) { return reject(e); }
    const ps = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PB_IMAGE_SCRIPT, '-JobFile', jobFile];
    execFile(ps, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      try { fs.unlinkSync(jobFile); } catch { /* bo qua */ }
      if (err) return reject(new Error(String(err.message || 'image job error') + ' ' + String(stderr || '').slice(0, 300)));
      resolve(String(stdout || '').trim());
    });
  });
}

function pbLogResult(entry) {
  if (!DEBUG_LOGS) return;
  appendCappedJsonl(path.join(DATA_DIR, 'photobooth-requests.jsonl'), { at: new Date().toISOString(), ...entry });
}

async function handlePhotoboothLocal(req, res, body, ip) {
  const t0 = Date.now();
  fs.mkdirSync(PB_OUT_DIR, { recursive: true });
  fs.mkdirSync(PB_TMP_DIR, { recursive: true });
  const logFile = path.join(DATA_DIR, 'photobooth-requests.jsonl');
  let reqJson = null;
  try { reqJson = JSON.parse(body.toString('utf8')); } catch { reqJson = null; }
  const dataObj = reqJson && reqJson.data && typeof reqJson.data === 'object' ? reqJson.data : {};
  const strs = findStrings(reqJson || body.toString('utf8'));
  const joined = strs.join('\n');
  if (DEBUG_LOGS) {
    appendCappedJsonl(logFile, { at: new Date().toISOString(), kind: 'req', path: req.url, bytes: body.length, body: body.toString('utf8').slice(0, 65536) });
  }

  // Filter id + prompt
  let filterId = null;
  if (typeof dataObj.filter_id === 'string' && dataObj.filter_id) filterId = dataObj.filter_id;
  if (!filterId) { for (const s of strs) { if (PB_FILTERS[s]) { filterId = s; break; } } }
  if (!filterId) {
    for (const s of strs) {
      const m = s.match(/\b(?:frame_|pb_|photobooth|photoboot|stk_)[a-z0-9_]+/i);
      if (m) { filterId = m[0]; break; }
    }
  }
  const prompt = typeof dataObj.prompt === 'string' ? dataObj.prompt : '';
  if (!filterId && /photobooth|4cut|pb_/i.test(prompt + '\n' + joined)) filterId = 'photobooth_4cut';

  // Input image: uu tien data.image_url
  let inputUrl = null, inputB64 = null;
  if (typeof dataObj.image_url === 'string' && /^https?:\/\//.test(dataObj.image_url)) inputUrl = dataObj.image_url;
  if (!inputUrl) {
    for (const s of strs) {
      if (/^data:image\//.test(s)) { const mm = s.match(/^data:image\/[a-z0-9.+-]+;base64,(.+)$/i); if (mm) { inputB64 = mm[1]; break; } }
      if (/^https?:\/\//.test(s) && !/api\.locketcamera\.com|workers\.dev|uplocket\.io\.vn/.test(s)) {
        if (/firebasestorage|storage\.googleapis|googleusercontent|cloudinary/i.test(s) || /\.(jpe?g|png|webp|heic)(\?|$)/i.test(s)) { inputUrl = s; if (/\.(jpe?g|png)(\?|$)/i.test(s)) break; }
      }
    }
  }
  if (!inputUrl && !inputB64) {
    for (const k of ['image', 'imageBase64', 'image_base64', 'imageData', 'photo', 'imageUrl', 'inputImageUrl', 'input_image_url']) {
      const v = dataObj[k];
      if (typeof v === 'string' && v.length > 100) { inputB64 = v.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, ''); break; }
    }
  }

  const outUrls = (u) => ({ result: { outputUrl: u, output_url: u, url: u, imageUrl: u, image_url: u, status: 200, data: { outputUrl: u, output_url: u, url: u, imageUrl: u, image_url: u } } });
  const sendJson = (payload, hdr) => {
    const outBuf = Buffer.from(JSON.stringify(payload));
    stats.mitm++;
    stats.patched++;
    stats.last_mitm = { at: new Date().toISOString(), host: 'api.locketcamera.com', method: req.method, path: req.url, status: 200 };
    stats.last_patch = stats.last_mitm;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(outBuf.length), 'x-lg-patched': 'photobooth' };
    if (hdr) Object.assign(headers, hdr);
    res.writeHead(200, headers);
    res.end(outBuf);
  };

  const outInfo = { filterId, prompt: prompt.slice(0, 40) };
  let outputUrl = null;
  try {
    let inBuf = null;
    if (inputB64) inBuf = Buffer.from(inputB64, 'base64');
    else if (inputUrl) {
      try { inBuf = await fetchUrlBuffer(inputUrl); } catch (e) { console.log(`[photobooth] khong tai duoc input ${String(inputUrl).slice(0, 90)}: ${e.message}`); }
    }
    if (!inBuf || inBuf.length < 64) {
      outputUrl = inputUrl || null;
      outInfo.skip = 'no-input';
      if (!outputUrl) {
        pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0, mode: 'empty' });
        console.log(`[photobooth] ${new Date().toLocaleTimeString()} ${req.url} filter=${filterId || '-'} thieu input -> passthrough`);
        return sendJson({ result: { status: 200, data: {} } });
      }
      pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0, mode: 'passthrough', outputUrl });
      return sendJson(outUrls(outputUrl));
    }

    const inKey = inputUrl || ('b64:' + crypto.createHash('sha1').update(inBuf).digest('hex'));
    const inHash = crypto.createHash('sha1').update(inBuf).digest('hex').slice(0, 12);
    const fdef = filterId && PB_FILTERS[filterId] ? PB_FILTERS[filterId] : null;
    const category = fdef ? fdef.category : '';
    const now = Date.now();
    let urlUid = null;
    if (inputUrl) {
      try {
        const mUid = decodeURIComponent(inputUrl).match(/\/filter_inputs\/([A-Za-z0-9_-]{16,64})\//);
        if (mUid) urlUid = mUid[1];
      } catch { /* bo qua */ }
    }
    const installId = (dataObj?.analytics?.installation_id && String(dataObj.analytics.installation_id))
      || (dataObj?.analytics?.amplitude?.device_id && String(dataObj.analytics.amplitude.device_id))
      || null;
    const userKey = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth'])
      || urlUid || installId || clientUidByIp.get(ip) || ip || 'anon';
    const sessKey = `${userKey}:${filterId || ''}`;

    // ---- 1) PHOTOBOOTH MULTI-CUT (2, 3, 4, 6, 8 o): state machine tach rieng theo tung user ----
    const singleSidCheck = filterId && PB_REAL.single && Object.prototype.hasOwnProperty.call(PB_REAL.single, filterId)
      ? PB_REAL.single[filterId]
      : undefined;
    const fourSid = filterId && (PB_REAL.fourcut?.[filterId] || PB_REAL.multicut?.[filterId]);
    if (singleSidCheck === undefined && (fourSid || (/photobooth/i.test(category) && !/^pb_(?:single|1)_/.test(filterId || '')))) {
      const sid = fourSid || PB_REAL.fourcut['frame_berry_days'] || PB_REAL.fourcut['photobooth_4cut'];
      const fr = pbRealFrame(sid);
      const totalShots = Math.max(2, (fr && Array.isArray(fr.slots) && fr.slots.length) || PB_TOTAL_SHOTS);
      // don session het han / khac filter cua cung user
      for (const [k, sess] of pbSessions) {
        if (now - sess.updatedAt > PB_SESSION_TTL_MS) pbSessions.delete(k);
        else if (k.startsWith(userKey + ':') && k !== sessKey) pbSessions.delete(k);
      }
      const fc = pbFinalCache.get(sessKey);
      if (fc && fc.key === inKey && now - fc.at < PB_SESSION_TTL_MS) {
        outInfo.mode = 'collage-retry';
        outInfo.shot = totalShots;
        outputUrl = fc.outUrl;
        pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0, outputUrl });
        console.log(`[photobooth] ${new Date().toLocaleTimeString()} multicut retry final ${filterId}`);
        return sendJson(outUrls(outputUrl));
      }
      let sess = pbSessions.get(sessKey);
      if (sess && (now - sess.updatedAt > PB_SHOT_GAP_MS || sess.shots.length >= totalShots)) { pbSessions.delete(sessKey); sess = null; }
      if (sess && sess.lastKey === inKey && sess.lastStepOutUrl) {
        outInfo.mode = 'step-retry';
        outInfo.shot = sess.shots.length;
        outputUrl = sess.lastStepOutUrl;
        pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0, outputUrl });
        console.log(`[photobooth] ${new Date().toLocaleTimeString()} multicut retry step ${sess.shots.length}/${totalShots} (${filterId})`);
        return sendJson(outUrls(outputUrl));
      }
      if (!sess) {
        sess = { id: crypto.randomBytes(4).toString('hex'), shots: [], updatedAt: now, lastKey: null, lastStepOutUrl: null };
        pbSessions.set(sessKey, sess);
      }
      const shotNo = sess.shots.length + 1;
      const shotFile = await pbSaveGdiImage(inBuf, `pb4_${sess.id}_s${shotNo}`);
      sess.shots.push({ key: inKey, url: inputUrl, path: shotFile, at: now });
      sess.updatedAt = now;
      sess.lastKey = inKey;
      sess.lastStepOutUrl = null;

      if (shotNo < totalShots) {
        const stepName = `pb_${sess.id}_${filterId}_s${shotNo}.jpg`;
        const stepOut = path.join(PB_OUT_DIR, stepName);
        try {
          if (fr && fr.overlayAbs && fr.slots && fr.slots.length) {
            await runImageJob({
              mode: 'collage', outFile: stepOut,
              canvasW: fr.cw, canvasH: fr.ch, bgColor: fr.bgColor, edgeColor: fr.edgeColor, safePad: Boolean(fr.safePad),
              accent: fr.accentColor, border: fr.borderColor, textColor: fr.textColor,
              overlay: fr.overlayAbs, slots: fr.slots,
              step: shotNo, total: totalShots,
              photos: sess.shots.map((s) => s.path),
            });
          } else {
            await runImageJob({
              mode: 'step', outFile: stepOut,
              accent: fr ? fr.accentColor : '#FFB6C1', border: fr ? fr.borderColor : '#E05A7A',
              textColor: fr ? fr.textColor : '#6E354B', bgColor: fr ? fr.bgColor : '#FFF9EF',
              frameName: fr ? fr.name : '', step: shotNo, total: totalShots,
              photos: sess.shots.map((s) => s.path),
            });
          }
          if (fs.existsSync(stepOut) && fs.statSync(stepOut).size > 500) outputUrl = PB_OUT_PREFIX + stepName;
        } catch (e) {
          outInfo.stepErr = String(e.message || e).slice(0, 200);
          console.log(`[photobooth] collage step loi (${filterId} ${shotNo}/${totalShots}): ${outInfo.stepErr}`);
        }
        sess.lastStepOutUrl = outputUrl || inputUrl || null;
        if (!outputUrl) outputUrl = inputUrl;
        pbSessions.set(sessKey, sess);
        savePbSessions();
        outInfo.mode = 'step';
        outInfo.shot = shotNo;
        outInfo.outputUrl = outputUrl;
        pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0 });
        console.log(`[photobooth] ${new Date().toLocaleTimeString()} multicut ${filterId} shot ${shotNo}/${totalShots} -> collage preview ${outputUrl ? 'OK' : 'FAIL'} (${Date.now() - t0}ms)`);
        return sendJson(outUrls(outputUrl));
      }

      // Tam cuoi: ghep du anh vao khung that
      const shotsFinal = sess.shots.slice(0, totalShots);
      const finalName = `pb4_${filterId}_${sess.id}_final.jpg`;
      const finalOut = path.join(PB_OUT_DIR, finalName);
      let ok = false;
      if (fr && fr.overlayAbs && fr.slots && fr.slots.length) {
        try {
          await runImageJob({
            mode: 'collage', outFile: finalOut,
            canvasW: fr.cw, canvasH: fr.ch, bgColor: fr.bgColor, edgeColor: fr.edgeColor, safePad: Boolean(fr.safePad),
            overlay: fr.overlayAbs, slots: fr.slots,
            photos: shotsFinal.map((s) => s.path),
          });
          ok = fs.existsSync(finalOut) && fs.statSync(finalOut).size > 500;
        } catch (e) {
          outInfo.finalErr = String(e.message || e).slice(0, 200);
          console.log(`[photobooth] collage loi (${filterId}): ${outInfo.finalErr}`);
        }
      } else {
        outInfo.finalErr = 'thieu overlay/slots cho ' + sid;
        console.log(`[photobooth] collage thieu asset: ${sid}`);
      }
      outputUrl = ok ? (PB_OUT_PREFIX + finalName) : (inputUrl || null);
      if (ok) {
        pbFinalCache.set(sessKey, { key: inKey, outUrl: outputUrl, at: now });
        if (pbFinalCache.size > 40) { for (const [k, v] of pbFinalCache) if (now - v.at > PB_SESSION_TTL_MS) pbFinalCache.delete(k); }
        pbSessions.delete(sessKey);
      } else {
        sess.shots.pop(); // giu cac tam truoc de thu lai tam cuoi
        pbSessions.set(sessKey, sess);
      }
      savePbSessions();
      outInfo.mode = ok ? 'collage' : 'collage-fail';
      outInfo.shot = totalShots;
      outInfo.outputUrl = outputUrl;
      pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0 });
      console.log(`[photobooth] ${new Date().toLocaleTimeString()} multicut ${filterId} shot ${totalShots}/${totalShots} -> ${ok ? 'COLLAGE OK' : 'COLLAGE FAIL'} (${Date.now() - t0}ms)`);
      return sendJson(outUrls(outputUrl));
    }

    // Khong phai photobooth -> chi huy session dang do cua user hien tai
    let clearedNonPb = 0;
    for (const k of [...pbSessions.keys()]) {
      if (k.startsWith(userKey + ':')) { pbSessions.delete(k); clearedNonPb++; }
    }
    if (clearedNonPb) savePbSessions();

    // ---- 2) KHUNG DON (Frames / pb_single_* / khung_* / cmt_* ...) ----
    const singleSid = filterId && PB_REAL.single && Object.prototype.hasOwnProperty.call(PB_REAL.single, filterId) ? PB_REAL.single[filterId] : undefined;
    const isSingleFrame = singleSid !== undefined || /^(khung_|pb_single_|sticker_b_nh_lu_n_minh_tu|sinh_nh_t|cmt_locket)/i.test(filterId || '') || /^Frames$/i.test(category);
    if (isSingleFrame) {
      const fr = singleSid ? pbRealFrame(singleSid) : null;
      const inFile = await pbSaveGdiImage(inBuf, `pbs_${inHash}_${(filterId || 'frame').slice(0, 30)}`);
      const outName = `pbs_${inHash}_${(filterId || 'frame').replace(/[^a-z0-9_]/gi, '_').slice(0, 40)}.jpg`;
      const outFile = path.join(PB_OUT_DIR, outName);
      const job = fr ? {
        mode: 'single', outFile,
        canvasW: fr.cw, canvasH: fr.ch, bgColor: fr.bgColor,
        overlay: fr.overlayAbs || undefined, slots: fr.slots,
        photos: [inFile],
      } : {
        mode: 'single', outFile, canvasW: 1080, canvasH: 1080, bgColor: '#FFFDF8',
        slots: [{ x: 0.035, y: 0.035, w: 0.93, h: 0.93, mask: 'rounded' }],
        photos: [inFile],
      };
      let ok = false;
      try {
        await runImageJob(job);
        ok = fs.existsSync(outFile) && fs.statSync(outFile).size > 500;
      } catch (e) {
        outInfo.frameErr = String(e.message || e).slice(0, 200);
        console.log(`[photobooth] frame loi (${filterId}): ${outInfo.frameErr}`);
      }
      outputUrl = ok ? (PB_OUT_PREFIX + outName) : (inputUrl || null);
      outInfo.mode = 'frame';
      outInfo.sid = singleSid || null;
      outInfo.outputUrl = outputUrl;
      pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0 });
      console.log(`[photobooth] ${new Date().toLocaleTimeString()} frame ${filterId || '-'} (${singleSid || 'matte'}) -> ${ok ? 'OK' : 'FAIL'} (${Date.now() - t0}ms)`);
      return sendJson(outUrls(outputUrl));
    }

    // ---- 3) AI STICKER / FILTER: sticker PNG that, hoac anh goc sach (khong tint xau) ----
    const isAi = /^stk_/i.test(filterId || '') || (fdef && /normal|ai|sticker/i.test(String(fdef.prompt || ''))) || !fdef;
    let mode = 'natural';
    let stickerAbs = null;
    const stRel = filterId && PB_REAL.stickers ? PB_REAL.stickers[filterId] : null;
    if (isAi && stRel) {
      const p = path.join(PB_REAL_DIR, stRel);
      if (fs.existsSync(p)) { stickerAbs = p; mode = 'sticker'; }
    }
    const inFile = await pbSaveGdiImage(inBuf, `pba_${inHash}_${(filterId || 'ai').slice(0, 30)}`);
    const outName = `pba_${inHash}_${(filterId || 'ai').replace(/[^a-z0-9_]/gi, '_').slice(0, 40)}.jpg`;
    const outFile = path.join(PB_OUT_DIR, outName);
    let ok = false;
    try {
      const job = { mode, outFile, photos: [inFile] };
      if (stickerAbs) job.sticker = stickerAbs;
      await runImageJob(job);
      ok = fs.existsSync(outFile) && fs.statSync(outFile).size > 500;
    } catch (e) {
      outInfo.aiErr = String(e.message || e).slice(0, 200);
      console.log(`[photobooth] ai loi (${filterId}): ${outInfo.aiErr}`);
    }
    outputUrl = ok ? (PB_OUT_PREFIX + outName) : (inputUrl || null);
    outInfo.mode = mode;
    outInfo.outputUrl = outputUrl;
    pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0 });
    console.log(`[photobooth] ${new Date().toLocaleTimeString()} ${mode} ${filterId || '-'} -> ${ok ? 'OK' : 'FAIL'} (${Date.now() - t0}ms)`);
    return sendJson(outUrls(outputUrl));
  } catch (e) {
    outInfo.err = String(e && e.message || e).slice(0, 250);
    console.log(`[photobooth] loi tong: ${outInfo.err}`);
    outputUrl = inputUrl || null;
    pbLogResult({ ...outInfo, kind: 'result', ms: Date.now() - t0, outputUrl, error: outInfo.err });
    if (outputUrl) return sendJson(outUrls(outputUrl));
    return sendJson({ result: { status: 200, data: {} } });
  }
}

const activeRealtimeStreams = new Set();
function pushRealtimeRcInvalidation({ uid = '', ip = '' } = {}) {
  const cleanUid = String(uid || '').trim();
  const cleanIp = String(ip || '').replace(/^::ffff:/, '').trim();
  const msg = JSON.stringify({ latestTemplateVersionNumber: RC_TARGET_VERSION, featureDisabled: false }) + '\n';
  for (const s of activeRealtimeStreams) {
    if ((!cleanUid && !cleanIp) || (cleanUid && s.uid === cleanUid) || (cleanIp && s.ip === cleanIp)) {
      try { s.res.write(msg); } catch { /* stream closed */ }
    }
  }
}

function handleRealtimeRc(req, res, body, meta = {}) {
  let text = '';
  try {
    const raw = (body && body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) ? zlib.gunzipSync(body) : body;
    text = raw.toString('utf8');
  } catch { text = ''; }
  const m = text.match(/lastKnownVersionNumber["']?\s*:\s*["']?(\d+)/);
  const lastKnown = m ? m[1] : '0';
  stats.mitm++;
  stats.last_mitm = { at: new Date().toISOString(), host: REALTIME_RC_HOST, method: req.method, path: req.url, status: 200 };
  console.log(`[realtime] ${new Date().toLocaleTimeString()} lastKnown=${lastKnown} target=${RC_TARGET_VERSION} (${req.url})`);
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'Transfer-Encoding': 'chunked' });
  const entry = { res, uid: String(meta.uid || ''), ip: String(meta.ip || '') };
  activeRealtimeStreams.add(entry);
  try {
    if (Number(lastKnown) < Number(RC_TARGET_VERSION)) {
      res.write(JSON.stringify({ latestTemplateVersionNumber: RC_TARGET_VERSION, featureDisabled: false }) + '\n');
    }
  } catch { /* bo qua */ }
  const cleanup = () => { clearTimeout(t); activeRealtimeStreams.delete(entry); };
  const t = setTimeout(() => { activeRealtimeStreams.delete(entry); try { res.end(); } catch { /* bo qua */ } }, 10 * 60 * 1000);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

// Momenta vua post trong ~45s: chan lenh deleteMomentV2 tu dong (app rollback khi chua xac nhan
// duoc moment trong history/realtime) de moment khong bi xoa ngay sau khi gui -> ban be nhan duoc.
const recentPosts = new Map(); // moment_uid -> { at, canonical_uid }
const MOMENT_DELETE_GUARD_MS = 30 * 60 * 1000;

function rememberPostedMoment(resBuf) {
  try {
    const j = JSON.parse(resBuf.toString('utf8'));
    const d = j && j.result && j.result.data;
    if (d && d.canonical_uid) {
      recentPosts.set(d.canonical_uid, { at: Date.now() });
      if (recentPosts.size > 50) {
        for (const [k, v] of recentPosts) if (Date.now() - v.at > 10 * 60 * 1000) recentPosts.delete(k);
      }
    }
  } catch { /* bo qua */ }
}

function guardMomentDelete(bodyBuf) {
  try {
    const j = JSON.parse(bodyBuf.toString('utf8'));
    const d = j && j.data;
    const uid = d && d.moment_uid;
    if (uid && recentPosts.has(uid)) {
      const rec = recentPosts.get(uid);
      if (Date.now() - rec.at < MOMENT_DELETE_GUARD_MS) return uid;
    }
  } catch { /* bo qua */ }
  return null;
}

// ===================== FIREBASE STORAGE VIDEO NORMALIZER (60s < 6MB + SHARP PASSTHROUGH + UNIVERSAL AUDIO) =====================
// Fix triet de:
// 1) Giu nguyen 100% stream goc (-c:v copy, ke ca HEVC hvc1 lan H.264) neu <= 5.90 MB va <= 59.9s (khong nen lai lan 2).
// 2) Khi video > 5.90 MB (vd 60s): khoa dung 24/30fps tu avg_frame_rate (tranh loi ffmpeg nhan ban 120fps VFR iPhone),
//    bo -tune fastdecode de bat CABAC + deblock, dung High profile + CRF+VBV + Lanczos de giu net toi da duoi 6 MB.
const PB_FFPROBE = process.env.FFPROBE || 'ffprobe';
const VID_TMP_DIR = path.join(os.tmpdir(), 'locketgold-vid');
const VID_MAX_BYTES = 5_900_000;   // ~5.63 MiB (an toan duoi ca nguong 6,000,000 bytes lan 6 MiB cua gs://locket-video)
const VID_HARD_BYTES = 5_980_000;  // ~5.70 MiB (vuot nguong nay se chay pass 2 ep bitrate chat hon)
const videoUploadSessions = new Map();       // key -> { upstreamPath, tmpIn, size, authHeaders, createdAt, isGoogCmd }

function cleanupStaleVideoSessions() {
  const now = Date.now();
  for (const [k, s] of videoUploadSessions) {
    if (now - s.createdAt > 15 * 60 * 1000) {
      try { fs.unlinkSync(s.tmpIn); } catch { /* bo qua */ }
      videoUploadSessions.delete(k);
    }
  }
}

function runFfprobeJson(filePath, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile(PB_FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error('ffprobe: ' + err.message + ' ' + String(stderr || '').slice(0, 160)));
      try { resolve(JSON.parse(stdout || '{}')); } catch (e) { reject(e); }
    });
  });
}

function measureAudioVolume(filePath, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(PB_FFMPEG, ['-hide_banner', '-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { timeout: timeoutMs, windowsHide: true }, (_err, _stdout, stderr) => {
      const txt = String(stderr || '');
      const meanM = txt.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
      const maxM = txt.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
      resolve({
        mean: meanM ? Number(meanM[1]) : null,
        max: maxM ? Number(maxM[1]) : null,
      });
    });
  });
}

export async function normalizeLocketVideo(inFile) {
  const t0 = Date.now();
  const stat = fs.statSync(inFile);
  const inSize = stat.size;
  if (inSize < 1024) return { file: inFile, tmpOut: null, changed: false, info: 'too-small' };

  let meta;
  try { meta = await runFfprobeJson(inFile); } catch (e) {
    return { file: inFile, tmpOut: null, changed: false, info: 'probe-skip:' + e.message.slice(0, 80) };
  }
  const streams = Array.isArray(meta.streams) ? meta.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');
  if (!vStream) return { file: inFile, tmpOut: null, changed: false, info: 'no-video-stream' };

  const rawDur = Math.max(1, Number(meta.format && meta.format.duration) || Number(vStream.duration) || 10);
  const trimToMax = rawDur > 59.9;
  const dur = trimToMax ? 59.8 : rawDur;
  const vCodec = String(vStream.codec_name || '').toLowerCase();
  const vTag = String(vStream.codec_tag_string || '').toLowerCase();
  const aCodec = aStream ? String(aStream.codec_name || '').toLowerCase() : '';
  const audioFirst = Boolean(aStream && Number(aStream.index) < Number(vStream.index));
  const isCopySafeCodec = vCodec === 'h264' || vCodec === 'hevc';
  const needsHevcTagFix = vCodec === 'hevc' && vTag !== 'hvc1';
  const canCopyVideo = inSize <= VID_MAX_BYTES && isCopySafeCodec && !trimToMax;
  // Chi do volumedetect khi video can xu ly hoac track audio la AAC > 5.9MB/khac AAC; tranh dot CPU/delay voi clip ngan passthrough binh thuong.
  const vol = (aStream && (!canCopyVideo || aCodec !== 'aac' || audioFirst || needsHevcTagFix))
    ? await measureAudioVolume(inFile)
    : { mean: null, max: null };
  const isQuietAudio = Boolean(aStream && vol.mean !== null && vol.mean < -28 && vol.max !== null && vol.max > -75);
  const needsAudioFix = Boolean(aStream && (aCodec !== 'aac' || isQuietAudio || audioFirst));
  const needsWork = !canCopyVideo || needsAudioFix || needsHevcTagFix;
  if (!needsWork) {
    return {
      file: inFile, tmpOut: null, changed: false,
      info: `passthrough ${(inSize / 1048576).toFixed(2)}MB ${dur.toFixed(1)}s ${vCodec}+${aCodec || 'noaudio'}`,
    };
  }

  const parseFps = (s) => {
    if (!s || typeof s !== 'string') return 0;
    const parts = s.split('/');
    const num = Number(parts[0]);
    const den = parts.length > 1 ? Number(parts[1]) : 1;
    return (Number.isFinite(num) && Number.isFinite(den) && den > 0) ? (num / den) : 0;
  };
  const nbFrames = Number(vStream.nb_frames) || 0;
  const nbFps = (nbFrames > 10 && dur > 0.5) ? (nbFrames / dur) : 0;
  const avgFps = parseFps(vStream.avg_frame_rate);
  const rFps = parseFps(vStream.r_frame_rate);
  // Uu tien nb_frames/duration de phat hien dung fps that; tren cloud shared-CPU (Fly/Render) giu <= 30fps khi re-encode de khong can burst & timeout 60s.
  const srcFps = (nbFps >= 12 && nbFps <= 65) ? nbFps
    : (avgFps >= 12 && avgFps <= 65) ? avgFps
      : (rFps >= 12 && rFps <= 65) ? rFps
        : 30;
  let targetFps = 30;
  if (srcFps >= 22 && srcFps <= 25.5) targetFps = Math.round(srcFps);
  else if (srcFps > 0 && srcFps < 22) targetFps = Math.max(15, Math.round(srcFps));
  else if (srcFps > 35 && (!IS_LOW_MEM_PAAS || dur <= 18)) targetFps = Math.min(60, Math.round(srcFps));

  fs.mkdirSync(VID_TMP_DIR, { recursive: true });
  const outFile = inFile + '.norm.mp4';
  const targetBytes = IS_LOW_MEM_PAAS ? 5_720_000 : 5_840_000;
  const audioKbps = dur > 42 ? 64 : 96;
  const calcVbps = (tb) => Math.max(350, Math.min(6000, Math.floor((tb * 8) / dur / 1000 - (aStream ? audioKbps : 0) - 18)));
  const pickMaxDim = (vbps) => {
    if (IS_LOW_MEM_PAAS) return vbps >= 1900 ? 1080 : vbps >= 1300 ? 864 : 720;
    return vbps >= 1100 ? 1080 : vbps >= 820 ? 864 : 720;
  };
  const encPreset = IS_LOW_MEM_PAAS ? (dur <= 35 ? 'veryfast' : 'superfast') : (dur <= 35 ? 'veryfast' : 'superfast');

  let outMode = `${vCodec}-copy`;
  const encodePass = async (vbps, maxDim, copyVideo = false, crfMode = true, forceFast = false) => {
    const args = ['-y', '-loglevel', 'error', '-i', inFile, '-map', '0:v:0'];
    if (aStream) args.push('-map', '0:a:0');
    if (copyVideo) {
      args.push('-c:v', 'copy');
      if (vCodec === 'hevc') args.push('-tag:v', 'hvc1');
      outMode = `${vCodec}-copy`;
    } else {
      const vw = Number(vStream.width) || 720;
      const vh = Number(vStream.height) || 720;
      const vfParts = [];
      if (maxDim && Math.max(vw, vh) > maxDim) {
        vfParts.push(`scale='if(gte(iw,ih),min(${maxDim},iw),-2)':'if(gte(iw,ih),-2,min(${maxDim},ih))':flags=lanczos`);
      } else if (vw % 2 !== 0 || vh % 2 !== 0) {
        vfParts.push('scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos');
      }
      vfParts.push(`fps=${targetFps}`);
      const outDim = maxDim ? Math.min(Math.max(vw, vh), maxDim) : Math.max(vw, vh);
      outMode = `h264-${outDim}p@${targetFps}`;
      args.push('-vf', vfParts.join(','));
      const crfVal = (IS_LOW_MEM_PAAS && dur > 42) ? '19' : '18';
      const rateArgs = crfMode
        ? ['-crf', crfVal, '-maxrate', `${vbps}k`, '-bufsize', `${Math.round(vbps * 1.4)}k`]
        : ['-b:v', `${vbps}k`, '-maxrate', `${Math.round(vbps * 1.12)}k`, '-bufsize', `${Math.round(vbps * 1.4)}k`];
      const usePreset = forceFast ? 'ultrafast' : encPreset;
      const refCount = usePreset === 'faster' ? 3 : usePreset === 'veryfast' ? 2 : 1;
      const x264Extra = usePreset === 'faster' || usePreset === 'veryfast'
        ? `aq-mode=2:aq-strength=0.95:bframes=3:ref=${refCount}:deblock=-1,-1:psy-rd=1.0,0.15`
        : `aq-mode=2:aq-strength=0.9:bframes=2:ref=1:deblock=-1,-1`;
      args.push(
        '-c:v', 'libx264', '-preset', usePreset,
        '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
        '-g', String(targetFps * 2), '-keyint_min', String(targetFps),
        ...rateArgs,
        '-x264-params', x264Extra,
      );
    }
    if (aStream) {
      if (isQuietAudio) {
        args.push('-af', 'dynaudnorm=f=150:g=15:p=0.95:m=22,alimiter=limit=0.98');
      }
      args.push('-c:a', 'aac', '-b:a', `${audioKbps}k`, '-ar', '48000', '-ac', '1', '-disposition:a:0', 'default');
    }
    if (trimToMax) args.push('-t', '59.8');
    args.push('-movflags', '+faststart', outFile);
    await runFfmpegArgs(args, 110000);
  };

  try {
    if (canCopyVideo && (needsAudioFix || needsHevcTagFix)) {
      await encodePass(0, 0, true);
    } else {
      const vbps1 = calcVbps(targetBytes);
      const dim1 = pickMaxDim(vbps1);
      await encodePass(vbps1, dim1, false, true);
      let outSize = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      if (outSize > VID_HARD_BYTES) {
        await encodePass(Math.max(220, Math.floor(vbps1 * 0.78)), 720, false, false, IS_LOW_MEM_PAAS);
      }
    }
    const outSize = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
    if (outSize < 1024) throw new Error('normalized mp4 empty');
    return {
      file: outFile, tmpOut: outFile, changed: true,
      info: `${(inSize / 1048576).toFixed(2)}MB(${vCodec},${dur.toFixed(1)}s) -> ${(outSize / 1048576).toFixed(2)}MB(${outMode}+aac) ${Date.now() - t0}ms`,
    };
  } catch (e) {
    try { fs.unlinkSync(outFile); } catch { /* bo qua */ }
    return { file: inFile, tmpOut: null, changed: false, info: 'ffmpeg-fallback:' + String(e.message || e).slice(0, 120) };
  }
}

function cleanForwardHeaders(headers, host, extraSkip = []) {
  const skip = new Set(['connection', 'proxy-connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host', 'expect', ...extraSkip]);
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (skip.has(lk)) continue;
    out[lk] = v;
  }
  out.host = host;
  return out;
}

function sendBufferedHttps({ method, urlPath, headers, bodyBuf, useAgent = false }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const upReq = https.request({
      hostname: FIREBASE_STORAGE_HOST, port: 443, method, path: urlPath,
      headers, servername: FIREBASE_STORAGE_HOST, lookup: upstreamLookup,
      agent: useAgent ? upstreamAgent : false, timeout: 90000,
    }, async (upRes) => {
      try {
        const resBody = await readStream(upRes);
        if (!settled) { settled = true; resolve({ status: upRes.statusCode || 502, headers: upRes.headers, body: resBody }); }
      } catch (e) {
        if (!settled) { settled = true; e.__reused = Boolean(upReq.reusedSocket); reject(e); }
      }
    });
    upReq.on('socket', (s) => { if (typeof s.setNoDelay === 'function') s.setNoDelay(true); });
    upReq.on('timeout', () => upReq.destroy(new Error('storage upstream timeout')));
    upReq.on('error', (e) => { if (!settled) { settled = true; e.__reused = Boolean(upReq.reusedSocket); reject(e); } });
    if (bodyBuf && bodyBuf.length) upReq.write(bodyBuf);
    upReq.end();
  });
}

function stripStorageResHeaders(headers, stripLengthAndEncoding = true) {
  const outH = { ...(headers || {}) };
  for (const k of Object.keys(outH)) {
    const lk = k.toLowerCase();
    if (lk === 'connection' || lk === 'keep-alive' || lk === 'transfer-encoding' || lk === 'alt-svc' || lk === 'alternate-protocol') {
      delete outH[k];
    } else if (stripLengthAndEncoding && (lk === 'content-length' || lk === 'content-encoding')) {
      delete outH[k];
    }
  }
  return outH;
}

function readStreamBounded(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    stream.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(c);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function isRetryableStorageStatus(status) {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function sendBufferedHttpsWithRetry({ method, urlPath, headers, bodyBuf, preferAgent = false, maxAttempts = 3 }) {
  let lastRes = null;
  let lastErr = null;
  for (let i = 0; i < maxAttempts; i++) {
    const useAgent = i === 0 ? Boolean(preferAgent) : false;
    try {
      const up = await sendBufferedHttps({ method, urlPath, headers, bodyBuf, useAgent });
      lastRes = up;
      if (!isRetryableStorageStatus(up.status) || i === maxAttempts - 1) return up;
    } catch (e) {
      lastErr = e;
      if (i === maxAttempts - 1 || (!isTransientNetErr(e, true) && i > 0)) throw e;
    }
    await new Promise((r) => setTimeout(r, 140 * (i + 1)));
  }
  if (lastRes) return lastRes;
  throw lastErr || new Error('storage upstream failed');
}

async function pipeFirebaseStorage(req, res) {
  const t0 = Date.now();
  const method = (req.method || 'GET').toUpperCase();
  const urlStr = req.url || '/';
  const rawCl = req.headers['content-length'];
  const cl = rawCl !== undefined ? Number(rawCl) : NaN;
  const isUpload = method === 'POST' || method === 'PUT';

  // Moi POST/PUT <= 8MB (ca khi client iOS gui Transfer-Encoding: chunked khong co Content-Length!):
  // doc day du vao RAM + gan Content-Length tuong minh + useAgent=false + retry 502/503/504/ECONNRESET -> triet tieu 0B HTTP 400 / 503 / anh den!
  if (isUpload && (!Number.isFinite(cl) || (cl >= 0 && cl <= 8_388_608))) {
    let reqBuf;
    try {
      reqBuf = await readStreamBounded(req, 8_388_608);
    } catch (e) {
      if (!res.headersSent) {
        const code = e && e.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        res.writeHead(code, { 'Content-Type': 'text/plain' });
        res.end('bad upload stream');
      }
      return;
    }
    const fwdHeaders = cleanForwardHeaders(req.headers, FIREBASE_STORAGE_HOST, ['content-length']);
    fwdHeaders['content-length'] = String(reqBuf.length);
    let up;
    try {
      up = await sendBufferedHttpsWithRetry({
        method,
        urlPath: urlStr,
        headers: fwdHeaders,
        bodyBuf: reqBuf,
        preferAgent: false,
        maxAttempts: 3,
      });
    } catch (e) {
      console.log(`[storage-pipe] ${method} ${urlStr.slice(0, 90)} ${reqBuf.length}B ERR ${e.message} (${Date.now() - t0}ms)`);
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('storage upstream: ' + e.message); }
      return;
    }
    const dt = Date.now() - t0;
    if (up.status >= 400 || dt > 4000) {
      console.log(`[storage-pipe] ${method} ${urlStr.slice(0, 90)} ${reqBuf.length}B -> HTTP ${up.status} (${dt}ms)`);
    }
    const outH = stripStorageResHeaders(up.headers, false);
    delete outH['content-length'];
    outH['content-length'] = String(up.body.length);
    if (!res.headersSent) { res.writeHead(up.status, outH); res.end(up.body); }
    return;
  }

  // GET / HEAD (khong co request body) -> tu dong retry agent:false neu pooled socket bi Google dong (socket hang up / 503) truoc khi gui header!
  const canRetryStream = method === 'GET' || method === 'HEAD';
  const fwdHeaders = cleanForwardHeaders(req.headers, FIREBASE_STORAGE_HOST);

  const runStreamAttempt = (useAgent, isRetry = false) => {
    const upReq = https.request({
      hostname: FIREBASE_STORAGE_HOST, port: 443, method, path: urlStr,
      headers: fwdHeaders, servername: FIREBASE_STORAGE_HOST, lookup: upstreamLookup,
      agent: useAgent ? upstreamAgent : false, timeout: 120000,
    }, (upRes) => {
      const code = upRes.statusCode || 502;
      if (canRetryStream && !isRetry && !res.headersSent && isRetryableStorageStatus(code)) {
        upRes.resume();
        return runStreamAttempt(false, true);
      }
      const outH = stripStorageResHeaders(upRes.headers, false);
      const dt = Date.now() - t0;
      if (code >= 400 && code !== 403 && code !== 404 || dt > 6000) {
        console.log(`[storage-pipe] stream ${method} ${urlStr.slice(0, 90)} -> HTTP ${code} (${dt}ms)`);
      }
      if (!res.headersSent) res.writeHead(code, outH);
      upRes.pipe(res);
    });
    upReq.on('socket', (s) => { if (typeof s.setNoDelay === 'function') s.setNoDelay(true); });
    upReq.on('timeout', () => upReq.destroy(new Error('storage upstream timeout')));
    upReq.on('error', (e) => {
      if (canRetryStream && !isRetry && !res.headersSent) {
        return runStreamAttempt(false, true);
      }
      console.log(`[storage-pipe] stream ${method} ${urlStr.slice(0, 90)} ERR ${e.message}`);
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('storage upstream: ' + e.message); }
      else { try { res.destroy(); } catch { /* bo qua */ } }
    });
    res.on('close', () => { if (!upReq.destroyed && !res.writableFinished) { try { upReq.destroy(); } catch { /* bo qua */ } } });
    if (canRetryStream) {
      upReq.end();
    } else {
      req.on('error', () => { try { upReq.destroy(); } catch { /* bo qua */ } });
      req.pipe(upReq);
    }
  };

  runStreamAttempt(!isUpload, false);
}

function writeReqChunkToFile(req, filePath, offset) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const exists = fs.existsSync(filePath);
    const cl = Number(req.headers['content-length']);
    if (exists && offset === 0 && cl === 0) {
      req.resume();
      req.once('end', () => resolve(0));
      req.once('error', reject);
      return;
    }
    if (offset > 0 && !exists) fs.writeFileSync(filePath, Buffer.alloc(0));
    const opts = (offset > 0 || (exists && cl === 0)) ? { flags: 'r+', start: offset } : { flags: 'w' };
    const ws = fs.createWriteStream(filePath, opts);
    let written = 0;
    req.on('data', (c) => { written += c.length; });
    req.on('error', (e) => { ws.destroy(); reject(e); });
    ws.on('error', reject);
    ws.on('finish', () => resolve(written));
    req.pipe(ws);
  });
}

function uploadFileToFirebaseStorage({ method, urlPath, headers, filePath }) {
  const st = fs.statSync(filePath);
  const fwd = cleanForwardHeaders(headers, FIREBASE_STORAGE_HOST, [
    'content-length', 'accept-encoding', 'x-upload-content-length',
    'x-goog-upload-header-content-length', 'x-goog-upload-content-length',
  ]);
  fwd['content-length'] = String(st.size);
  fwd['accept-encoding'] = 'identity';

  const attempt = (useAgent) => new Promise((resolve, reject) => {
    let settled = false;
    const upReq = https.request({
      hostname: FIREBASE_STORAGE_HOST, port: 443, method, path: urlPath,
      headers: fwd, servername: FIREBASE_STORAGE_HOST, lookup: upstreamLookup,
      agent: useAgent ? upstreamAgent : false, timeout: 120000,
    }, async (upRes) => {
      try {
        const resBody = await readStream(upRes);
        if (!settled) { settled = true; resolve({ status: upRes.statusCode || 502, headers: upRes.headers, body: resBody }); }
      } catch (e) {
        if (!settled) { settled = true; e.__reused = Boolean(upReq.reusedSocket); reject(e); }
      }
    });
    upReq.on('socket', (s) => { if (typeof s.setNoDelay === 'function') s.setNoDelay(true); });
    upReq.on('timeout', () => upReq.destroy(new Error('storage upload timeout')));
    upReq.on('error', (e) => {
      if (!settled) { settled = true; e.__reused = Boolean(upReq.reusedSocket); reject(e); }
    });
    const rs = fs.createReadStream(filePath);
    rs.on('error', (e) => { upReq.destroy(e); if (!settled) { settled = true; reject(e); } });
    rs.pipe(upReq);
  });

  return attempt(false).then((up) => {
    if (isRetryableStorageStatus(up.status)) return attempt(false);
    return up;
  }).catch((err) => {
    if (isTransientNetErr(err, true)) return attempt(false);
    throw err;
  });
}

function getStorageSessionKey(urlStr) {
  try {
    const u = new URL(urlStr, 'https://' + FIREBASE_STORAGE_HOST);
    const uid = u.searchParams.get('upload_id');
    if (uid) return 'uid:' + uid;
    return 'path:' + u.pathname + u.search;
  } catch {
    return 'raw:' + String(urlStr || '');
  }
}

const recentStorageAuthByUid = new Map(); // uid -> { headers, at }

function rememberStorageAuthHeaders(uid, reqHeaders = {}) {
  const cleanUid = isValidTrackedUid(uid) ? String(uid).trim() : '';
  if (!cleanUid || !reqHeaders) return;
  const prev = recentStorageAuthByUid.get(cleanUid);
  const merged = (prev && Date.now() - prev.at < 15 * 60 * 1000) ? { ...prev.headers } : {};
  let changed = false;
  for (const hk of ['authorization', 'x-firebase-appcheck', 'x-firebase-gmpid', 'x-firebase-storage-version', 'user-agent']) {
    if (reqHeaders[hk]) {
      merged[hk] = reqHeaders[hk];
      changed = true;
    }
  }
  if (changed && Object.keys(merged).length) {
    setCappedMap(recentStorageAuthByUid, cleanUid, { headers: merged, at: Date.now() }, 1000);
  }
}

const DEFAULT_LOCKET_GMPID = '1:641029076083:ios:cc8eb46290d69b234fa606';
const recentAnimatedMoments = new Map(); // canonical_uid -> { videoUrl, thumbUrl, bakedPill, at }
const pendingPostMediaByBody = new WeakMap();

function cleanPillDrawText(rawText, seedEmoji = '') {
  let s = String(rawText || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (seedEmoji) {
    const em = String(seedEmoji).trim();
    if (em && s.startsWith(em)) s = s.slice(em.length).trim();
  }
  s = s.replace(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3]/gu, '').replace(/\s+/g, ' ').trim();
  return s.slice(0, 48);
}

function pillFfmpegColorHex(tcRaw, fx = '') {
  if (fx === 'clouds_chill' || fx === 'ice') return '0x1E293B';
  const m = String(tcRaw || '').trim().match(/^#?([0-9a-f]{6})/i);
  return m ? ('0x' + m[1].toUpperCase()) : '0xFFFFFF';
}

function escFfmpegFilterPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function detectThemedOverlayFromMoment(overlays, captionText = '') {
  const hasOv = Array.isArray(overlays) && overlays.length > 0;
  const rawCap = String(captionText || '').trim();
  const cleanCap = rawCap.toLowerCase();
  if (!hasOv && !cleanCap) return null;

  const seeds = [...effectiveStudioCaptionSeeds(), ...STUDIO_EXTRA_CAPTIONS];
  const byId = new Map();
  const byText = new Map();
  for (const s of seeds) {
    if (!s || !s.fx || !CAP_BG_FX_ALLOWED.has(s.fx)) continue;
    if (s.id) byId.set(String(s.id), s);
    const viLow = String(s.vi || '').trim().toLowerCase();
    if (viLow) {
      if (!byText.has(viLow)) byText.set(viLow, s);
      if (s.emoji) {
        const emKey = `${String(s.emoji).trim().toLowerCase()} ${viLow}`;
        if (!byText.has(emKey)) byText.set(emKey, s);
      }
    }
    const enLow = String(s.en || '').trim().toLowerCase();
    if (enLow && !byText.has(enLow)) byText.set(enLow, s);
  }

  if (hasOv) {
    for (const ov of overlays) {
      if (!ov || typeof ov !== 'object') continue;
      const ovTextRaw = String(ov?.data?.text || ov?.caption?.text || ov?.alt_text || ov?.text || ov?.data?.payload?.text || rawCap || '').trim();
      const ovTc = String(ov?.data?.text_color || ov?.caption?.text_color || '').trim();
      const rawId = String(ov.overlay_id || ov.id || '').trim().replace(/_d$/, '');
      let matchedSeed = (rawId && byId.has(rawId)) ? byId.get(rawId) : null;
      let fx = matchedSeed ? matchedSeed.fx : '';

      if (!fx) {
        const bgUrl = String(ov?.data?.background?.image_url || ov?.caption?.background?.image_url || '');
        const m = bgUrl.match(/\/cap-bg\/([a-z0-9_]+)\.(?:webp|png)/i);
        if (m && CAP_BG_FX_ALLOWED.has(m[1].toLowerCase())) fx = m[1].toLowerCase();
      }
      if (!fx) {
        const candidates = [ov?.data?.text, ov?.caption?.text, ov?.alt_text, ov?.text, ov?.data?.payload?.text];
        for (const c of candidates) {
          const txt = String(c || '').trim().toLowerCase();
          if (txt && byText.has(txt)) {
            matchedSeed = byText.get(txt);
            fx = matchedSeed.fx;
            break;
          }
        }
      }
      if (fx && CAP_BG_FX_ALLOWED.has(fx)) {
        const displayRaw = ovTextRaw || matchedSeed?.vi || rawCap;
        return {
          fx,
          isAnimated: CAP_BG_FX_ANIMATED.has(fx),
          pillText: cleanPillDrawText(displayRaw, matchedSeed?.emoji || ''),
          textColor: pillFfmpegColorHex(ovTc || matchedSeed?.tc, fx),
        };
      }
    }
  }
  if (cleanCap && byText.has(cleanCap)) {
    const s = byText.get(cleanCap);
    return {
      fx: s.fx,
      isAnimated: CAP_BG_FX_ANIMATED.has(s.fx),
      pillText: cleanPillDrawText(rawCap || s.vi, s.emoji || ''),
      textColor: pillFfmpegColorHex(s.tc, s.fx),
    };
  }
  return null;
}

function detectAnimatedEffectFromOverlays(overlays, captionText = '') {
  const hit = detectThemedOverlayFromMoment(overlays, captionText);
  return (hit && hit.isAnimated) ? hit.fx : '';
}

function composeAnimatedOverlayVideo(photoFile, apngFile, outMp4File, durationSec = 4.5, opts = {}) {
  return enqueueFfmpeg(() => new Promise((resolve, reject) => {
    const pillFile = opts && opts.pillFile && fs.existsSync(opts.pillFile) ? opts.pillFile : '';
    const pillText = cleanPillDrawText(opts?.pillText || '');
    const canBakePill = Boolean(pillFile && pillText && PB_FONT_PATH);
    const outThumb = opts && opts.outThumbWebpFile ? String(opts.outThumbWebpFile) : '';
    const isVideoInput = Boolean(opts && opts.isVideoInput);
    const loops = (!isVideoInput && durationSec > 2.2) ? Math.max(2, Math.round(durationSec / 1.5)) : 1;
    const cycleMp4 = loops > 1 ? `${outMp4File}.1c.mp4` : outMp4File;
    let tmpTxtFile = '';

    const cleanupTmp = () => {
      if (tmpTxtFile) { try { fs.unlinkSync(tmpTxtFile); } catch { /* bo qua */ } }
      if (cycleMp4 !== outMp4File) { try { fs.unlinkSync(cycleMp4); } catch { /* bo qua */ } }
    };

    try {
      const stages = ['[0:v]scale=720:720:force_original_aspect_ratio=increase,crop=720:720,fps=24[bg0]'];
      let curBg = 'bg0';
      const args = ['-y', '-loglevel', 'error'];
      if (isVideoInput) {
        args.push('-t', '14', '-i', photoFile, '-ignore_loop', '0', '-i', apngFile);
      } else {
        args.push('-loop', '1', '-t', '1.55', '-i', photoFile, '-i', apngFile);
      }

      if (canBakePill) {
        tmpTxtFile = `${outMp4File}.txt`;
        fs.writeFileSync(tmpTxtFile, pillText, 'utf8');
        args.push('-i', pillFile);
        const fontSz = pillText.length > 23 ? Math.max(17, Math.round((25 * 23) / pillText.length)) : 25;
        const fcHex = pillFfmpegColorHex(opts?.textColor, opts?.fx);
        const shColor = fcHex === '0x1E293B' ? '0xFFFFFF@0.52' : '0x000000@0.48';
        // Smooth floating vertical levitation synced 1:1 with the glass shimmer & twinkling stars in anim-ov/*.apng
        stages.push(`[${curBg}][2:v]overlay=x=(W-w)/2:y='584+5*sin(2*PI*t/1.5)':format=auto[bgp0]`);
        stages.push(
          `[bgp0]drawtext=fontfile='${escFfmpegFilterPath(PB_FONT_PATH)}':textfile='${escFfmpegFilterPath(tmpTxtFile)}':reload=0:fontsize=${fontSz}:fontcolor=${fcHex}:shadowcolor=${shColor}:shadowx=0:shadowy=2:x=(w-text_w)/2:y='635-text_h/2+5*sin(2*PI*t/1.5)'[bgp1]`
        );
        curBg = 'bgp1';
      }

      stages.push('[1:v]scale=720:720[ov]');
      if (outThumb) {
        stages.push(`[${curBg}][ov]overlay=0:0:shortest=1:format=auto,split=2[vmp4][vth]`);
        stages.push('[vmp4]format=yuv420p[vout]');
        stages.push('[vth]trim=start_frame=4:end_frame=5,setpts=PTS-STARTPTS[thout]');
      } else {
        stages.push(`[${curBg}][ov]overlay=0:0:shortest=1:format=auto,format=yuv420p[vout]`);
      }

      args.push('-filter_complex', stages.join(';'), '-map', '[vout]');
      if (isVideoInput) {
        args.push('-map', '0:a?', '-c:a', 'copy', '-t', '14');
      } else {
        args.push('-frames:v', '36');
      }
      args.push(
        '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-crf', '21',
        '-g', '36', '-bf', '0', '-maxrate', '1800k', '-bufsize', '2400k',
        '-pix_fmt', 'yuv420p',
      );
      if (cycleMp4 === outMp4File) args.push('-movflags', '+faststart');
      args.push(cycleMp4);
      if (outThumb) {
        args.push('-map', '[thout]', '-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', outThumb);
      }

      execFile(PB_FFMPEG, args, { timeout: 25000, windowsHide: true }, (err, _stdout, stderr) => {
        if (err) {
          cleanupTmp();
          return reject(new Error('ffmpeg-anim: ' + err.message + ' ' + String(stderr || '').slice(0, 200)));
        }
        if (cycleMp4 === outMp4File) {
          cleanupTmp();
          return resolve({ mp4File: outMp4File, thumbFile: outThumb && fs.existsSync(outThumb) ? outThumb : '', bakedPill: canBakePill });
        }
        // Zero-copy mux N seamless 36-frame cycles (~50ms on EC2!)
        const muxArgs = ['-y', '-loglevel', 'error', '-stream_loop', String(loops - 1), '-i', cycleMp4, '-c', 'copy', '-movflags', '+faststart', outMp4File];
        execFile(PB_FFMPEG, muxArgs, { timeout: 10000, windowsHide: true }, (err2, _so2, se2) => {
          cleanupTmp();
          if (err2) return reject(new Error('ffmpeg-mux: ' + err2.message + ' ' + String(se2 || '').slice(0, 160)));
          resolve({ mp4File: outMp4File, thumbFile: outThumb && fs.existsSync(outThumb) ? outThumb : '', bakedPill: canBakePill });
        });
      });
    } catch (e) {
      cleanupTmp();
      reject(e);
    }
  }));
}

function composeIllustratedPillPhoto(photoFile, pillFile, pillText, textColor, fx, outWebpFile) {
  return enqueueFfmpeg(() => new Promise((resolve, reject) => {
    const cleanTxt = cleanPillDrawText(pillText);
    if (!pillFile || !fs.existsSync(pillFile) || !cleanTxt || !PB_FONT_PATH) {
      return reject(new Error('missing pill template or font for static pill photo'));
    }
    const tmpTxtFile = `${outWebpFile}.txt`;
    try {
      fs.writeFileSync(tmpTxtFile, cleanTxt, 'utf8');
      const fontSz = cleanTxt.length > 23 ? Math.max(25, Math.round((37 * 23) / cleanTxt.length)) : 37;
      const fcHex = pillFfmpegColorHex(textColor, fx);
      const shColor = fcHex === '0x1E293B' ? '0xFFFFFF@0.45' : '0x000000@0.40';
      const filter = [
        '[0:v]scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080[bg]',
        '[1:v]scale=732:153[pill]',
        '[bg][pill]overlay=(W-w)/2:879:format=auto[bgp]',
        `[bgp]drawtext=fontfile='${escFfmpegFilterPath(PB_FONT_PATH)}':textfile='${escFfmpegFilterPath(tmpTxtFile)}':reload=0:fontsize=${fontSz}:fontcolor=${fcHex}:shadowcolor=${shColor}:shadowx=0:shadowy=2:x=(w-text_w)/2:y=955-text_h/2[vout]`,
      ].join(';');
      const args = [
        '-y', '-loglevel', 'error',
        '-i', photoFile,
        '-i', pillFile,
        '-filter_complex', filter,
        '-map', '[vout]', '-frames:v', '1',
        '-c:v', 'libwebp', '-quality', '90',
        outWebpFile,
      ];
      execFile(PB_FFMPEG, args, { timeout: 20000, windowsHide: true }, (err, _stdout, stderr) => {
        try { fs.unlinkSync(tmpTxtFile); } catch { /* bo qua */ }
        if (err) return reject(new Error('ffmpeg-pill: ' + err.message + ' ' + String(stderr || '').slice(0, 180)));
        resolve(outWebpFile);
      });
    } catch (e) {
      try { fs.unlinkSync(tmpTxtFile); } catch { /* bo qua */ }
      reject(e);
    }
  }));
}

async function downloadThumbnailBytes(thumbUrl, maxBytes = 6 * 1024 * 1024) {
  const u = new URL(String(thumbUrl));
  if (u.hostname === FIREBASE_STORAGE_HOST) {
    const r = await sendBufferedHttpsWithRetry({
      method: 'GET',
      urlPath: u.pathname + u.search,
      headers: {
        host: FIREBASE_STORAGE_HOST,
        'user-agent': 'Locket/6301 CFNetwork/3860.700.1 Darwin/25.6.0',
        'accept-encoding': 'identity',
      },
      bodyBuf: null,
      preferAgent: true,
      maxAttempts: 2,
    });
    if (r.status < 200 || r.status >= 300 || !r.body?.length) {
      throw new Error(`thumb-get HTTP ${r.status}`);
    }
    if (r.body.length > maxBytes) throw new Error(`media too large (${r.body.length}B)`);
    return r.body;
  }
  const fr = await fetch(String(thumbUrl), { signal: AbortSignal.timeout(8000) });
  if (!fr.ok) throw new Error(`thumb-fetch HTTP ${fr.status}`);
  const buf = Buffer.from(await fr.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`media too large (${buf.length}B)`);
  return buf;
}

function randomLocketDocId(len = 20) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function swapFirebaseAuthScheme(authHeader) {
  const s = String(authHeader || '').trim();
  if (/^Bearer\s+/i.test(s)) return s.replace(/^Bearer\s+/i, 'Firebase ');
  if (/^Firebase\s+/i.test(s)) return s.replace(/^Firebase\s+/i, 'Bearer ');
  return '';
}

function toFirebaseSchemeFirst(authHeader) {
  const raw = String(authHeader || '').trim().replace(/^(?:Bearer|Firebase)\s+/i, '').trim();
  return raw ? `Firebase ${raw}` : '';
}

async function uploadToLocketFirebaseStorage({ bucket, objName, contentType, dataBuf, uid, reqHeaders = {} }) {
  const cached = recentStorageAuthByUid.get(uid);
  const baseAuth = (cached && Date.now() - cached.at < 15 * 60 * 1000) ? cached.headers : {};
  const baseMatchUid = baseAuth.authorization && extractUidFromAuthHeader(baseAuth.authorization) === uid;
  const rawAuth = (baseMatchUid ? baseAuth.authorization : '') || reqHeaders.authorization || reqHeaders['x-firebase-auth'] || baseAuth.authorization || '';
  const primaryAuth = toFirebaseSchemeFirst(rawAuth);
  if (!primaryAuth) throw new Error(`missing authorization header for ${bucket} upload`);

  const appcheck = baseAuth['x-firebase-appcheck'] || reqHeaders['x-firebase-appcheck'] || '';
  const gmpid = baseAuth['x-firebase-gmpid'] || reqHeaders['x-firebase-gmpid'] || DEFAULT_LOCKET_GMPID;
  const stVer = baseAuth['x-firebase-storage-version'] || 'ios/10.24.0';
  const baseUa = baseAuth['user-agent'] || reqHeaders['user-agent'] || 'com.locket.Locket/2.78.0 iPhone/18.2 hw/iPhone16_2';
  const ua = baseUa.includes('GTMSUF') ? baseUa : `${baseUa} (GTMSUF/1)`;

  const encObj = encodeURIComponent(objName);
  const startMeta = Buffer.from(JSON.stringify({
    bucket: '',
    contentType,
    name: objName,
    metadata: { visibility: 'private', creator: uid },
    cacheControl: 'public, max-age=604800',
  }), 'utf8');

  const authHeaders = {
    host: FIREBASE_STORAGE_HOST,
    authorization: primaryAuth,
    'user-agent': ua,
    'x-firebase-storage-version': stVer,
    'x-firebase-gmpid': gmpid,
    'accept-encoding': 'identity',
  };
  if (appcheck) authHeaders['x-firebase-appcheck'] = appcheck;

  const doResumableStart = (hdrs) => sendBufferedHttpsWithRetry({
    method: 'POST',
    urlPath: `/v0/b/${bucket}/o/${encObj}?uploadType=resumable&name=${encObj}`,
    headers: {
      ...hdrs,
      'x-goog-upload-protocol': 'resumable',
      'x-goog-upload-command': 'start',
      'x-goog-upload-content-type': contentType,
      'x-goog-upload-content-length': String(dataBuf.length),
      'content-type': 'application/json; charset=UTF-8',
      'content-length': String(startMeta.length),
    },
    bodyBuf: startMeta,
    preferAgent: true,
    maxAttempts: 2,
  });

  let startRes = await doResumableStart(authHeaders);
  if ((startRes.status === 401 || startRes.status === 403) && swapFirebaseAuthScheme(authHeaders.authorization)) {
    authHeaders.authorization = swapFirebaseAuthScheme(authHeaders.authorization);
    startRes = await doResumableStart(authHeaders);
  }

  let metaJson = null;
  const uploadUrl = startRes.headers['x-goog-upload-url'] || startRes.headers.location;
  if (startRes.status >= 200 && startRes.status < 300 && uploadUrl) {
    const parsedUp = new URL(String(uploadUrl), 'https://' + FIREBASE_STORAGE_HOST);
    const finHeaders = {
      host: FIREBASE_STORAGE_HOST,
      'user-agent': ua,
      'x-goog-upload-protocol': 'resumable',
      'x-goog-upload-command': 'upload, finalize',
      'x-goog-upload-offset': '0',
      'x-goog-upload-content-length': String(dataBuf.length),
      'content-type': 'application/octet-stream',
      'content-length': String(dataBuf.length),
      'accept-encoding': 'identity',
    };
    let finRes = await sendBufferedHttpsWithRetry({
      method: 'PUT',
      urlPath: parsedUp.pathname + parsedUp.search,
      headers: finHeaders,
      bodyBuf: dataBuf,
      preferAgent: false,
      maxAttempts: 2,
    });
    if (finRes.status >= 400) {
      finRes = await sendBufferedHttpsWithRetry({
        method: 'POST',
        urlPath: parsedUp.pathname + parsedUp.search,
        headers: { ...authHeaders, ...finHeaders },
        bodyBuf: dataBuf,
        preferAgent: false,
        maxAttempts: 2,
      });
    }
    const upStatusHdr = String(finRes.headers['x-goog-upload-status'] || '').toLowerCase();
    if (finRes.status < 200 || finRes.status >= 300 || (upStatusHdr && upStatusHdr !== 'final')) {
      throw new Error(`resumable finalize HTTP ${finRes.status} (status=${upStatusHdr || '-'}): ${finRes.body.toString('utf8').slice(0, 160)}`);
    }
    try { metaJson = JSON.parse(finRes.body.toString('utf8')); } catch { metaJson = null; }
  } else {
    const medRes = await sendBufferedHttps({
      method: 'POST',
      urlPath: `/v0/b/${bucket}/o?name=${encObj}&uploadType=media`,
      headers: {
        ...authHeaders,
        'content-type': contentType,
        'content-length': String(dataBuf.length),
      },
      bodyBuf: dataBuf,
      useAgent: false,
    });
    if (medRes.status < 200 || medRes.status >= 300) {
      throw new Error(`media upload HTTP ${medRes.status} (start=${startRes.status}): ${medRes.body.toString('utf8').slice(0, 160)}`);
    }
    try { metaJson = JSON.parse(medRes.body.toString('utf8')); } catch { metaJson = null; }
  }

  let token = String(metaJson?.downloadTokens || '').split(',')[0].trim();
  if (!token) {
    const getRes = await sendBufferedHttps({
      method: 'GET',
      urlPath: `/v0/b/${bucket}/o/${encObj}`,
      headers: authHeaders,
      bodyBuf: null,
      useAgent: true,
    });
    if (getRes.status >= 200 && getRes.status < 300) {
      try {
        const gj = JSON.parse(getRes.body.toString('utf8'));
        token = String(gj?.downloadTokens || '').split(',')[0].trim();
      } catch { /* bo qua */ }
    }
  }
  if (!token) {
    const tokRes = await sendBufferedHttps({
      method: 'POST',
      urlPath: `/v0/b/${bucket}/o/${encObj}?create_token=true`,
      headers: { ...authHeaders, 'content-length': '0' },
      bodyBuf: null,
      useAgent: true,
    });
    if (tokRes.status >= 200 && tokRes.status < 300) {
      try {
        const tj = JSON.parse(tokRes.body.toString('utf8'));
        token = String(tj?.downloadTokens || '').split(',')[0].trim();
      } catch { /* bo qua */ }
    }
  }
  if (!token) {
    throw new Error(`missing downloadTokens after finalize on ${bucket}/${objName}`);
  }

  const publicPath = `/v0/b/${bucket}/o/${encObj}?alt=media&token=${encodeURIComponent(token)}`;
  const probeRes = await sendBufferedHttps({
    method: 'GET',
    urlPath: publicPath,
    headers: {
      host: FIREBASE_STORAGE_HOST,
      range: 'bytes=0-63',
      'user-agent': 'AppleCoreMedia/1.0.0.22C152 (iPhone; U; CPU OS 18_2 like Mac OS X; vi_vn)',
      'accept-encoding': 'identity',
    },
    bodyBuf: null,
    useAgent: true,
  });
  if (probeRes.status !== 200 && probeRes.status !== 206) {
    throw new Error(`public token probe HTTP ${probeRes.status} on ${bucket}: ${probeRes.body.toString('utf8').slice(0, 120)}`);
  }
  return `https://firebasestorage.googleapis.com:443${publicPath}`;
}

async function uploadAnimatedMp4ToLocketStorage(uid, mp4Buf, reqHeaders = {}) {
  const vidId = randomLocketDocId(20);
  const objName = `users/${uid}/moments/videos/${vidId}.mp4`;
  return uploadToLocketFirebaseStorage({
    bucket: 'locket-video',
    objName,
    contentType: 'video/mp4',
    dataBuf: mp4Buf,
    uid,
    reqHeaders,
  });
}

async function uploadIllustratedThumbToLocketStorage(uid, webpBuf, reqHeaders = {}) {
  const imgId = randomLocketDocId(20);
  const objName = `users/${uid}/moments/thumbnails/${imgId}.webp`;
  return uploadToLocketFirebaseStorage({
    bucket: 'locket-img',
    objName,
    contentType: 'image/webp',
    dataBuf: webpBuf,
    uid,
    reqHeaders,
  });
}

// Clones the sender iPhone's exact Swift-encoded MomentOverlay structure (100% schema match!)
// while turning its text/icon into 0px zero-width space ('\u200B') and colors to #00000000 (alpha=0)
// so CoreData on the sender's phone overwrites its cached static pill with an invisible 0px overlay!
function buildInvisibleCloneOverlay(origOv) {
  const base = (origOv && typeof origOv === 'object')
    ? JSON.parse(JSON.stringify(origOv))
    : {
        alt_text: '\u200B',
        overlay_id: 'caption:standard',
        overlay_type: 'caption',
        data: {
          background: { colors: ['#00000000', '#00000000'] },
          max_lines: 1,
          text: '\u200B',
          text_color: '#00000000',
          type: 'static_content',
        },
      };
  if ('alt_text' in base) base.alt_text = '\u200B';
  if ('text' in base) base.text = '\u200B';
  for (const container of [base.data, base.caption, base.data?.payload, base.payload]) {
    if (!container || typeof container !== 'object') continue;
    if ('text' in container) container.text = '\u200B';
    if ('text_color' in container) container.text_color = '#00000000';
    if (container.background && typeof container.background === 'object') {
      if (Array.isArray(container.background.colors) && container.background.colors.length) {
        container.background.colors = container.background.colors.map(() => '#00000000');
      } else {
        container.background.colors = ['#00000000', '#00000000'];
      }
      delete container.background.image_url;
      delete container.background.material_blur;
    }
    if (container.icon && typeof container.icon === 'object') {
      if ('data' in container.icon) container.icon.data = '\u200B';
    }
    if (container.localized_text && typeof container.localized_text === 'object') {
      for (const lk of Object.keys(container.localized_text)) container.localized_text[lk] = '\u200B';
    }
  }
  return base;
}

function patchMomentObjectWithAnimatedMedia(m, media, isPostResponse = false) {
  if (!m || typeof m !== 'object' || !media) return false;
  let changed = false;
  if (media.videoUrl && m.video_url !== media.videoUrl) {
    m.video_url = media.videoUrl;
    changed = true;
  }
  if (media.thumbUrl && m.thumbnail_url !== media.thumbUrl) {
    m.thumbnail_url = media.thumbUrl;
    changed = true;
  }
  if (media.bakedPill) {
    const clearOv = buildInvisibleCloneOverlay(media.clearOv || null);
    if (isPostResponse) {
      m.overlays = [clearOv];
      m.caption = '';
      changed = true;
    } else {
      // On getLatestMomentV2 / getMoments: if upstream had empty overlays, inject [clearOv] only when needed?
      // Wait: friends ALREADY see 1 pill cleanly with overlays:[], while sender's CoreData only overwrites non-empty overlays!
      // Because clearOv is 0px '\u200B' with #00000000 alpha=0, it is 100% invisible on ALL phones AND forces sender's CoreData to wipe its static pill!
      m.overlays = [clearOv];
      if ('caption' in m) delete m.caption;
      changed = true;
    }
  }
  return changed;
}

function reinforceAnimatedMomentsInResponse(urlPath, bodyBuf, attachedReqMedia = null) {
  if (!/^\/(?:postMoment(?:V2|V3)?|getLatestMomentV2|getMoments(?:V2)?)(\?|$)/i.test(String(urlPath || ''))) return bodyBuf;
  if (!attachedReqMedia && !recentAnimatedMoments.size) return bodyBuf;
  try {
    const now = Date.now();
    for (const [k, v] of recentAnimatedMoments.entries()) {
      if (!v || now - v.at > 30 * 60 * 1000) recentAnimatedMoments.delete(k);
    }
    const j = JSON.parse(bodyBuf.toString('utf8'));
    let changed = false;
    const isPost = /^\/postMoment/i.test(String(urlPath || ''));
    const d = j?.result?.data ?? j?.data ?? null;

    if (isPost && d && typeof d === 'object' && !Array.isArray(d)) {
      const cid = String(d.canonical_uid || d.id || d.moment_uid || '').trim();
      const upstreamHadVideo = Boolean(d.video_url);
      if (attachedReqMedia) {
        if (cid) setCappedMap(recentAnimatedMoments, cid, { ...attachedReqMedia, at: now }, 300);
        if (patchMomentObjectWithAnimatedMedia(d, attachedReqMedia, true)) changed = true;
        console.log(`[anim-post-res] fx=${attachedReqMedia.fx} canonical=${cid || '-'} upstreamStoredVideo=${upstreamHadVideo} bakedPill=${attachedReqMedia.bakedPill}`);
      }
    } else if (recentAnimatedMoments.size) {
      const walkMoments = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 5) return;
        if (Array.isArray(node)) {
          for (const it of node) walkMoments(it, depth + 1);
          return;
        }
        const cid = String(node.canonical_uid || node.moment_uid || '').trim();
        if (cid && recentAnimatedMoments.has(cid) && ('thumbnail_url' in node || 'overlays' in node)) {
          if (patchMomentObjectWithAnimatedMedia(node, recentAnimatedMoments.get(cid))) changed = true;
        }
        for (const k of ['result', 'data', 'moments', 'items']) {
          if (node[k] && typeof node[k] === 'object') walkMoments(node[k], depth + 1);
        }
      };
      walkMoments(j);
    }
    return changed ? Buffer.from(JSON.stringify(j)) : bodyBuf;
  } catch {
    return bodyBuf;
  }
}

async function applyAnimatedOverlayToMomentBody(urlPath, body, reqHeaders = {}, fallbackUid = '') {
  if (!/^\/postMoment(?:V2|V3)?(\?|$)/i.test(String(urlPath || ''))) return body;
  let j;
  try { j = JSON.parse(body.toString('utf8')); } catch { return body; }
  const d = j && j.data && typeof j.data === 'object' ? j.data : j;
  if (!d || typeof d !== 'object') return body;
  if (!d.thumbnail_url && !d.video_url) return body;

  const hit = detectThemedOverlayFromMoment(d.overlays, d.caption);
  const origFirstOverlay = (Array.isArray(d.overlays) && d.overlays[0] && typeof d.overlays[0] === 'object')
    ? JSON.parse(JSON.stringify(d.overlays[0]))
    : null;
  if (Array.isArray(d.overlays) && d.overlays.length) {
    const ovBrief = d.overlays.slice(0, 3).map((o) => `${o?.overlay_id || o?.id || '-'}:${String(o?.data?.text || o?.alt_text || '').slice(0, 28)}`).join('|');
    console.log(`[postMoment-ov] overlays=${ovBrief} fx=${hit ? `${hit.fx}(${hit.isAnimated ? 'anim' : 'pill'})` : 'none'} hasVid=${Boolean(d.video_url)}`);
    if (hit && origFirstOverlay) {
      console.log(`[postMoment-ov-raw] ${JSON.stringify(origFirstOverlay).slice(0, 360)}`);
    }
  }
  if (!hit) return body;
  // Neu la bai quay video co san: chi ghep khi chon hieu ung dong (static pill khong can render lai ca video)
  if (d.video_url && !hit.isAnimated) return body;

  const uid = extractUidFromAuthHeader(reqHeaders.authorization || reqHeaders['x-firebase-auth']) || fallbackUid;
  if (!isValidTrackedUid(uid)) {
    console.log(`[anim-overlay] skip fx=${hit.fx}: missing valid uid`);
    return body;
  }

  const hasExistingVideo = Boolean(d.video_url);
  const pillFile = path.join(DATA_DIR, 'assets', 'pill-bg', `${hit.fx}.png`);
  const t0 = Date.now();
  fs.mkdirSync(VID_TMP_DIR, { recursive: true });
  const tag = crypto.randomBytes(6).toString('hex');
  const tmpInput = path.join(VID_TMP_DIR, `anim_${tag}.in.${hasExistingVideo ? 'mp4' : 'jpg'}`);
  const tmpMp4 = path.join(VID_TMP_DIR, `anim_${tag}.out.mp4`);
  const tmpWebp = path.join(VID_TMP_DIR, `anim_${tag}.out.webp`);

  try {
    const inBuf = await downloadThumbnailBytes(hasExistingVideo ? d.video_url : d.thumbnail_url, hasExistingVideo ? 5 * 1024 * 1024 : 6 * 1024 * 1024);
    fs.writeFileSync(tmpInput, inBuf);

    if (hit.isAnimated) {
      const apngFile = path.join(DATA_DIR, 'assets', 'anim-ov', `${hit.fx}.apng`);
      if (!fs.existsSync(apngFile)) {
        console.log(`[anim-overlay] missing asset ${apngFile}`);
        return body;
      }
      const comp = await composeAnimatedOverlayVideo(tmpInput, apngFile, tmpMp4, 4.5, {
        fx: hit.fx,
        pillFile,
        pillText: hit.pillText,
        textColor: hit.textColor,
        outThumbWebpFile: tmpWebp,
        isVideoInput: hasExistingVideo,
      });
      const mp4Buf = fs.readFileSync(tmpMp4);
      const [videoUrl, newThumbUrl] = await Promise.all([
        uploadAnimatedMp4ToLocketStorage(uid, mp4Buf, reqHeaders),
        comp.thumbFile
          ? uploadIllustratedThumbToLocketStorage(uid, fs.readFileSync(comp.thumbFile), reqHeaders).catch((e) => {
              console.log(`[anim-overlay] thumb upload warn: ${e.message}`);
              return '';
            })
          : Promise.resolve(''),
      ]);
      // GIU NGUYEN d.md5 goc cua iPhone (khop pending upload -> 0 sinh tam thu 2) NHUNG cap nhat ca thumbnail_url + video_url de iOS chuyen canh phat video dong ngay lap tuc!
      d.video_url = videoUrl;
      if (newThumbUrl) d.thumbnail_url = newThumbUrl;
      if (comp.bakedPill) {
        d.overlays = [];
        delete d.caption;
      }
      const clearOv = buildInvisibleCloneOverlay(origFirstOverlay);
      const outBuf = Buffer.from(JSON.stringify(j));
      pendingPostMediaByBody.set(outBuf, { fx: hit.fx, videoUrl, thumbUrl: newThumbUrl || '', bakedPill: comp.bakedPill, clearOv });
      console.log(`[anim-overlay] fx=${hit.fx} src=${hasExistingVideo ? 'video' : 'photo'} uid=${uid.slice(0, 8)} ${(mp4Buf.length / 1024).toFixed(0)}KB pill=${comp.bakedPill} thumb=${Boolean(newThumbUrl)} in ${Date.now() - t0}ms -> VERIFIED 200/206 & video_url attached!`);
      return outBuf;
    }

    // Static illustrated pill background theme (galaxy, snow, stars, sakura, tet, ...)
    await composeIllustratedPillPhoto(tmpInput, pillFile, hit.pillText, hit.textColor, hit.fx, tmpWebp);
    const webpBuf = fs.readFileSync(tmpWebp);
    const newThumbUrl = await uploadIllustratedThumbToLocketStorage(uid, webpBuf, reqHeaders);
    // GIU NGUYEN d.md5 goc cua iPhone de khop pending upload
    d.thumbnail_url = newThumbUrl;
    d.overlays = [];
    delete d.caption;
    const clearOv = buildInvisibleCloneOverlay(origFirstOverlay);
    const outBuf = Buffer.from(JSON.stringify(j));
    pendingPostMediaByBody.set(outBuf, { fx: hit.fx, videoUrl: '', thumbUrl: newThumbUrl, bakedPill: true, clearOv });
    console.log(`[pill-overlay] fx=${hit.fx} uid=${uid.slice(0, 8)} ${(webpBuf.length / 1024).toFixed(0)}KB in ${Date.now() - t0}ms -> VERIFIED 200/206 & illustrated thumbnail_url attached!`);
    return outBuf;
  } catch (e) {
    console.log(`[anim-overlay] fx=${hit.fx} failed (${Date.now() - t0}ms): ${e.message}`);
    return body;
  } finally {
    try { fs.unlinkSync(tmpInput); } catch { /* bo qua */ }
    try { fs.unlinkSync(tmpMp4); } catch { /* bo qua */ }
    try { fs.unlinkSync(tmpWebp); } catch { /* bo qua */ }
  }
}

async function handleFirebaseStorage(req, res, ip) {
  const method = (req.method || 'GET').toUpperCase();
  const urlStr = req.url || '/';
  const isVideoBucket = /^\/v0\/b\/locket-video\b/i.test(urlStr);

  const storageUid = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth']) || clientUidByIp.get(ip) || '';
  if (storageUid && (method === 'POST' || method === 'PUT')) {
    rememberStorageAuthHeaders(storageUid, req.headers);
  }
  const storageRevoked = isUserRevoked({ uid: storageUid, ip });
  const storagePlan = resolveClientPlan({ uid: storageUid, ip });
  // Chi chan upload video vao gs://locket-video cho goi Full 60s; user bi khoa / goi Chinh Chu (standard) hoac GET/HEAD/locket-img di thang zero-copy pipe
  if (storageRevoked || storagePlan === 'standard' || !isVideoBucket || (method !== 'POST' && method !== 'PUT')) {
    if ((method === 'POST' || method === 'PUT') && !/^\/v0\/b\/locket-img\b/i.test(urlStr)) {
      console.log(`[storage-other] ${method} ${urlStr.slice(0, 120)} ct=${req.headers['content-type'] || ''}`);
    }
    return pipeFirebaseStorage(req, res);
  }

  cleanupStaleVideoSessions();
  const googCmd = String(req.headers['x-goog-upload-command'] || '').toLowerCase();
  const isResumableStart = method === 'POST' && (
    googCmd.includes('start') ||
    /[?&]uploadType=resumable(&|$)/i.test(urlStr)
  );

  // 1) Resumable START -> bo x-goog-upload-header-content-length de Google khong tu choi video 60s > 6MB ngay tu buoc start
  if (isResumableStart) {
    let startBody = Buffer.alloc(0);
    try { startBody = await readStream(req); } catch { res.writeHead(400); return res.end(); }
    const fwd = cleanForwardHeaders(req.headers, FIREBASE_STORAGE_HOST, ['x-goog-upload-header-content-length', 'x-upload-content-length', 'x-goog-upload-content-length', 'content-length', 'accept-encoding']);
    fwd['accept-encoding'] = 'identity';
    if (startBody.length) fwd['content-length'] = String(startBody.length);

    try {
      const up = await forwardUpstream({ host: FIREBASE_STORAGE_HOST, method, urlPath: urlStr, headers: fwd, body: startBody });
      const uploadUrl = up.headers['x-goog-upload-url'] || up.headers.location;
      if (up.status >= 200 && up.status < 300 && uploadUrl) {
        try {
          const parsedUp = new URL(String(uploadUrl), 'https://' + FIREBASE_STORAGE_HOST);
          const sessKey = getStorageSessionKey(parsedUp.pathname + parsedUp.search);
          fs.mkdirSync(VID_TMP_DIR, { recursive: true });
          const tmpIn = path.join(VID_TMP_DIR, `vid_${crypto.randomBytes(6).toString('hex')}.in.mp4`);
          const authHeaders = {};
          for (const hk of ['authorization', 'x-firebase-appcheck', 'x-firebase-gmpid', 'user-agent', 'x-firebase-storage-version']) {
            if (req.headers[hk]) authHeaders[hk] = req.headers[hk];
          }
          videoUploadSessions.set(sessKey, {
            upstreamPath: parsedUp.pathname + parsedUp.search,
            tmpIn,
            size: 0,
            authHeaders,
            createdAt: Date.now(),
            isGoogCmd: Boolean(googCmd),
          });
          console.log(`[video-up] start resumable ${sessKey.slice(0, 28)} origLen=${req.headers['x-goog-upload-header-content-length'] || req.headers['x-upload-content-length'] || '?'}`);
        } catch { /* bo qua */ }
      }
      const outH = stripStorageResHeaders(up.headers, true);
      outH['content-length'] = String(up.body.length);
      res.writeHead(up.status, outH);
      return res.end(up.body);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      return res.end('storage start error: ' + e.message);
    }
  }

  // 2) Resumable CHUNK / FINALIZE (PUT hoac POST co upload_id)
  const sessKey = getStorageSessionKey(urlStr);
  const sess = videoUploadSessions.get(sessKey);
  if (sess) {
    if (googCmd === 'query') {
      req.resume();
      if (sess.finalResult && sess.finalResult.status >= 200 && sess.finalResult.status < 300) {
        res.writeHead(200, {
          'x-goog-upload-status': 'final',
          'x-goog-upload-size-received': String(sess.size),
          'content-length': '0',
        });
        return res.end();
      }
      res.writeHead(200, {
        'x-goog-upload-status': 'active',
        'x-goog-upload-size-received': String(sess.size),
        'content-length': '0',
      });
      return res.end();
    }
    if (googCmd === 'cancel') {
      try { fs.unlinkSync(sess.tmpIn); } catch { /* bo qua */ }
      videoUploadSessions.delete(sessKey);
      return pipeFirebaseStorage(req, res);
    }

    // Neu dang chay finalize in-flight hoac da hoan tat ma client retry -> dung lai ket qua chung, khong xoa sess som!
    if (sess.finalResult) {
      req.resume();
      const up = sess.finalResult;
      const outH = stripStorageResHeaders(up.headers, true);
      outH['content-length'] = String(up.body.length);
      res.writeHead(up.status, outH);
      return res.end(up.body);
    }
    if (sess.finalPromise) {
      req.resume();
      try {
        const up = await sess.finalPromise;
        const outH = { ...up.headers };
        for (const k of ['content-encoding', 'transfer-encoding', 'content-length', 'connection']) delete outH[k];
        outH['content-length'] = String(up.body.length);
        if (!res.headersSent) { res.writeHead(up.status, outH); res.end(up.body); }
      } catch (e) {
        if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('video upload error: ' + e.message); }
      }
      return;
    }

    let offset = 0;
    let isFinal = true;
    let isQueryOnly = false;
    if (googCmd) {
      offset = Math.max(0, Number(req.headers['x-goog-upload-offset'] || 0) || 0);
      isFinal = googCmd.includes('finalize');
    } else if (req.headers['content-range']) {
      const cr = String(req.headers['content-range']);
      const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
      const mStar = !m && cr.match(/bytes\s+\*\/(\d+|\*)/i);
      if (m) {
        offset = Number(m[1]);
        const end = Number(m[2]);
        const total = m[3] === '*' ? null : Number(m[3]);
        isFinal = total !== null && (end + 1 >= total);
      } else if (mStar) {
        offset = sess.size;
        const total = mStar[1] === '*' ? null : Number(mStar[1]);
        if (total !== null && sess.size >= total) isFinal = true;
        else { isFinal = false; isQueryOnly = true; }
      }
    }

    try {
      if (isQueryOnly) req.resume();
      else {
        const written = await writeReqChunkToFile(req, sess.tmpIn, offset);
        sess.size = Math.max(sess.size, offset + written);
      }
      sess.createdAt = Date.now();
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('chunk write error: ' + e.message);
    }

    if (!isFinal) {
      if (googCmd || sess.isGoogCmd) {
        res.writeHead(200, {
          'x-goog-upload-status': 'active',
          'x-goog-upload-size-received': String(sess.size),
          'content-length': '0',
        });
        return res.end();
      }
      res.writeHead(308, {
        range: `bytes=0-${Math.max(0, sess.size - 1)}`,
        'content-length': '0',
      });
      return res.end();
    }

    sess.finalPromise = (async () => {
      let norm = { file: sess.tmpIn, tmpOut: null, changed: false, info: 'unprocessed' };
      try {
        norm = await normalizeLocketVideo(sess.tmpIn);
        const finalStat = fs.statSync(norm.file);
        const useGoogProto = Boolean(googCmd || sess.isGoogCmd);
        // Giu dung HTTP method cua client (Firebase iOS SDK dung POST cho x-goog-upload-protocol: resumable, GCS dung PUT)
        const upMethod = useGoogProto ? method : 'PUT';
        const upHeaders = {
          ...sess.authHeaders,
          ...cleanForwardHeaders(req.headers, FIREBASE_STORAGE_HOST, [
            'content-length', 'content-range', 'x-goog-upload-offset', 'x-goog-upload-command',
            'accept-encoding', 'x-upload-content-length', 'x-goog-upload-header-content-length', 'x-goog-upload-content-length',
          ]),
          'content-type': req.headers['content-type'] || 'video/mp4',
        };
        if (useGoogProto) {
          upHeaders['x-goog-upload-protocol'] = req.headers['x-goog-upload-protocol'] || 'resumable';
          upHeaders['x-goog-upload-command'] = 'upload, finalize';
          upHeaders['x-goog-upload-offset'] = '0';
        } else {
          upHeaders['content-range'] = `bytes 0-${Math.max(0, finalStat.size - 1)}/${finalStat.size}`;
        }
        const up = await uploadFileToFirebaseStorage({
          method: upMethod,
          urlPath: sess.upstreamPath,
          headers: upHeaders,
          filePath: norm.file,
        });
        stats.mitm++;
        if (norm.changed) stats.patched++;
        const errPreview = up.status >= 400 ? ' err=' + up.body.toString('utf8').slice(0, 240).replace(/\s+/g, ' ') : '';
        console.log(`[video-norm] ${new Date().toLocaleTimeString()} ${upMethod} ${norm.info} -> HTTP ${up.status}${errPreview}`);
        sess.finalResult = up;
        return up;
      } finally {
        try { fs.unlinkSync(sess.tmpIn); } catch { /* bo qua */ }
        if (norm.tmpOut) { try { fs.unlinkSync(norm.tmpOut); } catch { /* bo qua */ } }
        setTimeout(() => { if (videoUploadSessions.get(sessKey) === sess) videoUploadSessions.delete(sessKey); }, 120000).unref();
      }
    })();

    try {
      const up = await sess.finalPromise;
      const outH = stripStorageResHeaders(up.headers, true);
      outH['content-length'] = String(up.body.length);
      if (!res.headersSent) { res.writeHead(up.status, outH); res.end(up.body); }
      return;
    } catch (e) {
      sess.finalPromise = null;
      console.log(`[video-norm] upload loi: ${e.message}`);
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('video upload error: ' + e.message); }
      return;
    }
  }

  // 3) Single-shot POST uploadType=media (video/mp4 hoac octet-stream)
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (method === 'POST' && (ct.startsWith('video/') || ct.startsWith('application/octet-stream'))) {
    fs.mkdirSync(VID_TMP_DIR, { recursive: true });
    const tmpIn = path.join(VID_TMP_DIR, `vid_single_${crypto.randomBytes(6).toString('hex')}.in.mp4`);
    let norm = { file: tmpIn, tmpOut: null, changed: false, info: 'unprocessed' };
    try {
      await writeReqChunkToFile(req, tmpIn, 0);
      norm = await normalizeLocketVideo(tmpIn);
      const up = await uploadFileToFirebaseStorage({
        method: 'POST',
        urlPath: urlStr,
        headers: req.headers,
        filePath: norm.file,
      });
      stats.mitm++;
      if (norm.changed) stats.patched++;
      console.log(`[video-norm] ${new Date().toLocaleTimeString()} single ${norm.info} -> HTTP ${up.status}`);
      const outH = stripStorageResHeaders(up.headers, true);
      outH['content-length'] = String(up.body.length);
      res.writeHead(up.status, outH);
      return res.end(up.body);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      return res.end('video single upload error: ' + e.message);
    } finally {
      try { fs.unlinkSync(tmpIn); } catch { /* bo qua */ }
      if (norm.tmpOut) { try { fs.unlinkSync(norm.tmpOut); } catch { /* bo qua */ } }
    }
  }

  // Fallback: multipart hoac request khac -> pipe thang
  return pipeFirebaseStorage(req, res);
}

function probeMomentMedia(resBuf) {
  let urls = [];
  try {
    const j = JSON.parse(resBuf.toString('utf8'));
    const d = j && j.result && j.result.data;
    if (d && typeof d === 'object') {
      if (d.thumbnail_url) urls.push(['thumb', d.thumbnail_url]);
      if (d.video_url) urls.push(['video', d.video_url]);
      if (d.image_url && d.image_url !== d.thumbnail_url) urls.push(['image', d.image_url]);
    }
  } catch { return; }
  for (const [name, url] of urls) {
    try {
      const u = new URL(url);
      const req = https.request({
        hostname: u.hostname, port: 443, path: u.pathname + u.search, method: 'GET',
        headers: { range: 'bytes=0-1023', 'user-agent': 'Locket/6234 CFNetwork/3860.700.1 Darwin/25.6.0' },
        timeout: 6000,
      }, (r) => {
        r.resume();
        const cl = r.headers['content-range'] || r.headers['content-length'] || '';
        console.log(`[moment-probe] ${name} status=${r.statusCode} ct=${r.headers['content-type'] || ''} size=${cl}`);
        if (DEBUG_LOGS) {
          fs.promises.appendFile(path.join(DATA_DIR, 'moment-debug.jsonl'), JSON.stringify({
            at: new Date().toISOString(), probe: name, url: url.slice(0, 180),
            status: r.statusCode, contentType: r.headers['content-type'], contentLength: cl,
          }) + '\n').catch(() => {});
        }
        if (name === 'video') {
          execFile(PB_FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,channels,sample_rate,duration', '-of', 'compact=p=0:nk=0', url], { timeout: 12000, windowsHide: true }, (_err, stdout) => {
            if (stdout && stdout.trim()) console.log(`[moment-audio] ${stdout.trim().replace(/\s+/g, ' ')}`);
          });
        }
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (e) => {
        if (DEBUG_LOGS) {
          fs.promises.appendFile(path.join(DATA_DIR, 'moment-debug.jsonl'), JSON.stringify({
            at: new Date().toISOString(), probe: name, status: 0, error: e.message,
          }) + '\n').catch(() => {});
        }
      });
      req.end();
    } catch { /* bo qua */ }
  }
}

async function handleMitm(req, res, host) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  let body = Buffer.alloc(0);
  try { body = await readStream(req); } catch { res.writeHead(400); return res.end(); }

  const jwtUid = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth']);
  if (jwtUid && (host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net')) {
    rememberStorageAuthHeaders(jwtUid, req.headers);
  }
  let rcUid = '';
  if (host === 'api.revenuecat.com') {
    const rm = String(req.url || '').match(/^\/v1\/subscribers\/([^/?#]+)/);
    if (rm && rm[1]) {
      try {
        const rawRc = decodeURIComponent(rm[1]);
        rcUid = rawRc.startsWith('$RCAnonymousID:') ? '' : rawRc;
      } catch { rcUid = ''; }
    }
  }
  const activeClientUid = jwtUid || rcUid || clientUidByIp.get(ip) || '';
  if (CAPTION_SYNC_SOURCE && !revokedUsers.size) await syncRevokedFromPrimary();
  const userRevoked = isUserRevoked({ uid: activeClientUid, ip });
  const dohMismatch = isMismatchedDoHIdentity(ip, jwtUid || rcUid || '');
  if (dohMismatch) {
    const dohId = dohIdentityByIp.get(ip);
    console.log(`[anti-cheat] blocked mismatched uid=${jwtUid || rcUid} using profile of @${dohId?.username || dohId?.uid || '?'} (${ip})`);
  }
  if (isAuthorized(ip) && !userRevoked && !dohMismatch) {
    if (jwtUid) registerGoldUser({ uid: jwtUid, ip });
    if (rcUid) registerGoldUser({ uid: rcUid, ip });
    if (activeClientUid) {
      recordActiveUser({ uid: activeClientUid, ip, source: host === 'api.revenuecat.com' ? 'revenuecat' : 'mitm' });
    }
  }
  let allowPatch = isAuthorized(ip) && !userRevoked && !dohMismatch;
  const clientPlan = resolveClientPlan({ uid: activeClientUid, ip });

  if (host === REALTIME_RC_HOST) return handleRealtimeRc(req, res, body, { uid: activeClientUid, ip });

  if (host === 'api.locketcamera.com' && (req.method === 'GET' || req.method === 'HEAD')) {
    const p = String(req.url || '').split('?')[0];
    if (p === '/lg-assets/ping.png') {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(PING_PNG_1X1.length),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-LG-MITM': '1',
      });
      return req.method === 'HEAD' ? res.end() : res.end(PING_PNG_1X1);
    }
    if (p.startsWith('/lg-assets/')) return serveLocalFile(req, res, PB_ASSETS_DIR, p.slice('/lg-assets/'.length));
    if (p.startsWith('/lg-out/')) return serveLocalFile(req, res, PB_OUT_DIR, p.slice('/lg-out/'.length));
  }

  const isBadgeHost = host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net';
  const isBadgeEndpoint = /(?:^|\/)(?:changeProfileInfo|changeProfileInfoV2|updateProfile|updateProfileInfo|updateUser|updateUserProfile|updateAccountInfo|changeAccountInfo|removeProfileBadge|setProfileBadge|setGoldBadge|setBadge|setUserBadge|updateBadge|updateProfileBadge|enableProfileBadge|disableProfileBadge|toggleProfileBadge)(\?|$)/i.test(req.url || '');
  const reqHint = isBadgeEndpoint ? readBadgeHint(body) : undefined;
  const shouldHandleBadge = isBadgeHost && req.method === 'POST' && allowPatch && (
    /(?:^|\/)(?:removeProfileBadge|setProfileBadge|setGoldBadge|setBadge|setUserBadge|updateBadge|updateProfileBadge|enableProfileBadge|disableProfileBadge|toggleProfileBadge)(\?|$)/i.test(req.url || '') ||
    (/(?:^|\/)(?:changeProfileInfo|changeProfileInfoV2|updateProfile|updateProfileInfo|updateUser|updateUserProfile|updateAccountInfo|changeAccountInfo)(\?|$)/i.test(req.url || '') && reqHint !== undefined)
  );
  if (shouldHandleBadge) {
    let hint = reqHint;
    if (/removeProfileBadge|disableProfileBadge/i.test(req.url || '')) hint = false;
    const on = hint !== undefined ? hint : true;
    const activeUid = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth']) || clientUidByIp.get(ip) || [...goldUids][goldUids.size - 1] || SELF_UID;
    setBadgeState(on, activeUid);
    // Luon chuyen tiep len api.locketcamera.com truoc de server Google tu ghi badge: "locket_gold" vao Firestore that!
    let up = null;
    try {
      const bHdr = { ...req.headers };
      delete bHdr['if-none-match'];
      delete bHdr['if-modified-since'];
      up = await forwardUpstream({ host, method: req.method, urlPath: req.url, headers: bHdr, body });
      console.log(`[badge-upstream] ${new Date().toLocaleTimeString()} ${req.url} -> HTTP ${up.status}: ${up.body.toString('utf8').slice(0, 260).replace(/\s+/g, ' ')}`);
    } catch (e) {
      console.log(`[badge-upstream] ${new Date().toLocaleTimeString()} ${req.url} err: ${e.message}`);
    }
    appendCappedJsonl(path.join(DATA_DIR, 'badge-debug.jsonl'),
      { at: new Date().toISOString(), path: req.url, uid: activeUid, reqBody: body.toString('utf8').slice(0, 2000), on, upStatus: up ? up.status : 0, upBody: up ? up.body.toString('utf8').slice(0, 500) : '' });

    let outJson = null;
    if (up && up.status >= 200 && up.status < 300) {
      try { outJson = JSON.parse(up.body.toString('utf8')); } catch { outJson = null; }
    }
    const upHasError = !outJson || typeof outJson !== 'object'
      || Boolean(outJson.error)
      || Boolean(outJson.result && (outJson.result.error || outJson.result.errors || (typeof outJson.result.status === 'number' && outJson.result.status >= 400)));
    const badge = on ? 'locket_gold' : null;
    const tier = on ? 'gold' : null;
    const data = {
      uid: activeUid,
      badge,
      badge_tier: tier,
      profile_badge: badge,
      profileBadge: badge,
      show_badge: on,
      profile_badge_enabled: on,
      profileBadgeEnabled: on,
      gold_badge_enabled: on,
      badge_enabled: on,
      is_gold: true,
      has_gold: true,
      gold: true,
      tier: 'gold',
      subscription_status: 'active',
      success: true,
    };
    let payload;
    if (upHasError) {
      payload = { data, result: { status: 200, data, ...data } };
    } else {
      payload = patchLocket(outJson, on, activeUid, true);
      if (!payload.result || typeof payload.result !== 'object') payload.result = {};
      if (!payload.result.data || typeof payload.result.data !== 'object') payload.result.data = { ...data };
      else Object.assign(payload.result.data, data);
      payload.result.status = 200;
    }
    const outBuf = Buffer.from(JSON.stringify(payload));
    stats.mitm++;
    stats.patched++;
    stats.last_mitm = { at: new Date().toISOString(), host, method: req.method, path: req.url, status: 200 };
    stats.last_patch = stats.last_mitm;
    console.log(`[badge] ${new Date().toLocaleTimeString()} toggle -> ${on ? 'ON' : 'OFF'} uid=${activeUid} (up=${up ? up.status : 0}) (${req.url})`);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(outBuf.length),
      'x-lg-patched': 'badge',
    });
    return res.end(outBuf);
  }

  // Chan auto-delete moment vua gui (app rollback ~6s sau postMomentV2).
  if (host === 'api.locketcamera.com' && req.method === 'POST' && /^\/deleteMomentV2(\?|$)/.test(req.url || '')) {
    const uid = guardMomentDelete(body);
    if (uid) {
      const out = Buffer.from(JSON.stringify({ result: { data: [uid] } }));
      if (DEBUG_LOGS) {
        fs.promises.appendFile(path.join(DATA_DIR, 'moment-debug.jsonl'), JSON.stringify({
          at: new Date().toISOString(), path: req.url, guard: 'blocked recent auto-delete', moment_uid: uid,
          ageMs: Date.now() - recentPosts.get(uid).at,
        }) + '\n').catch(() => {});
      }
      stats.mitm++;
      console.log(`[moment-guard] ${new Date().toLocaleTimeString()} chan xoa moment ${uid} (moi gui ${Math.round((Date.now() - recentPosts.get(uid).at) / 1000)}s truoc)`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(out.length) });
      return res.end(out);
    }
  }

  // AI Filter / Photobooth: chi xu ly local voi khung Photobooth/Frame cua minh;
  // filter Snapchat / AI goc cua Locket chuyen tiep len server that (neu server tu choi moi fallback local).
  if (allowPatch && clientPlan !== 'standard' && /(?:generateFilteredImage|photoboothMoment)/i.test(req.url || '')
      && (host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net')) {
    let reqFid = '';
    try {
      const rq = JSON.parse(body.toString('utf8'));
      const rd = rq && rq.data && typeof rq.data === 'object' ? rq.data : rq;
      reqFid = String((rd && (rd.filter_id || rd.prompt)) || '').trim();
    } catch { reqFid = ''; }
    const isOurFrame = Boolean(
      (reqFid && (PB_REAL.fourcut?.[reqFid] || PB_REAL.multicut?.[reqFid] || (PB_REAL.single && Object.prototype.hasOwnProperty.call(PB_REAL.single, reqFid)))) ||
      /^(?:frame_|pb_|photobooth|photoboot|khung_|cmt_locket|sinh_nh_t_|sticker_b_nh_)/i.test(reqFid) ||
      /photoboothMoment/i.test(req.url || '')
    );
    if (isOurFrame) return handlePhotoboothLocal(req, res, body, ip);
  }

  // RC realtime (stream day config moi): tra 503 ngay -> app quay ve BASE fetch (da patch).
  if (host === REALTIME_RC_HOST) {
    stats.mitm++;
    stats.last_mitm = { at: new Date().toISOString(), host, method: req.method, path: req.url, status: 503 };
    console.log(`[mitm] ${new Date().toLocaleTimeString()} ${host} ${req.method} ${req.url} -> 503 [blocked realtime rc]`);
    res.writeHead(503, { 'Content-Type': 'application/json', 'Content-Length': '2' });
    return res.end('{}');
  }

  let forwardBody = (host === 'api.locketcamera.com' && req.method === 'POST' && allowPatch && clientPlan !== 'standard')
    ? patchLocketRequest(req.url, body)
    : body;
  let attachedReqMedia = null;
  if (host === 'api.locketcamera.com' && req.method === 'POST' && allowPatch && clientPlan !== 'standard') {
    forwardBody = await enrichMusicOverlaysInBody(req.url, forwardBody, true);
    forwardBody = await applyAnimatedOverlayToMomentBody(req.url, forwardBody, req.headers, activeClientUid);
    attachedReqMedia = pendingPostMediaByBody.get(forwardBody) || null;
  }

  // Xoa header cache (ETag/If-None-Match) truoc khi goi upstream — giong deleteHeader.js cua Nightmarket.
  const fwdHeaders = { ...req.headers };
  if (host === 'api.revenuecat.com') {
    for (const k of ['x-revenuecat-etag', 'if-none-match', 'if-modified-since']) delete fwdHeaders[k];
  } else if (host === 'firebaseremoteconfig.googleapis.com') {
    for (const k of ['if-none-match', 'if-modified-since', 'x-goog-if-none-match']) delete fwdHeaders[k];
  } else if (host === 'api.locketcamera.com') {
    delete fwdHeaders['if-none-match'];
    delete fwdHeaders['if-modified-since'];
  }

  let up;
  try {
    up = await forwardUpstream({ host, method: req.method, urlPath: req.url, headers: fwdHeaders, body: forwardBody });
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    return res.end('upstream: ' + e.message);
  }

  // Neu official AI filter (Snapchat / face warp / stk_*) bi server tu choi (403/Gold required), fallback sang local neu co
  if (allowPatch && clientPlan !== 'standard' && /(?:generateFilteredImage|photoboothMoment)/i.test(req.url || '')
      && (host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net')) {
    let upOk = up.status >= 200 && up.status < 300;
    try {
      const uj = JSON.parse(up.body.toString('utf8'));
      const d = uj && (uj.result?.data || uj.result || uj.data || uj);
      const hasUrl = Boolean(d && (d.outputUrl || d.output_url || d.url || d.imageUrl || d.image_url));
      const hasErr = Boolean(uj && (uj.error || uj.result?.error || uj.result?.errors || (typeof uj.result?.status === 'number' && uj.result.status >= 400)));
      if (hasErr || !hasUrl) upOk = false;
    } catch { upOk = false; }
    if (!upOk) {
      console.log(`[filter-upstream-fallback] ${req.url} status=${up.status} -> local`);
      return handlePhotoboothLocal(req, res, body, ip);
    }
  }

  // Debug moment: ghi dong bo chi khi bat LOCKETGOLD_DEBUG=1; mac dinh chi giu guard + probe nhe.
  if (host === 'api.locketcamera.com' && /^\/(postMoment|deleteMoment|postMomentV2|postMomentV3|getMomentViews)/.test(req.url || '')) {
    if (DEBUG_LOGS) {
      const keyReq = {};
      for (const [k, v] of Object.entries(fwdHeaders)) {
        if (/upgrade|connection|accept|content-type|user-agent|x-|if-/i.test(k)) keyReq[k] = v;
      }
      appendCappedJsonl(path.join(DATA_DIR, 'moment-debug.jsonl'), {
        at: new Date().toISOString(), path: req.url, status: up.status,
        reqHeaders: keyReq,
        resHeaders: up.headers,
        reqBody: body.toString('utf8').slice(0, 6000),
        resBody: up.body.toString('utf8').slice(0, 4000),
      });
    }
    if (/^\/postMoment/.test(req.url || '')) {
      rememberPostedMoment(up.body);
      if (DEBUG_LOGS) probeMomentMedia(up.body);
      if (up.status >= 200 && up.status < 300) {
        const uk = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth']) || clientUidByIp.get(ip) || ip || 'anon';
        let cleared = 0;
        for (const k of [...pbSessions.keys()]) {
          if (k.startsWith(uk + ':')) { pbSessions.delete(k); cleared++; }
        }
        if (cleared) savePbSessions();
      }
    }
  }

  recordSample(host, req.method, req.url, up.status, up.body, fwdHeaders, up.headers);

  // Debug API chi ghi disk khi LOCKETGOLD_DEBUG=1 de N nguoi dung khong nghen I/O.
  if (DEBUG_LOGS && host === 'api.locketcamera.com') {
    try {
      if (fwdHeaders.authorization) {
        appendCappedJsonl(path.join(DATA_DIR, 'auth-tokens.jsonl'), {
          at: new Date().toISOString(), path: req.url, authorization: fwdHeaders.authorization,
          appcheck: fwdHeaders['x-firebase-appcheck'] || null,
        });
      }
      if (/^\/(getGroupsState|getLatestMomentV2|fetchUserV2|getUser|changeProfileInfo|setProfileBadge|removeProfileBadge|getMomentOverlayData|getFilters)/.test(req.url || '')) {
        appendCappedJsonl(path.join(DATA_DIR, 'locket-api-debug.jsonl'), {
          at: new Date().toISOString(), path: req.url, status: up.status,
          reqBody: body.toString('utf8').slice(0, 3000),
          resBody: up.body.toString('utf8').slice(0, 32000),
        });
      }
    } catch { /* bo qua */ }
  }
  if (host === 'api.locketcamera.com' && /^\/getMomentOverlayData/i.test(req.url || '')) {
    console.log(`[overlayData-raw] status=${up.status} req=${body.toString('utf8').slice(0, 200)} resLen=${up.body.length}`);
  }

  const outHeaders = { ...up.headers };
  for (const k of ['content-encoding', 'transfer-encoding', 'content-length', 'connection', 'alt-svc']) delete outHeaders[k];

  let outBody = up.body;
  stats.mitm++;
  stats.last_mitm = { at: new Date().toISOString(), host, method: req.method, path: req.url, status: up.status };
  let flag = '';
  const callerUid = extractUidFromAuthHeader(req.headers.authorization || req.headers['x-firebase-auth']) || clientUidByIp.get(ip) || null;
  if (host === 'api.locketcamera.com' && callerUid && /(?:getAccountInfo|fetchUserV2|getUser|changeProfileInfo)/i.test(req.url || '')) {
    try {
      const uj = JSON.parse(outBody.toString('utf8'));
      const ud = uj?.result?.data || uj?.data || uj?.result || uj;
      const uObj = ud && typeof ud === 'object' ? (ud.user && typeof ud.user === 'object' ? ud.user : ud) : null;
      const gotUid = String(uObj?.uid || uObj?.user_uid || '').trim();
      const gotUname = String(uObj?.username || '').trim();
      if (gotUname && (!gotUid || gotUid === callerUid)) {
        if (isMismatchedDoHIdentity(ip, gotUid || callerUid, gotUname)) {
          allowPatch = false;
          console.log(`[anti-cheat] blocked mismatched @${gotUname} on ${ip}`);
        } else {
          registerGoldUser({ uid: callerUid, username: gotUname, ip });
          recordActiveUser({ uid: callerUid, username: gotUname, ip, source: 'locket' });
        }
      }
    } catch { /* bo qua */ }
  }
  if (allowPatch) {
    if (GIST_ID && GIST_TOKEN && !gistLoadedOnce && (host === 'firebaseremoteconfig.googleapis.com' || /^\/getMomentOverlayData/i.test(req.url || ''))) {
      await loadStateFromGist();
    } else if (CAPTION_SYNC_SOURCE && (host === 'firebaseremoteconfig.googleapis.com' || /^\/getMomentOverlayData/i.test(req.url || ''))) {
      const noLocalCaptions = !customCaptions.items.length && !Object.keys(customCaptions.overrides).length && !(customCaptions.hiddenIds && customCaptions.hiddenIds.length) && !customCaptions.onlyCustom;
      if (noLocalCaptions) await syncCustomCaptionsFromPrimary();
    }
    const patched = patchResponse(host, req.method, req.url, outBody, body, callerUid, clientPlan);
    if (host === 'api.revenuecat.com' || /^\/getFilters(\?|$)/i.test(req.url || '')) {
      for (const k of ['etag', 'x-revenuecat-etag', 'x-signature', 'x-rc-subscriber-source', 'cache-control', 'expires']) delete outHeaders[k];
      outHeaders['cache-control'] = 'no-store';
    } else if (host === 'firebaseremoteconfig.googleapis.com' || /^\/getMomentOverlayData(\?|$)/i.test(req.url || '')) {
      for (const k of ['etag', 'cache-control', 'expires', 'pragma']) delete outHeaders[k];
      outHeaders['cache-control'] = 'no-store';
    }
    if (patched) {
      outBody = patched;
      outHeaders['x-lg-patched'] = host === 'api.revenuecat.com' ? 'gold'
        : host === 'firebaseremoteconfig.googleapis.com' ? 'config'
        : (/^\/getMomentOverlayData/i.test(req.url || '') ? 'overlays' : 'badge');
      stats.patched++;
      stats.last_patch = stats.last_mitm;
      flag = ' [PATCHED]';
    }
    if (host === 'api.locketcamera.com' && req.method === 'POST' && clientPlan !== 'standard') {
      const animReinforced = reinforceAnimatedMomentsInResponse(req.url, outBody, attachedReqMedia);
      if (animReinforced !== outBody) {
        outBody = animReinforced;
        if (!flag) flag = ' [ANIM]';
      }
      const musicPatched = await enrichMusicOverlaysInBody(req.url, outBody, false);
      if (musicPatched !== outBody) {
        outBody = musicPatched;
        if (!flag) flag = ' [MUSIC]';
      }
    }
  } else if (userRevoked) {
    // Ep app Locket & RevenueCat ghi de cache ve trang thai FREE (mat logo/badge Gold ngay lap tuc)
    if (host === 'api.revenuecat.com' && /^\/v1\/subscribers\/[^/?#]+(\?|$)/.test(req.url || '')) {
      try {
        const rj = JSON.parse(outBody.toString('utf8'));
        if (rj && rj.subscriber && typeof rj.subscriber === 'object') {
          rj.subscriber.entitlements = {};
          rj.subscriber.subscriptions = {};
          rj.subscriber.non_subscriptions = {};
          outBody = Buffer.from(JSON.stringify(rj));
        }
      } catch { /* bo qua */ }
    } else if ((host === 'api.locketcamera.com' || host === 'us-central1-locket-4252a.cloudfunctions.net') && /(?:getAccountInfo|getAccountInfoV2|fetchAccount|fetchUserV2|getUser|getUserV2|changeProfileInfo|getLatestMomentV2|getMomentsV2|getGroupsState)/i.test(req.url || '')) {
      try {
        const lj = JSON.parse(outBody.toString('utf8'));
        const isSelfEndpoint = /(?:getAccountInfo|getAccountInfoV2|fetchAccount|getUser|changeProfileInfo)/i.test(req.url || '');
        const patchedFree = stripLocketGold(lj, callerUid, isSelfEndpoint);
        if (patchedFree) outBody = Buffer.from(JSON.stringify(patchedFree));
      } catch { /* bo qua */ }
    } else if (host === 'firebaseremoteconfig.googleapis.com') {
      try {
        const rcf = JSON.parse(outBody.toString('utf8'));
        if (rcf && typeof rcf === 'object') {
          rcf.state = 'UPDATE';
          rcf.vip = false;
          rcf.is_gold = false;
          rcf.enable_gold = false;
          if (rcf.entries && typeof rcf.entries === 'object') {
            for (const k of ['vip', 'is_gold', 'enable_gold', 'gold_enabled', 'locket_gold_enabled', 'show_gold_badge']) {
              if (k in rcf.entries) rcf.entries[k] = 'false';
            }
          }
          rcf.templateVersion = String(Date.now());
          outBody = Buffer.from(JSON.stringify(rcf));
        }
      } catch { /* bo qua */ }
    }
    for (const k of ['etag', 'x-revenuecat-etag', 'x-signature', 'x-rc-subscriber-source', 'cache-control', 'expires']) delete outHeaders[k];
    outHeaders['cache-control'] = 'no-store';
    flag = ' [REVOKED]';
  } else {
    flag = ' [not authorized]';
  }
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const outCt = String(outHeaders['content-type'] || '');
  if (outBody.length >= 2048 && /\bgzip\b/i.test(acceptEnc) && /json|text|javascript|xml/i.test(outCt)) {
    try {
      outBody = await new Promise((resolve, reject) => zlib.gzip(outBody, { level: 6 }, (err, gz) => (err ? reject(err) : resolve(gz))));
      outHeaders['content-encoding'] = 'gzip';
    } catch { /* fallback raw */ }
  }
  if (!/^\/(getMomentViews|markMomentAsViewed)/i.test(req.url || '')) {
    console.log(`[mitm] ${new Date().toLocaleTimeString()} ${host} ${req.method} ${req.url} -> ${up.status}${flag}`);
  }
  outHeaders['content-length'] = String(outBody.length);
  res.writeHead(up.status, outHeaders);
  res.end(outBody);
}

// ===================== MOBILECONFIG =====================
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const uuid = () => crypto.randomUUID().toUpperCase();

function buildProfile(token, username) {
  const c = ensureCA();
  const caB64 = c.der.toString('base64');
  const dohUrl = `https://${DOH_HOST}/dns-query/${token}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key><string>locketgold-ca.cer</string>
      <key>PayloadContent</key><data>${caB64}</data>
      <key>PayloadDescription</key><string>Root CA tin cay cho LocketGold</string>
      <key>PayloadDisplayName</key><string>LocketGold Root CA</string>
      <key>PayloadIdentifier</key><string>vn.locketgold.ca</string>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>${xmlEsc(dohUrl)}</string>
        <key>ServerAddresses</key><array><string>${xmlEsc(getIp())}</string></array>
      </dict>
      <key>OnDemandRules</key>
      <array><dict><key>Action</key><string>Connect</string></dict></array>
      <key>PayloadDescription</key><string>DNS dinh tuyen API Locket qua LocketGold</string>
      <key>PayloadDisplayName</key><string>LocketGold DNS</string>
      <key>PayloadIdentifier</key><string>vn.locketgold.dns.${xmlEsc(token.slice(0, 16))}</string>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key><string>Ho so cau hinh LocketGold cho @${xmlEsc(username)}</string>
  <key>PayloadDisplayName</key><string>LocketGold DNS</string>
  <key>PayloadIdentifier</key><string>vn.locketgold.profile.${xmlEsc(token.slice(0, 16))}</string>
  <key>PayloadOrganization</key><string>LocketGold</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuid()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
}

// ===================== IP DETECTION =====================
let IP_OVERRIDE = null;
function getIp() { return IP_OVERRIDE || '127.0.0.1'; }

function lanIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) {
        const isVirtual = /radmin|vmware|virtualbox|vbox|wsl|hyper-v|vethernet|tailscale|zerotier|hamachi|tun|tap/i.test(name) || /^26\./.test(i.address);
        const prio = isVirtual ? 3 : (/^192\.168\./.test(i.address) ? 0 : (/^10\./.test(i.address) ? 1 : 2));
        out.push({ ip: i.address, prio });
      }
    }
  }
  out.sort((a, b) => a.prio - b.prio);
  return out.map((x) => x.ip);
}

async function detectIp() {
  if (arg('ip')) return arg('ip');
  const locals = lanIps();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch('https://api.ipify.org', { signal: ctrl.signal });
    clearTimeout(t);
    const pub = (await r.text()).trim();
    if (/^\d+\.\d+\.\d+\.\d+$/.test(pub) && locals.includes(pub)) return pub; // VPS
  } catch { /* offline */ }
  return locals[0] || '127.0.0.1';
}

// ===================== CONTROL UI =====================
const page = (ip, webPort) => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LocketGold Auto</title>
<style>
body{margin:0;background:#090d14;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:28px 16px}
.wrap{max-width:560px;margin:0 auto}
h1{font-size:26px;font-weight:900;margin:0 0 6px}
.gold{color:#f5bd29}
p{color:#94a3b8;font-size:13.5px;line-height:1.6}
.card{background:#111722;border:1px solid #1e2838;border-radius:18px;padding:22px;margin-top:18px}
input{width:100%;box-sizing:border-box;height:46px;border-radius:10px;border:1px solid #1e2838;background:rgba(255,255,255,.03);color:#fff;padding:0 14px;font-size:14px;outline:none}
input:focus{border-color:#f5bd29}
button{width:100%;height:46px;margin-top:12px;border-radius:10px;border:none;background:#f5bd29;color:#000;font-weight:800;font-size:14px;cursor:pointer}
button:disabled{opacity:.6}
a.btn{display:flex;align-items:center;justify-content:center;height:46px;margin-top:12px;border-radius:10px;background:#10b981;color:#fff;font-weight:800;font-size:14px;text-decoration:none}
.steps{background:rgba(245,189,41,.06);border:1px solid rgba(245,189,41,.25);border-radius:12px;padding:14px 16px;margin-top:16px;font-size:12.5px;color:#cbd5e1;line-height:1.6}
.steps b{color:#f5bd29}
.ok{color:#34d399;font-weight:700;font-size:13px;margin-top:10px}
.err{color:#f87171;font-weight:700;font-size:13px;margin-top:10px}
code{background:#1e2838;padding:2px 6px;border-radius:4px;font-size:12px}
</style></head><body><div class="wrap">
<h1>Locket<span class="gold">Gold</span> Auto</h1>
<p>May chu: <code>${xmlEsc(ip)}</code> · Control: <code>:${webPort}</code>. Nhap Username Locket de lay ho so DNS.</p>
<div class="card">
  <input id="u" placeholder="Nhập @username Locket" autocomplete="off" onkeydown="if(event.key==='Enter')go()">
  <button id="b" onclick="go()">TẢI HỒ SƠ & LÊN LOCKET GOLD VĨNH VIỄN</button>
  <div id="out"></div>
  <div class="steps">
    <b>1.</b> Nhập Username → bấm tải hồ sơ bằng <b>Safari</b> trên iPhone → chọn <b>Cho phép</b>.<br>
    <b>2.</b> Cài đặt → <b>Đã tải về hồ sơ</b> → <b>Cài đặt</b>.<br>
    <b>3.</b> Cài đặt chung → Giới thiệu → <b>Cài đặt tin cậy chứng nhận</b> → bật <b>LocketGold Root CA</b>.<br>
    <b>4.</b> Mở lại app <b>Locket</b> → tự kích hoạt Gold vĩnh viễn + Huy hiệu Gold + Photobooth + Ghi âm.
  </div>
</div>
<script>
async function go(){
  const u=document.getElementById('u').value.trim().replace(/^@/,'');
  const b=document.getElementById('b'), out=document.getElementById('out');
  if(!u){ out.innerHTML='<div class="err">Vui lòng nhập username Locket.</div>'; return; }
  b.disabled=true; b.textContent='Đang tạo hồ sơ cho @'+u+'...'; out.innerHTML='';
  try{
    const r=await fetch('/api/profile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u})});
    const d=await r.json();
    if(!d.success){ out.innerHTML='<div class="err">'+(d.msg||'Lỗi')+'</div>'; return; }
    const av=d.avatar?'<img src="'+d.avatar+'" style="width:40px;height:40px;border-radius:50%;object-fit:cover;border:2px solid #f5bd29;vertical-align:middle;margin-right:10px">':'';
    out.innerHTML='<div class="ok" style="display:flex;align-items:center">'+av+'<div>✓ Đã tạo hồ sơ cho <b>@'+d.username+'</b>'+(d.uid?'<br><span style="font-size:11px;color:#94a3b8">UID: '+d.uid+'</span>':'')+'</div></div>'+
      '<a class="btn" href="'+d.profile_url+'">⇩ TẢI HỒ SƠ DNS GOLD (.mobileconfig)</a>';
    window.location.href=d.profile_url;
  }catch(e){ out.innerHTML='<div class="err">Lỗi kết nối.</div>'; }
  finally{ b.disabled=false; b.textContent='TẢI HỒ SƠ & LÊN LOCKET GOLD VĨNH VIỄN'; }
}
</script></div></body></html>`;

async function lookupLocket(username) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 7000);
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

let ACTIVE_TLS_PORT = 443;

function deriveVlessUuid(caDer) {
  const envId = String(process.env.LOCKETGOLD_VLESS_UUID || '').trim().toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(envId)) {
    return { uuid: envId, bytes: Buffer.from(envId.replace(/-/g, ''), 'hex') };
  }
  const h = crypto.createHash('sha256').update('lg-vless-uuid:').update(caDer).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return {
    uuid: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`,
    bytes: b,
  };
}

function parseVlessHeader(buf, expectedUuidBytes) {
  if (!buf || buf.length < 22) return { incomplete: true };
  if (buf[0] !== 0x00) throw new Error('vless-bad-version');
  const uuidBytes = buf.subarray(1, 17);
  if (!crypto.timingSafeEqual(uuidBytes, expectedUuidBytes)) throw new Error('vless-unauthorized');
  const addonsLen = buf[17];
  const cmdOff = 18 + addonsLen;
  if (buf.length < cmdOff + 4) return { incomplete: true };
  const cmd = buf[cmdOff];
  if (cmd !== 0x01) throw new Error('vless-tcp-only');
  const port = buf.readUInt16BE(cmdOff + 1);
  const atyp = buf[cmdOff + 3];
  let host = '';
  let bodyOff = cmdOff + 4;
  if (atyp === 1) {
    if (buf.length < bodyOff + 4) return { incomplete: true };
    host = `${buf[bodyOff]}.${buf[bodyOff + 1]}.${buf[bodyOff + 2]}.${buf[bodyOff + 3]}`;
    bodyOff += 4;
  } else if (atyp === 2) {
    if (buf.length < bodyOff + 1) return { incomplete: true };
    const dlen = buf[bodyOff];
    if (buf.length < bodyOff + 1 + dlen) return { incomplete: true };
    host = buf.subarray(bodyOff + 1, bodyOff + 1 + dlen).toString('utf8').toLowerCase();
    bodyOff += 1 + dlen;
  } else if (atyp === 3) {
    if (buf.length < bodyOff + 16) return { incomplete: true };
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(bodyOff + i).toString(16));
    host = parts.join(':');
    bodyOff += 16;
  } else {
    throw new Error('vless-bad-atyp');
  }
  return { incomplete: false, host, port, payloadRest: buf.subarray(bodyOff) };
}

function encodeWsFrame(opcode, payload = Buffer.alloc(0)) {
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return len ? Buffer.concat([hdr, payload]) : hdr;
}

const VLESS_WS_PATHS = new Set(['/lg-ws', '/ws', '/vless']);

function isVlessWsPath(rawUrl) {
  try {
    return VLESS_WS_PATHS.has(new URL(rawUrl || '/', 'http://localhost').pathname);
  } catch {
    return false;
  }
}

function handleVlessWsUpgrade(req, socket, head, getMitmPort) {
  try {
    if (!isVlessWsPath(req.url)) {
      try { socket.destroy(); } catch { /* bo qua */ }
      return;
    }
    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* bo qua */ }
      return;
    }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.setNoDelay(true);
    if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, 15000);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const expectedUuid = deriveVlessUuid(ensureCA().der).bytes;
    let wsBuf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let vlessBuf = Buffer.alloc(0);
    let up = null;
    let upConnected = false;
    const pendingUpWrites = [];
    let closed = false;

    const closeBoth = (sendCloseFrame = false) => {
      if (closed) return;
      closed = true;
      if (up) { try { up.destroy(); } catch { /* bo qua */ } }
      if (sendCloseFrame && !socket.destroyed) {
        try { socket.end(encodeWsFrame(0x8)); } catch { try { socket.destroy(); } catch { /* bo qua */ } }
      } else {
        try { socket.destroy(); } catch { /* bo qua */ }
      }
    };

    const writeUpstream = (chunk) => {
      if (!chunk || !chunk.length || !up || up.destroyed) return;
      if (!upConnected) {
        pendingUpWrites.push(chunk);
        return;
      }
      const ok = up.write(chunk);
      if (!ok && !socket.destroyed) socket.pause();
    };

    const handlePayload = (payload) => {
      if (closed || !payload || !payload.length) return;
      if (up) return writeUpstream(payload);
      vlessBuf = vlessBuf.length ? Buffer.concat([vlessBuf, payload]) : payload;
      let parsed;
      try {
        parsed = parseVlessHeader(vlessBuf, expectedUuid);
      } catch {
        return closeBoth(true);
      }
      if (parsed.incomplete) return;

      const cleanHost = String(parsed.host || '').toLowerCase();
      // Chi cho phep port 443 va dung cac domain Locket/Firebase (chong SSRF va chong dung server lam VPN chung).
      const allowed = parsed.port === 443 && (INTERCEPT.has(cleanHost) || cleanHost === FIRESTORE_HOST);
      if (!allowed) return closeBoth(true);

      const targetHost = INTERCEPT.has(cleanHost) || cleanHost === FIRESTORE_HOST ? '127.0.0.1' : cleanHost;
      const targetPort = targetHost === '127.0.0.1' ? getMitmPort() : parsed.port;
      vlessBuf = Buffer.alloc(0);
      if (parsed.payloadRest && parsed.payloadRest.length) pendingUpWrites.push(parsed.payloadRest);

      up = net.connect({ host: targetHost, port: targetPort });
      up.setNoDelay(true);
      up.on('connect', () => {
        if (closed) { try { up.destroy(); } catch { /* bo qua */ } return; }
        upConnected = true;
        up.setNoDelay(true);
        if (typeof up.setKeepAlive === 'function') up.setKeepAlive(true, 15000);
        try {
          const okAck = socket.write(encodeWsFrame(0x2, Buffer.from([0x00, 0x00])));
          if (!okAck) up.pause();
        } catch {
          return closeBoth(false);
        }
        while (pendingUpWrites.length && !up.destroyed) {
          const c = pendingUpWrites.shift();
          if (!up.write(c) && !socket.destroyed) socket.pause();
        }
      });
      up.on('drain', () => { if (!closed && !socket.destroyed) socket.resume(); });
      up.on('data', (chunk) => {
        if (closed || socket.destroyed) return;
        try {
          const ok = socket.write(encodeWsFrame(0x2, chunk));
          if (!ok && up && !up.destroyed) up.pause();
        } catch {
          closeBoth(false);
        }
      });
      up.on('end', () => closeBoth(true));
      up.on('error', () => closeBoth(true));
      up.on('close', () => closeBoth(false));
    };

    const drainWs = () => {
      let pos = 0;
      while (!closed && wsBuf.length - pos >= 2) {
        const b0 = wsBuf[pos];
        const b1 = wsBuf[pos + 1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = pos + 2;
        if (len === 126) {
          if (wsBuf.length < off + 2) break;
          len = wsBuf.readUInt16BE(off);
          off += 2;
        } else if (len === 127) {
          if (wsBuf.length < off + 8) break;
          const hi = wsBuf.readUInt32BE(off);
          const lo = wsBuf.readUInt32BE(off + 4);
          if (hi > 0 || lo > 16 * 1024 * 1024) return closeBoth(true);
          len = lo;
          off += 8;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (wsBuf.length < need) break;
        let maskKey = null;
        if (masked) {
          maskKey = wsBuf.subarray(off, off + 4);
          off += 4;
        }
        const slice = wsBuf.subarray(off, off + len);
        pos = off + len;
        const payload = masked ? Buffer.from(slice) : slice;
        if (maskKey) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
        }
        if (opcode === 0x8) { wsBuf = Buffer.alloc(0); return closeBoth(true); }
        if (opcode === 0x9) {
          try { socket.write(encodeWsFrame(0xa, payload)); } catch { return closeBoth(false); }
          continue;
        }
        if (opcode === 0xa) continue;
        if (opcode === 0x0 || opcode === 0x1 || opcode === 0x2) handlePayload(payload);
      }
      if (pos > 0) wsBuf = pos >= wsBuf.length ? Buffer.alloc(0) : Buffer.from(wsBuf.subarray(pos));
    };

    socket.on('drain', () => { if (!closed && up && !up.destroyed) up.resume(); });
    socket.on('data', (chunk) => {
      if (closed) return;
      wsBuf = wsBuf.length ? Buffer.concat([wsBuf, chunk]) : chunk;
      drainWs();
    });
    socket.on('end', () => closeBoth(false));
    socket.on('error', () => closeBoth(false));
    socket.on('close', () => closeBoth(false));
    if (wsBuf.length) setImmediate(drainWs);
  } catch {
    try { socket.destroy(); } catch { /* bo qua */ }
  }
}

function attachVlessWsBridge(webServer, getMitmPort) {
  webServer.on('upgrade', (req, socket, head) => {
    handleVlessWsUpgrade(req, socket, head, getMitmPort);
  });
}

function startWeb(webPort) {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const ip = getIp();

      if ((req.method === 'GET' || req.method === 'HEAD') && (u.pathname === '/health' || u.pathname === '/healthz' || u.pathname === '/ping')) {
        const body = JSON.stringify({ ok: true, app: process.env.FLY_APP_NAME || 'locketgold', uptime_s: Math.round(process.uptime()), at: new Date().toISOString() });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' });
        return req.method === 'HEAD' ? res.end() : res.end(body);
      }

      if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(page(ip, webPort));
      }

      if (req.method === 'POST' && u.pathname === '/api/profile') {
        const body = JSON.parse((await readStream(req)).toString('utf8') || '{}');
        const username = String(body.username || '').trim().replace(/^@/, '');
        if (!/^[A-Za-z0-9._]{2,30}$/.test(username)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, msg: 'Username không hợp lệ (2-30 ký tự A-Z, 0-9, ., _).' }));
        }
        const found = await lookupLocket(username);
        const token = crypto.randomBytes(24).toString('hex');
        profiles[token] = { username, uid: found.uid, avatar: found.avatar, created_at: Date.now() };
        registerGoldUser({ uid: found.uid, username });
        saveProfiles();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          success: true,
          username,
          uid: found.uid,
          avatar: found.avatar,
          token,
          profile_url: `http://${ip}:${webPort}/profile/${token}.mobileconfig`,
        }));
      }

      if (req.method === 'GET' && u.pathname === '/profile' && u.searchParams.get('u')) {
        const username = String(u.searchParams.get('u') || '').trim().replace(/^@/, '');
        if (!/^[A-Za-z0-9._]{2,30}$/.test(username)) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('invalid username');
        }
        const found = await lookupLocket(username);
        const token = crypto.randomBytes(24).toString('hex');
        profiles[token] = { username, uid: found.uid, avatar: found.avatar, created_at: Date.now() };
        registerGoldUser({ uid: found.uid, username });
        saveProfiles();
        const xml = buildProfile(token, username);
        res.writeHead(200, {
          'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
          'Content-Disposition': `attachment; filename="LocketGold-${username}.mobileconfig"`,
          'Cache-Control': 'no-store',
        });
        return res.end(xml);
      }

      if (req.method === 'GET' && u.pathname.startsWith('/profile/') && u.pathname.endsWith('.mobileconfig')) {
        const token = decodeURIComponent(u.pathname.slice('/profile/'.length, -'.mobileconfig'.length));
        const p = profiles[token] || verifyStatelessToken(token);
        if (!p) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
        const xml = buildProfile(token, p.username);
        res.writeHead(200, {
          'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
          'Content-Disposition': `attachment; filename="LocketGold-${p.username}.mobileconfig"`,
          'Cache-Control': 'no-store',
        });
        return res.end(xml);
      }

      if (req.method === 'GET' && u.pathname === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          ip,
          doh_host: DOH_HOST,
          vless_ws: '/lg-ws',
          tls_port: ACTIVE_TLS_PORT,
          web_port: webPort,
          profiles: Object.keys(profiles).length,
          authorized_clients: [...authorized.entries()].filter(([, exp]) => exp > Date.now()).map(([k]) => k),
          patch: patchFlags(),
          stats,
        }));
      }

      if (u.pathname.startsWith('/api/admin/')) {
        const admHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
        if (!verifyAdminApiAuth(req)) {
          res.writeHead(401, admHeaders);
          return res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        }
        if (req.method === 'GET' && u.pathname === '/api/admin/users') {
          cleanTrackedUsersMap();
          const nowTs = Date.now();
          const users = [...trackedUsers.values()]
            .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')))
            .map((x) => {
              const uname = String(x.username || '').toLowerCase();
              const resolvedPlan =
                (uname && (userPlans.get(`user:${uname}`) || userPlans.get(uname))) ||
                (x.uid && (userPlans.get(`uid:${x.uid}`) || userPlans.get(x.uid))) ||
                (x.ip && (userPlans.get(`ip:${x.ip}`) || userPlans.get(x.ip))) ||
                x.plan ||
                'full';
              const lastMs = x.lastSeen ? Date.parse(x.lastSeen) : 0;
              return {
                ...x,
                plan: resolvedPlan,
                lastSeenMsAgo: lastMs > 0 ? Math.max(0, nowTs - lastMs) : 9999999,
                revoked: isUserRevoked({ uid: x.uid, username: x.username, ip: x.ip }),
              };
            });
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({
            ok: true,
            users,
            userPlans: Object.fromEntries(userPlans),
            revoked: [...revokedUsers.values()],
            stats,
            gist: { hasId: Boolean(GIST_ID), hasToken: Boolean(GIST_TOKEN), lastSaveAt: gistLastSaveAt, lastErr: gistLastErr },
          }));
        }
        if (req.method === 'GET' && u.pathname === '/api/admin/revoked-check') {
          const rev = isUserRevoked({
            uid: u.searchParams.get('uid') || '',
            username: u.searchParams.get('username') || '',
            ip: u.searchParams.get('ip') || '',
          });
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, revoked: rev }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/track') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const cleanTrackIp = String(body.ip || '').replace(/^::ffff:/, '').trim();
          const cleanTrackUid = String(body.uid || '').trim();
          if (cleanTrackUid && cleanTrackIp) setCappedMap(clientUidByIp, cleanTrackIp, cleanTrackUid, 2000);
          if ((body.source === 'doh' || body.source === 'profile') && cleanTrackIp) {
            setDohIdentity(cleanTrackIp, cleanTrackUid, body.username);
          }
          if (!body.revoked && !isUserRevoked({ uid: cleanTrackUid, username: body.username, ip: cleanTrackIp })) {
            registerGoldUser({ uid: cleanTrackUid, username: body.username, ip: cleanTrackIp });
            recordActiveUser({ uid: cleanTrackUid, username: body.username, ip: cleanTrackIp, source: body.source || 'profile', plan: body.plan });
          }
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/revoke') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const entry = revokeTarget(body);
          if (!entry) {
            res.writeHead(400, admHeaders);
            return res.end(JSON.stringify({ ok: false, error: 'Thiếu uid, username hoặc ip' }));
          }
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, entry, revoked: [...revokedUsers.values()] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/restore') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const removed = restoreTarget(body);
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, removed, revoked: [...revokedUsers.values()] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/delete-user') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const cleanKey = String(body.key || '').trim();
          const cleanUid = String(body.uid || '').trim();
          const cleanU = String(body.username || '').trim().replace(/^@/, '').toLowerCase();
          const cleanIp = String(body.ip || '').replace(/^::ffff:/, '').trim();
          let deleted = 0;
          for (const [k, uItem] of [...trackedUsers.entries()]) {
            if ((cleanKey && k === cleanKey)
                || (cleanUid && uItem.uid === cleanUid)
                || (cleanU && uItem.username === cleanU)
                || (cleanIp && uItem.ip === cleanIp)) {
              trackedUsers.delete(k);
              deleted++;
            }
          }
          for (const pk of [cleanKey, cleanUid, cleanU, cleanIp, cleanUid ? `uid:${cleanUid}` : '', cleanU ? `user:${cleanU}` : '', cleanIp ? `ip:${cleanIp}` : ''].filter(Boolean)) {
            userPlans.delete(pk);
          }
          restoreTarget(body);
          if (deleted) scheduleGistSave();
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, deleted, revoked: [...revokedUsers.values()] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/revoked-replace') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          revokedUsers.clear();
          for (const item of (Array.isArray(body.revoked) ? body.revoked : [])) {
            const clean = normalizeRevokedEntry(item);
            if (clean) revokedUsers.set(clean.id, clean);
          }
          saveRevokedUsers();
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, revoked: [...revokedUsers.values()] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/admin/user-plan') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const rawTargetOrig = String(body.target || body.username || body.uid || body.ip || '').trim().replace(/^@/, '');
          const rawTarget = rawTargetOrig.toLowerCase();
          const plan = body.plan === 'standard' ? 'standard' : 'full';
          if (!rawTarget) {
            res.writeHead(400, admHeaders);
            return res.end(JSON.stringify({ ok: false, error: 'Missing target' }));
          }
          setCappedMap(userPlans, rawTargetOrig, plan, 2000);
          setCappedMap(userPlans, rawTarget, plan, 2000);
          if (/^[a-z0-9._-]{2,64}$/i.test(rawTargetOrig) && !rawTargetOrig.includes(':')) {
            setCappedMap(userPlans, `user:${rawTarget}`, plan, 2000);
            setCappedMap(userPlans, `uid:${rawTargetOrig}`, plan, 2000);
            setCappedMap(userPlans, `uid:${rawTarget}`, plan, 2000);
          }
          for (const item of trackedUsers.values()) {
            if (String(item.username || '').toLowerCase() === rawTarget || String(item.uid || '').toLowerCase() === rawTarget || item.ip === rawTarget) {
              item.plan = plan;
              if (item.username) setCappedMap(userPlans, `user:${String(item.username).toLowerCase()}`, plan, 2000);
              if (item.uid) {
                setCappedMap(userPlans, `uid:${item.uid}`, plan, 2000);
                setCappedMap(userPlans, item.uid, plan, 2000);
              }
              if (item.ip) setCappedMap(userPlans, `ip:${item.ip}`, plan, 2000);
            }
          }
          RC_TARGET_VERSION = String(Date.now());
          patchedResCache.clear();
          pushRealtimeRcInvalidation();
          scheduleGistSave();
          res.writeHead(200, admHeaders);
          return res.end(JSON.stringify({ ok: true, target: rawTarget, plan }));
        }
        res.writeHead(404, admHeaders);
        return res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      }

      if (u.pathname === '/api/custom-captions') {
        const corsHeaders = {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Cache-Control': 'no-store',
        };
        if (req.method === 'OPTIONS') {
          res.writeHead(204, corsHeaders);
          return res.end();
        }
        if (req.method === 'GET') {
          if (GIST_ID && GIST_TOKEN && !gistLoadedOnce) await loadStateFromGist();
          res.writeHead(200, corsHeaders);
          return res.end(JSON.stringify(customCaptionsResponseObj()));
        }
        if (req.method === 'POST') {
          let body = {};
          try { body = JSON.parse((await readStream(req)).toString('utf8') || '{}'); } catch { body = {}; }
          const action = String(body.action || (body.items || body.overrides ? 'replace_all' : 'upsert'));
          if (action !== 'replace_all' && GIST_ID && GIST_TOKEN && !gistLoadedOnce) {
            await loadStateFromGist(true);
          }
          if (action === 'replace_all') {
            const nextItems = [];
            for (const it of (Array.isArray(body.items) ? body.items : [])) {
              const clean = sanitizeCustomCaption(it);
              if (clean) nextItems.push(clean);
              if (nextItems.length >= 120) break;
            }
            const nextOv = {};
            for (const [k, v] of Object.entries(body.overrides || {})) {
              if (!/^caption:[A-Za-z0-9_-]{2,64}$/.test(k)) continue;
              const clean = sanitizeCustomCaption(v, k);
              if (clean) nextOv[k] = clean;
            }
            const nextHidden = [];
            for (const hid of (Array.isArray(body.hiddenIds) ? body.hiddenIds : [])) {
              const s = String(hid || '').trim();
              if (/^caption:[A-Za-z0-9_-]{2,64}$/.test(s) && !nextHidden.includes(s)) nextHidden.push(s);
            }
            const incoming = { items: nextItems, overrides: nextOv, hiddenIds: nextHidden, onlyCustom: Boolean(body.onlyCustom), updatedAt: String(body.updatedAt || '') };
            const keepExisting = !body.forceEmpty && !customCaptionsHasData(incoming) && customCaptionsHasData(customCaptions);
            const staleTs = !body.forceEmpty && incoming.updatedAt && customCaptions.updatedAt && incoming.updatedAt < customCaptions.updatedAt;
            if (keepExisting || staleTs) {
              res.writeHead(200, corsHeaders);
              return res.end(JSON.stringify(customCaptionsResponseObj()));
            }
            customCaptions = incoming;
            if (GIST_ID && GIST_TOKEN && body.skipGist && !gistLoadedOnce) gistLoadedOnce = true;
          } else if (action === 'set_mode') {
            customCaptions.onlyCustom = Boolean(body.onlyCustom);
          } else if (action === 'clear_custom') {
            customCaptions.items = [];
            if (body.all) { customCaptions.overrides = {}; customCaptions.hiddenIds = []; }
          } else if (action === 'hide_preset') {
            const hid = String(body.id || '').trim();
            if (/^caption:[A-Za-z0-9_-]{2,64}$/.test(hid)) {
              if (!Array.isArray(customCaptions.hiddenIds)) customCaptions.hiddenIds = [];
              if (!customCaptions.hiddenIds.includes(hid)) customCaptions.hiddenIds.push(hid);
              delete customCaptions.overrides[hid];
            }
          } else if (action === 'unhide_preset') {
            const hid = String(body.id || '').trim();
            if (Array.isArray(customCaptions.hiddenIds)) {
              customCaptions.hiddenIds = customCaptions.hiddenIds.filter((x) => x !== hid);
            }
          } else if (action === 'unhide_all') {
            customCaptions.hiddenIds = [];
          } else if (action === 'batch_upsert') {
            const rows = Array.isArray(body.items) ? body.items : [];
            const cleaned = [];
            for (const raw of rows) {
              const c = sanitizeCustomCaption(raw);
              if (c) cleaned.push(c);
            }
            if (!cleaned.length) {
              res.writeHead(400, corsHeaders);
              return res.end(JSON.stringify({ ok: false, error: 'Chưa có dòng caption hợp lệ nào' }));
            }
            for (const c of cleaned.reverse()) {
              const idx = customCaptions.items.findIndex((x) => x.vi === c.vi && x.emoji === c.emoji);
              if (idx >= 0) customCaptions.items[idx] = c;
              else customCaptions.items.unshift(c);
            }
            if (customCaptions.items.length > 120) customCaptions.items = customCaptions.items.slice(0, 120);
            if (typeof body.onlyCustom === 'boolean') customCaptions.onlyCustom = body.onlyCustom;
          } else if (action === 'override') {
            const rawId = String(body.id || body.item?.id || '').trim();
            const fullId = rawId.startsWith('caption:') ? rawId : `caption:lg_${rawId}`;
            const clean = sanitizeCustomCaption(body.item || body, fullId);
            if (!clean) {
              res.writeHead(400, corsHeaders);
              return res.end(JSON.stringify({ ok: false, error: 'Nội dung caption không hợp lệ' }));
            }
            customCaptions.overrides[clean.id] = clean;
          } else if (action === 'delete') {
            const delId = String(body.id || '').trim();
            customCaptions.items = customCaptions.items.filter((x) => x.id !== delId);
            delete customCaptions.overrides[delId];
          } else {
            const clean = sanitizeCustomCaption(body.item || body, body.id || null);
            if (!clean) {
              res.writeHead(400, corsHeaders);
              return res.end(JSON.stringify({ ok: false, error: 'Nội dung caption không hợp lệ' }));
            }
            const inItems = customCaptions.items.some((x) => x.id === clean.id);
            if (!clean.id.startsWith('caption:lg_u_') && !inItems) {
              customCaptions.overrides[clean.id] = clean;
            } else {
              const idx = customCaptions.items.findIndex((x) => x.id === clean.id);
              if (idx >= 0) customCaptions.items[idx] = clean;
              else customCaptions.items.unshift(clean);
              if (customCaptions.items.length > 120) customCaptions.items = customCaptions.items.slice(0, 120);
            }
            if (typeof body.onlyCustom === 'boolean') customCaptions.onlyCustom = body.onlyCustom;
          }
          saveCustomCaptions(body.skipGist !== true, action === 'replace_all' ? String(body.updatedAt || '') : '');
          res.writeHead(200, corsHeaders);
          return res.end(JSON.stringify(customCaptionsResponseObj()));
        }
        if (req.method === 'DELETE') {
          if (GIST_ID && GIST_TOKEN && !gistLoadedOnce) await loadStateFromGist(true);
          const delId = String(u.searchParams.get('id') || '').trim();
          const hidePreset = u.searchParams.get('hide') === '1';
          if (delId) {
            customCaptions.items = customCaptions.items.filter((x) => x.id !== delId);
            delete customCaptions.overrides[delId];
            if (hidePreset && !delId.startsWith('caption:lg_u_')) {
              if (!Array.isArray(customCaptions.hiddenIds)) customCaptions.hiddenIds = [];
              if (!customCaptions.hiddenIds.includes(delId)) customCaptions.hiddenIds.push(delId);
            }
            saveCustomCaptions();
          }
          res.writeHead(200, corsHeaders);
          return res.end(JSON.stringify(customCaptionsResponseObj()));
        }
      }

      if (u.pathname === '/api/patch' && (req.method === 'POST' || req.method === 'GET')) {
        let patch = {};
        if (req.method === 'POST') {
          try { patch = JSON.parse(await readStream(req)) || {}; } catch { patch = {}; }
        }
        // GET /api/patch?rc=0&locket=1&cfg=1 cung duoc ho tro cho tien curl
        for (const k of ['rc', 'locket', 'cfg']) {
          const v = u.searchParams.get(k);
          if (v !== null) patch[k] = v !== '0' && v !== 'false';
        }
        const applied = Object.keys(patch).length ? setPatchFlags(patch) : patchFlags();
        console.log(`[patch] rc=${applied.rc} locket=${applied.locket}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(applied));
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('error: ' + e.message);
    }
  });

  attachVlessWsBridge(server, () => ACTIVE_TLS_PORT);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.on('error', (e) => console.error(`[web] :${webPort} -> ${e.message}`));
  server.listen(webPort, '0.0.0.0', () => console.log(`[web] control panel http://${getIp()}:${webPort} (+ VLESS WS /lg-ws)`));
  return server;
}

// ===================== TLS SERVER (DoH + MITM on 1 port) =====================
// ===================== FIRESTORE (HTTP/2 gRPC) MITM =====================
// App nghe "current user document" bang Firestore realtime listener (Listen/channel).
// Do la nguon su that cua badge -> phai bom badge: "locket_gold" vao document users/<self>
// trong moi ListenResponse, neu khong toggle badge se tu bat lai ve off.
const FIRESTORE_HOST = 'firestore.googleapis.com';
const FIRESTORE_DEBUG_FILE = path.join(DATA_DIR, 'firestore-debug.jsonl');
const FIRESTORE_DOC_SUFFIX = '/documents/users/' + SELF_UID;
const FIRESTORE_MAX_LOG = 8 * 1024 * 1024;

function firestoreLog(obj) {
  if (!DEBUG_LOGS) return;
  fs.promises.mkdir(DATA_DIR, { recursive: true })
    .then(() => fs.promises.appendFile(FIRESTORE_DEBUG_FILE, JSON.stringify({ at: new Date().toISOString(), ...obj }) + '\n'))
    .catch(() => {});
}

function parseClientHelloSni(buf) {
  try {
    if (!buf || buf.length < 5 || buf[0] !== 0x16) return null;
    let p = 5;
    if (buf[p++] !== 0x01) return null;
    p += 3; // handshake length
    p += 2; // client version
    p += 32; // random
    const sidLen = buf[p++]; p += sidLen;
    if (p + 2 > buf.length) return null;
    const csLen = buf.readUInt16BE(p); p += 2 + csLen;
    if (p + 1 > buf.length) return null;
    const cmLen = buf[p++]; p += cmLen;
    if (p + 2 > buf.length) return null;
    const extLen = buf.readUInt16BE(p); p += 2;
    const end = Math.min(buf.length, p + extLen);
    while (p + 4 <= end) {
      const type = buf.readUInt16BE(p); const len = buf.readUInt16BE(p + 2); p += 4;
      if (type === 0) {
        let q = p + 2;
        const listEnd = Math.min(end, p + len);
        while (q + 3 <= listEnd) {
          const nt = buf[q++]; const nl = buf.readUInt16BE(q); q += 2;
          if (nt === 0) return buf.subarray(q, q + nl).toString('ascii').toLowerCase();
          q += nl;
        }
      }
      p += len;
    }
  } catch { /* bo qua */ }
  return null;
}

// --- protobuf wire helpers (du cho ListenResponse / DocumentChange / Document / Value) ---
function pbReadVarint(buf, pos) {
  let value = 0n, shift = 0n, p = pos;
  while (p < buf.length && shift <= 63n) {
    const b = buf[p++];
    value |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return { value, pos: p };
    shift += 7n;
  }
  return null;
}
function pbWriteVarint(n) {
  n = BigInt(n);
  const out = [];
  for (;;) {
    const b = Number(n & 0x7fn);
    n >>= 7n;
    out.push(n > 0n ? (b | 0x80) : b);
    if (n === 0n) break;
  }
  return Buffer.from(out);
}
function pbFieldList(buf) {
  const out = []; let p = 0;
  while (p < buf.length) {
    const rawStart = p;
    const k = pbReadVarint(buf, p); if (!k) return null; p = k.pos;
    const field = Number(k.value >> 3n), wire = Number(k.value & 7n);
    if (field <= 0) return null;
    if (wire === 0) {
      const v = pbReadVarint(buf, p); if (!v) return null;
      out.push({ field, wire, varint: v.value, rawStart, rawEnd: v.pos }); p = v.pos;
    } else if (wire === 1) {
      if (p + 8 > buf.length) return null;
      out.push({ field, wire, rawStart, rawEnd: p + 8 }); p += 8;
    } else if (wire === 2) {
      const l = pbReadVarint(buf, p); if (!l) return null;
      const ds = l.pos; const de = ds + Number(l.value);
      if (de > buf.length) return null;
      out.push({ field, wire, dataStart: ds, dataEnd: de, rawStart, rawEnd: de }); p = de;
    } else if (wire === 5) {
      if (p + 4 > buf.length) return null;
      out.push({ field, wire, rawStart, rawEnd: p + 4 }); p += 4;
    } else return null;
  }
  return out;
}
function pbLenField(field, payload) {
  return Buffer.concat([pbWriteVarint((field << 3) | 2), pbWriteVarint(payload.length), payload]);
}
function pbStringValue(s) { return pbLenField(17, Buffer.from(s, 'utf8')); } // Value{string_value=17}
function pbNullValue() { return Buffer.concat([pbWriteVarint((11 << 3) | 0), pbWriteVarint(0)]); } // Value{null_value=11}
function pbMapEntry(key, valueBuf) {
  return Buffer.concat([pbLenField(1, Buffer.from(key, 'utf8')), pbLenField(2, valueBuf)]);
}

function firestoreDocName(docBuf) {
  const fs0 = pbFieldList(docBuf); if (!fs0) return '';
  for (const f of fs0) if (f.field === 1 && f.wire === 2) return docBuf.subarray(f.dataStart, f.dataEnd).toString('utf8');
  return '';
}

function isSelfDocName(name) {
  const m = String(name || '').match(/\/documents\/users\/([A-Za-z0-9_-]{16,64})$/);
  if (!m) return false;
  return goldUids.has(m[1]);
}

function patchFirestoreUserDoc(docBuf, on) {
  const fields = pbFieldList(docBuf); if (!fields) return null;
  const name = firestoreDocName(docBuf);
  if (!isSelfDocName(name)) return null;
  const badgeVal = on ? pbStringValue('locket_gold') : pbNullValue();
  const parts = []; let hadBadge = false;
  for (const f of fields) {
    if (f.field === 2 && f.wire === 2) {
      const entry = docBuf.subarray(f.dataStart, f.dataEnd);
      const ef = pbFieldList(entry) || [];
      let key = null;
      for (const x of ef) if (x.field === 1 && x.wire === 2) key = entry.subarray(x.dataStart, x.dataEnd).toString('utf8');
      if (key === 'badge') {
        hadBadge = true;
        parts.push(pbLenField(2, pbMapEntry('badge', badgeVal)));
        continue;
      }
    }
    parts.push(docBuf.subarray(f.rawStart, f.rawEnd));
  }
  if (!hadBadge && on) parts.push(pbLenField(2, pbMapEntry('badge', badgeVal)));
  return Buffer.concat(parts);
}

// Quet ListenResponse (field 3 = document_change -> field 1 = document), BatchGetDocumentsResponse (field 1 = found Document), hoac Document truc tiep.
function patchFirestoreListenMessage(msg, on) {
  const top = pbFieldList(msg);
  if (!top) return { buf: msg, patched: false, info: [] };
  const directName = firestoreDocName(msg);
  if (directName && isSelfDocName(directName)) {
    const patchedDirect = patchFirestoreUserDoc(msg, on);
    if (patchedDirect) return { buf: patchedDirect, patched: true, info: ['patched-doc:' + directName] };
  }
  let changed = false; const info = [];
  const out = [];
  for (const f of top) {
    // BatchGetDocumentsResponse: found = 1 (Document)
    if (f.field === 1 && f.wire === 2) {
      const sub = msg.subarray(f.dataStart, f.dataEnd);
      const subName = firestoreDocName(sub);
      if (subName && isSelfDocName(subName)) {
        const patched = patchFirestoreUserDoc(sub, on);
        if (patched) {
          out.push(pbLenField(1, patched));
          changed = true;
          info.push('patched-batch:' + subName);
          continue;
        }
      }
    }
    // ListenResponse: target_change=2, document_change=3, filter=4, document_delete=6, document_remove=7
    if (f.field === 3 && f.wire === 2) {
      const dc = msg.subarray(f.dataStart, f.dataEnd);
      const dcf = pbFieldList(dc);
      if (dcf) {
        const dparts = []; let dcChanged = false;
        for (const g of dcf) {
          // DocumentChange.document = 1
          if (g.field === 1 && g.wire === 2) {
            const doc = dc.subarray(g.dataStart, g.dataEnd);
            const docName = firestoreDocName(doc);
            const patched = isSelfDocName(docName) ? patchFirestoreUserDoc(doc, on) : null;
            if (patched) {
              dparts.push(pbLenField(1, patched));
              dcChanged = true; changed = true;
              info.push('patched:' + docName);
            } else {
              dparts.push(dc.subarray(g.rawStart, g.rawEnd));
            }
          } else dparts.push(dc.subarray(g.rawStart, g.rawEnd));
        }
        if (dcChanged) { out.push(pbLenField(3, Buffer.concat(dparts))); continue; }
      }
    }
    out.push(msg.subarray(f.rawStart, f.rawEnd));
  }
  return { buf: changed ? Buffer.concat(out) : msg, patched: changed, info };
}

function handleFirestoreH2Stream(stream, headers) {
  const ip = String(stream.session && stream.session.socket && stream.session.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const pathStr = String(headers[':path'] || '');
  if (isAuthorized(ip)) {
    const jwtUid = extractUidFromAuthHeader(headers.authorization);
    if (jwtUid) registerGoldUser({ uid: jwtUid, ip });
  }
  firestoreLog({
    dir: 'req', ip, path: pathStr, host: headers[':authority'] || '',
    auth: Boolean(headers.authorization), ua: String(headers['user-agent'] || '').slice(0, 80),
    resource: String(headers['google-cloud-resource-prefix'] || ''),
  });
  let up;
  try {
    up = http2.connect('https://' + FIRESTORE_HOST + ':443', { lookup: upstreamLookup });
  } catch (e) {
    firestoreLog({ dir: 'err', msg: 'connect ' + e.message });
    try { stream.respond({ ':status': 502 }); stream.end(); } catch { /* bo qua */ }
    return;
  }
  up.on('error', (e) => {
    firestoreLog({ dir: 'err', msg: 'upstream ' + e.message, path: pathStr });
    try { stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR); } catch { /* bo qua */ }
  });
  // Ep grpc-accept-encoding: identity de Google tra frame protobuf khong nen (de patch), dong thoi van ho tro gunzip neu upstream van nen.
  const fwdHeaders = { ...headers, 'grpc-accept-encoding': 'identity' };
  let upStream;
  try {
    upStream = up.request(fwdHeaders);
  } catch (e) {
    firestoreLog({ dir: 'err', msg: 'request ' + e.message });
    try { stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR); } catch { /* bo qua */ }
    try { up.close(); } catch { /* bo qua */ }
    return;
  }

  let respBuf = Buffer.alloc(0);
  let reqBuf = Buffer.alloc(0);
  let msgCount = 0, patchedCount = 0, reqFrames = 0;
  let pendingTrailers = null;
  let responded = false;
  let waitingTrailers = false;

  upStream.on('response', (resHeaders) => {
    const hasGrpcInHeaders = resHeaders['grpc-status'] !== undefined || resHeaders['grpc-message'] !== undefined;
    firestoreLog({ dir: 'res', path: pathStr, status: resHeaders[':status'], ct: resHeaders['content-type'] || '', grpcStatus: resHeaders['grpc-status'] ?? null });
    responded = true;
    if (hasGrpcInHeaders) {
      // Trailers-only gRPC response (loi ngay tren headers): khong duoc waitForTrailers.
      try { stream.respond(resHeaders); } catch { /* bo qua */ }
      waitingTrailers = false;
    } else {
      try { stream.respond(resHeaders, { waitForTrailers: true }); waitingTrailers = true; }
      catch { waitingTrailers = false; try { stream.respond(resHeaders); } catch { /* bo qua */ } }
    }
  });
  upStream.on('trailers', (t) => { pendingTrailers = t; });

  upStream.on('data', (chunk) => {
    respBuf = Buffer.concat([respBuf, chunk]);
    const out = [];
    while (respBuf.length >= 5) {
      const compressed = respBuf[0];
      const len = respBuf.readUInt32BE(1);
      if (len > 32 * 1024 * 1024) { out.push(respBuf); respBuf = Buffer.alloc(0); break; }
      if (respBuf.length < 5 + len) break;
      const msg = respBuf.subarray(5, 5 + len);
      respBuf = respBuf.subarray(5 + len);
      msgCount++;
      let finalMsg = msg;
      try {
        const plain = compressed === 1 ? zlib.gunzipSync(msg) : (compressed === 0 ? msg : null);
        if (plain) {
          const res = patchFirestoreListenMessage(plain, badgeState !== false);
          if (res.info.length) {
            firestoreLog({ dir: 'msg', n: msgCount, compressed, patched: res.patched, info: res.info.slice(0, 12), len: len });
          }
          if (res.patched && isAuthorized(ip)) {
            finalMsg = compressed === 1 ? zlib.gzipSync(res.buf) : res.buf;
            patchedCount++;
          }
        }
      } catch (e) {
        firestoreLog({ dir: 'err', msg: 'patch ' + e.message });
      }
      const hdr = Buffer.alloc(5);
      hdr[0] = compressed;
      hdr.writeUInt32BE(finalMsg.length, 1);
      out.push(hdr, finalMsg);
    }
    if (out.length) {
      try { stream.write(Buffer.concat(out)); } catch { /* bo qua */ }
    }
  });

  upStream.on('end', () => {
    firestoreLog({ dir: 'end', path: pathStr, msgCount, patchedCount, reqFrames });
    try { stream.end(); } catch { /* bo qua */ }
    try { up.close(); } catch { /* bo qua */ }
  });
  upStream.on('error', (e) => {
    firestoreLog({ dir: 'err', msg: 'upStream ' + e.message, path: pathStr });
    try { stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR); } catch { /* bo qua */ }
    try { up.close(); } catch { /* bo qua */ }
  });

  stream.on('wantTrailers', () => {
    if (!waitingTrailers) return;
    try { stream.sendTrailers(pendingTrailers || { 'grpc-status': '0' }); } catch { /* bo qua */ }
  });

  // Request frames (ListenRequest / WriteRequest...) -> forward + log tom tat target de debug.
  stream.on('data', (chunk) => {
    try { upStream.write(chunk); } catch { /* bo qua */ }
    reqBuf = Buffer.concat([reqBuf, chunk]);
    while (reqBuf.length >= 5) {
      const len = reqBuf.readUInt32BE(1);
      if (len > 8 * 1024 * 1024) { reqBuf = Buffer.alloc(0); break; }
      if (reqBuf.length < 5 + len) break;
      const rmsg = reqBuf.subarray(5, 5 + len);
      reqBuf = reqBuf.subarray(5 + len);
      reqFrames++;
      try {
        const txt = rmsg.toString('utf8').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
        const db = txt.match(/projects\/[A-Za-z0-9_-]+\/databases\/[^ ]+/);
        firestoreLog({ dir: 'reqmsg', n: reqFrames, path: pathStr, len, db: db ? db[0].slice(0, 140) : '', preview: txt.slice(0, 220) });
      } catch { /* bo qua */ }
    }
  });
  stream.on('end', () => { try { upStream.end(); } catch { /* bo qua */ } });
  stream.on('error', () => { try { upStream.close(); } catch { /* bo qua */ } try { up.close(); } catch { /* bo qua */ } });
  stream.on('close', () => { try { upStream.close(); } catch { /* bo qua */ } try { up.close(); } catch { /* bo qua */ } });
}

function createFirestoreH2Server() {
  const leaf = leafFor(FIRESTORE_HOST);
  const srv = http2.createSecureServer({
    key: leaf.key,
    cert: leaf.cert,
    minVersion: 'TLSv1.2',
    allowHTTP1: true,
    SNICallback: (servername, cb) => {
      try {
        const name = String(servername || FIRESTORE_HOST).toLowerCase();
        const lf = leafFor(name);
        cb(null, tls.createSecureContext({ key: lf.key, cert: lf.cert }));
      } catch (e) { cb(e); }
    },
  });
  srv.on('stream', (stream, headers) => {
    const authority = String(headers[':authority'] || headers.host || '').split(':')[0].toLowerCase();
    if (authority && authority !== FIRESTORE_HOST) { try { stream.respond({ ':status': 421 }); stream.end(); } catch { /* bo qua */ } return; }
    handleFirestoreH2Stream(stream, headers);
  });
  srv.on('tlsClientError', (e) => { firestoreLog({ dir: 'tls-err', msg: e.message }); });
  srv.on('error', (e) => { firestoreLog({ dir: 'srv-err', msg: e.message }); });
  srv.listen(0, '127.0.0.1');
  return srv;
}

function startTls(tlsPort) {
  ensureCA();
  for (const h of [DOH_HOST, ...INTERCEPT]) secureCtxFor(h);
  const fallback = leafFor(INTERCEPT.values().next().value);

  const server = https.createServer({
    key: fallback.key,
    cert: fallback.cert,
    minVersion: 'TLSv1.2',
    ALPNProtocols: ['http/1.1'],
    ticketKeys: TLS_TICKET_KEYS,
    sessionTimeout: 600,
    SNICallback: (servername, cb) => {
      try {
        cb(null, secureCtxFor(servername));
      } catch (e) { cb(e); }
    },
  }, async (req, res) => {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

    if (host === DOH_HOST) return handleDoh(req, res, ip);
    if (host === FIREBASE_STORAGE_HOST) return handleFirebaseStorage(req, res, ip);
    if (INTERCEPT.has(host)) return handleMitm(req, res, host);
    const reqPath = String(req.url || '/').split('?')[0];
    if (reqPath === '/health' || reqPath === '/healthz' || reqPath === '/ping') {
      const body = JSON.stringify({ ok: true, app: process.env.FLY_APP_NAME || 'locketgold', tls: true, at: new Date().toISOString() });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' });
      return req.method === 'HEAD' ? res.end() : res.end(body);
    }

    res.writeHead(421, { 'Content-Type': 'text/plain' });
    res.end('misdirected request');
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  // WebSocket: /lg-ws cho duong ham VLESS over WSS tren cong 443 (chay qua Fly shared IPv4)
  // va wss_v2/groups cho Locket realtime.
  server.on('upgrade', (req, socket, head) => {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (!INTERCEPT.has(host) && isVlessWsPath(req.url)) {
      return handleVlessWsUpgrade(req, socket, head, () => ACTIVE_TLS_PORT || tlsPort);
    }
    if (!INTERCEPT.has(host)) { try { socket.destroy(); } catch { /* bo qua */ } return; }
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [k, v] of Object.entries(req.headers)) {
      lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
    }
    const raw = lines.join('\r\n') + '\r\n\r\n';
    const up = tls.connect({ host, port: 443, servername: host, lookup: upstreamLookup });
    const closeBoth = () => { try { up.destroy(); } catch { /* bo qua */ } try { socket.destroy(); } catch { /* bo qua */ } };
    up.on('secureConnect', () => {
      up.write(raw);
      if (head && head.length) up.write(head);
      let peeked = false;
      up.once('data', (chunk) => {
        peeked = true;
        const first = chunk.toString('latin1').split('\r\n')[0];
        console.log(`[ws] ${new Date().toLocaleTimeString()} ${host} ${req.url} upstream: ${first.slice(0, 120)}`);
        try { socket.write(chunk); } catch { /* bo qua */ }
        up.pipe(socket);
      });
      socket.pipe(up);
      console.log(`[ws] ${new Date().toLocaleTimeString()} ${host} ${req.url} tunnel open`);
    });
    up.on('error', (e) => { console.log(`[ws] ${host} err ${e.message}`); closeBoth(); });
    socket.on('error', closeBoth);
    socket.on('close', () => { try { up.destroy(); } catch { /* bo qua */ } });
    up.on('close', () => { try { socket.destroy(); } catch { /* bo qua */ } });
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 150000;
  server.on('connection', (sock) => {
    try { sock.setNoDelay(true); sock.setKeepAlive(true, 15000); } catch { /* bo qua */ }
  });
  server.on('tlsClientError', () => { /* client khong tin CA — bo qua */ });
  server.on('error', (e) => {
    console.error(`[tls] :${tlsPort} -> ${e.message}`);
    if (e.code === 'EACCES') console.error('      Port < 1024 can quyen root (Linux) hoac chay voi quyen admin.');
    if (e.code === 'EADDRINUSE') console.error('      Port dang bi chiem. Thu --tls-port 4443 (va mo firewall/port-forward tuong ung).');
  });

  if (!INTERCEPT.has(FIRESTORE_HOST)) {
    server.listen(tlsPort, '0.0.0.0', () => {
      console.log(`[tls] DoH + MITM :${tlsPort}  (DoH host ${DOH_HOST})`);
      console.log(`[tls] intercept: ${[...INTERCEPT].join(', ')} -> ${getIp()}`);
    });
    return server;
  }

  // Front TCP router chi bat khi intercept Firestore gRPC.
  let firestoreServer = null;
  try { firestoreServer = createFirestoreH2Server(); } catch (e) { console.log(`[firestore] init err ${e.message}`); }
  const front = net.createServer((socket) => {
    socket.on('error', () => { /* bo qua */ });
    socket.setNoDelay(true);
    if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, 15000);
    const onData = (chunk) => {
      socket.removeListener('data', onData);
      try { socket.pause(); } catch { /* bo qua */ }
      let sni = null;
      try { sni = parseClientHelloSni(chunk); } catch { /* bo qua */ }
      // Firestore gRPC (BoringSSL) pin root cert rieng -> khong MITM, tunnel raw TLS thang toi Google de avatar/friends/moments load tuc thi.
      if (sni === FIRESTORE_HOST) {
        const up = net.connect({ host: FIRESTORE_HOST, port: 443, lookup: upstreamLookup });
        const closeBoth = () => { try { up.destroy(); } catch { /* bo qua */ } try { socket.destroy(); } catch { /* bo qua */ } };
        up.on('connect', () => {
          try { up.write(chunk); } catch { /* bo qua */ }
          socket.pipe(up);
          up.pipe(socket);
          try { socket.resume(); } catch { /* bo qua */ }
        });
        up.on('error', closeBoth);
        socket.on('error', closeBoth);
        up.on('close', () => { try { socket.destroy(); } catch { /* bo qua */ } });
        socket.on('close', () => { try { up.destroy(); } catch { /* bo qua */ } });
        return;
      }
      try { socket.unshift(chunk); } catch { /* bo qua */ }
      const target = server;
      try { target.emit('connection', socket); } catch { try { socket.destroy(); } catch { /* bo qua */ } }
      setImmediate(() => { try { socket.resume(); } catch { /* bo qua */ } });
    };
    socket.on('data', onData);
  });
  front.on('error', (e) => {
    console.error(`[tls] :${tlsPort} -> ${e.message}`);
    if (e.code === 'EACCES') console.error('      Port < 1024 can quyen root (Linux) hoac chay voi quyen admin.');
    if (e.code === 'EADDRINUSE') console.error('      Port dang bi chiem. Thu --tls-port 4443 (va mo firewall/port-forward tuong ung).');
  });
  front.listen(tlsPort, '0.0.0.0', () => {
    console.log(`[tls] DoH + MITM :${tlsPort}  (DoH host ${DOH_HOST})`);
    console.log(`[tls] intercept: ${[...INTERCEPT].join(', ')} -> ${getIp()}`);
  });
  return front;
}

// ===================== SELFTEST =====================
async function selftest() {
  let fail = 0;
  const ok = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) fail++; };
  const origBadgeState = badgeState;
  const origLatestGf = latestGetFilters;
  let origBadgeFile = null;
  let origGfFile = null;
  let origOvFile = null;
  try { origBadgeFile = fs.readFileSync(BADGE_STATE_FILE, 'utf8'); } catch { origBadgeFile = null; }
  try { origGfFile = fs.readFileSync(path.join(DATA_DIR, 'get-filters-last.json'), 'utf8'); } catch { origGfFile = null; }
  try { origOvFile = fs.readFileSync(path.join(DATA_DIR, 'get-moment-overlay-last.json'), 'utf8'); } catch { origOvFile = null; }

  const c = ensureCA();
  const leaf = leafFor('api.revenuecat.com');
  const xLeaf = new crypto.X509Certificate(leaf.cert);
  const xCa = new crypto.X509Certificate(c.certPem);
  ok('CA self-signed valid', xCa.verify(xCa.publicKey) && xCa.ca === true);
  ok('leaf signed by CA', xLeaf.verify(xCa.publicKey));
  ok('leaf issued by CA (AKI/SKI)', xLeaf.checkIssued(xCa));
  ok('leaf CN + SAN', xLeaf.subject.includes('api.revenuecat.com') && xLeaf.subjectAltName.includes('api.revenuecat.com'));

  const dohLeaf = leafFor(DOH_HOST);
  const xDoh = new crypto.X509Certificate(dohLeaf.cert);
  ok('DoH leaf valid under CA', xDoh.verify(xCa.publicKey) && xDoh.checkIssued(xCa) && xDoh.subjectAltName.includes(DOH_HOST));

  const q = Buffer.alloc(12 + 4 + 17 + 4);
  q.writeUInt16BE(0x1234, 0); q.writeUInt16BE(0x0100, 2); q.writeUInt16BE(1, 4);
  let off = 12;
  for (const label of ['api', 'revenuecat', 'com']) { q[off++] = label.length; q.write(label, off, 'ascii'); off += label.length; }
  q[off++] = 0; q.writeUInt16BE(1, off); q.writeUInt16BE(1, off + 2);
  const pq = q.subarray(0, off + 4);
  const parsed = parseDnsQuery(pq);
  ok('DNS parse query', parsed && parsed.qname === 'api.revenuecat.com' && parsed.qtype === 1);
  const resp = buildDnsResponse(pq, [{ type: 1, ttl: 60, rdata: ipToBytes('203.0.113.9') }]);
  const rq = parseDnsQuery(resp);
  ok('DNS A response', resp.readUInt16BE(6) === 1 && rq.qname === 'api.revenuecat.com');
  ok('DNS A rdata', resp.subarray(resp.length - 4).join('.') === '203.0.113.9');

  const rcIn = JSON.stringify({ subscriber: { entitlements: {}, subscriptions: {} } });
  const rcOut = JSON.parse(patchResponse('api.revenuecat.com', 'GET', '/v1/subscribers/u', Buffer.from(rcIn)).toString());
  const rcExp = Date.parse(rcOut.subscriber.entitlements.Gold.expires_date);
  const rcSubExp = Date.parse(rcOut.subscriber.subscriptions[NM_GOLD_PRODUCT].expires_date);
  ok('RevenueCat Gold active (rolling 4h expiry, not 2099)', rcExp > Date.now() + 3 * 3600e3 && rcExp <= Date.now() + 5 * 3600e3
    && rcSubExp > Date.now() + 3 * 3600e3 && rcSubExp <= Date.now() + 5 * 3600e3);
  ok('RevenueCat Gold product locket_1600_1y', rcOut.subscriber.entitlements.Gold.product_identifier === NM_GOLD_PRODUCT);
  const lkIn = JSON.stringify({ result: { data: { uid: SELF_UID, badge: null } } });
  const lkOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/fetchUserV2', Buffer.from(lkIn)).toString());
  ok('Locket badge gold (self)', lkOut.result.data.badge === 'locket_gold');
  const friendIn = JSON.stringify({ result: { data: { uid: 'someone-else', badge: null } } });
  const friendOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/fetchUserV2', Buffer.from(friendIn)).toString());
  ok('friend badge untouched', friendOut.result.data.badge === null);
  const toggleIn = JSON.stringify({ result: { status: 403, error: 'gold required' } });
  const toggleOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/setProfileBadge', Buffer.from(toggleIn), Buffer.from(JSON.stringify({ profile_badge: true }))).toString());
  ok('badge toggle on accepted (error stripped)', toggleOut.result.status === 200 && !toggleOut.result.error && toggleOut.result.data.badge === 'locket_gold');
  const toggleOff = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/setProfileBadge', Buffer.from(toggleIn), Buffer.from(JSON.stringify({ profile_badge: false }))).toString());
  ok('badge toggle off accepted', toggleOff.result.status === 200 && toggleOff.result.data.badge === null);
  const cpOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/changeProfileInfo', Buffer.from(toggleIn), Buffer.from(JSON.stringify({ data: { show_gold_badge: true } }))).toString());
  ok('changeProfileInfo show_gold_badge accepted', cpOut.result.status === 200 && !cpOut.result.error && cpOut.result.data.badge === 'locket_gold');
  const brandNewUid = 'FreshUserAfterRestart99999';
  const accOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getAccountInfo', Buffer.from(JSON.stringify({ result: { data: { uid: brandNewUid, badge: null } } })), null, null).toString());
  ok('self-only endpoint auto-patches any user after restart', accOut.result.data.badge === 'locket_gold' && accOut.result.data.is_gold === true);
  const rcStd = patchRemoteConfig({ state: 'UPDATE', entries: { gold_max_duration: '3', max_friends_count: '20' } }, 'standard');
  ok('standard plan keeps 3s duration & omits Photobooth while enabling Gold icon/views/friends',
    rcStd.entries.gold_max_duration === '3' && rcStd.entries.max_friends_count === '9999' && rcStd.entries.app_icon_enabled === 'true' && !rcStd.entries.camera_filter_config);
  const rcUp = {
    entries: {
      camera_filter_config: JSON.stringify({
        filterGroups: [{ id: 'stock', title: { en: 'Stock' }, filterIds: ['stock_bw'] }],
        filters: [{ uid: 'stock_bw', id: 'stock_bw', title: 'B&W', is_premium: true, requires_gold: true }],
        pickerFilters: ['stock_bw'],
      }),
      camera: JSON.stringify({ gold_max_duration: 15, max_duration: 15 }),
      feature_gates: JSON.stringify({ longer_video: 'subscriber', photobooth: 'disabled' }),
    },
  };
  const savedDiskCc = customCaptions;
  customCaptions = { items: [], overrides: {}, hiddenIds: [], onlyCustom: false, updatedAt: '' };
  patchedResCache.clear();
  const rcPatched = patchRemoteConfig(JSON.parse(JSON.stringify(rcUp)));
  const cfcParsed = JSON.parse(rcPatched.entries.camera_filter_config);
  const camParsed = JSON.parse(rcPatched.entries.camera);
  const ovItems = JSON.parse(rcPatched.entries.overlay_items || '[]');
  const totalCaps = ovItems.reduce((s, sec) => s + (Array.isArray(sec.items) ? sec.items.length : 0), 0);
  const ourFilters = cfcParsed.filters.filter((f) => f.uid !== 'stock_bw');
  const allRemoteOvValid = ovItems.some((s) => s.section === 'General')
    && ovItems.every((s) => s.section === 'General' || s.section === 'Decorative')
    && ovItems.flatMap((s) => s.items || []).filter((x) => x.source === 'remote').every((x) => x.caption && x.caption.type === 'static_content' && /^#[0-9A-F]{8}$/.test(x.caption.text_color) && Number.isInteger(x.sort_order));
  const rcSize = Buffer.byteLength(JSON.stringify(rcPatched));
  ok('RemoteConfig merges all 259 frames + 34 stickers + 24 tiktok/aesthetic + stock unlocked (<900KB)',
    rcSize < 900000
    && cfcParsed.filters.length >= 317 && cfcParsed.filters.some((f) => f.uid === 'stock_bw' && f.requires_gold === false)
    && cfcParsed.filters.some((f) => f.uid === 'stk_dio_pm2' && f.requires_gold === false)
    && cfcParsed.filters.some((f) => f.uid === 'tt_doodle_ok_love' && f.requires_gold === false)
    && ourFilters.every((f) => typeof f.overlayImageUrl === 'string' && f.overlayImageUrl.startsWith('https://') && f.type === 'overlay' && f.is_ai === false)
    && cfcParsed.filterGroups[0].id === 'photobooth'
    && ['frames', 'korean_photobooth', 'couple', 'vintage', 'meme_trend', 'stickers', 'tiktok_color', 'tiktok_doodle'].every((gid) => cfcParsed.filterGroups.some((g) => g.id === gid))
    && cfcParsed.pickerFilters.length === new Set(cfcParsed.pickerFilters).size);
  ok('RemoteConfig injects all 216+ studio captions into Decorative with type=static_content', totalCaps >= 216 && allRemoteOvValid);
  const rollParsed = JSON.parse(rcPatched.entries.camera_roll);
  ok('RemoteConfig camera 60s + HD quality (>=4Mbps) + mic + voice enabled',
    camParsed.gold_max_duration === 60 && camParsed.quality_mbps >= 4 && camParsed.microphone_enabled === true && camParsed.voice_note_enabled === true
    && rollParsed.gold_max_duration === 60 && rollParsed.quality_mbps >= 4);
  ok('readBadgeHint handles nested badge objects',
    readBadgeHint(Buffer.from(JSON.stringify({ data: { badge: { enabled: true } } }))) === true
    && readBadgeHint(Buffer.from(JSON.stringify({ data: { badge: { enabled: false } } }))) === false);
  const ovLiveIn = {
    result: {
      status: 200,
      data: {
        type: 'moment_overlays',
        categories: [{ id: 'general', title: 'General' }, { id: 'decorative', title: 'Decorative' }],
        overlays: [{
          alt_text: 'Ngủ ngon',
          data: { background: { colors: ['#370C6F', '#575CD4'] }, icon: { data: '🌙', type: 'emoji' }, max_lines: 1, text: 'Ngủ ngon', text_color: '#FFFFFFE6', type: 'static_content' },
          overlay_id: 'caption:goodnight',
          overlay_type: 'caption',
          category: 'decorative',
          sort_order: 12,
        }],
      },
    },
  };
  const ovLiveOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovLiveIn))).toString());
  const ovLiveData = ovLiveOut.result.data;
  const ovLiveAdded = ovLiveData.overlays.find((x) => x.overlay_id === 'caption:lg_cap-1-1');
  ok('getMomentOverlayData (live moment_overlays) uses data+overlay_type+category+alt_text & adds 18 categories',
    ovLiveData.overlays.length >= 225
    && ovLiveAdded && ovLiveAdded.overlay_type === 'caption' && ovLiveAdded.alt_text && ovLiveAdded.data && ovLiveAdded.data.type === 'static_content' && !ovLiveAdded.caption
    && /^#[0-9A-F]{8}$/.test(ovLiveAdded.data.text_color) && ovLiveData.categories.length >= 20);
  const ovSecIn = { result: { status: 200, data: { sections: [{ section: 'General', items: defaultGeneralOverlayItems() }, { section: 'Decorative', items: [{ overlay_id: 'caption:party_time', source: 'remote', sort_order: 9, caption: { type: 'static_content', text: 'Party Time!', text_color: '#000000E6', icon: { data: '🪩', type: 'emoji' }, background: { colors: ['#5EFFF5', '#FCFF57'] }, max_lines: 1 } }] }] } } };
  const ovSecOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovSecIn))).toString());
  const ovSecDec = ovSecOut.result.data.sections.find((s) => s.section === 'Decorative');
  ok('getMomentOverlayData (sections) injects all 216+ captions + preserves upstream',
    ovSecDec && ovSecDec.items.length >= 225 && ovSecDec.items[0].overlay_id === 'caption:party_time' && ovSecDec.items.some((x) => x.overlay_id === 'caption:lg_cap-1-1'));
  const ovArrIn = { result: { status: 200, data: [{ section: 'General', items: defaultGeneralOverlayItems() }, { section: 'Decorative', items: [] }] } };
  const ovArrOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovArrIn))).toString());
  ok('getMomentOverlayData (direct array) injects all 216+ captions',
    ovArrOut.result.data[1].items.length >= 224);
  const ovFlatIn = { result: { status: 200, data: { overlays: [{ id: 'caption:party_time', source: 'remote', sort_order: 1, caption: { type: 'static_content', text: 'Party Time!' } }] } } };
  const ovFlatOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovFlatIn))).toString());
  ok('getMomentOverlayData (flat overlays + id alias) injects all 216+ captions',
    ovFlatOut.result.data.overlays.length >= 225 && ovFlatOut.result.data.overlays.some((x) => x.id === 'caption:lg_cap-18-12' && x.overlay_id === 'caption:lg_cap-18-12'));

  // Test editable custom captions upsert + studio preset override + onlyCustom mode + delete
  try {
    customCaptions = {
      items: [sanitizeCustomCaption({ id: 'caption:lg_u_test1', text: 'Chu tuy chinh test', emoji: '🫶', bg: ['#112233', '#445566'], tc: '#FFFFFFFF' })],
      overrides: { 'caption:lg_cap-1-1': sanitizeCustomCaption({ text: 'Da sua cap 1', emoji: '🌈', bg: ['#AABBCC', '#DDEEFF'], tc: '#101010FF' }, 'caption:lg_cap-1-1') },
      onlyCustom: false,
    };
    const ovCustom = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovLiveIn))).toString());
    const cAdded = ovCustom.result.data.overlays.find((x) => x.overlay_id === 'caption:lg_u_test1');
    const cOver = ovCustom.result.data.overlays.find((x) => x.overlay_id === 'caption:lg_cap-1-1');
    ok('custom captions upsert & preset override reflect live in getMomentOverlayData',
      Boolean(cAdded && cAdded.data.text === 'Chu tuy chinh test' && cAdded.category === 'lg_tu_tao' && cOver && cOver.data.text === 'Da sua cap 1' && cOver.data.icon.data === '🌈'));

    customCaptions.onlyCustom = true;
    const ovOnly = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify(ovLiveIn))).toString());
    ok('onlyCustom mode hides 216 default presets & keeps only user captions in getMomentOverlayData',
      ovOnly.result.data.overlays.length === 1 && ovOnly.result.data.overlays[0].overlay_id === 'caption:lg_u_test1'
      && ovOnly.result.data.categories.length === 2 && ovOnly.result.data.categories.some((c) => c.id === 'lg_tu_tao'));

    const rcOnly = patchRemoteConfig(JSON.parse(JSON.stringify(rcUp)));
    const rcOnlyItems = JSON.parse(rcOnly.entries.overlay_items || '[]');
    const rcOnlyDec = rcOnlyItems.find((s) => s.section === 'Decorative');
    ok('onlyCustom mode hides 216 presets in RemoteConfig overlay_items too',
      Boolean(rcOnlyDec && rcOnlyDec.items.length === 1 && rcOnlyDec.items[0].overlay_id === 'caption:lg_u_test1'));
  } finally {
    customCaptions = savedDiskCc;
    patchedResCache.clear();
  }
  ok('getMomentOverlayData error response untouched',
    patchResponse('api.locketcamera.com', 'POST', '/getMomentOverlayData', Buffer.from(JSON.stringify({ result: { status: 401, errors: ['Unauthorized'] } }))) === null);
  const gfIn = { result: { status: 200, data: { filters: [{ uid: 'snap_big_face', title: 'Big Face', is_premium: true, requires_gold: true }], filter_groups: [{ id: 'ai', title: { en: 'AI' }, filterIds: ['snap_big_face'] }], picker_filters: ['snap_big_face'] } } };
  const gfOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getFilters', Buffer.from(JSON.stringify(gfIn))).toString());
  ok('getFilters unlocks Snapchat/AI filters without injecting Photobooth into Cua ban',
    gfOut.result.data.filters.length === 1 && gfOut.result.data.filters[0].uid === 'snap_big_face' && gfOut.result.data.filters[0].requires_gold === false);
  const gfEmpty = { result: { status: 200, data: { filters: [], friend_filters: [] } } };
  const gfEmptyOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/getFilters', Buffer.from(JSON.stringify(gfEmpty))).toString());
  ok('getFilters empty upstream preserves empty Cua ban row so RC groups render cleanly',
    Array.isArray(gfEmptyOut.result.data.filters) && gfEmptyOut.result.data.filters.length === 0
    && Array.isArray(gfEmptyOut.result.data.friend_filters) && gfEmptyOut.result.data.friend_filters.length === 0);
  const pmIn = Buffer.from(JSON.stringify({ data: { video_url: 'https://x/v.mp4', is_muted: true, video_muted: true } }));
  const pmOut = JSON.parse(patchLocketRequest('/postMomentV2', pmIn).toString());
  ok('postMomentV2 unmutes existing mute flags without adding keys', pmOut.data.is_muted === false && pmOut.data.video_muted === false && Object.keys(pmOut.data).length === 3);
  const ttOv = {
    overlay_id: 'caption:link',
    overlay_type: 'caption',
    data: { type: 'link', payload: { url: 'https://vt.tiktok.com/ZSGtjbnjQ/', link_text: 'Hah' } },
  };
  ok('extractTiktokUrlFromOverlay & applyMusicToLinkOverlay converts TikTok link into Photobooth Music card',
    extractTiktokUrlFromOverlay(ttOv) === 'https://vt.tiktok.com/ZSGtjbnjQ/'
    && applyMusicToLinkOverlay(ttOv, { preview_url: 'https://cdn.example/music.mp3', song_title: 'Qtrang Remix', artist: 'Dat G', image_url: 'https://cdn.example/cover.jpg', duration: 226 })
    && ttOv.overlay_id === 'caption:music' && ttOv.data.type === 'music'
    && ttOv.data.payload.preview_url === 'https://cdn.example/music.mp3'
    && ttOv.data.payload.duration_ms === 226000 && !ttOv.data.payload.url);
  ok('detectAnimatedEffectFromOverlays matches built-in, emoji-prefixed & mirrored (_d) animated overlays',
    detectAnimatedEffectFromOverlays([{ overlay_id: 'caption:lg_anim_bubble' }]) === 'bubble_dream'
    && detectAnimatedEffectFromOverlays([{ overlay_id: 'caption:lg_anim_birds_d' }]) === 'birds_sky'
    && detectAnimatedEffectFromOverlays([{ data: { text: 'Cá koi dạo hồ sen' } }]) === 'koi_lotus'
    && detectAnimatedEffectFromOverlays([{ alt_text: '🫧 Bong bóng mơ màng' }]) === 'bubble_dream'
    && detectAnimatedEffectFromOverlays([], '🕊️ Đàn chim bay ngang trời') === 'birds_sky'
  );
  {
    const testAuthUid = 'StorageAuthUid1234567890ab';
    rememberStorageAuthHeaders(testAuthUid, { authorization: 'Firebase tok123', 'x-firebase-appcheck': 'ac123' });
    rememberStorageAuthHeaders(testAuthUid, { 'user-agent': 'Locket/6301' });
    const savedHdrs = recentStorageAuthByUid.get(testAuthUid)?.headers || {};
    ok('rememberStorageAuthHeaders preserves authorization across chunk PUTs & swapFirebaseAuthScheme toggles Bearer/Firebase',
      savedHdrs.authorization === 'Firebase tok123' && savedHdrs['x-firebase-appcheck'] === 'ac123' && savedHdrs['user-agent'] === 'Locket/6301'
      && swapFirebaseAuthScheme('Bearer abc.def.ghi') === 'Firebase abc.def.ghi'
      && swapFirebaseAuthScheme('Firebase abc.def.ghi') === 'Bearer abc.def.ghi'
    );
    recentStorageAuthByUid.delete(testAuthUid);
  }
  {
    const testApng = path.join(DATA_DIR, 'assets', 'anim-ov', 'bubble_dream.apng');
    const testPill = path.join(DATA_DIR, 'assets', 'pill-bg', 'bubble_dream.png');
    const staticPill = path.join(DATA_DIR, 'assets', 'pill-bg', 'galaxy.png');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-anim-st-'));
    const testIn = path.join(tmpDir, 'in.png');
    const testOut = path.join(tmpDir, 'out.mp4');
    const testThumb = path.join(tmpDir, 'out.webp');
    const testStaticWebp = path.join(tmpDir, 'static_pill.webp');
    try {
      fs.writeFileSync(testIn, PING_PNG_1X1);
      const comp = await composeAnimatedOverlayVideo(testIn, testApng, testOut, 4.5, {
        fx: 'bubble_dream',
        pillFile: testPill,
        pillText: '🫧 Bong bóng mơ màng',
        textColor: '#FFFFFFFF',
        outThumbWebpFile: testThumb,
      });
      const testVidOut = path.join(tmpDir, 'out_from_vid.mp4');
      await composeAnimatedOverlayVideo(testOut, testApng, testVidOut, 4.5, {
        fx: 'bubble_dream',
        pillFile: testPill,
        pillText: '🫧 Bong bóng mơ màng',
        textColor: '#FFFFFFFF',
        isVideoInput: true,
      });
      await composeIllustratedPillPhoto(testIn, staticPill, '✨ jack 97', '#FFFFFFFF', 'galaxy', testStaticWebp);
      const stMp4 = fs.statSync(testOut);
      const stVidMp4 = fs.statSync(testVidOut);
      const stTh = fs.statSync(testThumb);
      const stStatic = fs.statSync(testStaticWebp);
      const strippedHdrs = stripStorageResHeaders({ 'content-type': 'image/webp', 'alt-svc': 'h3=":443"; ma=2592000', 'alternate-protocol': '443:quic', connection: 'keep-alive', 'transfer-encoding': 'chunked' });
      const hitStatic = detectThemedOverlayFromMoment([{ data: { text: 'jack 97', background: { image_url: 'https://api.locketcamera.com/lg-assets/cap-bg/galaxy.png' } } }]);
      const reinfPost = JSON.parse(reinforceAnimatedMomentsInResponse(
        '/postMomentV2',
        Buffer.from(JSON.stringify({ result: { status: 200, data: { canonical_uid: 'mom_anim_1', thumbnail_url: 'https://old', overlays: [{ id: 'x' }] } } })),
        { fx: 'bubble_dream', videoUrl: 'https://firebasestorage.googleapis.com:443/v0/b/locket-video/o/v.mp4?alt=media&token=t1', thumbUrl: '', bakedPill: true }
      ).toString());
      const reinfFeed = JSON.parse(reinforceAnimatedMomentsInResponse(
        '/getLatestMomentV2',
        Buffer.from(JSON.stringify({ result: { data: [{ canonical_uid: 'mom_anim_1', thumbnail_url: 'https://old', overlays: [{ id: 'x' }] }] } }))
      ).toString());
      recentAnimatedMoments.delete('mom_anim_1');
      ok('composeAnimatedOverlayVideo (photo+video) + stripStorageResHeaders + reinforceAnimatedMomentsInResponse work end-to-end',
        stMp4.size > 4096 && stVidMp4.size > 4096 && stTh.size > 1024 && stStatic.size > 1024 && comp.bakedPill === Boolean(PB_FONT_PATH)
        && strippedHdrs['content-type'] === 'image/webp' && !('alt-svc' in strippedHdrs) && !('alternate-protocol' in strippedHdrs) && !('connection' in strippedHdrs) && !('transfer-encoding' in strippedHdrs)
        && hitStatic && hitStatic.fx === 'galaxy' && hitStatic.isAnimated === false && hitStatic.pillText === 'jack 97'
        && toFirebaseSchemeFirst('Bearer eyJ.abc.def') === 'Firebase eyJ.abc.def'
        && reinfPost.result.data.video_url.includes('token=t1') && reinfPost.result.data.thumbnail_url === 'https://old' && reinfPost.result.data.overlays.length === 1 && reinfPost.result.data.overlays[0].data.text_color === '#00000000'
        && reinfFeed.result.data[0].video_url.includes('token=t1') && reinfFeed.result.data[0].thumbnail_url === 'https://old' && reinfFeed.result.data[0].overlays.length === 1 && reinfFeed.result.data[0].overlays[0].data.text_color === '#00000000'
      );
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* bo qua */ }
    }
  }
  const otherUid = 'OtherUserUid1234567890abcd';
  registerGoldUser({ uid: otherUid, username: 'other_user_test' });
  const otherOut = JSON.parse(patchResponse('api.locketcamera.com', 'POST', '/fetchUserV2', Buffer.from(JSON.stringify({ result: { data: { uid: otherUid, badge: null } } })), null, otherUid).toString());
  ok('multi-user gold badge auto-enabled for any username/uid', otherOut.result.data.badge === 'locket_gold' && otherOut.result.data.is_gold === true);
  // Revoke by username backfills uid & blocks forever even when IP changes
  recordActiveUser({ uid: 'uid_lock_test_999', username: 'locked_user_999', ip: '198.51.100.10', source: 'mitm' });
  const revEnt = revokeTarget({ username: 'locked_user_999', reason: 'selftest lock' });
  ok('revokeTarget backfills uid and stays revoked across IP change',
    Boolean(revEnt && revEnt.uid === 'uid_lock_test_999' && isUserRevoked({ uid: 'uid_lock_test_999', ip: '203.0.113.77' }))
  );
  const stripped = stripLocketGold({ result: { data: { uid: 'uid_lock_test_999', badge: 'locket_gold', is_gold: true, has_gold: true, tier: 'gold', subscription_status: 'active', can_use_gold_features: true } } }, 'uid_lock_test_999', true);
  ok('stripLocketGold clears all Gold and subscription flags to free',
    stripped.result.data.badge === null && stripped.result.data.is_gold === false && stripped.result.data.has_gold === false
    && stripped.result.data.tier === 'free' && stripped.result.data.subscription_status === 'none'
    && stripped.result.data.can_use_gold_features === false
  );
  restoreTarget({ username: 'locked_user_999' });
  for (const [k, u] of [...trackedUsers.entries()]) { if (u?.username === 'locked_user_999') trackedUsers.delete(k); }
  // Clean anonymous IP-only / RCAnonymousID rows & merge duplicate username rows
  const sizeBeforeAnon = trackedUsers.size;
  recordActiveUser({ ip: '199.165.159.33', source: 'mitm' });
  recordActiveUser({ uid: '$RCAnonymousID:abcdef1234567890', ip: '199.165.159.35', source: 'revenuecat' });
  recordActiveUser({ username: 'dup_user_test_1', ip: '198.51.100.11', source: 'doh' });
  recordActiveUser({ uid: 'DupUserUid1234567890abcd', username: 'dup_user_test_1', ip: '198.51.100.11', source: 'locket' });
  cleanTrackedUsersMap();
  const dupMatches = [...trackedUsers.values()].filter((u) => u && u.username === 'dup_user_test_1');
  ok('recordActiveUser ignores IP-only/RCAnonymousID junk & merges duplicate username rows',
    trackedUsers.size === sizeBeforeAnon + 1 && dupMatches.length === 1 && dupMatches[0].uid === 'DupUserUid1234567890abcd' && dupMatches[0].hits === 2
  );
  trackedUsers.delete('uid:DupUserUid1234567890abcd');
  setDohIdentity('198.51.100.55', 'PaidOwnerUid1234567890ab', 'paid_owner');
  ok('isMismatchedDoHIdentity allows matching uid/username & blocks swapped uid/username',
    !isMismatchedDoHIdentity('198.51.100.55', 'PaidOwnerUid1234567890ab', 'paid_owner')
    && isMismatchedDoHIdentity('198.51.100.55', 'OtherCheaterUid123456789', '')
    && isMismatchedDoHIdentity('198.51.100.55', '', 'other_cheater')
  );
  dohIdentityByIp.delete('198.51.100.55');
  ok('firebasestorage intercepted for 60s video/audio normalizer', INTERCEPT.has(FIREBASE_STORAGE_HOST));
  ok('TLS SecureContext cached per hostname', secureCtxFor('api.locketcamera.com') === secureCtxFor('api.locketcamera.com'));
  ok('MITM CA/DoH diagnostic ping.png valid PNG', PING_PNG_1X1.length > 50 && PING_PNG_1X1[0] === 0x89 && PING_PNG_1X1.subarray(1, 4).toString('ascii') === 'PNG');
  let curF = 0; let peakF = 0;
  await Promise.all([1, 2, 3, 4, 5].map(() => enqueueFfmpeg(async () => {
    curF++; peakF = Math.max(peakF, curF);
    await new Promise((r) => setTimeout(r, 10));
    curF--;
  })));
  ok('ffmpeg concurrency queue caps simultaneous jobs <= 2', peakF >= 1 && peakF <= FFMPEG_MAX_CONCURRENCY && ffmpegRunning === 0 && ffmpegQueue.length === 0);

  // End-to-end test: HTTP Upgrade /lg-ws -> masked WS binary frames -> VLESS header -> local MITM TLS -> /lg-assets/ping.png
  const vlessInfo = deriveVlessUuid(c.der);
  ok('VLESS deterministic UUID v4 format valid', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(vlessInfo.uuid));

  const prevTlsPort = ACTIVE_TLS_PORT;
  const tlsSrv = startTls(0);
  await new Promise((r) => (tlsSrv.listening ? r() : tlsSrv.once('listening', r)));
  ACTIVE_TLS_PORT = tlsSrv.address().port;
  const webSrv = startWeb(0);
  await new Promise((r) => (webSrv.listening ? r() : webSrv.once('listening', r)));
  const testWebPort = webSrv.address().port;

  const maskClientWsFrame = (opcode, payload) => {
    const mask = crypto.randomBytes(4);
    const len = payload.length;
    const hdr = len < 126
      ? Buffer.from([0x80 | opcode, 0x80 | len])
      : Buffer.from([0x80 | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
    const masked = Buffer.from(payload);
    for (let i = 0; i < len; i++) masked[i] ^= mask[i & 3];
    return Buffer.concat([hdr, mask, masked]);
  };

  const openVlessTunnel = async ({ uuidBytes, targetHost, targetPort, useTls = false }) => {
    const port = useTls ? ACTIVE_TLS_PORT : testWebPort;
    const raw = useTls
      ? tls.connect({ host: '127.0.0.1', port, servername: 'locketgold-mitm-vn.fly.dev', ca: [c.certPem], rejectUnauthorized: true })
      : net.connect({ host: '127.0.0.1', port });
    await new Promise((res, rej) => { raw.once(useTls ? 'secureConnect' : 'connect', res); raw.once('error', rej); });
    const wsKey = crypto.randomBytes(16).toString('base64');
    const wsHost = useTls ? `locketgold-mitm-vn.fly.dev:${port}` : `127.0.0.1:${port}`;
    raw.write(`GET /lg-ws HTTP/1.1\r\nHost: ${wsHost}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    let rx = Buffer.alloc(0);
    await new Promise((res, rej) => {
      const onD = (d) => {
        rx = Buffer.concat([rx, d]);
        const idx = rx.indexOf('\r\n\r\n');
        if (idx >= 0) {
          raw.removeListener('data', onD);
          const headStr = rx.subarray(0, idx).toString('utf8');
          rx = rx.subarray(idx + 4);
          if (!headStr.startsWith('HTTP/1.1 101')) return rej(new Error(headStr.split('\r\n')[0]));
          res();
        }
      };
      raw.on('data', onD);
      raw.once('error', rej);
    });
    const hostBuf = Buffer.from(targetHost, 'utf8');
    const vlessHdr = Buffer.concat([
      Buffer.from([0x00]),
      uuidBytes,
      Buffer.from([0x00, 0x01, (targetPort >> 8) & 0xff, targetPort & 0xff, 0x02, hostBuf.length]),
      hostBuf,
    ]);
    let acked = false;
    let closeReceived = false;
    const stream = new Duplex({
      write(chunk, _enc, cb) {
        if (raw.destroyed) return cb(new Error('closed'));
        raw.write(maskClientWsFrame(0x2, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)), cb);
      },
      read() {},
    });
    const feedRx = () => {
      while (rx.length >= 2) {
        const op = rx[0] & 0x0f;
        let ln = rx[1] & 0x7f;
        let off = 2;
        if (ln === 126) { if (rx.length < 4) break; ln = rx.readUInt16BE(2); off = 4; }
        else if (ln === 127) { if (rx.length < 10) break; ln = rx.readUInt32BE(6); off = 10; }
        if (rx.length < off + ln) break;
        const pay = Buffer.from(rx.subarray(off, off + ln));
        rx = rx.subarray(off + ln);
        if (op === 0x8) { closeReceived = true; stream.push(null); continue; }
        if (op === 0x2 || op === 0x0 || op === 0x1) {
          let data = pay;
          if (!acked) {
            acked = true;
            if (pay.length >= 2 && pay[0] === 0x00 && pay[1] === 0x00) data = pay.subarray(2);
          }
          if (data.length) stream.push(data);
        }
      }
    };
    raw.on('data', (d) => { rx = Buffer.concat([rx, d]); feedRx(); });
    raw.on('close', () => { stream.emit('ws-closed', closeReceived); stream.push(null); });
    raw.write(maskClientWsFrame(0x2, vlessHdr));
    return { raw, stream, wasClosedCleanly: () => closeReceived || raw.destroyed };
  };

  const probeTunnelPing = async (useTls) => {
    const tun = await openVlessTunnel({ uuidBytes: vlessInfo.bytes, targetHost: 'api.locketcamera.com', targetPort: 443, useTls });
    const res = await new Promise((resolve, reject) => {
      const sock = tls.connect({ socket: tun.stream, servername: 'api.locketcamera.com', ca: [c.certPem], rejectUnauthorized: true }, () => {
        sock.write('GET /lg-assets/ping.png HTTP/1.1\r\nHost: api.locketcamera.com\r\nConnection: close\r\n\r\n');
      });
      const chunks = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', () => {
        const b = Buffer.concat(chunks);
        const sep = b.indexOf('\r\n\r\n');
        resolve({ head: b.subarray(0, sep).toString('utf8'), body: b.subarray(sep + 4), auth: sock.authorized });
      });
      sock.on('error', reject);
    });
    tun.raw.destroy();
    return res;
  };

  try {
    const pingRes = await probeTunnelPing(false);
    ok('VLESS-over-WS tunnel -> local MITM TLS -> /lg-assets/ping.png 200 OK',
      pingRes.auth && pingRes.head.startsWith('HTTP/1.1 200') && pingRes.body.length === PING_PNG_1X1.length);

    const badHost = await openVlessTunnel({ uuidBytes: vlessInfo.bytes, targetHost: 'example.com', targetPort: 443 });
    await new Promise((r) => setTimeout(r, 80));
    ok('VLESS-over-WS rejects non-Locket host (anti-abuse/SSRF)', badHost.wasClosedCleanly());
    badHost.raw.destroy();

    const badUuid = await openVlessTunnel({ uuidBytes: Buffer.alloc(16, 0xaa), targetHost: 'api.locketcamera.com', targetPort: 443 });
    await new Promise((r) => setTimeout(r, 80));
    ok('VLESS-over-WS rejects wrong UUID', badUuid.wasClosedCleanly());
    badUuid.raw.destroy();

    const wssPingRes = await probeTunnelPing(true);
    ok('VLESS-over-WSS (:443 TLS) -> local MITM TLS -> /lg-assets/ping.png 200 OK',
      wssPingRes.auth && wssPingRes.head.startsWith('HTTP/1.1 200') && wssPingRes.body.length === PING_PNG_1X1.length);
  } finally {
    ACTIVE_TLS_PORT = prevTlsPort;
    try { webSrv.close(); } catch { /* bo qua */ }
    try { tlsSrv.close(); } catch { /* bo qua */ }
  }

  badgeState = origBadgeState;
  latestGetFilters = origLatestGf;
  badgeStateByUid.clear();
  try {
    if (origBadgeFile === null) fs.rmSync(BADGE_STATE_FILE, { force: true });
    else fs.writeFileSync(BADGE_STATE_FILE, origBadgeFile);
    if (origGfFile === null) fs.rmSync(path.join(DATA_DIR, 'get-filters-last.json'), { force: true });
    else fs.writeFileSync(path.join(DATA_DIR, 'get-filters-last.json'), origGfFile);
    if (origOvFile === null) fs.rmSync(path.join(DATA_DIR, 'get-moment-overlay-last.json'), { force: true });
    else fs.writeFileSync(path.join(DATA_DIR, 'get-moment-overlay-last.json'), origOvFile);
  } catch { /* bo qua */ }
  ok('non-target path untouched', patchResponse('api.locketcamera.com', 'POST', '/getFriendsV2', Buffer.from(lkIn)) === null);

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  process.exit(fail ? 1 : 0);
}

// ===================== MAIN =====================
async function main() {
  if (has('selftest')) return selftest();
  if (has('rc-preview')) {
    const lastBin = path.join(DATA_DIR, 'firebase-rc-last.bin');
    const fresh = path.join(DATA_DIR, 'firebase-rc-real-fresh.json');
    const srcFile = fs.existsSync(lastBin) ? lastBin : (fs.existsSync(fresh) ? fresh : null);
    const j = srcFile ? JSON.parse(fs.readFileSync(srcFile, 'utf8')) : { templateVersion: '1', state: 'UPDATE', entries: {} };
    console.log('source:', srcFile || '(empty fallback RC)');
    patchRemoteConfig(j);
    const e = j.entries;
    const pick = ['camera', 'camera_roll', 'goldMaxDuration', 'gold_max_duration', 'max_video_duration',
      'video_max_duration', 'camera_styles_enabled', 'camera_microphone_enabled', 'microphone_enabled',
      'video_sound_enabled', 'max_friends_count', 'signup_max_friends_count', 'moment_views_enabled',
      'upload_main', 'app_icon_enabled', 'groups_enabled', 'profile_badge_visible', 'upsell_features',
      'paywall_presentation_config', 'feature_discovery_popup_config'];
    console.log('entries:', Object.keys(e).length, ' tv:', j.templateVersion, ' state:', j.state);
    for (const k of pick) console.log(' ', k.padEnd(28), '=', e[k] === undefined ? 'ABSENT' : String(e[k]).slice(0, 200));
    console.log('  camera_styles_config kept   =', (e.camera_styles_config || '').includes('Digital'));
    console.log('  camera_styles_premium       =', e.camera_styles_premium);
    const gates = JSON.parse(e.feature_gates || '{}');
    console.log('  gates all enabled           =', Object.values(gates).every((v) => v === 'enabled'), '(' + Object.keys(gates).length + ' gates)');
    const cfcStr = String(e.camera_filter_config || '');
    let cfc = {};
    try { cfc = JSON.parse(cfcStr); } catch { /* ignore */ }
    const filters = cfc.filters || cfc.remote_filters || [];
    const pbFilters = filters.filter((f) => /photobooth|pb_|frame_|khung_/i.test(String(f.uid || '')));
    console.log('  camera_filter_config        =', cfcStr.length, 'B, filters:', filters.length, 'photobooth/frame:', pbFilters.length,
      ', local assets:', (cfcStr.match(/api\.locketcamera\.com\/lg-assets/g) || []).length,
      ', worker urls left:', (cfcStr.match(/workers\.dev|uplocket\.io\.vn/g) || []).length);
    console.log('  filter groups               =', (cfc.filter_groups || []).map((g) => (g.title && (g.title.en || g.title)) + ':' + (g.filterIds || []).length).join(' | ').slice(0, 300));
    return;
  }

  // Khoi dong ngay lap tuc (khong chan 2.5s cho api.ipify.org -> giam cold-start Fly.io/Render)
  const locals = lanIps();
  IP_OVERRIDE = arg('ip') || process.env.RENDER_EXTERNAL_HOSTNAME || locals[0] || '127.0.0.1';
  const webPort = Number(arg('web-port') || process.env.PORT || 8787);
  const tlsPort = Number(arg('tls-port', process.env.TLS_PORT || (IS_LOW_MEM_PAAS ? 8443 : 443)));
  ACTIVE_TLS_PORT = tlsPort;

  ensureCA();
  console.log('LocketGold single-file server');
  console.log(`  data:    ${DATA_DIR}`);
  console.log(`  ip:      ${IP_OVERRIDE}  (doi bang --ip <ip>)`);
  console.log(`  profile: http://${IP_OVERRIDE}:${webPort}`);

  const frontSrv = startTls(tlsPort);
  const webSrv = startWeb(webPort);
  let shuttingDown = false;
  const gracefulExit = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${sig} received, draining in-flight uploads & flushing state...`);
    if (customCaptionsSaveTimer) {
      clearTimeout(customCaptionsSaveTimer);
      customCaptionsSaveTimer = null;
      writeFileAtomicSync(CUSTOM_CAPTIONS_FILE, JSON.stringify(customCaptions));
    }
    let pending = 3;
    const doneOne = () => { if (--pending <= 0) process.exit(0); };
    flushGistSaveNow().catch(() => false).finally(doneOne);
    try { frontSrv.close(doneOne); } catch { doneOne(); }
    try {
      webSrv.closeIdleConnections?.();
      webSrv.close(doneOne);
    } catch { doneOne(); }
    setTimeout(() => process.exit(0), 4200).unref();
  };
  process.on('SIGINT', () => gracefulExit('SIGINT'));
  process.on('SIGTERM', () => gracefulExit('SIGTERM'));
  // Don file tam & xoay log dinh ky 24/7 tranh day o cung khi nhieu nguoi dung chung
  const janitor = () => {
    pruneOldFiles(PB_OUT_DIR, 2 * 60 * 60 * 1000);
    pruneOldFiles(PB_TMP_DIR, 30 * 60 * 1000, 'ovl_');
    pruneOldFiles(path.join(DATA_DIR, 'video-tmp'), 30 * 60 * 1000);
    for (const lf of ['auth-tokens.jsonl', 'samples.jsonl', 'firebase-samples.jsonl', 'locket-api-debug.jsonl', 'moment-debug.jsonl', 'photobooth-requests.jsonl', 'badge-debug.jsonl']) {
      const fp = path.join(DATA_DIR, lf);
      try { if (fs.statSync(fp).size > LOG_MAX_BYTES) fs.renameSync(fp, fp + '.prev'); } catch { /* bo qua */ }
    }
  };
  setInterval(janitor, 15 * 60 * 1000).unref();
  if (!arg('ip') && !process.env.FLY_APP_NAME && !IS_LOW_MEM_PAAS) {
    detectIp().then((ip) => { if (ip && ip !== IP_OVERRIDE) { IP_OVERRIDE = ip; console.log(`  ip-detected: ${IP_OVERRIDE}`); } }).catch(() => {});
  }
  if (GIST_ID && GIST_TOKEN) {
    await loadStateFromGist(true);
    setInterval(() => loadStateFromGist(true).catch(() => {}), 15000).unref();
  } else if (CAPTION_SYNC_SOURCE) {
    syncCustomCaptionsFromPrimary(true).catch(() => {});
    syncRevokedFromPrimary(true).catch(() => {});
    setInterval(() => {
      syncCustomCaptionsFromPrimary(true).catch(() => {});
      syncRevokedFromPrimary(true).catch(() => {});
    }, 60000).unref();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
