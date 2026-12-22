import { buildMbQrUrl } from './db.mjs';

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatVnd(n) {
  return `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} đ`;
}

function renderSharedHead(title) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#08090c" />
  <title>${escapeHtml(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700;800&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #08090c;
      --bg-elev: rgba(16, 18, 24, 0.78);
      --bg-card: rgba(18, 20, 28, 0.72);
      --line: rgba(255, 255, 255, 0.08);
      --line-strong: rgba(255, 255, 255, 0.16);
      --text: #f3f5f8;
      --muted: #9aa3b2;
      --dim: #646e80;
      --gold: #f0c45a;
      --gold-bright: #ffe18c;
      --gold-deep: #c9922c;
      --emerald: #34d399;
      --emerald-dim: rgba(52, 211, 153, 0.14);
      --rose: #fb7185;
      --sans: 'Be Vietnam Pro', -apple-system, BlinkMacSystemFont, sans-serif;
      --serif: 'Instrument Serif', Georgia, serif;
      --mono: 'JetBrains Mono', ui-monospace, monospace;
      --ease: cubic-bezier(0.22, 1, 0.36, 1);
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html { scroll-behavior: smooth; background: var(--bg); color: var(--text); font-family: var(--sans); -webkit-font-smoothing: antialiased; }
    body {
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      overflow-x: hidden;
      line-height: 1.55;
      position: relative;
    }
    a { color: inherit; text-decoration: none; }
    button { font-family: inherit; cursor: pointer; border: none; background: none; color: inherit; }
    input { font-family: inherit; color: inherit; }

    /* Ambient film grain + aurora backdrop */
    .lg-backdrop {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 0;
      overflow: hidden;
    }
    .lg-orb {
      position: absolute;
      border-radius: 50%;
      filter: blur(110px);
      opacity: 0.42;
      will-change: transform;
      animation: lgFloat 18s ease-in-out infinite alternate;
    }
    .lg-orb-a {
      width: 560px; height: 560px;
      top: -180px; left: -120px;
      background: radial-gradient(circle, rgba(240, 196, 90, 0.32), rgba(201, 146, 44, 0.04) 70%);
    }
    .lg-orb-b {
      width: 520px; height: 520px;
      top: 12%; right: -140px;
      background: radial-gradient(circle, rgba(52, 211, 153, 0.2), rgba(16, 185, 129, 0.02) 70%);
      animation-delay: -6s;
    }
    .lg-orb-c {
      width: 480px; height: 480px;
      bottom: -160px; left: 28%;
      background: radial-gradient(circle, rgba(240, 196, 90, 0.16), transparent 70%);
      animation-delay: -11s;
    }
    .lg-grid-bg {
      position: fixed; inset: 0; pointer-events: none; z-index: 0;
      background-image:
        linear-gradient(rgba(255,255,255,0.022) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255,255,255,0.022) 1px, transparent 1px);
      background-size: 56px 56px;
      mask-image: radial-gradient(ellipse 80% 60% at 50% 25%, #000 35%, transparent 100%);
    }
    @keyframes lgFloat {
      0% { transform: translate3d(0, 0, 0) scale(1); }
      100% { transform: translate3d(38px, 28px, 0) scale(1.08); }
    }

    .lg-wrap {
      position: relative;
      z-index: 2;
      max-width: 1120px;
      margin: 0 auto;
      padding: 0 20px;
    }

    /* Sticky glass header */
    .lg-nav-outer {
      position: sticky; top: 0; z-index: 40;
      backdrop-filter: blur(18px) saturate(1.3);
      -webkit-backdrop-filter: blur(18px) saturate(1.3);
      background: rgba(8, 9, 12, 0.72);
      border-bottom: 1px solid var(--line);
    }
    .lg-nav {
      display: flex; align-items: center; justify-content: space-between;
      gap: 14px; min-height: 68px;
    }
    .lg-brand {
      display: inline-flex; align-items: center; gap: 11px;
      font-weight: 800; font-size: 16px; letter-spacing: -0.02em;
    }
    .lg-logo-mark {
      width: 34px; height: 34px; border-radius: 10px;
      background: linear-gradient(135deg, var(--gold-bright), var(--gold-deep));
      display: grid; place-items: center;
      color: #161105; font-weight: 900; font-size: 15px;
      box-shadow: 0 0 24px rgba(240, 196, 90, 0.36), inset 0 1px 1px rgba(255,255,255,0.65);
    }
    .lg-nav-links {
      display: flex; align-items: center; gap: 22px;
      font-size: 13.5px; color: var(--muted); font-weight: 500;
    }
    .lg-nav-links a:hover { color: var(--text); }
    .lg-nav-actions { display: flex; align-items: center; gap: 10px; }

    /* Buttons */
    .lg-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      padding: 10px 18px; border-radius: 11px; font-size: 13.5px; font-weight: 600;
      transition: transform .22s var(--ease), box-shadow .22s var(--ease), background .2s, border-color .2s;
      white-space: nowrap;
    }
    .lg-btn:active { transform: scale(0.97); }
    .lg-btn-ghost {
      background: rgba(255,255,255,0.04);
      border: 1px solid var(--line-strong);
      color: var(--text);
    }
    .lg-btn-ghost:hover { background: rgba(255,255,255,0.09); border-color: rgba(255,255,255,0.28); }
    .lg-btn-gold {
      background: linear-gradient(135deg, #ffe294 0%, #f0c45a 50%, #d49a2a 100%);
      color: #181204; font-weight: 700;
      box-shadow: 0 10px 28px -8px rgba(240, 196, 90, 0.55), inset 0 1px 0 rgba(255,255,255,0.6);
    }
    .lg-btn-gold:hover { transform: translateY(-2px); box-shadow: 0 14px 34px -6px rgba(240, 196, 90, 0.68); }
    .lg-btn-emerald {
      background: linear-gradient(135deg, #4ade80 0%, #10b981 100%);
      color: #041d14; font-weight: 700;
      box-shadow: 0 10px 28px -8px rgba(52, 211, 153, 0.45), inset 0 1px 0 rgba(255,255,255,0.5);
    }
    .lg-btn-emerald:hover { transform: translateY(-2px); box-shadow: 0 14px 34px -6px rgba(52, 211, 153, 0.6); }

    /* Interactive spotlight cards */
    .lg-card {
      position: relative;
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-radius: 22px;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      overflow: hidden;
      transition: transform .32s var(--ease), border-color .32s var(--ease);
    }
    .lg-card::before {
      content: '';
      position: absolute; inset: 0; pointer-events: none;
      background: radial-gradient(420px circle at var(--mx, 50%) var(--my, 0%), rgba(240, 196, 90, 0.11), transparent 65%);
      opacity: 0; transition: opacity .3s var(--ease);
    }
    .lg-card:hover::before { opacity: 1; }
    .lg-card:hover { border-color: rgba(240, 196, 90, 0.28); }

    .lg-pill {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 13px; border-radius: 999px;
      font-size: 12px; font-weight: 600;
      border: 1px solid rgba(240, 196, 90, 0.28);
      background: rgba(240, 196, 90, 0.08);
      color: var(--gold-bright);
    }
    .lg-dot {
      width: 7px; height: 7px; border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
      animation: lgPulse 2s ease-in-out infinite;
    }
    @keyframes lgPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.8); } }

    .lg-user-chip {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 12px; border-radius: 999px;
      background: rgba(255,255,255,0.06); border: 1px solid var(--line-strong);
      font-size: 13px; font-weight: 600;
    }

    /* Notice strip */
    .lg-notice-bar {
      background: linear-gradient(90deg, rgba(240,196,90,0.12), rgba(52,211,153,0.08));
      border-bottom: 1px solid rgba(240,196,90,0.22);
      padding: 9px 16px;
      text-align: center;
      font-size: 13px;
      color: var(--gold-bright);
      position: relative; z-index: 39;
    }

    /* Modal */
    .lg-modal-mask {
      position: fixed; inset: 0; z-index: 80;
      background: rgba(4, 5, 8, 0.78);
      backdrop-filter: blur(10px);
      display: none; align-items: center; justify-content: center; padding: 18px;
    }
    .lg-modal-mask.open { display: flex; }
    .lg-modal {
      width: 100%; max-width: 420px;
      background: #10131a; border: 1px solid var(--line-strong);
      border-radius: 22px; padding: 26px;
      box-shadow: 0 32px 80px rgba(0, 0, 0, 0.65);
      animation: lgPop .26s var(--ease);
    }
    @keyframes lgPop { from { opacity: 0; transform: translateY(12px) scale(0.97); } to { opacity: 1; transform: none; } }
    .lg-tabs {
      display: grid; grid-template-columns: 1fr 1fr; gap: 6px;
      background: rgba(255,255,255,0.04); padding: 5px; border-radius: 12px; margin-bottom: 18px;
    }
    .lg-tab {
      padding: 9px; border-radius: 9px; font-size: 13px; font-weight: 600; color: var(--muted);
      transition: all .18s;
    }
    .lg-tab.active { background: rgba(240, 196, 90, 0.16); color: var(--gold-bright); }
    .lg-field { margin-bottom: 14px; }
    .lg-field label { display: block; font-size: 12px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
    .lg-input {
      width: 100%; padding: 11px 13px; border-radius: 11px;
      background: #090b10; border: 1px solid var(--line-strong);
      font-size: 14px; outline: none; transition: border-color .2s;
    }
    .lg-input:focus { border-color: var(--gold); }
    .lg-msg { font-size: 12.5px; min-height: 18px; margin-bottom: 10px; color: var(--rose); }
    .lg-msg.ok { color: var(--emerald); }

    /* Reveal animation */
    [data-reveal] { opacity: 0; transform: translateY(18px); transition: opacity .65s var(--ease), transform .65s var(--ease); }
    [data-reveal].in { opacity: 1; transform: none; }

    /* Footer */
    .lg-footer {
      border-top: 1px solid var(--line);
      padding: 34px 0 46px;
      margin-top: 72px;
      color: var(--dim); font-size: 13px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px;
    }

    @media (max-width: 820px) {
      .lg-nav-links { display: none; }
    }
    @media (max-width: 540px) {
      .lg-wrap { padding: 0 14px; }
      .lg-nav { min-height: 60px; gap: 8px; }
      .lg-brand { font-size: 14.5px; gap: 8px; }
      .lg-logo-mark { width: 29px; height: 29px; border-radius: 8px; font-size: 13px; }
      .lg-nav-actions { gap: 6px; }
      .lg-nav-actions .lg-btn { padding: 7px 11px; font-size: 12px; border-radius: 9px; }
    }
  </style>
</head>
<body>
  <div class="lg-backdrop">
    <div class="lg-orb lg-orb-a"></div>
    <div class="lg-orb lg-orb-b"></div>
    <div class="lg-orb lg-orb-c"></div>
  </div>
  <div class="lg-grid-bg"></div>`;
}

function renderNavbar(user, siteConfig) {
  const noticeHtml = siteConfig?.noticeActive && siteConfig?.noticeText
    ? `<div class="lg-notice-bar">${escapeHtml(siteConfig.noticeText)}</div>`
    : '';
  const authHtml = user
    ? `<a href="/orders" class="lg-btn lg-btn-ghost">Đơn hàng (${escapeHtml(user.username)})</a>
       <button type="button" class="lg-btn lg-btn-ghost" onclick="lgLogout()">Đăng xuất</button>`
    : `<button type="button" class="lg-btn lg-btn-ghost" onclick="openAuthModal('login')">Đăng nhập</button>
       <button type="button" class="lg-btn lg-btn-gold" onclick="openAuthModal('register')">Đăng ký</button>`;

  return `${noticeHtml}
  <header class="lg-nav-outer">
    <div class="lg-wrap lg-nav">
      <a href="/" class="lg-brand">
        <span class="lg-logo-mark">L</span>
        <span>LocketGold<span style="color:var(--gold)">.vn</span></span>
      </a>
      <nav class="lg-nav-links">
        <a href="/#pricing">Bảng giá</a>
        <a href="/#compare">So sánh gói</a>
        <a href="/#guide">Hướng dẫn cài</a>
        ${user ? '<a href="/orders">Đơn hàng &amp; Hồ sơ</a>' : ''}
      </nav>
      <div class="lg-nav-actions">${authHtml}</div>
    </div>
  </header>`;
}

function renderAuthModalAndBaseJs() {
  return `
  <div class="lg-modal-mask" id="authModalMask" onclick="if(event.target===this)closeAuthModal()">
    <div class="lg-modal">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
        <div>
          <h3 id="authModalTitle" style="font-size:19px;font-weight:800;">Đăng nhập tài khoản</h3>
          <p id="authModalSub" style="font-size:12.5px;color:var(--muted);margin-top:2px;">Quản lý đơn hàng &amp; tải lại hồ sơ trọn đời</p>
        </div>
        <button type="button" onclick="closeAuthModal()" style="font-size:20px;color:var(--muted);padding:4px 8px;">✕</button>
      </div>
      <div class="lg-tabs">
        <button type="button" class="lg-tab active" id="tabLoginBtn" onclick="switchAuthMode('login')">Đăng nhập</button>
        <button type="button" class="lg-tab" id="tabRegBtn" onclick="switchAuthMode('register')">Tạo tài khoản</button>
      </div>
      <form id="authForm" onsubmit="submitAuthForm(event)">
        <div class="lg-field">
          <label for="authUser">Tên đăng nhập</label>
          <input class="lg-input" id="authUser" autocomplete="username" placeholder="vd: thanhdat01 (3-32 ký tự)" required />
        </div>
        <div class="lg-field">
          <label for="authPass">Mật khẩu</label>
          <input class="lg-input" id="authPass" type="password" autocomplete="current-password" placeholder="Tối thiểu 6 ký tự" required />
        </div>
        <div class="lg-field" id="authEmailWrap" style="display:none;">
          <label for="authEmail">Email khôi phục (tùy chọn)</label>
          <input class="lg-input" id="authEmail" type="email" autocomplete="email" placeholder="name@example.com" />
        </div>
        <div class="lg-msg" id="authMsg"></div>
        <button type="submit" class="lg-btn lg-btn-gold" id="authSubmitBtn" style="width:100%;padding:12px;">Đăng nhập</button>
      </form>
    </div>
  </div>
  <script>
    let lgAuthMode = 'login';
    let lgPendingPlanAfterAuth = '';
    const LG_CURRENT_USER = window.__LG_USER__ || null;

    function openAuthModal(mode, pendingPlan) {
      lgPendingPlanAfterAuth = pendingPlan || '';
      switchAuthMode(mode || 'login');
      document.getElementById('authModalMask').classList.add('open');
      setTimeout(() => document.getElementById('authUser')?.focus(), 40);
    }
    function closeAuthModal() {
      document.getElementById('authModalMask').classList.remove('open');
      lgPendingPlanAfterAuth = '';
    }
    function switchAuthMode(mode) {
      lgAuthMode = mode === 'register' ? 'register' : 'login';
      document.getElementById('tabLoginBtn').classList.toggle('active', lgAuthMode === 'login');
      document.getElementById('tabRegBtn').classList.toggle('active', lgAuthMode === 'register');
      document.getElementById('authEmailWrap').style.display = lgAuthMode === 'register' ? 'block' : 'none';
      document.getElementById('authModalTitle').textContent = lgAuthMode === 'register' ? 'Đăng ký tài khoản mới' : 'Đăng nhập tài khoản';
      document.getElementById('authSubmitBtn').textContent = lgAuthMode === 'register' ? 'Đăng ký & Tiếp tục' : 'Đăng nhập';
      document.getElementById('authMsg').textContent = '';
    }
    async function submitAuthForm(ev) {
      ev.preventDefault();
      const msg = document.getElementById('authMsg');
      const btn = document.getElementById('authSubmitBtn');
      const username = document.getElementById('authUser').value.trim();
      const password = document.getElementById('authPass').value;
      const email = document.getElementById('authEmail').value.trim();
      msg.className = 'lg-msg';
      msg.textContent = '';
      btn.disabled = true;
      try {
        const endpoint = lgAuthMode === 'register' ? '/api/auth/register' : '/api/auth/login';
        const r = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, email }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) {
          msg.textContent = j.error || 'Thao tác thất bại.';
          btn.disabled = false;
          return;
        }
        msg.className = 'lg-msg ok';
        msg.textContent = 'Thành công! Đang chuyển...';
        if (lgPendingPlanAfterAuth) {
          await createOrderAndRedirect(lgPendingPlanAfterAuth);
          return;
        }
        location.reload();
      } catch (e) {
        msg.textContent = 'Lỗi kết nối: ' + (e?.message || 'unknown');
        btn.disabled = false;
      }
    }
    async function lgLogout() {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
      location.href = '/';
    }
    async function createOrderAndRedirect(plan) {
      const r = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan }),
      });
      if (r.status === 401) {
        openAuthModal('register', plan);
        return;
      }
      const j = await r.json();
      if (!r.ok || !j.ok || !j.order?.orderCode) {
        alert(j.error || 'Không tạo được đơn hàng.');
        return;
      }
      location.href = '/payment?order=' + encodeURIComponent(j.order.orderCode);
    }
    function handleSelectPlan(plan) {
      if (!window.__LG_USER__) {
        openAuthModal('register', plan);
        return;
      }
      createOrderAndRedirect(plan);
    }

    // Pointer spotlight border tracking & smooth reveal
    document.querySelectorAll('.lg-card').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', (e.clientX - rect.left) + 'px');
        card.style.setProperty('--my', (e.clientY - rect.top) + 'px');
      });
    });
    const revObs = new IntersectionObserver((entries) => {
      for (const ent of entries) {
        if (ent.isIntersecting) {
          ent.target.classList.add('in');
          revObs.unobserve(ent.target);
        }
      }
    }, { threshold: 0.08 });
    document.querySelectorAll('[data-reveal]').forEach((el, idx) => {
      el.style.transitionDelay = Math.min(idx * 55, 220) + 'ms';
      revObs.observe(el);
    });
  </script>`;
}

export function renderStorefrontHome({ user = null, siteConfig }) {
  const stdPrice = formatVnd(siteConfig.stdPrice);
  const fullPrice = formatVnd(siteConfig.fullPrice);
  const stdMax = siteConfig.stdMaxUsers || 2;
  const fullMax = siteConfig.fullMaxUsers || 1;

  return `${renderSharedHead('LocketGold.vn — Nâng Cấp Locket Gold Vĩnh Viễn')}
  <script>window.__LG_USER__ = ${user ? JSON.stringify({ username: user.username }) : 'null'};</script>
  <style>
    .hero {
      padding: 64px 0 46px;
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 38px;
      align-items: center;
    }
    .hero-title {
      font-size: clamp(34px, 5vw, 54px);
      font-weight: 800;
      letter-spacing: -0.035em;
      line-height: 1.09;
      margin: 18px 0 18px;
    }
    .hero-title em {
      font-family: var(--serif);
      font-style: italic;
      font-weight: 400;
      background: linear-gradient(135deg, var(--gold-bright), var(--gold));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      font-size: 1.08em;
    }
    .hero-desc {
      color: var(--muted);
      font-size: 16px;
      max-width: 540px;
      margin-bottom: 26px;
    }
    .hero-trust {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-top: 28px;
    }
    .hero-trust-item {
      padding: 13px 14px;
      border-radius: 14px;
      background: rgba(255,255,255,0.03);
      border: 1px solid var(--line);
    }
    .hero-trust-item strong { display: block; font-size: 13.5px; color: var(--text); }
    .hero-trust-item span { font-size: 12px; color: var(--muted); }

    /* Interactive phone preview */
    .phone-stage {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      perspective: 1000px;
    }
    .phone-shell {
      width: 296px;
      padding: 14px;
      border-radius: 40px;
      background: linear-gradient(160deg, #252936, #0d1016);
      border: 1px solid rgba(255,255,255,0.16);
      box-shadow: 0 28px 70px rgba(0,0,0,0.65), inset 0 0 0 1px rgba(255,255,255,0.05);
      transition: transform .4s var(--ease);
    }
    .phone-shell:hover { transform: rotateY(-4deg) rotateX(2deg) translateY(-4px); }
    .phone-screen {
      border-radius: 28px;
      background: linear-gradient(180deg, #131621 0%, #090b10 100%);
      padding: 16px;
      border: 1px solid rgba(255,255,255,0.06);
    }
    .phone-notch {
      width: 92px; height: 22px; margin: 0 auto 14px;
      background: #000; border-radius: 999px;
      display: flex; align-items: center; justify-content: flex-end; padding-right: 8px;
    }
    .phone-notch i { width: 7px; height: 7px; border-radius: 50%; background: #1e3a8a; display: block; }
    .phone-viewfinder {
      aspect-ratio: 1 / 1;
      border-radius: 24px;
      background: radial-gradient(circle at 30% 25%, rgba(240,196,90,0.28), rgba(52,211,153,0.14) 55%, #111521 100%);
      border: 1px solid rgba(240,196,90,0.25);
      position: relative;
      display: flex; flex-direction: column; justify-content: space-between;
      padding: 14px;
      overflow: hidden;
    }
    .vf-badge {
      align-self: flex-start;
      padding: 5px 10px; border-radius: 999px;
      font-size: 11px; font-weight: 700;
      background: rgba(8, 9, 12, 0.72); backdrop-filter: blur(8px);
      border: 1px solid rgba(240, 196, 90, 0.35);
      color: var(--gold-bright);
    }
    .vf-caption {
      align-self: center;
      padding: 7px 14px; border-radius: 999px;
      font-size: 12.5px; font-weight: 700;
      background: linear-gradient(135deg, rgba(255,225,140,0.92), rgba(240,196,90,0.9));
      color: #161105;
      box-shadow: 0 8px 20px rgba(0,0,0,0.35);
    }
    .phone-controls {
      display: flex; align-items: center; justify-content: space-between;
      margin-top: 14px; padding: 0 10px;
    }
    .phone-shutter {
      width: 52px; height: 52px; border-radius: 50%;
      border: 3px solid var(--gold);
      display: grid; place-items: center;
    }
    .phone-shutter span { width: 40px; height: 40px; border-radius: 50%; background: var(--gold-bright); display: block; }
    .mode-switch {
      display: inline-flex; padding: 4px; border-radius: 999px;
      background: rgba(255,255,255,0.05); border: 1px solid var(--line);
      gap: 4px;
    }
    .mode-switch button {
      padding: 6px 13px; border-radius: 999px; font-size: 12px; font-weight: 600; color: var(--muted);
      transition: all .2s;
    }
    .mode-switch button.active {
      background: var(--gold); color: #161105;
    }

    /* Section headings */
    .sec-head {
      text-align: center;
      max-width: 650px;
      margin: 56px auto 32px;
    }
    .sec-head h2 {
      font-size: clamp(26px, 3.6vw, 38px);
      font-weight: 800;
      letter-spacing: -0.025em;
      margin-top: 10px;
    }
    .sec-head p { color: var(--muted); margin-top: 8px; font-size: 14.5px; }

    /* Pricing cards */
    .pricing-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 24px;
      align-items: stretch;
    }
    .plan-card {
      padding: 28px;
      display: flex;
      flex-direction: column;
    }
    .plan-card.featured {
      border-color: rgba(240, 196, 90, 0.42);
      background: linear-gradient(170deg, rgba(240, 196, 90, 0.085) 0%, rgba(18, 20, 28, 0.86) 46%);
      box-shadow: 0 24px 70px -24px rgba(240, 196, 90, 0.35);
    }
    .plan-ribbon {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 12px; border-radius: 999px;
      font-size: 11.5px; font-weight: 700;
      align-self: flex-start; margin-bottom: 14px;
    }
    .plan-ribbon.em { background: rgba(52, 211, 153, 0.14); color: var(--emerald); border: 1px solid rgba(52, 211, 153, 0.3); }
    .plan-ribbon.gd { background: rgba(240, 196, 90, 0.16); color: var(--gold-bright); border: 1px solid rgba(240, 196, 90, 0.38); }
    .plan-name { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
    .plan-sub { font-size: 13.5px; color: var(--muted); margin-top: 6px; min-height: 42px; }
    .plan-price-row {
      display: flex; align-items: baseline; gap: 12px;
      margin: 20px 0 20px; padding-bottom: 18px;
      border-bottom: 1px solid var(--line);
    }
    .plan-price {
      font-size: 38px; font-weight: 800; letter-spacing: -0.03em;
    }
    .plan-card.featured .plan-price { color: var(--gold-bright); }
    .plan-card:not(.featured) .plan-price { color: var(--emerald); }
    .plan-price-meta { font-size: 12.5px; color: var(--muted); }
    .plan-list {
      list-style: none; display: flex; flex-direction: column; gap: 11px;
      margin-bottom: 24px; flex: 1;
    }
    .plan-list li {
      display: flex; align-items: flex-start; gap: 10px;
      font-size: 13.5px; color: #dbe2ed;
    }
    .chk {
      width: 20px; height: 20px; border-radius: 50%; flex-shrink: 0; margin-top: 1px;
      display: grid; place-items: center; font-size: 11px; font-weight: 800;
    }
    .chk-em { background: rgba(52, 211, 153, 0.16); color: var(--emerald); }
    .chk-gd { background: rgba(240, 196, 90, 0.18); color: var(--gold-bright); }

    /* Compare table */
    .cmp-box { padding: 8px; overflow-x: auto; }
    .cmp-table { width: 100%; border-collapse: collapse; font-size: 13.5px; min-width: 560px; }
    .cmp-table th, .cmp-table td {
      padding: 14px 16px; text-align: left;
      border-bottom: 1px solid var(--line);
    }
    .cmp-table th { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
    .cmp-table tr:last-child td { border-bottom: none; }

    /* 3 steps */
    .steps-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
    .step-card { padding: 24px; }
    .step-num {
      font-family: var(--mono); font-size: 12px; font-weight: 700;
      color: var(--gold); margin-bottom: 10px; display: block;
    }
    .step-card h3 { font-size: 16.5px; font-weight: 700; margin-bottom: 6px; }
    .step-card p { font-size: 13.5px; color: var(--muted); }

    @media (max-width: 900px) {
      .hero { grid-template-columns: 1fr; padding-top: 38px; text-align: center; }
      .hero-desc { margin-left: auto; margin-right: auto; }
      .hero-actions { justify-content: center; }
      .hero-trust { grid-template-columns: 1fr; }
      .pricing-grid { grid-template-columns: 1fr; }
      .steps-grid { grid-template-columns: 1fr; }
    }
  </style>
  ${renderNavbar(user, siteConfig)}

  <main class="lg-wrap">
    <section class="hero">
      <div data-reveal>
        <span class="lg-pill"><span class="lg-dot"></span>Hỗ trợ iOS · Kích hoạt trực tiếp không cần App thứ 3</span>
        <h1 class="hero-title">Nâng cấp <em>Locket Gold</em> chuẩn xác, mượt &amp; bền bỉ.</h1>
        <p class="hero-desc">
          Chọn đúng phiên bản bạn cần: Gói Chính Chủ giữ nguyên camera gốc mượt mà, hoặc Gói 60s Full Features mở khóa quay video dài, Photobooth &amp; Caption sắc màu. Thanh toán tự động qua QR và tải hồ sơ trực tiếp ngay trên web.
        </p>
        <div class="hero-actions" style="display:flex;flex-wrap:wrap;gap:12px;">
          <a href="#pricing" class="lg-btn lg-btn-gold" style="padding:13px 24px;font-size:14.5px;">Chọn gói Locket Gold</a>
          ${user ? '<a href="/orders" class="lg-btn lg-btn-ghost" style="padding:13px 20px;font-size:14.5px;">Xem đơn hàng của tôi</a>' : '<button type="button" onclick="openAuthModal(\'login\')" class="lg-btn lg-btn-ghost" style="padding:13px 20px;font-size:14.5px;">Đăng nhập tài khoản</button>'}
        </div>
        <div class="hero-trust">
          <div class="hero-trust-item">
            <strong>Không cần phần mềm thứ 3</strong>
            <span>Không Shadowrocket, chỉ cần 1 hồ sơ</span>
          </div>
          <div class="hero-trust-item">
            <strong>Tự động nhận hồ sơ</strong>
            <span>Xong QR mở khóa nhập @username ngay</span>
          </div>
          <div class="hero-trust-item">
            <strong>Tải lại miễn phí trọn đời</strong>
            <span>Lưu lịch sử đơn &amp; thiết bị theo tài khoản</span>
          </div>
        </div>
      </div>

      <div class="phone-stage" data-reveal>
        <div class="mode-switch">
          <button type="button" id="pvStdBtn" onclick="setPhonePreview('standard')">Chính Chủ (${escapeHtml(stdPrice)})</button>
          <button type="button" class="active" id="pvFullBtn" onclick="setPhonePreview('full')">60s Full (${escapeHtml(fullPrice)})</button>
        </div>
        <div class="phone-shell">
          <div class="phone-screen">
            <div class="phone-notch"><i></i></div>
            <div class="phone-viewfinder">
              <div class="vf-badge" id="pvBadge">GOLD · 60s VIDEO</div>
              <div class="vf-caption" id="pvCaption">✨ Locket Gold Full</div>
            </div>
            <div class="phone-controls">
              <span style="font-size:11.5px;color:var(--muted);font-weight:600;" id="pvLeft">Thư viện Video</span>
              <div class="phone-shutter"><span></span></div>
              <span style="font-size:11.5px;color:var(--gold-bright);font-weight:600;" id="pvRight">Photobooth</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section id="pricing">
      <div class="sec-head" data-reveal>
        <span class="lg-pill">Bảng Giá Minh Bạch</span>
        <h2>2 Gói Quyền Lợi Rõ Ràng</h2>
        <p>Thanh toán một lần, gắn trực tiếp theo tài khoản để tải và kích hoạt lại bất cứ lúc nào.</p>
      </div>

      <div class="pricing-grid">
        <article class="lg-card plan-card" data-reveal>
          <span class="plan-ribbon em">Gói 01 · Chính Chủ Ổn Định</span>
          <h3 class="plan-name">Locket Gold Chính Chủ</h3>
          <p class="plan-sub">Giữ nguyên trải nghiệm camera 3 giây chuẩn app, mở đầy đủ quyền lợi Gold chính thức.</p>
          <div class="plan-price-row">
            <span class="plan-price">${escapeHtml(stdPrice)}</span>
            <span class="plan-price-meta">Mua 1 lần · Dùng mãi mãi<br>Tối đa ${stdMax} Username / ${stdMax} Thiết bị</span>
          </div>
          <ul class="plan-list">
            <li><span class="chk chk-em">✓</span><span>Hỗ trợ tối đa <strong>${stdMax} Username / ${stdMax} Thiết bị</strong></span></li>
            <li><span class="chk chk-em">✓</span><span>Không cần App hay phần mềm thứ 3 (chỉ cài 1 hồ sơ cấu hình)</span></li>
            <li><span class="chk chk-em">✓</span><span>Quay video chuẩn 3 giây gốc &amp; đăng ảnh từ thư viện</span></li>
            <li><span class="chk chk-em">✓</span><span>Huy hiệu Locket Gold trên hồ sơ (tùy chỉnh bật / tắt)</span></li>
            <li><span class="chk chk-em">✓</span><span>Đổi Icon app &amp; Theme Locket độc quyền trong cài đặt</span></li>
            <li><span class="chk chk-em">✓</span><span>Xem được ai đã xem Locket của bạn</span></li>
            <li><span class="chk chk-em">✓</span><span>Kết bạn không giới hạn &amp; chế độ Bạn thân / Streak</span></li>
            <li><span class="chk chk-em">✓</span><span>Ẩn quảng cáo &amp; gửi phụ đề / caption dài hơn</span></li>
            <li><span class="chk chk-em">✓</span><span>Kích hoạt lại miễn phí trọn đời trên web</span></li>
          </ul>
          <button type="button" class="lg-btn lg-btn-emerald" style="width:100%;padding:14px;" onclick="handleSelectPlan('standard')">
            Mua Gói Chính Chủ · ${escapeHtml(stdPrice)}
          </button>
        </article>

        <article class="lg-card plan-card featured" data-reveal>
          <span class="plan-ribbon gd">Gói 02 · Quay 60s &amp; Full Tính Năng</span>
          <h3 class="plan-name">Locket Gold 60s + Full Features</h3>
          <p class="plan-sub">Bản đầy đủ quyền lực nhất: quay &amp; đăng video lên tới 60 giây có tiếng, Photobooth &amp; Caption sắc màu.</p>
          <div class="plan-price-row">
            <span class="plan-price">${escapeHtml(fullPrice)}</span>
            <span class="plan-price-meta">Gói độc lập · Dùng trọn đời<br>Tối đa ${fullMax} Username / ${fullMax} Thiết bị</span>
          </div>
          <ul class="plan-list">
            <li><span class="chk chk-gd">✓</span><span>Hỗ trợ tối đa <strong>${fullMax} Username / ${fullMax} Thiết bị</strong> (gói độc lập)</span></li>
            <li><span class="chk chk-gd">✓</span><span>Bao gồm <strong>toàn bộ quyền lợi</strong> của Gói Chính Chủ</span></li>
            <li><span class="chk chk-gd">✓</span><span>Quay &amp; đăng video độ dài lên tới <strong>60 giây</strong> mượt mà</span></li>
            <li><span class="chk chk-gd">✓</span><span>Đăng video &amp; ảnh từ thư viện có mic và âm thanh rõ nét</span></li>
            <li><span class="chk chk-gd">✓</span><span>Mở khóa trọn bộ khung Photobooth &amp; bộ sticker đa dạng</span></li>
            <li><span class="chk chk-gd">✓</span><span>Mở khóa trọn bộ hiệu ứng Camera &amp; bộ lọc màu độc quyền</span></li>
            <li><span class="chk chk-gd">✓</span><span>Mở khóa kho mẫu Caption sắc màu &amp; hỗ trợ chèn nhạc</span></li>
            <li><span class="chk chk-gd">✓</span><span>Máy chủ tốc độ cao riêng biệt — ổn định 24/7 trên Wi-Fi &amp; 4G/5G</span></li>
          </ul>
          <button type="button" class="lg-btn lg-btn-gold" style="width:100%;padding:14px;" onclick="handleSelectPlan('full')">
            Mua Gói 60s Full · ${escapeHtml(fullPrice)}
          </button>
        </article>
      </div>
    </section>

    <section id="compare">
      <div class="sec-head" data-reveal>
        <span class="lg-pill">So Sánh Nhanh</span>
        <h2>Khác Biệt Giữa 2 Gói</h2>
      </div>
      <div class="lg-card cmp-box" data-reveal>
        <table class="cmp-table">
          <thead>
            <tr>
              <th>Tính năng</th>
              <th>Chính Chủ (${escapeHtml(stdPrice)})</th>
              <th style="color:var(--gold-bright);">60s Full (${escapeHtml(fullPrice)})</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Số Username / Thiết bị hỗ trợ</td><td>Tối đa ${stdMax} Username</td><td>Tối đa ${fullMax} Username</td></tr>
            <tr><td>Thời lượng quay &amp; đăng video</td><td>Chuẩn 3 giây mặc định</td><td style="color:var(--gold-bright);font-weight:700;">Lên tới 60 giây có âm thanh</td></tr>
            <tr><td>Up video từ thư viện có tiếng</td><td>Chỉ up ảnh thư viện</td><td style="color:var(--emerald);font-weight:700;">Có (hỗ trợ video + tiếng)</td></tr>
            <tr><td>Photobooth, Khung &amp; Sticker</td><td>Theo app gốc</td><td style="color:var(--emerald);font-weight:700;">Mở khóa đầy đủ kho khung &amp; sticker</td></tr>
            <tr><td>Bộ mẫu Caption sắc màu</td><td>Theo app gốc</td><td style="color:var(--emerald);font-weight:700;">Mở khóa kho mẫu sắc màu &amp; nhạc</td></tr>
            <tr><td>Huy hiệu Gold, Icon, Theme, Ai đã xem, Không giới hạn bạn bè</td><td style="color:var(--emerald);">Đầy đủ</td><td style="color:var(--emerald);">Đầy đủ</td></tr>
            <tr><td>Tải lại hồ sơ trên web</td><td>Miễn phí trọn đời</td><td>Miễn phí trọn đời</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section id="guide">
      <div class="sec-head" data-reveal>
        <span class="lg-pill">3 Bước Đơn Giản</span>
        <h2>Kích Hoạt Trong 1 Phút</h2>
      </div>
      <div class="steps-grid">
        <div class="lg-card step-card" data-reveal>
          <span class="step-num">BƯỚC 01</span>
          <h3>Chọn gói &amp; quét QR</h3>
          <p>Đăng ký tài khoản nhanh, chọn Gói Chính Chủ hoặc 60s Full và quét mã VietQR MB Bank đúng nội dung đơn hàng.</p>
        </div>
        <div class="lg-card step-card" data-reveal>
          <span class="step-num">BƯỚC 02</span>
          <h3>Nhập @username Locket</h3>
          <p>Ngay khi thanh toán hoàn tất, ô nhập @username mở khóa để bạn gắn vào đơn hàng và tải xuống hồ sơ iOS.</p>
        </div>
        <div class="lg-card step-card" data-reveal>
          <span class="step-num">BƯỚC 03</span>
          <h3>Cài hồ sơ &amp; Tin cậy</h3>
          <p>Vào Cài đặt iPhone &rarr; Đã tải về hồ sơ &rarr; Cài đặt &rarr; Giới thiệu &rarr; Cài đặt tin cậy chứng chỉ và mở lại Locket.</p>
        </div>
      </div>
    </section>

    <footer class="lg-footer">
      <div>© 2026 LocketGold.vn — Hệ thống kích hoạt &amp; quản lý hồ sơ Locket Gold tự động.</div>
      <div>Thanh toán an toàn qua MB Bank VietQR · Tải lại miễn phí trọn đời</div>
    </footer>
  </main>

  ${renderAuthModalAndBaseJs()}
  <script>
    function setPhonePreview(mode) {
      const isFull = mode === 'full';
      document.getElementById('pvStdBtn').classList.toggle('active', !isFull);
      document.getElementById('pvFullBtn').classList.toggle('active', isFull);
      document.getElementById('pvBadge').textContent = isFull ? 'GOLD · 60s VIDEO' : 'GOLD · CHÍNH CHỦ';
      document.getElementById('pvCaption').textContent = isFull ? '✨ Locket Gold Full' : '💛 Locket Gold Badge';
      document.getElementById('pvLeft').textContent = isFull ? 'Thư viện Video' : 'Chỉ Up Ảnh';
      document.getElementById('pvRight').textContent = isFull ? 'Photobooth' : 'Camera 3s';
    }
  </script>
</body>
</html>`;
}

export function renderPaymentPage({ user, order, siteConfig }) {
  const isPaid = order.status === 'paid';
  const isFull = order.plan === 'full';
  const planTitle = isFull ? 'Locket Gold 60s + Full Features' : 'Locket Gold Chính Chủ';
  const qrUrl = buildMbQrUrl({
    bankCode: siteConfig.bankCode,
    bankAccount: siteConfig.bankAccount,
    bankOwner: siteConfig.bankOwner,
    amount: order.amount,
    addInfo: order.orderCode,
  });
  const boundList = Array.isArray(order.boundUsernames) ? order.boundUsernames : [];

  return `${renderSharedHead(`Thanh Toán Đơn ${order.orderCode} — LocketGold.vn`)}
  <script>window.__LG_USER__ = ${JSON.stringify({ username: user.username })};</script>
  <style>
    .pay-wrap { padding: 36px 0 64px; }
    .pay-head {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 14px; margin-bottom: 24px;
    }
    .pay-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; align-items: start; }
    .pay-card { padding: 26px; }
    .qr-box {
      background: #fff; border-radius: 18px; padding: 14px; max-width: 280px; margin: 16px auto;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .qr-box img { width: 100%; display: block; border-radius: 10px; }
    .bank-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 11px 0; border-bottom: 1px dashed var(--line); font-size: 13.5px;
    }
    .bank-row:last-child { border-bottom: none; }
    .bank-val { font-family: var(--mono); font-weight: 700; color: var(--text); }
    .copy-mini {
      padding: 4px 10px; border-radius: 7px; font-size: 11.5px; font-weight: 600;
      background: rgba(240,196,90,0.14); color: var(--gold-bright); border: 1px solid rgba(240,196,90,0.3);
    }
    .status-pill {
      display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px; border-radius: 999px;
      font-size: 12.5px; font-weight: 700;
    }
    .status-pill.pending { background: rgba(240,196,90,0.14); color: var(--gold-bright); border: 1px solid rgba(240,196,90,0.35); }
    .status-pill.paid { background: rgba(52,211,153,0.15); color: var(--emerald); border: 1px solid rgba(52,211,153,0.38); }
    .locked-gate {
      padding: 26px; text-align: center; border-radius: 16px;
      background: rgba(255,255,255,0.025); border: 1px dashed var(--line-strong);
    }
    .bound-chip {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 12px; margin-top: 10px;
      background: rgba(255,255,255,0.04); border: 1px solid var(--line);
    }
    .guide-mini {
      margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--line);
      font-size: 13px; color: var(--muted); display: flex; flex-direction: column; gap: 7px;
    }
    @media (max-width: 860px) {
      .pay-grid { grid-template-columns: 1fr; }
    }
  </style>
  ${renderNavbar(user, siteConfig)}

  <main class="lg-wrap pay-wrap">
    <div class="pay-head">
      <div>
        <div style="font-size:12.5px;color:var(--muted);margin-bottom:4px;">Tài khoản: <strong>${escapeHtml(user.username)}</strong> · <a href="/orders" style="color:var(--gold);text-decoration:underline;">Xem tất cả đơn hàng</a></div>
        <h1 style="font-size:26px;font-weight:800;letter-spacing:-0.02em;">Đơn hàng <span style="font-family:var(--mono);color:var(--gold-bright);">${escapeHtml(order.orderCode)}</span></h1>
      </div>
      <div class="status-pill ${isPaid ? 'paid' : 'pending'}" id="orderStatusPill">
        <span class="lg-dot" style="${isPaid ? '' : 'background:var(--gold);box-shadow:0 0 10px var(--gold);'}"></span>
        <span>${isPaid ? 'Đã thanh toán · Đã mở khóa tải hồ sơ' : 'Đang chờ chuyển khoản MB Bank'}</span>
      </div>
    </div>

    <div class="pay-grid">
      <section class="lg-card pay-card">
        <h2 style="font-size:18px;font-weight:800;">${isPaid ? 'Thông tin giao dịch đã hoàn tất' : 'Bước 1 · Quét mã QR MB Bank'}</h2>
        <p style="font-size:13px;color:var(--muted);margin-top:4px;">Gói đã chọn: <strong style="color:var(--text);">${escapeHtml(planTitle)}</strong> (${order.maxUsernames} Username)</p>

        ${isPaid ? `
          <div style="margin:22px 0;padding:18px;border-radius:16px;background:rgba(52,211,153,0.1);border:1px solid rgba(52,211,153,0.3);color:var(--emerald);">
            <strong>Thanh toán thành công (${formatVnd(order.amount)})!</strong>
            <div style="font-size:12.5px;color:#c7f9e5;margin-top:4px;">Mã đơn <span style="font-family:var(--mono);">${escapeHtml(order.orderCode)}</span> đã được kích hoạt vĩnh viễn cho tài khoản của bạn.</div>
          </div>
        ` : `
          <div class="qr-box">
            <img src="${escapeHtml(qrUrl)}" alt="VietQR MB Bank" />
          </div>
          <div style="margin-top:12px;">
            <div class="bank-row"><span>Ngân hàng</span><span class="bank-val">MB Bank (${escapeHtml(siteConfig.bankCode)})</span></div>
            <div class="bank-row">
              <span>Số tài khoản</span>
              <span><span class="bank-val" id="stkVal">${escapeHtml(siteConfig.bankAccount)}</span> <button type="button" class="copy-mini" onclick="copyText('${escapeHtml(siteConfig.bankAccount)}', this)">Copy</button></span>
            </div>
            <div class="bank-row"><span>Chủ tài khoản</span><span class="bank-val">${escapeHtml(siteConfig.bankOwner)}</span></div>
            <div class="bank-row">
              <span>Số tiền</span>
              <span><span class="bank-val" style="color:var(--gold-bright);">${formatVnd(order.amount)}</span> <button type="button" class="copy-mini" onclick="copyText('${Math.round(order.amount)}', this)">Copy</button></span>
            </div>
            <div class="bank-row">
              <span>Nội dung CK bắt buộc</span>
              <span><span class="bank-val" style="color:var(--emerald);">${escapeHtml(order.orderCode)}</span> <button type="button" class="copy-mini" onclick="copyText('${escapeHtml(order.orderCode)}', this)">Copy</button></span>
            </div>
          </div>
          <div style="margin-top:14px;padding:12px;border-radius:12px;background:rgba(240,196,90,0.08);border:1px solid rgba(240,196,90,0.22);font-size:12.5px;color:var(--gold-bright);">
            Giữ nguyên nội dung chuyển khoản <strong>${escapeHtml(order.orderCode)}</strong>. Trang này tự động kiểm tra mỗi 3 giây và mở khóa ô nhập @username ngay sau khi ngân hàng xác nhận.
          </div>
          <button type="button" class="lg-btn lg-btn-ghost" style="width:100%;margin-top:12px;" onclick="pollOrderStatusNow(true)">Kiểm tra thanh toán ngay</button>
        `}
      </section>

      <section class="lg-card pay-card">
        <h2 style="font-size:18px;font-weight:800;">Bước 2 · Nhập @username &amp; Tải hồ sơ</h2>
        <p style="font-size:13px;color:var(--muted);margin-top:4px;">Đã sử dụng: <strong id="slotCountVal">${boundList.length} / ${order.maxUsernames}</strong> Username Locket</p>

        ${isPaid ? `
          <form onsubmit="submitDownloadProfile(event)" style="margin-top:16px;">
            <div class="lg-field">
              <label for="locketUserInput">Username Locket của bạn (không cần @)</label>
              <input class="lg-input" id="locketUserInput" placeholder="vd: panhtuan" autocomplete="off" required />
            </div>
            <div class="lg-msg" id="dlMsg"></div>
            <button type="submit" class="lg-btn lg-btn-gold" id="dlBtn" style="width:100%;padding:13px;">Tạo &amp; Tải Hồ Sơ .mobileconfig</button>
          </form>

          <div id="boundListBox" style="margin-top:18px;">
            ${boundList.length ? `<div style="font-size:12.5px;font-weight:700;color:var(--muted);margin-bottom:6px;">Username đã kích hoạt trong đơn này:</div>` + boundList.map((u) => `
              <div class="bound-chip">
                <span><strong>@${escapeHtml(u)}</strong> <span style="font-size:12px;color:var(--emerald);">· Đã mở khóa</span></span>
                <button type="button" class="lg-btn lg-btn-ghost" style="padding:7px 12px;font-size:12px;" onclick="triggerProfileDownload('${escapeHtml(u)}')">Tải lại hồ sơ</button>
              </div>`).join('') : ''}
          </div>

          <div class="guide-mini">
            <strong style="color:var(--text);">Hướng dẫn cài đặt nhanh trên iPhone (Safari):</strong>
            <span>1. Bấm tải <strong>.mobileconfig</strong> và chọn Cho phép.</span>
            <span>2. Mở <strong>Cài đặt</strong> &rarr; <strong>Đã tải về hồ sơ</strong> &rarr; Cài đặt.</span>
            <span>3. Vào <strong>Cài đặt chung</strong> &rarr; <strong>Giới thiệu</strong> &rarr; <strong>Cài đặt tin cậy chứng chỉ</strong> &rarr; Bật tin cậy hoàn toàn.</span>
            <span>4. Đóng hẳn app Locket rồi mở lại để kích hoạt Gold.</span>
            <div style="margin-top:6px;"><a href="/profile/ca.mobileconfig" style="color:var(--gold);text-decoration:underline;">Tải riêng hồ sơ chứng chỉ CA (.mobileconfig)</a></div>
          </div>
        ` : `
          <div class="locked-gate" style="margin-top:18px;">
            <div style="font-size:32px;margin-bottom:8px;">🔒</div>
            <strong style="display:block;font-size:15px;">Ô nhập @username &amp; Tải hồ sơ đang khóa</strong>
            <p style="font-size:13px;color:var(--muted);margin-top:6px;">
              Vui lòng quét mã QR MB Bank bên cạnh. Ngay khi hệ thống xác nhận đã nhận đủ <strong>${formatVnd(order.amount)}</strong>, mục này sẽ tự động mở khóa để bạn nhập @username và tải hồ sơ Locket Gold.
            </p>
          </div>
        `}
      </section>
    </div>
  </main>

  ${renderAuthModalAndBaseJs()}
  <script>
    const ORDER_CODE = ${JSON.stringify(order.orderCode)};
    const IS_PAID = ${isPaid ? 'true' : 'false'};

    function copyText(text, btn) {
      navigator.clipboard?.writeText(text).then(() => {
        if (!btn) return;
        const old = btn.textContent;
        btn.textContent = 'Đã copy';
        setTimeout(() => btn.textContent = old, 1400);
      }).catch(() => {});
    }

    async function pollOrderStatusNow(manual) {
      try {
        const r = await fetch('/api/orders/status?order=' + encodeURIComponent(ORDER_CODE));
        const j = await r.json();
        if (j?.ok && j.order?.status === 'paid') {
          location.reload();
          return;
        }
        if (manual) alert('Hệ thống chưa nhận được giao dịch cho mã ' + ORDER_CODE + '. Vui lòng đợi 5-15 giây rồi thử lại.');
      } catch {}
    }
    if (!IS_PAID) {
      setInterval(() => pollOrderStatusNow(false), 3200);
    }

    async function triggerProfileDownload(usernameVal) {
      const msg = document.getElementById('dlMsg');
      const btn = document.getElementById('dlBtn');
      const u = String(usernameVal || '').trim().replace(/^@+/, '').toLowerCase();
      if (!u) return;
      if (msg) { msg.className = 'lg-msg'; msg.textContent = 'Đang tạo hồ sơ cá nhân hóa cho @' + u + '...'; }
      if (btn) btn.disabled = true;
      try {
        const r = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCode: ORDER_CODE, username: u }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok || !j.downloadUrl) {
          if (msg) msg.textContent = j.error || 'Không tạo được hồ sơ.';
          if (btn) btn.disabled = false;
          return;
        }
        if (msg) { msg.className = 'lg-msg ok'; msg.textContent = 'Đã tạo hồ sơ cho @' + (j.username || u) + '! Đang tải xuống...'; }
        location.href = j.downloadUrl;
        setTimeout(() => location.reload(), 1600);
      } catch (e) {
        if (msg) msg.textContent = 'Lỗi kết nối: ' + (e?.message || 'unknown');
        if (btn) btn.disabled = false;
      }
    }
    function submitDownloadProfile(ev) {
      ev.preventDefault();
      triggerProfileDownload(document.getElementById('locketUserInput')?.value || '');
    }
  </script>
</body>
</html>`;
}

export function renderOrdersPage({ user, orders, siteConfig }) {
  const list = Array.isArray(orders) ? orders : [];
  return `${renderSharedHead('Đơn Hàng Của Tôi — LocketGold.vn')}
  <script>window.__LG_USER__ = ${JSON.stringify({ username: user.username })};</script>
  ${renderNavbar(user, siteConfig)}
  <main class="lg-wrap" style="padding:36px 0 64px;">
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:24px;">
      <div>
        <h1 style="font-size:26px;font-weight:800;">Đơn hàng &amp; Hồ sơ đã mua</h1>
        <p style="font-size:13.5px;color:var(--muted);margin-top:4px;">Tài khoản: <strong>${escapeHtml(user.username)}</strong> — bấm vào đơn đã thanh toán để tải lại hồ sơ bất cứ lúc nào.</p>
      </div>
      <a href="/#pricing" class="lg-btn lg-btn-gold">+ Mua thêm gói mới</a>
    </div>

    ${list.length === 0 ? `
      <div class="lg-card" style="padding:40px;text-align:center;">
        <h3 style="font-size:18px;font-weight:700;">Bạn chưa có đơn hàng nào</h3>
        <p style="color:var(--muted);font-size:13.5px;margin:8px 0 18px;">Hãy chọn gói Chính Chủ hoặc 60s Full để bắt đầu kích hoạt Locket Gold.</p>
        <a href="/#pricing" class="lg-btn lg-btn-gold">Xem bảng giá</a>
      </div>
    ` : `<div style="display:grid;gap:14px;">${list.map((o) => {
      const paid = o.status === 'paid';
      const label = o.plan === 'full' ? 'Locket Gold 60s + Full' : 'Locket Gold Chính Chủ';
      const bound = Array.isArray(o.boundUsernames) ? o.boundUsernames : [];
      return `<div class="lg-card" style="padding:20px 22px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
        <div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span style="font-family:var(--mono);font-weight:700;color:var(--gold-bright);">${escapeHtml(o.orderCode)}</span>
            <span style="font-size:12px;padding:3px 9px;border-radius:999px;font-weight:700;${paid ? 'background:rgba(52,211,153,0.14);color:var(--emerald);' : 'background:rgba(240,196,90,0.14);color:var(--gold-bright);'}">${paid ? 'Đã thanh toán' : 'Chờ thanh toán'}</span>
          </div>
          <div style="font-weight:700;font-size:15.5px;margin-top:6px;">${escapeHtml(label)} · ${formatVnd(o.amount)}</div>
          <div style="font-size:12.5px;color:var(--muted);margin-top:4px;">Đã gắn: ${bound.length ? bound.map((u) => '@' + escapeHtml(u)).join(', ') : 'Chưa nhập username'} (${bound.length}/${o.maxUsernames})</div>
        </div>
        <a href="/payment?order=${encodeURIComponent(o.orderCode)}" class="lg-btn ${paid ? 'lg-btn-emerald' : 'lg-btn-gold'}">${paid ? 'Nhập @username / Tải hồ sơ' : 'Tiếp tục quét QR'}</a>
      </div>`;
    }).join('')}</div>`}
  </main>
  ${renderAuthModalAndBaseJs()}
</body>
</html>`;
}
