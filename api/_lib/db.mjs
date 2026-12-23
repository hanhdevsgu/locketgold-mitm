import crypto from 'node:crypto';
import { hashSessionToken } from './security.mjs';
import { ensureSqlSchema, getSqlPool, hasSqlDatabase, withTransaction } from './sql.mjs';

const DEFAULT_SITE_CONFIG = Object.freeze({
  stdPrice: 20000,
  fullPrice: 40000,
  stdMaxUsers: 1,
  fullMaxUsers: 1,
  bankCode: 'MB',
  bankBin: '970422',
  bankAccount: '0782771712',
  bankOwner: 'PHAN THANH DAT',
  noticeText: '',
  noticeActive: false,
});

const QR_TTL_MS = 5 * 60 * 1000;

let memoryTestDb = null;
let gistReadCache = { ts: 0, data: null };
let siteConfigCache = { ts: 0, data: null };
const READ_CACHE_TTL_MS = 3000;
const SITE_CONFIG_CACHE_TTL_MS = 15000;

export function setInMemoryTestDb(initialState = null) {
  siteConfigCache = { ts: 0, data: null };
  if (initialState === null) {
    memoryTestDb = null;
    gistReadCache = { ts: 0, data: null };
    return;
  }
  const s = initialState && typeof initialState === 'object' ? initialState : {};
  memoryTestDb = {
    updatedAt: new Date().toISOString(),
    customCaptions: s.customCaptions || { items: [], overrides: {}, hiddenIds: [], onlyCustom: false, updatedAt: '' },
    trackedUsers: Array.isArray(s.trackedUsers) ? s.trackedUsers : [],
    revoked: Array.isArray(s.revoked) ? s.revoked : [],
    userPlans: s.userPlans && typeof s.userPlans === 'object' ? s.userPlans : {},
    accounts: s.accounts && typeof s.accounts === 'object' ? s.accounts : {},
    admins: s.admins && typeof s.admins === 'object' ? s.admins : {},
    authTokens: s.authTokens && typeof s.authTokens === 'object' ? s.authTokens : {},
    orders: s.orders && typeof s.orders === 'object' ? s.orders : {},
    topups: s.topups && typeof s.topups === 'object' ? s.topups : {},
    walletTxs: Array.isArray(s.walletTxs) ? s.walletTxs : [],
    siteConfig: getEffectiveSiteConfig(s),
  };
  gistReadCache = { ts: 0, data: null };
}

export function isTestMemoryMode() {
  return memoryTestDb !== null;
}

export function usePg() {
  return memoryTestDb === null && hasSqlDatabase();
}

export function getDefaultSiteConfig() {
  return { ...DEFAULT_SITE_CONFIG };
}

export function getEffectiveSiteConfig(state) {
  const raw = state?.siteConfig && typeof state.siteConfig === 'object' ? state.siteConfig : state || {};
  const stdPrice = Math.max(1000, Math.round(Number(raw.stdPrice ?? raw.std_price ?? DEFAULT_SITE_CONFIG.stdPrice)));
  const fullPrice = Math.max(1000, Math.round(Number(raw.fullPrice ?? raw.full_price ?? DEFAULT_SITE_CONFIG.fullPrice)));
  const stdMaxUsers = Math.max(1, Math.min(10, Math.round(Number(raw.stdMaxUsers ?? raw.std_max_users ?? DEFAULT_SITE_CONFIG.stdMaxUsers))));
  const fullMaxUsers = Math.max(1, Math.min(10, Math.round(Number(raw.fullMaxUsers ?? raw.full_max_users ?? DEFAULT_SITE_CONFIG.fullMaxUsers))));
  const noticeText = String(raw.noticeText ?? raw.notice_text ?? '').trim().slice(0, 260);
  const noticeActiveRaw = raw.noticeActive ?? raw.notice_active;
  return {
    stdPrice,
    fullPrice,
    stdMaxUsers,
    fullMaxUsers,
    bankCode: String(raw.bankCode ?? raw.bank_code ?? DEFAULT_SITE_CONFIG.bankCode).trim().toUpperCase(),
    bankBin: String(raw.bankBin ?? raw.bank_bin ?? DEFAULT_SITE_CONFIG.bankBin).trim(),
    bankAccount: (() => {
      const acc = String(raw.bankAccount ?? raw.bank_account ?? DEFAULT_SITE_CONFIG.bankAccount).trim();
      return (!acc || acc === '0589822346') ? '0782771712' : acc;
    })(),
    bankOwner: (() => {
      const own = String(raw.bankOwner ?? raw.bank_owner ?? DEFAULT_SITE_CONFIG.bankOwner).trim().toUpperCase();
      return (!own || own === 'NGUYEN HOANG ANH') ? 'PHAN THANH DAT' : own;
    })(),
    noticeText,
    noticeActive: Boolean(noticeActiveRaw && noticeText),
  };
}

function getGistCreds() {
  return {
    id: String(process.env.LOCKETGOLD_GIST_ID || '').trim(),
    token: String(process.env.LOCKETGOLD_GIST_TOKEN || '').trim(),
  };
}

function ensureGistShape(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    ...s,
    updatedAt: String(s.updatedAt || new Date().toISOString()),
    customCaptions: s.customCaptions && typeof s.customCaptions === 'object'
      ? s.customCaptions
      : { items: [], overrides: {}, hiddenIds: [], onlyCustom: false, updatedAt: '' },
    trackedUsers: Array.isArray(s.trackedUsers) ? s.trackedUsers : [],
    revoked: Array.isArray(s.revoked) ? s.revoked : [],
    userPlans: s.userPlans && typeof s.userPlans === 'object' ? s.userPlans : {},
    accounts: s.accounts && typeof s.accounts === 'object' ? s.accounts : {},
    orders: s.orders && typeof s.orders === 'object' ? s.orders : {},
    siteConfig: getEffectiveSiteConfig(s),
  };
}

// Low-level Gist read/write (still used by EC2 captions/trackedUsers mirror + legacy fallback)
export async function dbRead(force = false) {
  if (memoryTestDb !== null) {
    return ensureGistShape(JSON.parse(JSON.stringify(memoryTestDb)));
  }
  const now = Date.now();
  if (!force && gistReadCache.data && now - gistReadCache.ts < READ_CACHE_TTL_MS) {
    return ensureGistShape(JSON.parse(JSON.stringify(gistReadCache.data)));
  }
  const { id, token } = getGistCreds();
  if (!id || !token) return null;
  try {
    const r = await fetch(`https://api.github.com/gists/${encodeURIComponent(id)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'locketgold-vercel-db',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const content = j?.files?.['locketgold-state.json']?.content;
    const parsed = content ? JSON.parse(content.replace(/^\uFEFF/, '')) : {};
    const shaped = ensureGistShape(parsed);
    gistReadCache = { ts: Date.now(), data: shaped };
    return ensureGistShape(JSON.parse(JSON.stringify(shaped)));
  } catch {
    return null;
  }
}

export async function dbUpdate(mutator) {
  gistReadCache = { ts: 0, data: null };
  if (memoryTestDb !== null) {
    const draft = ensureGistShape(JSON.parse(JSON.stringify(memoryTestDb)));
    const next = (await mutator(draft)) || draft;
    if (next && next.__abort) return { ok: false, error: next.error || 'aborted', state: draft, code: next.code || 400 };
    next.updatedAt = new Date().toISOString();
    memoryTestDb = { ...memoryTestDb, ...next };
    return { ok: true, state: ensureGistShape(memoryTestDb) };
  }

  const { id, token } = getGistCreds();
  if (!id || !token) return { ok: false, error: 'Database chưa cấu hình.' };
  try {
    const current = await dbRead(true);
    if (!current) return { ok: false, error: 'Không đọc được Gist hiện tại.' };
    const next = (await mutator(current)) || current;
    if (next && next.__abort) return { ok: false, error: next.error || 'Thao tác bị từ chối.', code: next.code || 400 };
    next.updatedAt = new Date().toISOString();

    const r = await fetch(`https://api.github.com/gists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'locketgold-vercel-db',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        files: {
          'locketgold-state.json': {
            content: JSON.stringify(next, null, 2),
          },
        },
      }),
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) return { ok: false, error: `Ghi Gist thất bại (HTTP ${r.status}).` };
    gistReadCache = { ts: Date.now(), data: ensureGistShape(next) };
    return { ok: true, state: ensureGistShape(next) };
  } catch (e) {
    return { ok: false, error: e?.message || 'Lỗi kết nối Database.' };
  }
}

