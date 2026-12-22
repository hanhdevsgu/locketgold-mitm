import crypto from 'node:crypto';

const DEFAULT_SITE_CONFIG = Object.freeze({
  stdPrice: 20000,
  fullPrice: 30000,
  stdMaxUsers: 2,
  fullMaxUsers: 1,
  bankCode: 'MB',
  bankBin: '970422',
  bankAccount: '0782771712',
  bankOwner: 'PHAN THANH DAT',
  noticeText: '',
  noticeActive: false,
});

let memoryTestDb = null;
let readCache = { ts: 0, data: null };
const READ_CACHE_TTL_MS = 3000;

export function setInMemoryTestDb(initialState = null) {
  if (initialState === null) {
    memoryTestDb = null;
    readCache = { ts: 0, data: null };
    return;
  }
  memoryTestDb = JSON.parse(JSON.stringify(initialState));
  readCache = { ts: 0, data: null };
}

export function getDefaultSiteConfig() {
  return { ...DEFAULT_SITE_CONFIG };
}

export function getEffectiveSiteConfig(state) {
  const raw = state?.siteConfig && typeof state.siteConfig === 'object' ? state.siteConfig : {};
  const stdPrice = Math.max(1000, Math.round(Number(raw.stdPrice || DEFAULT_SITE_CONFIG.stdPrice)));
  const fullPrice = Math.max(1000, Math.round(Number(raw.fullPrice || DEFAULT_SITE_CONFIG.fullPrice)));
  const stdMaxUsers = Math.max(1, Math.min(10, Math.round(Number(raw.stdMaxUsers || DEFAULT_SITE_CONFIG.stdMaxUsers))));
  const fullMaxUsers = Math.max(1, Math.min(10, Math.round(Number(raw.fullMaxUsers || DEFAULT_SITE_CONFIG.fullMaxUsers))));
  return {
    stdPrice,
    fullPrice,
    stdMaxUsers,
    fullMaxUsers,
    bankCode: String(raw.bankCode || DEFAULT_SITE_CONFIG.bankCode).trim().toUpperCase(),
    bankBin: String(raw.bankBin || DEFAULT_SITE_CONFIG.bankBin).trim(),
    bankAccount: String(raw.bankAccount || DEFAULT_SITE_CONFIG.bankAccount).trim(),
    bankOwner: String(raw.bankOwner || DEFAULT_SITE_CONFIG.bankOwner).trim().toUpperCase(),
    noticeText: String(raw.noticeText || '').trim().slice(0, 260),
    noticeActive: Boolean(raw.noticeActive && String(raw.noticeText || '').trim()),
  };
}

function getGistCreds() {
  return {
    id: String(process.env.LOCKETGOLD_GIST_ID || '').trim(),
    token: String(process.env.LOCKETGOLD_GIST_TOKEN || '').trim(),
  };
}

