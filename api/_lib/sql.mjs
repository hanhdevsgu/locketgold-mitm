import pg from 'pg';

const { Pool } = pg;

let pool = null;
let initPromise = null;

export function getDatabaseUrl() {
  return String(
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NO_SSL ||
    ''
  ).trim();
}

export function hasSqlDatabase() {
  return Boolean(getDatabaseUrl());
}

export function getSqlPool() {
  if (pool) return pool;
  const connStr = getDatabaseUrl();
  if (!connStr) return null;
  const needSsl = !/localhost|127\.0\.0\.1|sslmode=disable/i.test(connStr);
  pool = new Pool({
    connectionString: connStr,
    max: 5,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 7000,
    ssl: needSsl ? { rejectUnauthorized: false } : undefined,
  });
  return pool;
}

export async function withTransaction(fn) {
  const p = getSqlPool();
  if (!p) throw new Error('PostgreSQL not configured');
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function ensureSqlSchema({
  seedAdminUser = 'admin',
  seedAdminHash = '',
  legacyGistStateFn = null,
} = {}) {
  const p = getSqlPool();
  if (!p) return false;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const existing = await p.query(`SELECT to_regclass('public.site_settings') AS tbl`).catch(() => null);
    if (existing?.rows?.[0]?.tbl) {
      return true;
    }
    await p.query(`
      CREATE TABLE IF NOT EXISTS admin_accounts (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        token_version INTEGER NOT NULL DEFAULT 1,
        role TEXT NOT NULL DEFAULT 'superadmin',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS customer_accounts (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
        token_version INTEGER NOT NULL DEFAULT 1,
        banned BOOLEAN NOT NULL DEFAULT FALSE,
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS auth_tokens (
        token_hash TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        typ TEXT NOT NULL CHECK (typ IN ('usr', 'adm')),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_auth_tokens_sub_typ ON auth_tokens (subject, typ);

      CREATE TABLE IF NOT EXISTS site_settings (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        std_price BIGINT NOT NULL DEFAULT 20000,
        full_price BIGINT NOT NULL DEFAULT 40000,
        std_max_users INTEGER NOT NULL DEFAULT 1,
        full_max_users INTEGER NOT NULL DEFAULT 1,
        bank_code TEXT NOT NULL DEFAULT 'MB',
        bank_bin TEXT NOT NULL DEFAULT '970422',
        bank_account TEXT NOT NULL DEFAULT '0782771712',
        bank_owner TEXT NOT NULL DEFAULT 'PHAN THANH DAT',
        notice_text TEXT NOT NULL DEFAULT '',
        notice_active BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS orders (
        order_code TEXT PRIMARY KEY,
        account_user TEXT NOT NULL REFERENCES customer_accounts(username) ON DELETE CASCADE,
        plan TEXT NOT NULL CHECK (plan IN ('standard', 'full')),
        amount BIGINT NOT NULL CHECK (amount > 0),
        max_usernames INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
        payment_method TEXT NOT NULL DEFAULT 'qr',
        idempotency_key TEXT UNIQUE,
        bank_tx_id TEXT UNIQUE,
        bound_usernames JSONB NOT NULL DEFAULT '[]'::jsonb,
        qr_nonce INTEGER NOT NULL DEFAULT 1,
        qr_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes'),
        approved_by TEXT NOT NULL DEFAULT '',
        paid_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_orders_account_created ON orders (account_user, created_at DESC);

      CREATE TABLE IF NOT EXISTS topup_sessions (
        topup_code TEXT PRIMARY KEY,
        account_user TEXT NOT NULL REFERENCES customer_accounts(username) ON DELETE CASCADE,
        suggested_amount BIGINT NOT NULL DEFAULT 40000,
        received_amount BIGINT NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'cancelled')),
        idempotency_key TEXT UNIQUE,
        bank_tx_id TEXT UNIQUE,
        qr_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes'),
        paid_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_topups_account_created ON topup_sessions (account_user, created_at DESC);

      CREATE TABLE IF NOT EXISTS wallet_transactions (
        id BIGSERIAL PRIMARY KEY,
        tx_code TEXT NOT NULL,
        account_user TEXT NOT NULL REFERENCES customer_accounts(username) ON DELETE CASCADE,
        tx_type TEXT NOT NULL CHECK (tx_type IN ('topup_qr', 'admin_credit', 'admin_debit', 'purchase', 'refund')),
        amount BIGINT NOT NULL,
        balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
        idempotency_key TEXT UNIQUE,
        bank_tx_id TEXT UNIQUE,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_wallet_tx_account ON wallet_transactions (account_user, created_at DESC);

      CREATE TABLE IF NOT EXISTS locket_user_plans (
        target TEXT PRIMARY KEY,
        plan TEXT NOT NULL CHECK (plan IN ('standard', 'full')),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS revoked_entries (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL DEFAULT '',
        uid TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await p.query(`INSERT INTO site_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    await p.query(
      `UPDATE site_settings SET bank_account = '0782771712', bank_owner = 'PHAN THANH DAT', updated_at = NOW() WHERE id = 1 AND (bank_account = '0589822346' OR bank_owner = 'NGUYEN HOANG ANH')`
    );
    await p.query(
      `UPDATE site_settings SET std_max_users = 1, full_max_users = 1, updated_at = NOW() WHERE id = 1 AND (std_max_users > 1 OR full_max_users > 1)`
    );
    if (seedAdminUser && seedAdminHash) {
      await p.query(
        `INSERT INTO admin_accounts (username, password_hash) VALUES ($1, $2) ON CONFLICT (username) DO NOTHING`,
        [String(seedAdminUser).trim().toLowerCase(), String(seedAdminHash)]
      );
    }

    // One-time safe import of any legacy accounts/orders previously written to Gist before Postgres was connected
    if (typeof legacyGistStateFn === 'function') {
      try {
        const cntRes = await p.query(`SELECT COUNT(*)::int AS c FROM customer_accounts`);
        if ((cntRes.rows[0]?.c || 0) === 0) {
          const gst = await legacyGistStateFn();
          if (gst && typeof gst === 'object') {
            for (const acc of Object.values(gst.accounts || {})) {
              if (!acc || !acc.username || !acc.passwordHash) continue;
              await p.query(
                `INSERT INTO customer_accounts (username, password_hash, email, balance, token_version, banned, created_at)
                 VALUES ($1, $2, $3, 0, $4, $5, COALESCE($6::timestamptz, NOW()))
                 ON CONFLICT (username) DO NOTHING`,
                [
                  String(acc.username).toLowerCase(),
                  String(acc.passwordHash),
                  String(acc.email || ''),
                  Number(acc.tokenVersion || 1),
                  Boolean(acc.banned),
                  acc.createdAt || null,
                ]
              );
            }
            for (const ord of Object.values(gst.orders || {})) {
              if (!ord || !ord.orderCode || !ord.accountUser) continue;
              await p.query(
                `INSERT INTO orders (order_code, account_user, plan, amount, max_usernames, status, bank_tx_id, bound_usernames, approved_by, paid_at, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, ''), $8::jsonb, $9, NULLIF($10, '')::timestamptz, COALESCE($11::timestamptz, NOW()), NOW())
                 ON CONFLICT (order_code) DO NOTHING`,
                [
                  String(ord.orderCode).toUpperCase(),
                  String(ord.accountUser).toLowerCase(),
                  ord.plan === 'standard' ? 'standard' : 'full',
                  Math.max(1000, Number(ord.amount || 30000)),
                  Math.max(1, Number(ord.maxUsernames || 1)),
                  ['pending', 'paid', 'cancelled'].includes(ord.status) ? ord.status : 'pending',
                  String(ord.bankTxId || ''),
                  JSON.stringify(Array.isArray(ord.boundUsernames) ? ord.boundUsernames : []),
                  String(ord.approvedBy || ''),
                  String(ord.paidAt || ''),
                  ord.createdAt || null,
                ]
              );
            }
          }
        }
      } catch { /* non-fatal legacy import */ }
    }
    return true;
  })().catch((e) => {
    initPromise = null;
    throw e;
  });

  return initPromise;
}