export async function dbInit({ seedAdminUser = 'admin', seedAdminHash = '' } = {}) {
  if (memoryTestDb !== null) {
    const adm = String(seedAdminUser || 'admin').trim().toLowerCase();
    if (!memoryTestDb.admins[adm] && seedAdminHash) {
      memoryTestDb.admins[adm] = {
        username: adm,
        passwordHash: seedAdminHash,
        tokenVersion: 1,
        createdAt: new Date().toISOString(),
      };
    }
    return true;
  }
  if (!usePg()) return true;
  return ensureSqlSchema({
    seedAdminUser,
    seedAdminHash,
    legacyGistStateFn: () => dbRead(false),
  });
}

export function normalizeAccountUsername(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(s)) return '';
  if (s === 'admin' || s === 'root' || s === 'system') return '';
  return s;
}

export function normalizeLocketUsername(raw) {
  const s = String(raw || '').trim().replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{0,31}$/.test(s)) return '';
  return s;
}

export function generateCode(prefix = 'LG') {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(6);
  let out = String(prefix || 'LG');
  for (let i = 0; i < 6; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export const generateOrderCode = () => generateCode('LG');

// ===================== ADMIN CREDENTIALS (STORED IN SERVER SQL DB) =====================
export async function getAdminAccount(username, seedFallback = null) {
  const clean = String(username || 'admin').trim().toLowerCase();
  if (usePg()) {
    await dbInit(seedFallback || {});
    const p = getSqlPool();
    let { rows } = await p.query(
      `SELECT username, password_hash AS "passwordHash", token_version AS "tokenVersion", role, updated_at AS "updatedAt"
       FROM admin_accounts WHERE username = $1`,
      [clean]
    );
    // Guarantee initial admin row even if dbInit was triggered earlier by a public route without seedFallback
    if (!rows[0] && seedFallback?.seedAdminHash && clean === String(seedFallback.seedAdminUser || 'admin').trim().toLowerCase()) {
      await p.query(
        `INSERT INTO admin_accounts (username, password_hash) VALUES ($1, $2) ON CONFLICT (username) DO NOTHING`,
        [clean, String(seedFallback.seedAdminHash)]
      );
      ({ rows } = await p.query(
        `SELECT username, password_hash AS "passwordHash", token_version AS "tokenVersion", role, updated_at AS "updatedAt"
         FROM admin_accounts WHERE username = $1`,
        [clean]
      ));
    }
    return rows[0] || null;
  }
  if (memoryTestDb !== null) {
    await dbInit(seedFallback || {});
    return memoryTestDb.admins[clean] || null;
  }
  return seedFallback?.seedAdminHash ? { username: clean, passwordHash: seedFallback.seedAdminHash, tokenVersion: 1 } : null;
}

export async function updateAdminPassword(username, newPasswordHash) {
  const clean = String(username || 'admin').trim().toLowerCase();
  if (usePg()) {
    await dbInit();
    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO admin_accounts (username, password_hash, token_version, updated_at)
         VALUES ($1, $2, 1, NOW())
         ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, token_version = admin_accounts.token_version + 1, updated_at = NOW()`,
        [clean, String(newPasswordHash)]
      );
      await client.query(`UPDATE auth_tokens SET revoked = TRUE WHERE subject = $1 AND typ = 'adm'`, [clean]);
    });
    return { ok: true };
  }
  if (memoryTestDb !== null) {
    const cur = memoryTestDb.admins[clean] || { username: clean, tokenVersion: 0 };
    memoryTestDb.admins[clean] = {
      username: clean,
      passwordHash: String(newPasswordHash),
      tokenVersion: Number(cur.tokenVersion || 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    for (const t of Object.values(memoryTestDb.authTokens)) {
      if (t.subject === clean && t.typ === 'adm') t.revoked = true;
    }
    return { ok: true };
  }
  return { ok: false, error: 'SQL database unavailable' };
}

// ===================== HASHED AUTH TOKENS IN DB =====================
export async function storeHashedSessionToken({ token, subject, typ = 'usr', ttlSec = 7 * 86400 }) {
  const tokenHash = hashSessionToken(token);
  const sub = String(subject || '').trim().toLowerCase();
  const tokenTyp = typ === 'adm' ? 'adm' : 'usr';
  const expDate = new Date(Date.now() + Math.max(60, Number(ttlSec || 86400)) * 1000);

  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    await p.query(
      `INSERT INTO auth_tokens (token_hash, subject, typ, expires_at, revoked)
       VALUES ($1, $2, $3, $4, FALSE)
       ON CONFLICT (token_hash) DO UPDATE SET revoked = FALSE, expires_at = EXCLUDED.expires_at`,
      [tokenHash, sub, tokenTyp, expDate.toISOString()]
    );
    return tokenHash;
  }
  if (memoryTestDb !== null) {
    memoryTestDb.authTokens[tokenHash] = {
      tokenHash,
      subject: sub,
      typ: tokenTyp,
      expiresAt: expDate.toISOString(),
      revoked: false,
    };
    return tokenHash;
  }
  return tokenHash;
}

export async function verifyStoredSessionToken(token, expectedTyp = 'usr') {
  const tokenHash = hashSessionToken(token);
  const tokenTyp = expectedTyp === 'adm' ? 'adm' : 'usr';
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(
      `SELECT subject, typ, expires_at AS "expiresAt", revoked
       FROM auth_tokens
       WHERE token_hash = $1 AND typ = $2 AND revoked = FALSE AND expires_at > NOW()`,
      [tokenHash, tokenTyp]
    );
    return rows[0] || null;
  }
  if (memoryTestDb !== null) {
    const rec = memoryTestDb.authTokens[tokenHash];
    if (!rec || rec.typ !== tokenTyp || rec.revoked) return null;
    if (Date.parse(rec.expiresAt) <= Date.now()) return null;
    return rec;
  }
  return { subject: 'stateless', typ: tokenTyp };
}

export async function revokeStoredSessionToken(token) {
  if (!token) return false;
  const tokenHash = hashSessionToken(token);
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    await p.query(`UPDATE auth_tokens SET revoked = TRUE WHERE token_hash = $1`, [tokenHash]);
    return true;
  }
  if (memoryTestDb !== null && memoryTestDb.authTokens[tokenHash]) {
    memoryTestDb.authTokens[tokenHash].revoked = true;
    return true;
  }
  return false;
}

// ===================== SITE CONFIG =====================
export async function getSiteConfig() {
  const now = Date.now();
  if (memoryTestDb === null && siteConfigCache.data && (now - siteConfigCache.ts < SITE_CONFIG_CACHE_TTL_MS)) {
    return siteConfigCache.data;
  }
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(`SELECT * FROM site_settings WHERE id = 1`);
    const cfg = getEffectiveSiteConfig(rows[0] || {});
    siteConfigCache = { ts: now, data: cfg };
    return cfg;
  }
  const st = await dbRead();
  const cfg = getEffectiveSiteConfig(st);
  if (memoryTestDb === null) siteConfigCache = { ts: now, data: cfg };
  return cfg;
}

export async function updateSiteConfig(body = {}) {
  siteConfigCache = { ts: 0, data: null };
  const cur = await getSiteConfig();
  const next = getEffectiveSiteConfig({
    ...cur,
    stdPrice: body.stdPrice ?? cur.stdPrice,
    stdMaxUsers: body.stdMaxUsers ?? cur.stdMaxUsers,
    fullPrice: body.fullPrice ?? cur.fullPrice,
    fullMaxUsers: body.fullMaxUsers ?? cur.fullMaxUsers,
    bankAccount: body.bankAccount ?? cur.bankAccount,
    bankOwner: body.bankOwner ?? cur.bankOwner,
    noticeText: body.noticeText ?? cur.noticeText,
    noticeActive: body.noticeActive !== undefined ? Boolean(body.noticeActive) : Boolean(String(body.noticeText ?? cur.noticeText).trim()),
  });
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    await p.query(
      `UPDATE site_settings
       SET std_price = $1, full_price = $2, std_max_users = $3, full_max_users = $4,
           bank_account = $5, bank_owner = $6, notice_text = $7, notice_active = $8, updated_at = NOW()
       WHERE id = 1`,
      [next.stdPrice, next.fullPrice, next.stdMaxUsers, next.fullMaxUsers, next.bankAccount, next.bankOwner, next.noticeText, next.noticeActive]
    );
    return { ok: true, siteConfig: next };
  }
  await dbUpdate((st) => {
    st.siteConfig = next;
    return st;
  });
  return { ok: true, siteConfig: next };
}

// ===================== CUSTOMER ACCOUNTS =====================
export async function createCustomerAccount({ username, passwordHash, email = '' }) {
  const cleanU = normalizeAccountUsername(username);
  if (!cleanU) return { ok: false, error: 'Tên đăng nhập không hợp lệ.', code: 400 };
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(
      `INSERT INTO customer_accounts (username, password_hash, email, balance, token_version, banned)
       VALUES ($1, $2, $3, 0, 1, FALSE)
       ON CONFLICT (username) DO NOTHING
       RETURNING username, email, balance::bigint AS balance, token_version AS "tokenVersion", created_at AS "createdAt"`,
      [cleanU, String(passwordHash), String(email || '').trim().slice(0, 120)]
    );
    if (!rows.length) {
      return { ok: false, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác hoặc đăng nhập.', code: 409 };
    }
    return { ok: true, account: { ...rows[0], balance: Number(rows[0].balance || 0) } };
  }
  if (memoryTestDb !== null) {
    if (memoryTestDb.accounts[cleanU]) {
      return { ok: false, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác hoặc đăng nhập.', code: 409 };
    }
    const acc = {
      username: cleanU,
      passwordHash: String(passwordHash),
      email: String(email || '').trim().slice(0, 120),
      balance: 0,
      tokenVersion: 1,
      banned: false,
      createdAt: new Date().toISOString(),
    };
    memoryTestDb.accounts[cleanU] = acc;
    return { ok: true, account: { username: acc.username, email: acc.email, balance: 0, tokenVersion: 1 } };
  }
  return { ok: false, error: 'Database unavailable', code: 500 };
}

export async function getCustomerAccount(username) {
  const cleanU = String(username || '').trim().toLowerCase();
  if (!cleanU) return null;
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(
      `SELECT username, password_hash AS "passwordHash", email, balance::bigint AS balance,
              token_version AS "tokenVersion", banned, created_at AS "createdAt"
       FROM customer_accounts WHERE username = $1`,
      [cleanU]
    );
    if (!rows[0]) return null;
    return { ...rows[0], balance: Number(rows[0].balance || 0) };
  }
  if (memoryTestDb !== null) {
    const a = memoryTestDb.accounts[cleanU];
    return a ? { ...a, balance: Number(a.balance || 0) } : null;
  }
  return null;
}

export async function listCustomerAccounts() {
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(
      `SELECT username, email, balance::bigint AS balance, token_version AS "tokenVersion",
              banned, last_login_at AS "lastLoginAt", created_at AS "createdAt"
       FROM customer_accounts ORDER BY created_at DESC LIMIT 500`
    );
    return rows.map((r) => ({ ...r, balance: Number(r.balance || 0) }));
  }
  if (memoryTestDb !== null) {
    return Object.values(memoryTestDb.accounts)
      .map((a) => ({ username: a.username, email: a.email || '', balance: Number(a.balance || 0), banned: Boolean(a.banned), createdAt: a.createdAt }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }
  return [];
}

// ===================== ATOMIC IDEMPOTENT WALLET LEDGER =====================
export async function adjustWalletBalance({
  username,
  deltaAmount,
  txType = 'admin_credit',
  txCode = '',
  idempotencyKey = '',
  bankTxId = '',
  note = '',
  createdBy = 'system',
}) {
  const cleanU = String(username || '').trim().toLowerCase();
  const delta = Math.round(Number(deltaAmount || 0));
  if (!cleanU || !Number.isFinite(delta) || delta === 0) {
    return { ok: false, error: 'Số tiền hoặc username không hợp lệ.', code: 400 };
  }
  const cleanIdemp = String(idempotencyKey || '').trim().slice(0, 120) || null;
  const cleanBankTx = String(bankTxId || '').trim().slice(0, 120) || null;
  const cleanCode = String(txCode || generateCode('TX')).trim().toUpperCase();

  if (usePg()) {
    await dbInit();
    try {
      return await withTransaction(async (client) => {
        if (cleanIdemp) {
          const prev = await client.query(
            `SELECT id, tx_code AS "txCode", account_user AS "accountUser", tx_type AS "txType",
                    amount::bigint AS amount, balance_after::bigint AS "balanceAfter", note, created_at AS "createdAt"
             FROM wallet_transactions WHERE idempotency_key = $1`,
            [cleanIdemp]
          );
          if (prev.rows[0]) {
            return {
              ok: true,
              idempotentHit: true,
              tx: { ...prev.rows[0], amount: Number(prev.rows[0].amount), balanceAfter: Number(prev.rows[0].balanceAfter) },
              balanceAfter: Number(prev.rows[0].balanceAfter),
            };
          }
        }
        if (cleanBankTx) {
          const prevB = await client.query(
            `SELECT id, tx_code AS "txCode", account_user AS "accountUser", balance_after::bigint AS "balanceAfter"
             FROM wallet_transactions WHERE bank_tx_id = $1`,
            [cleanBankTx]
          );
          if (prevB.rows[0]) {
            return { ok: true, duplicateBankTx: true, tx: prevB.rows[0], balanceAfter: Number(prevB.rows[0].balanceAfter) };
          }
        }

        const accCheck = await client.query(`SELECT username, balance::bigint AS balance FROM customer_accounts WHERE username = $1 FOR UPDATE`, [cleanU]);
        if (!accCheck.rows[0]) {
          return { ok: false, error: `Không tìm thấy tài khoản "${cleanU}" trong database.`, code: 404 };
        }
        const upd = await client.query(
          `UPDATE customer_accounts SET balance = balance + $1
           WHERE username = $2 AND balance + $1 >= 0
           RETURNING balance::bigint AS balance`,
          [delta, cleanU]
        );
        if (!upd.rows[0]) {
          return { ok: false, error: 'Số dư tài khoản không đủ để thực hiện giao dịch.', code: 402 };
        }
        const balanceAfter = Number(upd.rows[0].balance);
        const ins = await client.query(
          `INSERT INTO wallet_transactions (tx_code, account_user, tx_type, amount, balance_after, idempotency_key, bank_tx_id, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, tx_code AS "txCode", account_user AS "accountUser", tx_type AS "txType",
                     amount::bigint AS amount, balance_after::bigint AS "balanceAfter", note, created_by AS "createdBy", created_at AS "createdAt"`,
          [cleanCode, cleanU, txType, delta, balanceAfter, cleanIdemp, cleanBankTx, String(note || '').slice(0, 200), String(createdBy || 'system').slice(0, 40)]
        );
        return {
          ok: true,
          balanceAfter,
          tx: { ...ins.rows[0], amount: Number(ins.rows[0].amount), balanceAfter: Number(ins.rows[0].balanceAfter) },
        };
      });
    } catch (e) {
      if (e && e.code === '23505') {
        return { ok: true, idempotentHit: true, note: 'Duplicate key caught atomically' };
      }
      return { ok: false, error: e?.message || 'Lỗi giao dịch SQL.', code: 500 };
    }
  }

  if (memoryTestDb !== null) {
    if (cleanIdemp) {
      const hit = memoryTestDb.walletTxs.find((t) => t.idempotencyKey === cleanIdemp);
      if (hit) return { ok: true, idempotentHit: true, tx: hit, balanceAfter: hit.balanceAfter };
    }
    if (cleanBankTx) {
      const hitB = memoryTestDb.walletTxs.find((t) => t.bankTxId === cleanBankTx);
      if (hitB) return { ok: true, duplicateBankTx: true, tx: hitB, balanceAfter: hitB.balanceAfter };
    }
    const acc = memoryTestDb.accounts[cleanU];
    if (!acc) return { ok: false, error: `Không tìm thấy tài khoản "${cleanU}" trong database.`, code: 404 };
    const nextBal = Number(acc.balance || 0) + delta;
    if (nextBal < 0) return { ok: false, error: 'Số dư tài khoản không đủ.', code: 402 };
    acc.balance = nextBal;
    const tx = {
      id: memoryTestDb.walletTxs.length + 1,
      txCode: cleanCode,
      accountUser: cleanU,
      txType,
      amount: delta,
      balanceAfter: nextBal,
      idempotencyKey: cleanIdemp,
      bankTxId: cleanBankTx,
      note: String(note || ''),
      createdBy: String(createdBy || 'system'),
      createdAt: new Date().toISOString(),
    };
    memoryTestDb.walletTxs.unshift(tx);
    return { ok: true, tx, balanceAfter: nextBal };
  }
  return { ok: false, error: 'Database unavailable', code: 500 };
}

export async function listWalletTransactions(accountUser = '') {
  const cleanU = String(accountUser || '').trim().toLowerCase();
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const q = cleanU
      ? p.query(
          `SELECT id, tx_code AS "txCode", account_user AS "accountUser", tx_type AS "txType",
                  amount::bigint AS amount, balance_after::bigint AS "balanceAfter", note, created_by AS "createdBy", created_at AS "createdAt"
           FROM wallet_transactions WHERE account_user = $1 ORDER BY created_at DESC LIMIT 80`,
          [cleanU]
        )
      : p.query(
          `SELECT id, tx_code AS "txCode", account_user AS "accountUser", tx_type AS "txType",
                  amount::bigint AS amount, balance_after::bigint AS "balanceAfter", bank_tx_id AS "bankTxId", note, created_by AS "createdBy", created_at AS "createdAt"
           FROM wallet_transactions ORDER BY created_at DESC LIMIT 120`
        );
    const { rows } = await q;
    return rows.map((r) => ({ ...r, amount: Number(r.amount), balanceAfter: Number(r.balanceAfter) }));
  }
  if (memoryTestDb !== null) {
    return cleanU ? memoryTestDb.walletTxs.filter((x) => x.accountUser === cleanU) : memoryTestDb.walletTxs;
  }
  return [];
}

// ===================== 5-MIN AUTO-EXPIRING QR TOP-UP SESSIONS =====================
export async function createTopupSession({ accountUser, suggestedAmount = 30000, idempotencyKey = '' }) {
  const cleanU = String(accountUser || '').trim().toLowerCase();
  const amt = Math.max(10000, Math.min(5000000, Math.round(Number(suggestedAmount || 30000))));
  const cleanIdemp = String(idempotencyKey || '').trim().slice(0, 120) || null;
  const expiresAt = new Date(Date.now() + QR_TTL_MS);

  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    if (cleanIdemp) {
      const existing = await p.query(
        `SELECT topup_code AS "topupCode", account_user AS "accountUser", suggested_amount::bigint AS "suggestedAmount",
                received_amount::bigint AS "receivedAmount", status, qr_expires_at AS "qrExpiresAt", paid_at AS "paidAt", created_at AS "createdAt"
         FROM topup_sessions WHERE idempotency_key = $1`,
        [cleanIdemp]
      );
      if (existing.rows[0]) {
        const r = existing.rows[0];
        return { ...r, suggestedAmount: Number(r.suggestedAmount), receivedAmount: Number(r.receivedAmount) };
      }
    }
    for (let i = 0; i < 6; i += 1) {
      const code = generateCode('NAP');
      const { rows } = await p.query(
        `INSERT INTO topup_sessions (topup_code, account_user, suggested_amount, status, idempotency_key, qr_expires_at)
         VALUES ($1, $2, $3, 'pending', $4, $5)
         ON CONFLICT (topup_code) DO NOTHING
         RETURNING topup_code AS "topupCode", account_user AS "accountUser", suggested_amount::bigint AS "suggestedAmount",
                   received_amount::bigint AS "receivedAmount", status, qr_expires_at AS "qrExpiresAt", paid_at AS "paidAt", created_at AS "createdAt"`,
        [code, cleanU, amt, cleanIdemp, expiresAt.toISOString()]
      );
      if (rows[0]) {
        return { ...rows[0], suggestedAmount: Number(rows[0].suggestedAmount), receivedAmount: Number(rows[0].receivedAmount) };
      }
    }
    throw new Error('Could not allocate unique topup code');
  }
  if (memoryTestDb !== null) {
    if (cleanIdemp) {
      const hit = Object.values(memoryTestDb.topups).find((x) => x.idempotencyKey === cleanIdemp);
      if (hit) return hit;
    }
    let code = generateCode('NAP');
    while (memoryTestDb.topups[code]) code = generateCode('NAP');
    const sess = {
      topupCode: code,
      accountUser: cleanU,
      suggestedAmount: amt,
      receivedAmount: 0,
      status: 'pending',
      idempotencyKey: cleanIdemp,
      bankTxId: '',
      qrExpiresAt: expiresAt.toISOString(),
      paidAt: '',
      createdAt: new Date().toISOString(),
    };
    memoryTestDb.topups[code] = sess;
    return sess;
  }
  return null;
}

export async function getTopupSession(topupCode) {
  const code = String(topupCode || '').trim().toUpperCase();
  if (!code) return null;
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(
      `SELECT topup_code AS "topupCode", account_user AS "accountUser", suggested_amount::bigint AS "suggestedAmount",
              received_amount::bigint AS "receivedAmount", status, qr_expires_at AS "qrExpiresAt", paid_at AS "paidAt", created_at AS "createdAt"
       FROM topup_sessions WHERE topup_code = $1`,
      [code]
    );
    if (!rows[0]) return null;
    return { ...rows[0], suggestedAmount: Number(rows[0].suggestedAmount), receivedAmount: Number(rows[0].receivedAmount) };
  }
  if (memoryTestDb !== null) return memoryTestDb.topups[code] || null;
  return null;
}

export async function rotateExpiredTopupQr({ topupCode, accountUser, force = false }) {
  const cur = await getTopupSession(topupCode);
  if (!cur || cur.accountUser !== String(accountUser || '').toLowerCase()) {
    return { ok: false, error: 'Không tìm thấy phiên nạp tiền.', code: 404 };
  }
  if (cur.status === 'paid') return { ok: true, topup: cur, rotated: false };
  const expMs = Date.parse(cur.qrExpiresAt || 0);
  if (!force && expMs > Date.now() + 2000) {
    return { ok: true, topup: cur, rotated: false };
  }
  if (usePg()) {
    const p = getSqlPool();
    await p.query(`UPDATE topup_sessions SET status = 'expired' WHERE topup_code = $1 AND status = 'pending'`, [cur.topupCode]);
  } else if (memoryTestDb !== null && memoryTestDb.topups[cur.topupCode]?.status === 'pending') {
    memoryTestDb.topups[cur.topupCode].status = 'expired';
  }
  const fresh = await createTopupSession({ accountUser: cur.accountUser, suggestedAmount: cur.suggestedAmount });
  return { ok: true, topup: fresh, rotated: true };
}

// ===================== ORDERS + 5-MIN AUTO-REFRESHING QR + WALLET PAY =====================
function shapeOrderRow(r) {
  if (!r) return null;
  return {
    orderCode: r.orderCode || r.order_code,
    accountUser: r.accountUser || r.account_user,
    plan: r.plan,
    amount: Number(r.amount || 0),
    maxUsernames: Number(r.maxUsernames || r.max_usernames || 1),
    status: r.status,
    paymentMethod: r.paymentMethod || r.payment_method || 'qr',
    boundUsernames: Array.isArray(r.boundUsernames) ? r.boundUsernames : (Array.isArray(r.bound_usernames) ? r.bound_usernames : []),
    bankTxId: r.bankTxId || r.bank_tx_id || '',
    qrNonce: Number(r.qrNonce || r.qr_nonce || 1),
    qrExpiresAt: r.qrExpiresAt || r.qr_expires_at || '',
    approvedBy: r.approvedBy || r.approved_by || '',
    paidAt: r.paidAt || r.paid_at || '',
    createdAt: r.createdAt || r.created_at || '',
    updatedAt: r.updatedAt || r.updated_at || '',
  };
}

export async function createOrPayOrder({ accountUser, plan = 'full', payWithBalance = false, idempotencyKey = '' }) {
  const cleanU = String(accountUser || '').trim().toLowerCase();
  const cleanPlan = plan === 'standard' ? 'standard' : 'full';
  const cfg = await getSiteConfig();
  const amount = cleanPlan === 'full' ? cfg.fullPrice : cfg.stdPrice;
  const maxUsernames = cleanPlan === 'full' ? cfg.fullMaxUsers : cfg.stdMaxUsers;
  const cleanIdemp = String(idempotencyKey || '').trim().slice(0, 120) || null;
  const qrExp = new Date(Date.now() + QR_TTL_MS);

  if (usePg()) {
    await dbInit();
    try {
      return await withTransaction(async (client) => {
        if (cleanIdemp) {
          const hit = await client.query(`SELECT * FROM orders WHERE idempotency_key = $1`, [cleanIdemp]);
          if (hit.rows[0]) {
            return { ok: true, idempotentHit: true, order: shapeOrderRow(hit.rows[0]) };
          }
        }
        let code = generateCode('LG');
        for (let i = 0; i < 6; i += 1) {
          const chk = await client.query(`SELECT 1 FROM orders WHERE order_code = $1`, [code]);
          if (!chk.rows.length) break;
          code = generateCode('LG');
        }

        if (payWithBalance) {
          const balRes = await client.query(
            `UPDATE customer_accounts SET balance = balance - $1
             WHERE username = $2 AND balance >= $1
             RETURNING balance::bigint AS balance`,
            [amount, cleanU]
          );
          if (!balRes.rows[0]) {
            return { ok: false, error: 'Số dư ví không đủ để thanh toán gói này.', code: 402 };
          }
          const balAfter = Number(balRes.rows[0].balance);
          await client.query(
            `INSERT INTO wallet_transactions (tx_code, account_user, tx_type, amount, balance_after, idempotency_key, note, created_by)
             VALUES ($1, $2, 'purchase', $3, $4, $5, $6, 'wallet')`,
            [code, cleanU, -amount, balAfter, cleanIdemp ? 'wtx:' + cleanIdemp : null, `Mua ${cleanPlan === 'full' ? '60s Full' : 'Chính Chủ'} (${code})`]
          );
          const { rows } = await client.query(
            `INSERT INTO orders (order_code, account_user, plan, amount, max_usernames, status, payment_method, idempotency_key, approved_by, paid_at, qr_expires_at)
             VALUES ($1, $2, $3, $4, $5, 'paid', 'wallet', $6, 'wallet', NOW(), $7)
             RETURNING *`,
            [code, cleanU, cleanPlan, amount, maxUsernames, cleanIdemp, qrExp.toISOString()]
          );
          return { ok: true, order: shapeOrderRow(rows[0]), balanceAfter: balAfter };
        }

        const { rows } = await client.query(
          `INSERT INTO orders (order_code, account_user, plan, amount, max_usernames, status, payment_method, idempotency_key, qr_expires_at)
           VALUES ($1, $2, $3, $4, $5, 'pending', 'qr', $6, $7)
           RETURNING *`,
          [code, cleanU, cleanPlan, amount, maxUsernames, cleanIdemp, qrExp.toISOString()]
        );
        return { ok: true, order: shapeOrderRow(rows[0]) };
      });
    } catch (e) {
      if (e && e.code === '23505' && cleanIdemp) {
        const p = getSqlPool();
        const hit = await p.query(`SELECT * FROM orders WHERE idempotency_key = $1`, [cleanIdemp]);
        if (hit.rows[0]) return { ok: true, idempotentHit: true, order: shapeOrderRow(hit.rows[0]) };
      }
      return { ok: false, error: e?.message || 'Lỗi tạo đơn hàng.', code: 500 };
    }
  }

  if (memoryTestDb !== null) {
    if (cleanIdemp) {
      const hit = Object.values(memoryTestDb.orders).find((x) => x.idempotencyKey === cleanIdemp);
      if (hit) return { ok: true, idempotentHit: true, order: hit };
    }
    let code = generateCode('LG');
    while (memoryTestDb.orders[code]) code = generateCode('LG');
    let balAfter;
    if (payWithBalance) {
      const wRes = await adjustWalletBalance({
        username: cleanU,
        deltaAmount: -amount,
        txType: 'purchase',
        txCode: code,
        idempotencyKey: cleanIdemp ? 'wtx:' + cleanIdemp : '',
        note: `Mua ${cleanPlan}`,
        createdBy: 'wallet',
      });
      if (!wRes.ok) return wRes;
      balAfter = wRes.balanceAfter;
    }
    const order = {
      orderCode: code,
      accountUser: cleanU,
      plan: cleanPlan,
      amount,
      maxUsernames,
      status: payWithBalance ? 'paid' : 'pending',
      paymentMethod: payWithBalance ? 'wallet' : 'qr',
      idempotencyKey: cleanIdemp,
      boundUsernames: [],
      bankTxId: '',
      qrNonce: 1,
      qrExpiresAt: qrExp.toISOString(),
      approvedBy: payWithBalance ? 'wallet' : '',
      paidAt: payWithBalance ? new Date().toISOString() : '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    memoryTestDb.orders[code] = order;
    return { ok: true, order, balanceAfter: balAfter };
  }
  return { ok: false, error: 'Database unavailable', code: 500 };
}

export async function payPendingOrderWithBalance({ orderCode, accountUser, idempotencyKey = '' }) {
  const code = String(orderCode || '').trim().toUpperCase();
  const cleanU = String(accountUser || '').trim().toLowerCase();
  const cleanIdemp = String(idempotencyKey || '').trim().slice(0, 120) || `paybal:${code}:${cleanU}`;

  if (usePg()) {
    await dbInit();
    return withTransaction(async (client) => {
      const oRes = await client.query(`SELECT * FROM orders WHERE order_code = $1 FOR UPDATE`, [code]);
      const ord = oRes.rows[0];
      if (!ord) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
      if (ord.account_user !== cleanU) return { ok: false, error: 'Đơn hàng không thuộc tài khoản này.', code: 403 };
      if (ord.status === 'paid') return { ok: true, order: shapeOrderRow(ord), alreadyPaid: true };
      const amt = Number(ord.amount);
      const prevTx = await client.query(`SELECT balance_after::bigint AS balance FROM wallet_transactions WHERE idempotency_key = $1`, [cleanIdemp]);
      if (prevTx.rows[0]) return { ok: true, order: shapeOrderRow(ord), balanceAfter: Number(prevTx.rows[0].balance) };

      const updBal = await client.query(
        `UPDATE customer_accounts SET balance = balance - $1 WHERE username = $2 AND balance >= $1 RETURNING balance::bigint AS balance`,
        [amt, cleanU]
      );
      if (!updBal.rows[0]) return { ok: false, error: 'Số dư ví chưa đủ để thanh toán đơn này.', code: 402 };
      const balAfter = Number(updBal.rows[0].balance);
      await client.query(
        `INSERT INTO wallet_transactions (tx_code, account_user, tx_type, amount, balance_after, idempotency_key, note, created_by)
         VALUES ($1, $2, 'purchase', $3, $4, $5, $6, 'wallet')`,
        [code, cleanU, -amt, balAfter, cleanIdemp, `Thanh toán đơn ${code}`]
      );
      const updOrd = await client.query(
        `UPDATE orders SET status = 'paid', payment_method = 'wallet', approved_by = 'wallet', paid_at = NOW(), updated_at = NOW()
         WHERE order_code = $1 RETURNING *`,
        [code]
      );
      return { ok: true, order: shapeOrderRow(updOrd.rows[0]), balanceAfter: balAfter };
    });
  }

  if (memoryTestDb !== null) {
    const ord = memoryTestDb.orders[code];
    if (!ord) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
    if (ord.accountUser !== cleanU) return { ok: false, error: 'Đơn hàng không thuộc tài khoản này.', code: 403 };
    if (ord.status === 'paid') return { ok: true, order: ord, alreadyPaid: true };
    const wRes = await adjustWalletBalance({
      username: cleanU,
      deltaAmount: -ord.amount,
      txType: 'purchase',
      txCode: code,
      idempotencyKey: cleanIdemp,
      note: `Thanh toán đơn ${code}`,
      createdBy: 'wallet',
    });
    if (!wRes.ok) return wRes;
    ord.status = 'paid';
    ord.paymentMethod = 'wallet';
    ord.approvedBy = 'wallet';
    ord.paidAt = new Date().toISOString();
    ord.updatedAt = new Date().toISOString();
    return { ok: true, order: ord, balanceAfter: wRes.balanceAfter };
  }
  return { ok: false, error: 'Database unavailable', code: 500 };
}

export async function getOrderByCode(orderCode) {
  const code = String(orderCode || '').trim().toUpperCase();
  if (!code) return null;
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(`SELECT * FROM orders WHERE order_code = $1`, [code]);
    return shapeOrderRow(rows[0]);
  }
  if (memoryTestDb !== null) return memoryTestDb.orders[code] || null;
  return null;
}

export async function listOrdersForCustomer(accountUser) {
  const cleanU = String(accountUser || '').trim().toLowerCase();
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const { rows } = await p.query(`SELECT * FROM orders WHERE account_user = $1 ORDER BY created_at DESC LIMIT 100`, [cleanU]);
    return rows.map(shapeOrderRow);
  }
  if (memoryTestDb !== null) {
    return Object.values(memoryTestDb.orders)
      .filter((o) => o && o.accountUser === cleanU)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }
  return [];
}

export async function listAllOrdersAdmin() {
  if (usePg()) {
    await dbInit();
    const p = getSqlPool();
    const [oRes, accRes] = await Promise.all([
      p.query(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 300`),
      p.query(`SELECT COUNT(*)::int AS cnt FROM customer_accounts`),
    ]);
    return {
      orders: oRes.rows.map(shapeOrderRow),
      accountCount: Number(accRes.rows[0]?.cnt || 0),
    };
  }
  if (memoryTestDb !== null) {
    return {
      orders: Object.values(memoryTestDb.orders).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
      accountCount: Object.keys(memoryTestDb.accounts).length,
    };
  }
  return { orders: [], accountCount: 0 };
}

