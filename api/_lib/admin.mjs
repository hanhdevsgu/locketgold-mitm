import { escapeHtml, LOCKET_FAVICON_URI } from './storefront.mjs';

export function renderAdminLoginHtml(errMsg = '') {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <link rel="icon" type="image/svg+xml" href="${LOCKET_FAVICON_URI}" />
  <title>Admin Console</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#07090d; color:#f1f5f9; font-family:-apple-system,BlinkMacSystemFont,'Be Vietnam Pro',sans-serif; padding:16px; }
    .box { width:100%; max-width:380px; background:#0f131b; border:1px solid rgba(255,255,255,0.1); border-radius:20px; padding:28px; box-shadow:0 24px 70px rgba(0,0,0,0.6); }
    h1 { margin:0 0 6px; font-size:20px; font-weight:800; }
    p { margin:0 0 20px; font-size:13px; color:#8b95a7; }
    label { display:block; font-size:12px; font-weight:600; color:#94a3b8; margin:12px 0 6px; }
    input { width:100%; box-sizing:border-box; padding:11px 13px; border-radius:10px; border:1px solid rgba(255,255,255,0.14); background:#080b10; color:#fff; font-size:14px; outline:none; }
    input:focus { border-color:#f0c45a; }
    button { margin-top:18px; width:100%; padding:12px; border:none; border-radius:10px; background:linear-gradient(135deg,#ffe18c,#d49a2a); color:#181204; font-weight:800; font-size:14px; cursor:pointer; }
    .err { margin-top:12px; padding:10px 12px; border-radius:10px; background:rgba(244,63,94,0.14); border:1px solid rgba(244,63,94,0.35); color:#fda4af; font-size:12.5px; }
  </style>
</head>
<body>
  <form class="box" method="POST" action="/admin/login">
    <h1>Quản trị hệ thống</h1>
    <p>Xác thực SQL Database · quản lý chứng chỉ, ví &amp; đơn hàng.</p>
    ${errMsg ? `<div class="err">${escapeHtml(errMsg)}</div>` : ''}
    <label for="u">Tài khoản</label>
    <input id="u" name="username" autocomplete="username" required />
    <label for="p">Mật khẩu</label>
    <input id="p" name="password" type="password" autocomplete="current-password" required />
    <button type="submit">Đăng nhập</button>
  </form>
</body>
</html>`;
}

export function renderAdminPanelHtml({
  customCaptionHtml = '',
  customCaptionScript = '',
  siteConfig,
  origin = 'https://locketgold-cloud.vercel.app',
  defaultRenderHost = '',
  hasWebhookSecret = false,
  sqlActive = false,
}) {
  const cleanOrigin = String(origin || 'https://locketgold-cloud.vercel.app').replace(/\/+$/, '');
  const webhookUrl = `${cleanOrigin}/api/payment/webhook`;

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <link rel="icon" type="image/svg+xml" href="${LOCKET_FAVICON_URI}" />
  <title>Admin Console — LocketGold</title>
  <style>
    :root {
      --bg:#07090d; --card:#0f131b; --line:rgba(255,255,255,0.09); --text:#f1f5f9; --muted:#94a3b8;
      --gold:#f0c45a; --emerald:#34d399; --rose:#fb7185; --mono:'JetBrains Mono',monospace;
      --border-strong:rgba(255,255,255,0.16); --ink-soft:#cbd5e1; --emerald-hi:#34d399;
    }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,'Be Vietnam Pro',sans-serif; line-height:1.5; }
    a { color:inherit; text-decoration:none; }
    button { font-family:inherit; cursor:pointer; }
    .adm-wrap { max-width:1200px; margin:0 auto; padding:20px 18px 64px; }
    .adm-top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding-bottom:16px; border-bottom:1px solid var(--line); margin-bottom:18px; }
    .adm-tabs { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:18px; }
    .adm-tab { padding:10px 16px; border-radius:11px; border:1px solid var(--line); background:#0e121a; color:var(--muted); font-weight:700; font-size:13.5px; }
    .adm-tab.active { background:rgba(240,196,90,0.16); border-color:rgba(240,196,90,0.45); color:#ffe18c; }
    .adm-panel { display:none; }
    .adm-panel.active { display:block; }
    .adm-card { background:var(--card); border:1px solid var(--line); border-radius:18px; padding:20px; margin-bottom:16px; }
    .adm-grid-4 { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; margin-bottom:16px; }
    .stat-box { background:#0b0e15; border:1px solid var(--line); border-radius:14px; padding:14px 16px; }
    .stat-box span { display:block; font-size:12px; color:var(--muted); }
    .stat-box strong { display:block; font-size:22px; font-weight:800; margin-top:4px; }
    .adm-row { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
    .adm-inp { padding:10px 12px; border-radius:10px; border:1px solid rgba(255,255,255,0.14); background:#080b10; color:var(--text); font-size:13.5px; outline:none; }
    .adm-inp:focus { border-color:var(--gold); }
    .adm-btn { padding:9px 14px; border-radius:10px; border:1px solid var(--line); background:#171d29; color:#fff; font-weight:700; font-size:13px; }
    .adm-btn-gold { background:linear-gradient(135deg,#ffe18c,#d49a2a); color:#181204; border:none; }
    .adm-btn-em { background:rgba(52,211,153,0.16); color:var(--emerald); border-color:rgba(52,211,153,0.35); }
    .adm-btn-rose { background:rgba(251,113,133,0.16); color:var(--rose); border-color:rgba(251,113,133,0.35); }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:11px 10px; border-bottom:1px solid var(--line); vertical-align:middle; }
    th { font-size:11.5px; text-transform:uppercase; color:var(--muted); letter-spacing:0.04em; }
    .tbl-wrap { overflow-x:auto; }
    .pill { display:inline-block; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:700; border:1px solid var(--line); background:#111622; color:var(--gold); }
    .pill-on { background:rgba(52,211,153,0.15); color:var(--emerald); border-color:rgba(52,211,153,0.3); }
    .pill-off { background:rgba(148,163,184,0.15); color:var(--muted); }
    .pill-warn { background:rgba(240,196,90,0.15); color:#ffe18c; }
    .pill-bad { background:rgba(251,113,133,0.15); color:var(--rose); border-color:rgba(251,113,133,0.3); }
    .tools-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:14px; }
    .tool-tile { display:block; padding:18px; border-radius:16px; background:#0b0e15; border:1px solid var(--line); transition:border-color .18s, transform .18s; }
    .tool-tile:hover { border-color:var(--gold); transform:translateY(-2px); }
    .msg-line { font-size:13px; margin-top:8px; min-height:18px; }
    .card { background:#0b0e15; border:1px solid var(--line); border-radius:16px; padding:16px; }
    .card input, .card textarea { width:100%; padding:10px 12px; border-radius:10px; border:1px solid var(--border-strong); background:#080b10; color:var(--text); font-size:13px; font-family:inherit; box-sizing:border-box; }
    .card button.primary { padding:11px 16px; border:none; border-radius:12px; font-weight:800; font-size:13px; cursor:pointer; font-family:inherit; }
    .cc-switch { display:flex; align-items:flex-start; gap:10px; padding:12px; border-radius:12px; background:#080b10; border:1px solid var(--line); cursor:pointer; margin:10px 0; }
    .cc-preview-box { padding:14px; border-radius:12px; background:#080b10; border:1px solid var(--line); text-align:center; margin-bottom:12px; }
    .cc-tabs { display:flex; gap:8px; margin-bottom:10px; }
    .cc-tab { flex:1; padding:9px 12px; border-radius:10px; border:1px solid var(--line); background:#0e121a; color:var(--muted); font-weight:700; font-size:12.5px; }
    .cc-tab.active { background:rgba(52,211,153,0.16); border-color:rgba(52,211,153,0.45); color:#34d399; }
    .cc-chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
    .cc-chip { padding:5px 9px; border-radius:9px; border:1px solid var(--line); background:#141923; color:#fff; font-size:13px; }
    .cc-pal { padding:6px 11px; border-radius:999px; border:1px solid rgba(255,255,255,0.2); font-size:12px; font-weight:800; }
    .cc-grid { display:grid; gap:10px; }
  </style>
</head>
<body>
  <div class="adm-wrap">
    <header class="adm-top">
      <div>
        <h1 style="margin:0;font-size:21px;font-weight:800;">LocketGold Admin Console <span class="pill ${sqlActive ? 'pill-on' : 'pill-warn'}">${sqlActive ? 'PostgreSQL SQL Active' : 'Memory/Gist Mode'}</span></h1>
        <div style="font-size:12.5px;color:var(--muted);">Quản lý chứng chỉ, cộng tiền theo username, đơn hàng MB Bank &amp; Caption Studio</div>
      </div>
      <div class="adm-row">
        <a href="/" class="adm-btn">Trang bán hàng</a>
        <button type="button" class="adm-btn" onclick="refreshAll()">Tải lại dữ liệu</button>
        <form method="POST" action="/admin/logout" style="margin:0;">
          <button type="submit" class="adm-btn adm-btn-rose">Đăng xuất</button>
        </form>
      </div>
    </header>

    <div class="adm-tabs">
      <button type="button" class="adm-tab active" data-tab="tab-users" onclick="switchTab('tab-users')">1. Khách hàng &amp; Chứng chỉ</button>
      <button type="button" class="adm-tab" data-tab="tab-orders" onclick="switchTab('tab-orders')">2. Tài khoản, Ví &amp; MB Bank</button>
      <button type="button" class="adm-tab" data-tab="tab-captions" onclick="switchTab('tab-captions')">3. Caption Studio</button>
      <button type="button" class="adm-tab" data-tab="tab-tools" onclick="switchTab('tab-tools')">4. Photobooth, Khung &amp; Sticker</button>
    </div>

    <!-- TAB 1: USERS & REVOCATION -->
    <section id="tab-users" class="adm-panel active">
      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Tạo nhanh hồ sơ .mobileconfig (Quyền Admin, bỏ qua thanh toán)</h3>
        <form class="adm-row" onsubmit="adminGenProfile(event)">
          <input class="adm-inp" id="admGenUser" placeholder="@username Locket" style="min-width:220px;" required />
          <select class="adm-inp" id="admGenPlan">
            <option value="full">Locket Gold Ultimate (40K)</option>
            <option value="standard">Locket Gold Classic (20K)</option>
          </select>
          <button type="submit" class="adm-btn adm-btn-gold">Tạo link hồ sơ</button>
        </form>
        <div class="msg-line" id="admGenMsg"></div>
        <div id="admGenLinkBox" style="display:none;margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);gap:8px;align-items:center;flex-wrap:wrap;">
          <input class="adm-inp" id="admGenLinkInp" readonly onclick="this.select()" style="flex:1;min-width:240px;font-family:var(--mono);font-size:12px;" />
          <button type="button" class="adm-btn adm-btn-em" id="admGenCopyBtn" onclick="copyAdmGenLink()">Copy link</button>
          <a id="admGenDlLink" href="#" class="adm-btn" style="text-decoration:none;">Tải file</a>
        </div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Khóa / Vô hiệu hóa nhanh theo Username / UID / IP</h3>
        <div class="adm-row">
          <input class="adm-inp" id="revTarget" placeholder="Nhập @username, UID hoặc IP..." style="flex:1;min-width:220px;" />
          <input class="adm-inp" id="revReason" placeholder="Lý do (tùy chọn)" style="flex:1;min-width:180px;" />
          <button type="button" class="adm-btn adm-btn-rose" onclick="adminRevokeManual()">Vô hiệu hóa ngay</button>
        </div>
        <div class="msg-line" id="userActionMsg"></div>
      </div>

      <div class="adm-card">
        <div class="adm-row" style="justify-content:space-between;margin-bottom:10px;">
          <h3 style="margin:0;font-size:16px;">Máy &amp; Tài khoản đã kết nối (<span id="usersCount">0</span>)</h3>
          <input class="adm-inp" id="userSearch" placeholder="Tìm username / IP..." oninput="renderUsersTables()" />
        </div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr><th>Username</th><th>UID</th><th>IP</th><th>Gói</th><th>Lượt</th><th>Hoạt động</th><th>Trạng thái</th><th>Thao tác</th></tr>
            </thead>
            <tbody id="usersTbody"><tr><td colspan="8" style="color:var(--muted);">Đang tải...</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Danh sách đang bị khóa (<span id="revokedCount">0</span>)</h3>
        <div class="tbl-wrap">
          <table>
            <thead><tr><th>Đối tượng</th><th>Lý do</th><th>Thời gian</th><th>Thao tác</th></tr></thead>
            <tbody id="revokedTbody"><tr><td colspan="4" style="color:var(--muted);">Trống.</td></tr></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- TAB 2: WALLET, SQL ACCOUNTS, ORDERS & MB BANK -->
    <section id="tab-orders" class="adm-panel">
      <div class="adm-grid-4">
        <div class="stat-box"><span>Tổng doanh thu đã duyệt</span><strong id="stRevenue" style="color:var(--emerald);">0 đ</strong></div>
        <div class="stat-box"><span>Đơn đã thanh toán</span><strong id="stPaid">0</strong></div>
        <div class="stat-box"><span>Đơn chờ chuyển khoản</span><strong id="stPending" style="color:var(--gold);">0</strong></div>
        <div class="stat-box"><span>Tài khoản SQL đã đăng ký</span><strong id="stAccounts">0</strong></div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Cộng / Trừ tiền cho bất kỳ Username nào (SQL Idempotent)</h3>
        <form class="adm-row" onsubmit="adminWalletAdjust(event)">
          <input class="adm-inp" id="walUser" list="accDatalist" placeholder="Username tài khoản web" style="min-width:190px;" required />
          <datalist id="accDatalist"></datalist>
          <select class="adm-inp" id="walMode">
            <option value="credit">+ Cộng tiền</option>
            <option value="debit">- Trừ tiền</option>
          </select>
          <input class="adm-inp" id="walAmt" type="number" min="1000" step="1000" value="40000" style="width:130px;" required />
          <input class="adm-inp" id="walNote" placeholder="Ghi chú (vd: Admin cộng tiền hỗ trợ)" style="flex:1;min-width:200px;" />
          <button type="submit" class="adm-btn adm-btn-em">Thực hiện ngay</button>
        </form>
        <div class="msg-line" id="walMsg"></div>
      </div>

      <div class="adm-card">
        <div class="adm-row" style="justify-content:space-between;margin-bottom:10px;">
          <h3 style="margin:0;font-size:16px;">Tài khoản đã đăng ký trong Database (<span id="accCountLbl">0</span>)</h3>
          <input class="adm-inp" id="accSearch" placeholder="Tìm username..." oninput="renderAccountsTable()" />
        </div>
        <div class="tbl-wrap">
          <table>
            <thead><tr><th>Username</th><th>Email</th><th>Số dư ví</th><th>Ngày tạo</th><th>Cộng nhanh</th></tr></thead>
            <tbody id="accountsTbody"><tr><td colspan="5" style="color:var(--muted);">Đang tải...</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Webhook MB Bank tự động (SePay / Casso / PayOS / Web2M / NAPAS VietQR)</h3>
        <p style="font-size:13px;color:var(--muted);margin:0 0 10px;">
          Hỗ trợ tự động cộng tiền ví (<code style="color:var(--emerald);">NAPxxxxxx</code>) và kích hoạt đơn (<code style="color:var(--gold);">LGxxxxxx</code>) kèm chống trùng <code>bank_tx_id</code>:
        </p>
        <div class="adm-row">
          <input class="adm-inp" readonly value="${escapeHtml(webhookUrl)}" style="flex:1;min-width:260px;font-family:var(--mono);" />
          <button type="button" class="adm-btn" onclick="navigator.clipboard?.writeText('${escapeHtml(webhookUrl)}')">Copy URL</button>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px;">
          Header xác thực: <code>Authorization: Apikey &lt;SECRET&gt;</code> hoặc <code>X-Webhook-Secret</code> (${hasWebhookSecret ? '<span style="color:var(--emerald);">Đã bật Secret trên Vercel</span>' : '<span style="color:#ffe18c;">Chưa đặt LOCKETGOLD_WEBHOOK_SECRET</span>'}).
        </div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 12px;font-size:16px;">Cấu hình Giá, MB Bank, Thông báo &amp; Đổi Mật Khẩu Admin (SQL DB)</h3>
        <form class="adm-row" onsubmit="saveSiteConfig(event)" style="align-items:flex-end;">
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Giá Chính Chủ (đ)</label><input class="adm-inp" id="cfgStdPrice" type="number" value="${siteConfig.stdPrice}" style="width:120px;" /></div>
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Max user Gói 1</label><input class="adm-inp" id="cfgStdMax" type="number" value="${siteConfig.stdMaxUsers}" style="width:90px;" /></div>
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Giá 60s Full (đ)</label><input class="adm-inp" id="cfgFullPrice" type="number" value="${siteConfig.fullPrice}" style="width:120px;" /></div>
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Max user Gói 2</label><input class="adm-inp" id="cfgFullMax" type="number" value="${siteConfig.fullMaxUsers}" style="width:90px;" /></div>
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">STK MB Bank</label><input class="adm-inp" id="cfgBankAcc" value="${escapeHtml(siteConfig.bankAccount)}" style="width:130px;" /></div>
          <div><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Chủ TK</label><input class="adm-inp" id="cfgBankOwner" value="${escapeHtml(siteConfig.bankOwner)}" style="width:160px;" /></div>
          <div style="flex:1;min-width:190px;"><label style="font-size:11.5px;color:var(--muted);display:block;margin-bottom:4px;">Banner thông báo</label><input class="adm-inp" id="cfgNotice" value="${escapeHtml(siteConfig.noticeText || '')}" style="width:100%;" placeholder="Để trống = tắt" /></div>
          <button type="submit" class="adm-btn adm-btn-gold">Lưu cấu hình</button>
        </form>
        <div class="msg-line" id="cfgMsg"></div>
        <hr style="border:none;border-top:1px dashed var(--line);margin:14px 0;">
        <form class="adm-row" onsubmit="changeAdminPass(event)">
          <input class="adm-inp" id="admNewPass" type="password" minlength="6" placeholder="Mật khẩu Admin mới (lưu băm SQL DB)" style="min-width:250px;" required />
          <button type="submit" class="adm-btn adm-btn-rose">Đổi mật khẩu Admin</button>
          <span class="msg-line" id="admPassMsg" style="margin:0;"></span>
        </form>
      </div>

      <div class="adm-card">
        <div class="adm-row" style="justify-content:space-between;margin-bottom:10px;">
          <h3 style="margin:0;font-size:16px;">Danh sách đơn hàng</h3>
          <div class="adm-row">
            <select class="adm-inp" id="orderFilter" onchange="renderOrdersTable()">
              <option value="all">Tất cả</option>
              <option value="pending">Chờ chuyển khoản</option>
              <option value="paid">Đã thanh toán</option>
            </select>
            <input class="adm-inp" id="orderSearch" placeholder="Tìm mã đơn / user..." oninput="renderOrdersTable()" />
          </div>
        </div>
        <div class="msg-line" id="orderActionMsg"></div>
        <div class="tbl-wrap">
          <table>
            <thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Gói / Số tiền</th><th>@username đã gắn</th><th>Trạng thái</th><th>Thời gian</th><th>Thao tác</th></tr></thead>
            <tbody id="ordersTbody"><tr><td colspan="7" style="color:var(--muted);">Đang tải...</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="adm-card">
        <h3 style="margin:0 0 10px;font-size:16px;">Sổ cái Giao dịch Ví &amp; Chống trùng (Idempotency Ledger)</h3>
        <div class="tbl-wrap">
          <table>
            <thead><tr><th>Mã</th><th>Tài khoản</th><th>Loại</th><th>Biến động</th><th>Sau GD</th><th>Mã NH</th><th>Ghi chú</th></tr></thead>
            <tbody id="walletTxTbody"><tr><td colspan="7" style="color:var(--muted);">Chưa có giao dịch.</td></tr></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- TAB 3: CAPTION STUDIO -->
    <section id="tab-captions" class="adm-panel">
      <div class="adm-card">
        <h3 style="margin:0 0 8px;font-size:16px;">Caption Studio &amp; Backup (Chỉ Admin sử dụng)</h3>
        <p style="margin:0 0 14px;font-size:13px;color:var(--muted);">Mọi mẫu Caption tùy chỉnh được đồng bộ trực tiếp lên GitHub Gist &amp; máy chủ iOS.</p>
        ${customCaptionHtml || '<p style="color:var(--muted);">Studio module chưa sẵn sàng.</p>'}
      </div>
    </section>

    <!-- TAB 4: PHOTOBOOTH, FRAMES & STICKERS -->
    <section id="tab-tools" class="adm-panel">
      <div class="adm-card">
        <h3 style="margin:0 0 8px;font-size:16px;">Công cụ nội bộ (Đã khóa bảo vệ sau đăng nhập Admin)</h3>
        <p style="margin:0 0 16px;font-size:13px;color:var(--muted);">Khách hàng thông thường không thể mở các đường dẫn này; chỉ phiên Admin hợp lệ mới truy cập được.</p>
        <div class="tools-grid">
          <a href="/photobooth" class="tool-tile"><strong style="display:block;font-size:15.5px;margin-bottom:4px;">Kho Khung Photobooth</strong><span style="font-size:13px;color:var(--muted);">Duyệt, kiểm tra và preview các khung 4-Cut, đơn, multicut.</span></a>
          <a href="/caption" class="tool-tile"><strong style="display:block;font-size:15.5px;margin-bottom:4px;">Kho 216+ Mẫu Caption</strong><span style="font-size:13px;color:var(--muted);">Xem toàn bộ bộ sưu tập caption, danh mục và hiệu ứng chữ.</span></a>
          <a href="/stickers" class="tool-tile"><strong style="display:block;font-size:15.5px;margin-bottom:4px;">Kho Sticker Camera</strong><span style="font-size:13px;color:var(--muted);">Kiểm tra danh sách sticker hiển thị trong app.</span></a>
          <a href="/customize" class="tool-tile"><strong style="display:block;font-size:15.5px;margin-bottom:4px;">Tùy biến giao diện &amp; Widget</strong><span style="font-size:13px;color:var(--muted);">Xem trước các gói theme, icon app và widget.</span></a>
        </div>
      </div>
    </section>
  </div>

  <script>
    let USERS_STATE = { users: [], revoked: [] };
    let ORDERS_STATE = { orders: [], accounts: [], walletTxs: [], stats: {} };

    function switchTab(id) {
      document.querySelectorAll('.adm-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
      document.querySelectorAll('.adm-panel').forEach((p) => p.classList.toggle('active', p.id === id));
      try { localStorage.setItem('lg_adm_tab', id); } catch {}
    }
    try {
      const savedTab = localStorage.getItem('lg_adm_tab');
      if (savedTab && document.getElementById(savedTab)) switchTab(savedTab);
    } catch {}

    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function fmtVnd(n) { return Math.round(Number(n || 0)).toLocaleString('vi-VN') + ' đ'; }
    function admIdemp(p) { return p + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 8); }

    async function loadUsersData() {
      try {
        const r = await fetch('/api/admin/users', { cache: 'no-store' });
        const j = await r.json();
        if (j?.ok) {
          USERS_STATE = { users: j.users || [], revoked: j.revoked || [] };
          renderUsersTables();
        }
      } catch {}
    }

    function renderUsersTables() {
      const q = String(document.getElementById('userSearch')?.value || '').trim().toLowerCase();
      const users = (USERS_STATE.users || []).filter((u) => {
        if (!u || (!u.username && !u.uid)) return false;
        if (!q) return true;
        return String(u.username || '').toLowerCase().includes(q) || String(u.uid || '').toLowerCase().includes(q) || String(u.ip || '').toLowerCase().includes(q);
      });
      document.getElementById('usersCount').textContent = String(users.length);
      document.getElementById('usersTbody').innerHTML = users.length ? users.map((u) => {
        const online = Number(u.lastSeenMsAgo || 9999999) < 90000;
        const plan = u.plan === 'standard' ? 'standard' : 'full';
        const rev = Boolean(u.revoked);
        const keyArg = esc(u.username || u.uid || u.ip || u.key);
        return '<tr>'
          + '<td><strong>' + (u.username ? '@' + esc(u.username) : '-') + '</strong></td>'
          + '<td style="font-family:var(--mono);font-size:11.5px;">' + esc((u.uid || '-').slice(0, 14)) + '</td>'
          + '<td style="font-family:var(--mono);font-size:12px;">' + esc(u.ip || '-') + '</td>'
          + '<td><select class="adm-inp" style="padding:5px 8px;font-size:12px;" onchange="setUserPlan(\\'' + keyArg + '\\', this.value)"><option value="full"' + (plan === 'full' ? ' selected' : '') + '>Ultimate</option><option value="standard"' + (plan === 'standard' ? ' selected' : '') + '>Classic</option></select></td>'
          + '<td>' + Number(u.hits || 0) + '</td>'
          + '<td><span class="pill ' + (online ? 'pill-on' : 'pill-off') + '">' + (online ? 'Online' : 'Offline') + '</span></td>'
          + '<td><span class="pill ' + (rev ? 'pill-bad' : 'pill-on') + '">' + (rev ? 'Đã khóa' : 'Đang dùng') + '</span></td>'
          + '<td class="adm-row" style="gap:6px;">'
            + (rev ? '<button class="adm-btn adm-btn-em" style="padding:5px 10px;font-size:12px;" onclick="unrevokeItem(\\'' + keyArg + '\\')">Mở</button>' : '<button class="adm-btn adm-btn-rose" style="padding:5px 10px;font-size:12px;" onclick="revokeItem(\\'' + keyArg + '\\')">Khóa</button>')
            + '<button class="adm-btn" style="padding:5px 10px;font-size:12px;" onclick="deleteUserRow(\\'' + keyArg + '\\')">Xóa</button>'
          + '</td>'
        + '</tr>';
      }).join('') : '<tr><td colspan="8" style="color:var(--muted);">Chưa có dữ liệu.</td></tr>';

      const revs = USERS_STATE.revoked || [];
      document.getElementById('revokedCount').textContent = String(revs.length);
      document.getElementById('revokedTbody').innerHTML = revs.length ? revs.map((r) =>
        '<tr><td><strong>' + esc(r.id) + '</strong></td><td>' + esc(r.reason || '-') + '</td><td>' + esc((r.at || '').slice(0, 19).replace('T', ' ')) + '</td><td><button class="adm-btn adm-btn-em" style="padding:5px 10px;font-size:12px;" onclick="unrevokeItem(\\'' + esc(r.id) + '\\')">Mở khóa</button></td></tr>'
      ).join('') : '<tr><td colspan="4" style="color:var(--muted);">Chưa có tài khoản nào bị khóa.</td></tr>';
    }

    async function revokeItem(target, reason) {
      const r = await fetch('/api/admin/revoke', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ target, reason: reason || 'Admin revoked' }) });
      const j = await r.json();
      document.getElementById('userActionMsg').textContent = j.ok ? 'Đã khóa ngay lập tức: ' + target : (j.error || 'Lỗi');
      await loadUsersData();
    }
    async function adminRevokeManual() {
      const t = document.getElementById('revTarget').value.trim();
      const rs = document.getElementById('revReason').value.trim();
      if (!t) return;
      await revokeItem(t, rs);
      document.getElementById('revTarget').value = '';
    }
    async function unrevokeItem(target) {
      const r = await fetch('/api/admin/unrevoke', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ target }) });
      const j = await r.json();
      document.getElementById('userActionMsg').textContent = j.ok ? 'Đã mở lại: ' + target : (j.error || 'Lỗi');
      await loadUsersData();
    }
    async function deleteUserRow(target) {
      if (!confirm('Xóa hẳn ' + target + ' khỏi danh sách?')) return;
      await fetch('/api/admin/delete-user', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ target }) });
      await loadUsersData();
    }
    async function setUserPlan(target, plan) {
      await fetch('/api/admin/user-plan', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ target, plan }) });
      document.getElementById('userActionMsg').textContent = 'Đã chuyển ' + target + ' sang gói ' + (plan === 'standard' ? 'Classic' : 'Ultimate');
      await loadUsersData();
    }
    async function adminGenProfile(ev) {
      ev.preventDefault();
      const u = document.getElementById('admGenUser').value.trim().replace(/^@+/, '');
      const plan = document.getElementById('admGenPlan').value;
      const msg = document.getElementById('admGenMsg');
      const box = document.getElementById('admGenLinkBox');
      const inp = document.getElementById('admGenLinkInp');
      const dl = document.getElementById('admGenDlLink');
      const copyBtn = document.getElementById('admGenCopyBtn');
      msg.textContent = 'Đang tạo link...';
      if (box) box.style.display = 'none';
      const r = await fetch('/api/profile', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ username: u, plan, adminBypass: true }) });
      const j = await r.json();
      if (j.ok && j.downloadUrl) {
        msg.textContent = 'Đã tạo link cho @' + j.username + ' — copy gửi khách mở bằng Safari iPhone sẽ tự hiện Cho phép tải hồ sơ:';
        if (inp) inp.value = j.downloadUrl;
        if (dl) dl.href = j.downloadUrl;
        if (copyBtn) copyBtn.textContent = 'Copy link';
        if (box) box.style.display = 'flex';
      } else {
        msg.textContent = j.error || 'Thất bại';
      }
    }
    async function copyAdmGenLink() {
      const inp = document.getElementById('admGenLinkInp');
      const btn = document.getElementById('admGenCopyBtn');
      if (!inp || !inp.value) return;
      try {
        await navigator.clipboard.writeText(inp.value);
      } catch {
        inp.select();
        document.execCommand('copy');
      }
      if (btn) {
        btn.textContent = 'Đã copy ✓';
        setTimeout(() => { btn.textContent = 'Copy link'; }, 1800);
      }
    }

    async function loadOrdersData() {
      try {
        const [rOrd, rAcc] = await Promise.all([
          fetch('/api/admin/orders', { cache: 'no-store' }),
          fetch('/api/admin/accounts', { cache: 'no-store' }),
        ]);
        const jOrd = await rOrd.json();
        const jAcc = await rAcc.json();
        if (jOrd?.ok) {
          ORDERS_STATE.orders = jOrd.orders || [];
          ORDERS_STATE.stats = jOrd.stats || {};
          document.getElementById('stRevenue').textContent = fmtVnd(jOrd.stats?.totalRevenue || 0);
          document.getElementById('stPaid').textContent = String(jOrd.stats?.paidCount || 0);
          document.getElementById('stPending').textContent = String(jOrd.stats?.pendingCount || 0);
          document.getElementById('stAccounts').textContent = String(jOrd.stats?.accountCount || 0);
          renderOrdersTable();
        }
        if (jAcc?.ok) {
          ORDERS_STATE.accounts = jAcc.accounts || [];
          ORDERS_STATE.walletTxs = jAcc.transactions || [];
          const dl = document.getElementById('accDatalist');
          if (dl) dl.innerHTML = ORDERS_STATE.accounts.map((a) => '<option value="' + esc(a.username) + '">').join('');
          renderAccountsTable();
          renderWalletTxTable();
        }
      } catch {}
    }

    function renderAccountsTable() {
      const q = String(document.getElementById('accSearch')?.value || '').trim().toLowerCase();
      const list = (ORDERS_STATE.accounts || []).filter((a) => !q || String(a.username || '').includes(q));
      document.getElementById('accCountLbl').textContent = String(list.length);
      document.getElementById('accountsTbody').innerHTML = list.length ? list.map((a) =>
        '<tr>'
        + '<td><strong>' + esc(a.username) + '</strong></td>'
        + '<td>' + esc(a.email || '-') + '</td>'
        + '<td style="font-family:var(--mono);color:var(--emerald);font-weight:700;">' + fmtVnd(a.balance || 0) + '</td>'
        + '<td style="font-size:12px;color:var(--muted);">' + esc(String(a.createdAt || '').slice(0, 16).replace('T', ' ')) + '</td>'
        + '<td class="adm-row" style="gap:6px;">'
          + '<button class="adm-btn adm-btn-em" style="padding:4px 9px;font-size:11.5px;" onclick="quickCredit(\\'' + esc(a.username) + '\\', 20000)">+20K</button>'
          + '<button class="adm-btn adm-btn-gold" style="padding:4px 9px;font-size:11.5px;" onclick="quickCredit(\\'' + esc(a.username) + '\\', 40000)">+40K</button>'
          + '<button class="adm-btn" style="padding:4px 9px;font-size:11.5px;" onclick="quickCredit(\\'' + esc(a.username) + '\\', 50000)">+50K</button>'
        + '</td>'
        + '</tr>'
      ).join('') : '<tr><td colspan="5" style="color:var(--muted);">Chưa có tài khoản khách hàng nào đăng ký.</td></tr>';
    }

    function renderWalletTxTable() {
      const list = ORDERS_STATE.walletTxs || [];
      document.getElementById('walletTxTbody').innerHTML = list.length ? list.map((t) => {
        const pos = Number(t.amount) > 0;
        return '<tr>'
          + '<td style="font-family:var(--mono);font-size:12px;">' + esc(t.txCode) + '</td>'
          + '<td><strong>' + esc(t.accountUser) + '</strong></td>'
          + '<td>' + esc(t.txType) + '</td>'
          + '<td style="font-family:var(--mono);color:' + (pos ? 'var(--emerald)' : 'var(--rose)') + ';">' + (pos ? '+' : '') + fmtVnd(t.amount) + '</td>'
          + '<td style="font-family:var(--mono);">' + fmtVnd(t.balanceAfter) + '</td>'
          + '<td style="font-family:var(--mono);font-size:11.5px;">' + esc(t.bankTxId || '-') + '</td>'
          + '<td>' + esc(t.note || '-') + '</td>'
        + '</tr>';
      }).join('') : '<tr><td colspan="7" style="color:var(--muted);">Chưa có giao dịch ví.</td></tr>';
    }

    async function quickCredit(username, amount) {
      const r = await fetch('/api/admin/wallet-adjust', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, mode: 'credit', amount, note: 'Admin cộng nhanh', idempotencyKey: admIdemp('adm:' + username) }),
      });
      const j = await r.json();
      document.getElementById('walMsg').textContent = j.ok ? 'Đã cộng ' + fmtVnd(amount) + ' cho ' + username + ' (Số dư mới: ' + fmtVnd(j.balanceAfter) + ')' : (j.error || 'Lỗi');
      await loadOrdersData();
    }

    async function adminWalletAdjust(ev) {
      ev.preventDefault();
      const username = document.getElementById('walUser').value.trim().toLowerCase();
      const mode = document.getElementById('walMode').value;
      const amount = Number(document.getElementById('walAmt').value);
      const note = document.getElementById('walNote').value.trim();
      const r = await fetch('/api/admin/wallet-adjust', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, mode, amount, note, idempotencyKey: admIdemp('adm:' + username) }),
      });
      const j = await r.json();
      document.getElementById('walMsg').textContent = j.ok ? 'Thành công! Số dư mới của ' + username + ': ' + fmtVnd(j.balanceAfter) : (j.error || 'Lỗi');
      if (j.ok) await loadOrdersData();
    }

    async function changeAdminPass(ev) {
      ev.preventDefault();
      const newPassword = document.getElementById('admNewPass').value;
      const r = await fetch('/api/admin/password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword }),
      });
      const j = await r.json();
      document.getElementById('admPassMsg').textContent = j.ok ? 'Đã đổi mật khẩu Admin trong SQL Database!' : (j.error || 'Lỗi');
      if (j.ok) setTimeout(() => location.reload(), 1200);
    }

    function renderOrdersTable() {
      const f = document.getElementById('orderFilter')?.value || 'all';
      const q = String(document.getElementById('orderSearch')?.value || '').trim().toLowerCase();
      const list = ORDERS_STATE.orders.filter((o) => {
        if (f !== 'all' && o.status !== f) return false;
        if (!q) return true;
        return String(o.orderCode || '').toLowerCase().includes(q) || String(o.accountUser || '').toLowerCase().includes(q) || (o.boundUsernames || []).some((u) => u.toLowerCase().includes(q));
      });
      document.getElementById('ordersTbody').innerHTML = list.length ? list.map((o) => {
        const paid = o.status === 'paid';
        const planLbl = o.plan === 'full' ? 'Ultimate' : 'Classic';
        const bound = (o.boundUsernames || []).map((u) => '@' + esc(u)).join(', ') || '-';
        return '<tr>'
          + '<td style="font-family:var(--mono);font-weight:700;color:var(--gold);">' + esc(o.orderCode) + '</td>'
          + '<td><strong>' + esc(o.accountUser || '-') + '</strong></td>'
          + '<td>' + planLbl + ' · <strong>' + fmtVnd(o.amount) + '</strong><br><span style="font-size:11.5px;color:var(--muted);">Tối đa ' + Number(o.maxUsernames || 1) + ' user</span></td>'
          + '<td>' + bound + '</td>'
          + '<td><span class="pill ' + (paid ? 'pill-on' : 'pill-warn') + '">' + (paid ? 'Đã thanh toán' : 'Chờ CK') + '</span></td>'
          + '<td style="font-size:12px;color:var(--muted);">' + esc(String(o.createdAt || '').slice(0, 16).replace('T', ' ')) + '</td>'
          + '<td class="adm-row" style="gap:6px;">'
            + (!paid ? '<button class="adm-btn adm-btn-em" style="padding:5px 10px;font-size:12px;" onclick="approveOrder(\\'' + esc(o.orderCode) + '\\')">Duyệt tay</button>' : '<button class="adm-btn adm-btn-rose" style="padding:5px 10px;font-size:12px;" onclick="cancelOrder(\\'' + esc(o.orderCode) + '\\', false)">Thu hồi</button>')
            + '<button class="adm-btn" style="padding:5px 10px;font-size:12px;" onclick="cancelOrder(\\'' + esc(o.orderCode) + '\\', true)">Xóa</button>'
          + '</td>'
        + '</tr>';
      }).join('') : '<tr><td colspan="7" style="color:var(--muted);">Chưa có đơn hàng nào.</td></tr>';
    }

    async function approveOrder(orderCode) {
      const r = await fetch('/api/admin/order-approve', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ orderCode }) });
      const j = await r.json();
      document.getElementById('orderActionMsg').textContent = j.ok ? 'Đã duyệt thanh toán đơn ' + orderCode : (j.error || 'Lỗi');
      await loadOrdersData();
    }
    async function cancelOrder(orderCode, remove) {
      if (!confirm(remove ? 'Xóa vĩnh viễn đơn ' + orderCode + '?' : 'Thu hồi & khóa các username thuộc đơn ' + orderCode + '?')) return;
      const r = await fetch('/api/admin/order-cancel', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ orderCode, remove }) });
      const j = await r.json();
      document.getElementById('orderActionMsg').textContent = j.ok ? (remove ? 'Đã xóa đơn ' : 'Đã thu hồi đơn ') + orderCode : (j.error || 'Lỗi');
      await refreshAll();
    }
    async function saveSiteConfig(ev) {
      ev.preventDefault();
      const body = {
        stdPrice: Number(document.getElementById('cfgStdPrice').value),
        stdMaxUsers: Number(document.getElementById('cfgStdMax').value),
        fullPrice: Number(document.getElementById('cfgFullPrice').value),
        fullMaxUsers: Number(document.getElementById('cfgFullMax').value),
        bankAccount: document.getElementById('cfgBankAcc').value.trim(),
        bankOwner: document.getElementById('cfgBankOwner').value.trim(),
        noticeText: document.getElementById('cfgNotice').value.trim(),
        noticeActive: Boolean(document.getElementById('cfgNotice').value.trim()),
      };
      const r = await fetch('/api/admin/config', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
      const j = await r.json();
      document.getElementById('cfgMsg').textContent = j.ok ? 'Đã lưu cấu hình lên PostgreSQL Database!' : (j.error || 'Lỗi');
    }

    async function refreshAll() { await Promise.all([loadUsersData(), loadOrdersData()]); }
    refreshAll();
    setInterval(() => {
      if (document.visibilityState === 'visible' && document.getElementById('tab-users')?.classList.contains('active')) {
        loadUsersData();
      }
    }, 20000);
  </script>
  <script>
    var DEFAULT_RENDER_HOST = ${JSON.stringify(String(defaultRenderHost || ''))};
    ${customCaptionScript || ''}
  </script>
</body>
</html>`;
}
