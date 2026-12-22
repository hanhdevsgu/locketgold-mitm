import crypto from 'node:crypto';

const MASTER_SEED_CACHE = new Map();
const RATE_BUCKETS = new Map();

function getMasterSecretMaterial() {
  const parts = [
    process.env.LOCKETGOLD_JWT_SECRET,
    process.env.LOCKETGOLD_ADMIN_SECRET,
    process.env.LOCKETGOLD_GIST_TOKEN,
    process.env.LOCKETGOLD_ADMIN_API_KEY,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join('|lg-master-v2|');
  if (!process.env.VERCEL && !process.env.VERCEL_ENV) {
    // Local dev / --selftest deterministic fallback only outside Vercel runtime
    return 'locketgold-local-dev-master-key-do-not-use-in-prod-v2';
  }
  throw new Error('Missing server secret env (LOCKETGOLD_JWT_SECRET / LOCKETGOLD_ADMIN_SECRET)');
}

function getStretchedKeyPair(typ) {
  const t = String(typ || 'usr');
  const material = getMasterSecretMaterial();
  const cacheKey = `${t}:${material.length}:${crypto.createHash('sha256').update(material).digest('hex').slice(0, 12)}`;
  if (MASTER_SEED_CACHE.has(cacheKey)) return MASTER_SEED_CACHE.get(cacheKey);

  // Scrypt + 8 chained HMAC-SHA512 rounds to stretch distinct encKey (32B) and macKey (64B) per token type
  let state = crypto.scryptSync(material, `locketgold:${t}:salt:v2`, 64, { N: 4096, r: 8, p: 1 });
  for (let r = 0; r < 8; r += 1) {
    state = crypto.createHmac('sha512', state).update(`lg-stretch-round-${r}:${t}`).digest();
  }
  const encKey = crypto.createHmac('sha256', state).update(`lg-enc-key:${t}:aes256gcm`).digest();
  const macKey = crypto.createHmac('sha512', state).update(`lg-mac-key:${t}:hmac512x8`).digest();
  const pair = { encKey, macKey };
  MASTER_SEED_CACHE.set(cacheKey, pair);
  return pair;
}

function toB64Url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function fromB64Url(str) {
  return Buffer.from(String(str || ''), 'base64url');
}

function computeChainedHmac8(macKey, dataStr, typ) {
  let acc = Buffer.from(String(dataStr || ''), 'utf8');
  for (let r = 0; r < 8; r += 1) {
    acc = crypto
      .createHmac('sha512', macKey)
      .update(acc)
      .update(`|lg-jwt-mac-r${r}|${typ}|${dataStr}`)
      .digest();
  }
  return acc;
}

export function hashPassword(password) {
  const pw = String(password || '');
  if (!pw) throw new Error('Empty password');
  const salt = crypto.randomBytes(16);
  const scryptOut = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  const pbkdfOut = crypto.pbkdf2Sync(scryptOut, salt, 12000, 64, 'sha512');
  return `lgp2$${salt.toString('hex')}$${pbkdfOut.toString('hex')}`;
}

export function verifyPassword(password, storedHash) {
  try {
    const pw = String(password || '');
    const stored = String(storedHash || '');
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'lgp2') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (salt.length !== 16 || expected.length !== 64) return false;
    const scryptOut = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
    const actual = crypto.pbkdf2Sync(scryptOut, salt, 12000, 64, 'sha512');
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signHardenedJwt(claims = {}, typ = 'usr', ttlSec = 7 * 86400) {
  const tokenTyp = String(typ || 'usr');
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.max(60, Math.floor(Number(ttlSec) || 7 * 86400));
  const jti = crypto.randomBytes(12).toString('hex');
  const { encKey, macKey } = getStretchedKeyPair(tokenTyp);

  const header = {
    alg: 'A256GCM-H512x8',
    typ: 'LGJWT',
    subTyp: tokenTyp,
    iat: nowSec,
    exp: expSec,
    jti,
  };
  const payload = {
    ...claims,
    typ: tokenTyp,
    iat: nowSec,
    exp: expSec,
    jti,
  };

  const hdrB64 = toB64Url(JSON.stringify(header));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(Buffer.from(`${hdrB64}|${tokenTyp}`, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const body = `${hdrB64}.${toB64Url(iv)}.${toB64Url(ciphertext)}.${toB64Url(tag)}`;
  const mac = computeChainedHmac8(macKey, body, tokenTyp);
  return `${body}.${toB64Url(mac)}`;
}

export function verifyHardenedJwt(token, expectedTyp = 'usr') {
  try {
    const tokenTyp = String(expectedTyp || 'usr');
    const raw = String(token || '').trim();
    if (!raw || raw.length > 4096) return null;
    const parts = raw.split('.');
    if (parts.length !== 5) return null;
    const [hdrB64, ivB64, ctB64, tagB64, sigB64] = parts;
    const body = `${hdrB64}.${ivB64}.${ctB64}.${tagB64}`;
    const { encKey, macKey } = getStretchedKeyPair(tokenTyp);

    const expectedMac = computeChainedHmac8(macKey, body, tokenTyp);
    const actualMac = fromB64Url(sigB64);
    if (actualMac.length !== expectedMac.length) return null;
    if (!crypto.timingSafeEqual(actualMac, expectedMac)) return null;

    const header = JSON.parse(fromB64Url(hdrB64).toString('utf8'));
    if (!header || header.alg !== 'A256GCM-H512x8' || header.subTyp !== tokenTyp) return null;

    const iv = fromB64Url(ivB64);
    const ciphertext = fromB64Url(ctB64);
    const tag = fromB64Url(tagB64);
    if (iv.length !== 12 || tag.length !== 16) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAAD(Buffer.from(`${hdrB64}|${tokenTyp}`, 'utf8'));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const payload = JSON.parse(plain);

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || payload.typ !== tokenTyp) return null;
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= nowSec) return null;
    if (String(payload.jti || '') !== String(header.jti || '')) return null;
    return payload;
  } catch {
    return null;
  }
}

export function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex');
}

export function hashSessionToken(token) {
  return crypto
    .createHmac('sha256', getStretchedKeyPair('token-store').macKey)
    .update(String(token || ''), 'utf8')
    .digest('hex');
}

export function parseCookies(req) {
  const out = {};
  const raw = String(req?.headers?.cookie || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function serializeCookie(req, name, value, maxAgeSec = 7 * 86400) {
  const isHttps =
    String(req?.headers?.['x-forwarded-proto'] || '').includes('https') ||
    Boolean(process.env.VERCEL);
  const parts = [
    `${name}=${encodeURIComponent(String(value || ''))}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(Number(maxAgeSec) || 0))}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function getClientIp(req) {
  const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const rip = String(req?.socket?.remoteAddress || req?.headers?.['x-real-ip'] || '').trim();
  return xff || rip || '0.0.0.0';
}

export function checkRateLimit(bucket, ip, maxAttempts = 20, windowMs = 10 * 60 * 1000) {
  const key = `${bucket}:${ip || '0.0.0.0'}`;
  const now = Date.now();
  let rec = RATE_BUCKETS.get(key);
  if (!rec || now - rec.start > windowMs) {
    rec = { count: 0, start: now };
  }
  rec.count += 1;
  RATE_BUCKETS.set(key, rec);
  if (RATE_BUCKETS.size > 4000) {
    const oldest = RATE_BUCKETS.keys().next().value;
    if (oldest) RATE_BUCKETS.delete(oldest);
  }
  return rec.count <= maxAttempts;
}