export async function refreshOrderQr({ orderCode, accountUser, isAdmin = false, force = false }) {
  const code = String(orderCode || '').trim().toUpperCase();
  const cleanU = String(accountUser || '').trim().toLowerCase();
  const cur = await getOrderByCode(code);
  if (!cur) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
  if (!isAdmin && cur.accountUser !== cleanU) return { ok: false, error: 'Đơn hàng không thuộc tài khoản này.', code: 403 };
  if (cur.status !== 'pending') return { ok: true, order: cur, refreshed: false };

  const expMs = Date.parse(cur.qrExpiresAt || 0);
  if (!force && expMs > Date.now() + 2000) {
    return { ok: true, order: cur, refreshed: false };
  }
  const nextExp = new Date(Date.now() + QR_TTL_MS).toISOString();
  if (usePg()) {
    const p = getSqlPool();
    const { rows } = await p.query(
      `UPDATE orders SET qr_nonce = qr_nonce + 1, qr_expires_at = $1, updated_at = NOW()
       WHERE order_code = $2 AND status = 'pending' RETURNING *`,
      [nextExp, code]
    );
    return { ok: true, order: shapeOrderRow(rows[0] || cur), refreshed: true };
  }
  if (memoryTestDb !== null) {
    cur.qrNonce = Number(cur.qrNonce || 1) + 1;
    cur.qrExpiresAt = nextExp;
    cur.updatedAt = new Date().toISOString();
    return { ok: true, order: cur, refreshed: true };
  }
  return { ok: true, order: cur, refreshed: false };
}