function ensureStateShape(raw) {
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

export async function dbRead(force = false) {
  if (memoryTestDb !== null) {
    return ensureStateShape(JSON.parse(JSON.stringify(memoryTestDb)));
  }
  const now = Date.now();
  if (!force && readCache.data && now - readCache.ts < READ_CACHE_TTL_MS) {
    return ensureStateShape(JSON.parse(JSON.stringify(readCache.data)));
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
    const shaped = ensureStateShape(parsed);
    readCache = { ts: Date.now(), data: shaped };
    return ensureStateShape(JSON.parse(JSON.stringify(shaped)));
  } catch {
    return null;
  }
}

export async function dbUpdate(mutator) {
  readCache = { ts: 0, data: null };
  if (memoryTestDb !== null) {
    const draft = ensureStateShape(JSON.parse(JSON.stringify(memoryTestDb)));
    const next = (await mutator(draft)) || draft;
    if (next && next.__abort) return { ok: false, error: next.error || 'aborted', state: draft };
    next.updatedAt = new Date().toISOString();
    memoryTestDb = ensureStateShape(JSON.parse(JSON.stringify(next)));
    return { ok: true, state: ensureStateShape(memoryTestDb) };
  }

  const { id, token } = getGistCreds();
  if (!id || !token) return { ok: false, error: 'Database chưa cấu hình Gist.' };
  try {
    const current = await dbRead(true);
    if (!current) return { ok: false, error: 'Không đọc được Database hiện tại.' };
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
    if (!r.ok) return { ok: false, error: `Ghi Database thất bại (HTTP ${r.status}).` };
    readCache = { ts: Date.now(), data: ensureStateShape(next) };
    return { ok: true, state: ensureStateShape(next) };
  } catch (e) {
    return { ok: false, error: e?.message || 'Lỗi kết nối Database.' };
  }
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

export function generateOrderCode() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(6);
  let out = 'LG';
  for (let i = 0; i < 6; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function createOrderRecord(state, { accountUser, plan }) {
  const cfg = getEffectiveSiteConfig(state);
  const cleanPlan = plan === 'full' ? 'full' : 'standard';
  const amount = cleanPlan === 'full' ? cfg.fullPrice : cfg.stdPrice;
  const maxUsernames = cleanPlan === 'full' ? cfg.fullMaxUsers : cfg.stdMaxUsers;

  let code = generateOrderCode();
  while (state.orders[code]) code = generateOrderCode();

  const now = new Date().toISOString();
  const order = {
    orderCode: code,
    accountUser: String(accountUser || '').toLowerCase(),
    plan: cleanPlan,
    amount,
    maxUsernames,
    status: 'pending', // 'pending' | 'paid' | 'cancelled'
    boundUsernames: [],
    bankTxId: '',
    paymentNote: code,
    createdAt: now,
    paidAt: '',
    updatedAt: now,
    approvedBy: '',
  };
  state.orders[code] = order;
  return order;
}

export function markOrderPaidInState(state, { orderCode, bankTxId = '', amountReceived = null, approvedBy = 'webhook' }) {
  const code = String(orderCode || '').trim().toUpperCase();
  const order = state.orders?.[code];
  if (!order) return { ok: false, error: 'Không tìm thấy đơn hàng.' };

  if (bankTxId) {
    for (const o of Object.values(state.orders || {})) {
      if (o && o.bankTxId && o.bankTxId === bankTxId && o.orderCode !== code) {
        return { ok: false, error: 'Mã giao dịch ngân hàng đã được sử dụng cho đơn khác.' };
      }
      if (o && o.orderCode === code && o.status === 'paid' && o.bankTxId === bankTxId) {
        return { ok: true, alreadyPaid: true, order: o };
      }
    }
  }

  if (amountReceived !== null && Number.isFinite(Number(amountReceived))) {
    if (Number(amountReceived) < Number(order.amount || 0)) {
      return { ok: false, error: `Số tiền chuyển (${amountReceived}) nhỏ hơn giá trị đơn (${order.amount}).` };
    }
  }

  const now = new Date().toISOString();
  order.status = 'paid';
  if (!order.paidAt) order.paidAt = now;
  order.updatedAt = now;
  if (bankTxId) order.bankTxId = String(bankTxId).slice(0, 80);
  order.approvedBy = String(approvedBy || 'system').slice(0, 40);
  return { ok: true, order };
}

export function bindUsernameToOrderInState(state, { orderCode, accountUser, targetUsername }) {
  const code = String(orderCode || '').trim().toUpperCase();
  const cleanTarget = normalizeLocketUsername(targetUsername);
  if (!cleanTarget) return { ok: false, error: 'Username Locket không hợp lệ (chỉ dùng a-z, 0-9, _ . -).' };

  const order = state.orders?.[code];
  if (!order) return { ok: false, error: 'Không tìm thấy đơn hàng.', code: 404 };
  if (order.accountUser !== String(accountUser || '').toLowerCase()) {
    return { ok: false, error: 'Đơn hàng không thuộc tài khoản hiện tại.', code: 403 };
  }
  if (order.status !== 'paid') {
    return { ok: false, error: 'Đơn hàng chưa hoàn tất thanh toán. Vui lòng quét QR MB Bank trước.', code: 402 };
  }

  const list = Array.isArray(order.boundUsernames) ? order.boundUsernames : [];
  if (!list.includes(cleanTarget)) {
    const limit = Math.max(1, Number(order.maxUsernames || 1));
    if (list.length >= limit) {
      return {
        ok: false,
        error: `Đơn ${code} chỉ hỗ trợ tối đa ${limit} Username Locket (đã dùng: ${list.map((x) => '@' + x).join(', ')}).`,
        code: 409,
      };
    }
    list.push(cleanTarget);
    order.boundUsernames = list;
    order.updatedAt = new Date().toISOString();
  }

  if (!state.userPlans || typeof state.userPlans !== 'object') state.userPlans = {};
  state.userPlans[cleanTarget] = order.plan === 'full' ? 'full' : 'standard';

  // Ensure un-revoked if customer paid for a clean renewal
  if (Array.isArray(state.revoked)) {
    state.revoked = state.revoked.filter((r) => String(r?.id || '').toLowerCase() !== cleanTarget);
  }

  return { ok: true, order, username: cleanTarget };
}

export function buildMbQrUrl({ bankCode = 'MB', bankAccount = '0782771712', bankOwner = 'PHAN THANH DAT', amount, addInfo }) {
  const amt = Math.max(1000, Math.round(Number(amount || 20000)));
  const info = encodeURIComponent(String(addInfo || '').trim());
  const accName = encodeURIComponent(String(bankOwner || 'PHAN THANH DAT').trim());
  const bCode = encodeURIComponent(String(bankCode || 'MB').trim());
  const accNo = encodeURIComponent(String(bankAccount || '0782771712').trim());
  return `https://img.vietqr.io/image/${bCode}-${accNo}-compact2.png?amount=${amt}&addInfo=${info}&accountName=${accName}`;
}