// ===================== ATOMIC WEBHOOK MATCHING (IDEMPOTENT FOR NAP & LG) =====================
export async function processBankWebhookMatches(txs = []) {
  const matched = [];
  const duplicates = [];

  for (const tx of txs) {
    const code = String(tx?.code || tx?.orderCode || '').trim().toUpperCase();
    const amount = Math.round(Number(tx?.amount || 0));
    const bankTxId = String(tx?.txId || tx?.bankTxId || '').trim().slice(0, 100);
    if (!code || amount <= 0) continue;

    if (code.startsWith('NAP')) {
      const topup = await getTopupSession(code);
      if (!topup) continue;
      const res = await adjustWalletBalance({
        username: topup.accountUser,
        deltaAmount: amount,
        txType: 'topup_qr',
        txCode: code,
        idempotencyKey: bankTxId ? `wh:${bankTxId}` : `wh_nap:${code}`,
        bankTxId: bankTxId || `NAP_${code}_${Date.now()}`,
        note: `Nạp MB Bank tự động (${code})`,
        createdBy: 'webhook',
      });
      if (res.duplicateBankTx || res.idempotentHit) {
        duplicates.push(code);
      } else if (res.ok) {
        if (usePg()) {
          await getSqlPool().query(
            `UPDATE topup_sessions SET status = 'paid', received_amount = received_amount + $1, bank_tx_id = COALESCE(NULLIF($2, ''), bank_tx_id), paid_at = COALESCE(paid_at, NOW())
             WHERE topup_code = $3`,
            [amount, bankTxId, code]
          );
        } else if (memoryTestDb !== null && memoryTestDb.topups[code]) {
          memoryTestDb.topups[code].status = 'paid';
          memoryTestDb.topups[code].receivedAmount = Number(memoryTestDb.topups[code].receivedAmount || 0) + amount;
          memoryTestDb.topups[code].bankTxId = bankTxId;
          memoryTestDb.topups[code].paidAt = new Date().toISOString();
        }
        matched.push({ code, type: 'topup', credited: amount, balanceAfter: res.balanceAfter });
      }
      continue;
    }

    if (code.startsWith('LG')) {
      const ord = await getOrderByCode(code);
      if (!ord) continue;

      if (usePg()) {
        await dbInit();
        const r = await withTransaction(async (client) => {
          if (bankTxId) {
            const dupW = await client.query(`SELECT 1 FROM wallet_transactions WHERE bank_tx_id = $1`, [bankTxId]);
            const dupO = await client.query(`SELECT 1 FROM orders WHERE bank_tx_id = $1`, [bankTxId]);
            if (dupW.rows.length || dupO.rows.length) return { duplicate: true };
          }
          const locked = await client.query(`SELECT * FROM orders WHERE order_code = $1 FOR UPDATE`, [code]);
          const o = locked.rows[0];
          if (!o) return { missing: true };
          if (o.status === 'pending' && amount >= Number(o.amount)) {
            await client.query(
              `UPDATE orders SET status = 'paid', payment_method = 'qr', bank_tx_id = COALESCE(NULLIF($1, ''), bank_tx_id), approved_by = 'webhook', paid_at = NOW(), updated_at = NOW()
               WHERE order_code = $2`,
              [bankTxId, code]
            );
            const surplus = amount - Number(o.amount);
            if (surplus > 0) {
              const balUp = await client.query(
                `UPDATE customer_accounts SET balance = balance + $1 WHERE username = $2 RETURNING balance::bigint AS balance`,
                [surplus, o.account_user]
              );
              await client.query(
                `INSERT INTO wallet_transactions (tx_code, account_user, tx_type, amount, balance_after, idempotency_key, bank_tx_id, note, created_by)
                 VALUES ($1, $2, 'topup_qr', $3, $4, $5, $6, $7, 'webhook')`,
                [code, o.account_user, surplus, Number(balUp.rows[0].balance), bankTxId ? `wh:${bankTxId}:surplus` : null, bankTxId || null, `Tiền dư đơn ${code}`, ]
              );
            }
            return { matched: true, type: 'order', surplus };
          }
          // Order already paid or partial amount -> credit full amount to wallet safely so money is never lost
          const balUp = await client.query(
            `UPDATE customer_accounts SET balance = balance + $1 WHERE username = $2 RETURNING balance::bigint AS balance`,
            [amount, o.account_user]
          );
          await client.query(
            `INSERT INTO wallet_transactions (tx_code, account_user, tx_type, amount, balance_after, idempotency_key, bank_tx_id, note, created_by)
             VALUES ($1, $2, 'topup_qr', $3, $4, $5, $6, $7, 'webhook')`,
            [code, o.account_user, amount, Number(balUp.rows[0].balance), bankTxId ? `wh:${bankTxId}` : null, bankTxId || null, `CK qua mã đơn ${code} -> cộng vào ví`]
          );
          return { matched: true, type: 'wallet_fallback', credited: amount };
        });
        if (r.duplicate) duplicates.push(code);
        else if (r.matched) matched.push({ code, ...r });
      } else if (memoryTestDb !== null) {
        if (bankTxId) {
          const dupO = Object.values(memoryTestDb.orders).some((x) => x.bankTxId === bankTxId);
          const dupW = memoryTestDb.walletTxs.some((x) => x.bankTxId === bankTxId);
          if (dupO || dupW) {
            duplicates.push(code);
            continue;
          }
        }
        if (ord.status === 'pending' && amount >= ord.amount) {
          ord.status = 'paid';
          ord.paymentMethod = 'qr';
          ord.bankTxId = bankTxId;
          ord.approvedBy = 'webhook';
          ord.paidAt = new Date().toISOString();
          ord.updatedAt = new Date().toISOString();
          const surplus = amount - ord.amount;
          if (surplus > 0) {
            await adjustWalletBalance({
              username: ord.accountUser,
              deltaAmount: surplus,
              txType: 'topup_qr',
              txCode: code,
              idempotencyKey: bankTxId ? `wh:${bankTxId}:surplus` : '',
              note: `Tiền dư đơn ${code}`,
              createdBy: 'webhook',
            });
          }
          matched.push({ code, type: 'order', surplus });
        } else {
          await adjustWalletBalance({
            username: ord.accountUser,
            deltaAmount: amount,
            txType: 'topup_qr',
            txCode: code,
            idempotencyKey: bankTxId ? `wh:${bankTxId}` : '',
            bankTxId,
            note: `CK qua ${code} -> cộng vào ví`,
            createdBy: 'webhook',
          });
          matched.push({ code, type: 'wallet_fallback', credited: amount });
        }
      }
    }
  }
  return { matched, duplicates };
}

export async function adminApproveOrder(orderCode, approvedBy = 'admin') {
  const code = String(orderCode || '').trim().toUpperCase();
  if (usePg()) {
    await dbInit();
    const { rows } = await getSqlPool().query(
      `UPDATE orders SET status = 'paid', payment_method = 'admin', approved_by = $1, paid_at = COALESCE(paid_at, NOW()), updated_at = NOW()
       WHERE order_code = $2 RETURNING *`,
      [String(approvedBy || 'admin'), code]
    );
    if (!rows[0]) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
    return { ok: true, order: shapeOrderRow(rows[0]) };
  }
  if (memoryTestDb !== null) {
    const o = memoryTestDb.orders[code];
    if (!o) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
    o.status = 'paid';
    o.approvedBy = String(approvedBy || 'admin');
    if (!o.paidAt) o.paidAt = new Date().toISOString();
    o.updatedAt = new Date().toISOString();
    return { ok: true, order: o };
  }
  return { ok: false, error: 'Database unavailable', code: 500 };
}

export async function adminCancelOrder(orderCode, remove = false) {
  const code = String(orderCode || '').trim().toUpperCase();
  let bound = [];
  if (usePg()) {
    await dbInit();
    const res = await withTransaction(async (client) => {
      await client.query(`SELECT username FROM customer_accounts WHERE username = $1 FOR UPDATE`, [cleanAcc]);
      const { rows } = await client.query(`SELECT * FROM orders WHERE order_code = $1 FOR UPDATE`, [code]);
      const o = rows[0];
      if (!o) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
      bound = Array.isArray(o.bound_usernames) ? o.bound_usernames : [];
      for (const uname of bound) {
        const cleanU = String(uname || '').toLowerCase();
        if (!cleanU) continue;
        await client.query(
          `INSERT INTO revoked_entries (id, username, reason) VALUES ($1, $2, $3)
           ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, reason = EXCLUDED.reason, revoked_at = NOW()`,
          [cleanU, cleanU, `Order ${code} revoked`]
        );
      }
      if (remove) {
        await client.query(`DELETE FROM orders WHERE order_code = $1`, [code]);
      } else {
        await client.query(`UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE order_code = $1`, [code]);
      }
      return { ok: true, bound };
    });
    if (!res.ok) return res;
  } else if (memoryTestDb !== null) {
    const o = memoryTestDb.orders[code];
    if (!o) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
    bound = Array.isArray(o.boundUsernames) ? [...o.boundUsernames] : [];
    for (const uname of bound) {
      const cleanU = String(uname || '').toLowerCase();
      if (!cleanU) continue;
      memoryTestDb.revoked = memoryTestDb.revoked.filter((r) => String(r?.id || '').toLowerCase() !== cleanU);
      memoryTestDb.revoked.push({ id: cleanU, username: cleanU, reason: `Order ${code} revoked`, at: new Date().toISOString() });
    }
    if (remove) delete memoryTestDb.orders[code];
    else { o.status = 'cancelled'; o.updatedAt = new Date().toISOString(); }
  }

  // Mirror revocations to Gist so EC2 stays 100% synced
  let revokedList = [];
  if (bound.length) {
    const up = await dbUpdate((st) => {
      if (!Array.isArray(st.revoked)) st.revoked = [];
      for (const uname of bound) {
        const cleanU = String(uname || '').toLowerCase();
        if (!cleanU) continue;
        st.revoked = st.revoked.filter((r) => String(r?.id || '').toLowerCase() !== cleanU);
        st.revoked.push({ id: cleanU, username: cleanU, reason: `Order ${code} revoked`, at: new Date().toISOString() });
      }
      return st;
    });
    revokedList = up?.state?.revoked || [];
  }
  return { ok: true, orderCode: code, revokedUsernames: bound, revokedList };
}

export async function bindUsernameToOrder({ orderCode, accountUser, targetUsername }) {
  const code = String(orderCode || '').trim().toUpperCase();
  const cleanTarget = normalizeLocketUsername(targetUsername);
  const cleanAcc = String(accountUser || '').trim().toLowerCase();
  if (!cleanTarget) return { ok: false, error: 'Username Locket không hợp lệ (chỉ dùng a-z, 0-9, _ . -).', code: 400 };

  let updatedOrder = null;
  if (usePg()) {
    await dbInit();
    const res = await withTransaction(async (client) => {
      await client.query(`SELECT username FROM customer_accounts WHERE username = $1 FOR UPDATE`, [cleanAcc]);
      const { rows } = await client.query(`SELECT * FROM orders WHERE order_code = $1 FOR UPDATE`, [code]);
      const o = rows[0];
      if (!o) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
      if (o.account_user !== cleanAcc) return { ok: false, error: 'Đơn hàng không thuộc tài khoản hiện tại.', code: 403 };
      if (o.status !== 'paid') return { ok: false, error: 'Đơn hàng chưa hoàn tất thanh toán. Vui lòng thanh toán trước.', code: 402 };
      const accOrders = await client.query(`SELECT bound_usernames FROM orders WHERE account_user = $1`, [cleanAcc]);
      for (const ao of accOrders.rows) {
        const bList = Array.isArray(ao.bound_usernames) ? ao.bound_usernames : [];
        const lockedOther = bList.find((u) => String(u || '').trim().toLowerCase() && String(u).trim().toLowerCase() !== cleanTarget);
        if (lockedOther) {
          return {
            ok: false,
            error: `Tài khoản web này đã gắn vĩnh viễn với @${lockedOther}. Mỗi tài khoản chỉ được tải hồ sơ cho đúng 1 username duy nhất.`,
            code: 409,
          };
        }
      }
      const list = Array.isArray(o.bound_usernames) ? [...o.bound_usernames] : [];
      if (!list.includes(cleanTarget)) {
        const limit = Math.max(1, Number(o.max_usernames || 1));
        if (list.length >= limit) {
          return {
            ok: false,
            error: `Đơn ${code} chỉ hỗ trợ tối đa ${limit} Username Locket (đã dùng: ${list.map((x) => '@' + x).join(', ')}).`,
            code: 409,
          };
        }
        list.push(cleanTarget);
        const upd = await client.query(
          `UPDATE orders SET bound_usernames = $1::jsonb, updated_at = NOW() WHERE order_code = $2 RETURNING *`,
          [JSON.stringify(list), code]
        );
        updatedOrder = shapeOrderRow(upd.rows[0]);
      } else {
        updatedOrder = shapeOrderRow(o);
      }
      await client.query(
        `INSERT INTO locket_user_plans (target, plan, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (target) DO UPDATE SET plan = EXCLUDED.plan, updated_at = NOW()`,
        [cleanTarget, updatedOrder.plan]
      );
      await client.query(`DELETE FROM revoked_entries WHERE id = $1 OR username = $1`, [cleanTarget]);
      return { ok: true, order: updatedOrder, username: cleanTarget };
    });
    if (!res.ok) return res;
  } else if (memoryTestDb !== null) {
    const ord = memoryTestDb.orders[code];
    if (!ord) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
    if (ord.accountUser !== cleanAcc) return { ok: false, error: 'Đơn hàng không thuộc tài khoản hiện tại.', code: 403 };
    if (ord.status !== 'paid') return { ok: false, error: 'Đơn hàng chưa hoàn tất thanh toán.', code: 402 };
    for (const ao of Object.values(memoryTestDb.orders)) {
      if (ao && ao.accountUser === cleanAcc) {
        const bList = Array.isArray(ao.boundUsernames) ? ao.boundUsernames : [];
        const lockedOther = bList.find((u) => String(u || '').trim().toLowerCase() && String(u).trim().toLowerCase() !== cleanTarget);
        if (lockedOther) {
          return {
            ok: false,
            error: `Tài khoản web này đã gắn vĩnh viễn với @${lockedOther}. Mỗi tài khoản chỉ được tải hồ sơ cho đúng 1 username duy nhất.`,
            code: 409,
          };
        }
      }
    }
    const list = Array.isArray(ord.boundUsernames) ? ord.boundUsernames : [];
    if (!list.includes(cleanTarget)) {
      const limit = Math.max(1, Number(ord.maxUsernames || 1));
      if (list.length >= limit) {
        return { ok: false, error: `Đơn ${code} chỉ hỗ trợ tối đa ${limit} Username Locket.`, code: 409 };
      }
      list.push(cleanTarget);
      ord.boundUsernames = list;
      ord.updatedAt = new Date().toISOString();
    }
    memoryTestDb.userPlans[cleanTarget] = ord.plan;
    memoryTestDb.revoked = memoryTestDb.revoked.filter((r) => String(r?.id || '').toLowerCase() !== cleanTarget);
    updatedOrder = ord;
  }

  // Also sync plan & unrevoke into Gist so EC2 picks up immediately
  if (updatedOrder) {
    await dbUpdate((st) => {
      if (!st.userPlans || typeof st.userPlans !== 'object') st.userPlans = {};
      st.userPlans[cleanTarget] = updatedOrder.plan === 'standard' ? 'standard' : 'full';
      if (Array.isArray(st.revoked)) {
        st.revoked = st.revoked.filter((r) => String(r?.id || '').toLowerCase() !== cleanTarget);
      }
      return st;
    }).catch(() => {});
  }
  return { ok: true, order: updatedOrder, username: cleanTarget };
}

export function buildMbQrUrl({ bankCode = 'MB', bankAccount = '0782771712', bankOwner = 'PHAN THANH DAT', amount, addInfo }) {
  const amt = Math.max(1000, Math.round(Number(amount || 20000)));
  const info = encodeURIComponent(String(addInfo || '').trim());
  const accName = encodeURIComponent(String(bankOwner || 'PHAN THANH DAT').trim());
  const bCode = encodeURIComponent(String(bankCode || 'MB').trim());
  const accNo = encodeURIComponent(String(bankAccount || '0782771712').trim());
  return `https://img.vietqr.io/image/${bCode}-${accNo}-compact2.png?amount=${amt}&addInfo=${info}&accountName=${accName}`;
}
