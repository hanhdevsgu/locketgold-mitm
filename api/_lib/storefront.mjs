// Storefront UI & Account/Wallet/MB-Bank Payment Pages (Dual Light/Dark Theme, Clean Public Copy)

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatVnd(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0 đ';
  return `${Math.round(num).toLocaleString('vi-VN')} đ`;
}

const LOCKET_HEART_SVG_RAW =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0%" stop-color="#FFE68B"/><stop offset="52%" stop-color="#F6C453"/><stop offset="100%" stop-color="#D48C1D"/>' +
  '</linearGradient></defs>' +
  '<rect width="64" height="64" rx="18" fill="url(#g)"/>' +
  '<path d="M32 49.5c-.7 0-1.4-.25-2-.75C19.6 40.3 14 34.4 14 26.6c0-6 4.7-10.6 10.6-10.6 3.3 0 6.1 1.5 7.4 3.8 1.3-2.3 4.1-3.8 7.4-3.8 5.9 0 10.6 4.6 10.6 10.6 0 7.8-5.6 13.7-16 22.15-.6.5-1.3.75-2 .75z" fill="#1B1204"/>' +
  '<path d="M32 44.5c8.4-7.1 12.6-11.8 12.6-17.9 0-3.4-2.4-5.7-5.6-5.7-2.5 0-4.4 1.4-5.2 3.8-.5 1.3-3.1 1.3-3.6 0-.8-2.4-2.7-3.8-5.2-3.8-3.2 0-5.6 2.3-5.6 5.7 0 6.1 4.2 10.8 12.6 17.9z" fill="#FFF7DF"/>' +
  '<circle cx="43.5" cy="20.5" r="2.2" fill="#FFFFFF" opacity="0.9"/>' +
  '</svg>';

export const LOCKET_FAVICON_URI = `data:image/svg+xml,${encodeURIComponent(LOCKET_HEART_SVG_RAW)}`;

function renderLocketBrandMark(size = 38) {
  return `<span class="lg-brand-mark" style="width:${size}px;height:${size}px;" aria-hidden="true">
    <svg viewBox="0 0 64 64" width="${size}" height="${size}" fill="none">
      <defs>
        <linearGradient id="lgMarkGrad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#FFE793"/>
          <stop offset="55%" stop-color="#F6C453"/>
          <stop offset="100%" stop-color="#D48B1C"/>
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="18" fill="url(#lgMarkGrad)"/>
      <path d="M32 49.5c-.7 0-1.4-.25-2-.75C19.6 40.3 14 34.4 14 26.6c0-6 4.7-10.6 10.6-10.6 3.3 0 6.1 1.5 7.4 3.8 1.3-2.3 4.1-3.8 7.4-3.8 5.9 0 10.6 4.6 10.6 10.6 0 7.8-5.6 13.7-16 22.15-.6.5-1.3.75-2 .75z" fill="#1C1205"/>
      <path d="M32 44.3c8.2-6.9 12.2-11.5 12.2-17.5 0-3.2-2.2-5.4-5.2-5.4-2.4 0-4.2 1.3-5 3.6-.5 1.3-3.5 1.3-4 0-.8-2.3-2.6-3.6-5-3.6-3 0-5.2 2.2-5.2 5.4 0 6 4 10.6 12.2 17.5z" fill="#FFF8E6"/>
    </svg>
  </span>`;
}

function svgIcon(name, size = 16) {
  const icons = {
    check: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    cross: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    sun: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
    moon: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>`,
    crown: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h18l-2-10-4.5 4L12 5l-2.5 7L5 8l-2 10z"/></svg>`,
    video: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="3"/><polygon points="22 8 16 12 22 16 22 8"/></svg>`,
    sparkle: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3z"/></svg>`,
    wallet: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M16 12h6"/><circle cx="17" cy="12" r="1"/></svg>`,
    shield: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l7 4v6c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6l7-4z"/><polyline points="9 12 11 14 15 10"/></svg>`,
    heart: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
    music: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
    grid: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>`,
    arrow: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>`,
  };
  return icons[name] || '';
}

function renderSharedHead(title = 'Locket Gold — Mở khóa trọn vẹn tính năng cao cấp') {
  return `<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#0e0b0a" />
  <link rel="icon" type="image/svg+xml" href="${LOCKET_FAVICON_URI}" />
  <link rel="apple-touch-icon" href="${LOCKET_FAVICON_URI}" />
  <title>${escapeHtml(title)}</title>
  <script>
    (function(){
      try {
        var t = localStorage.getItem('lg_theme');
        if (t !== 'light' && t !== 'dark') {
          t = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
        }
        document.documentElement.setAttribute('data-theme', t);
        var mc = document.querySelector('meta[name="theme-color"]');
        if (mc) mc.setAttribute('content', t === 'light' ? '#fcf8f1' : '#0e0b0a');
      } catch(e) {
        document.documentElement.setAttribute('data-theme', 'dark');
      }
    })();
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700&family=Playfair+Display:ital,wght@0,700;1,600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    :root, [data-theme="dark"] {
      --bg: #0e0b0a;
      --bg-elev: #171210;
      --bg-card: rgba(25, 19, 17, 0.90);
      --bg-card-solid: #1b1412;
      --bg-soft: rgba(255, 245, 224, 0.045);
      --line: rgba(255, 232, 186, 0.11);
      --line-strong: rgba(246, 196, 83, 0.30);
      --text: #fbf6ee;
      --muted: #b8a99a;
      --muted-soft: #857668;
      --gold: #f6c453;
      --gold-hi: #ffe59e;
      --gold-deep: #d48b1c;
      --gold-glow: rgba(246, 196, 83, 0.20);
      --emerald: #2dd4bf;
      --emerald-soft: rgba(45, 212, 191, 0.12);
      --rose: #ff6b78;
      --rose-soft: rgba(255, 107, 120, 0.12);
      --nav-bg: rgba(14, 11, 10, 0.78);
      --shadow-card: 0 24px 60px rgba(0, 0, 0, 0.45);
      --input-bg: rgba(10, 8, 7, 0.85);
      --banner-bg: linear-gradient(90deg, rgba(246,196,83,0.14), rgba(255,123,107,0.10));
      --hero-glow-a: rgba(246, 196, 83, 0.18);
      --hero-glow-b: rgba(255, 123, 107, 0.13);
      --hero-glow-c: rgba(45, 212, 191, 0.10);
      --dot-color: rgba(255, 235, 195, 0.05);
      --badge-ink: #1e1303;
      --phone-shell: linear-gradient(155deg, #2b211c 0%, #15100e 60%, #241914 100%);
      --phone-screen: #120d0b;
      --font-sans: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      --font-serif: 'Playfair Display', Georgia, serif;
      --font-mono: 'JetBrains Mono', ui-monospace, monospace;
    }

    [data-theme="light"] {
      --bg: #fcf8f1;
      --bg-elev: #f5ede0;
      --bg-card: rgba(255, 255, 255, 0.94);
      --bg-card-solid: #ffffff;
      --bg-soft: rgba(164, 110, 22, 0.06);
      --line: rgba(140, 96, 30, 0.13);
      --line-strong: rgba(185, 122, 10, 0.34);
      --text: #1c1511;
      --muted: #655548;
      --muted-soft: #8e7c6d;
      --gold: #c97d08;
      --gold-hi: #f5b938;
      --gold-deep: #9e5f02;
      --gold-glow: rgba(201, 125, 8, 0.16);
      --emerald: #0f8a77;
      --emerald-soft: rgba(15, 138, 119, 0.10);
      --rose: #e11d48;
      --rose-soft: rgba(225, 29, 72, 0.09);
      --nav-bg: rgba(252, 248, 241, 0.84);
      --shadow-card: 0 18px 46px rgba(122, 84, 28, 0.10);
      --input-bg: #fcfaf6;
      --banner-bg: linear-gradient(90deg, rgba(246,196,83,0.22), rgba(255,155,120,0.14));
      --hero-glow-a: rgba(245, 185, 56, 0.24);
      --hero-glow-b: rgba(255, 140, 105, 0.16);
      --hero-glow-c: rgba(15, 138, 119, 0.12);
      --dot-color: rgba(140, 95, 28, 0.06);
      --badge-ink: #1e1303;
      --phone-shell: linear-gradient(155deg, #322720 0%, #17120f 65%, #2a201b 100%);
      --phone-screen: #140f0d;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      -webkit-font-smoothing: antialiased;
      line-height: 1.62;
      overflow-x: hidden;
      transition: background-color .16s ease, color .16s ease;
    }
    a { color: inherit; text-decoration: none; }
    button, input, select { font-family: inherit; }

    .lg-ambient {
      position: absolute;
      top: 0; left: 0; right: 0; height: 760px;
      z-index: -1;
      pointer-events: none;
      background:
        radial-gradient(880px 440px at 14% 0%, var(--hero-glow-a), transparent 62%),
        radial-gradient(760px 420px at 90% 8%, var(--hero-glow-b), transparent 60%);
    }
    .lg-dots { display: none; }

    .lg-wrap { max-width: 1180px; margin: 0 auto; padding: 0 22px; }

    .lg-banner {
      background: var(--banner-bg);
      border-bottom: 1px solid var(--line);
      padding: 10px 16px;
      text-align: center;
      font-size: 13px;
      font-weight: 600;
      color: var(--gold);
    }

    /* Navbar */
    .lg-nav {
      position: sticky;
      top: 0;
      z-index: 40;
      background: var(--bg);
      border-bottom: 1px solid var(--line);
    }
    .lg-nav-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      min-height: 70px;
    }
    .lg-brand { display: flex; align-items: center; gap: 11px; font-weight: 800; letter-spacing: -0.02em; flex-shrink: 0; }
    .lg-brand-mark {
      display: inline-flex;
      border-radius: 11px;
      overflow: hidden;
      flex-shrink: 0;
      box-shadow: 0 8px 22px var(--gold-glow);
      transition: transform .25s ease;
    }
    .lg-brand:hover .lg-brand-mark { transform: translateY(-1px) rotate(-3deg); }
    .lg-brand-txt { font-size: 18px; font-weight: 800; letter-spacing: -0.03em; white-space: nowrap; }
    .lg-brand-sub { display: block; font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--gold); margin-top: -2px; white-space: nowrap; }

    .lg-nav-links { display: flex; align-items: center; gap: 22px; font-size: 13.5px; font-weight: 600; color: var(--muted); }
    .lg-nav-links a { position: relative; transition: color .18s; padding: 4px 0; }
    .lg-nav-links a:hover { color: var(--text); }
    .lg-nav-links a::after {
      content: ""; position: absolute; left: 0; right: 0; bottom: -2px; height: 2px;
      border-radius: 99px; background: var(--gold); transform: scaleX(0); transition: transform .2s ease;
    }
    .lg-nav-links a:hover::after { transform: scaleX(1); }

    .lg-nav-actions { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; }

    .lg-theme-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 8px 12px; border-radius: 999px;
      border: 1px solid var(--line); background: var(--bg-soft); color: var(--text);
      font-size: 12.5px; font-weight: 700; cursor: pointer;
      transition: transform .15s, border-color .2s, background-color .2s;
    }
    .lg-theme-btn:hover { transform: translateY(-1px); border-color: var(--line-strong); }

    /* Buttons */
    .lg-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      border: none; border-radius: 13px; padding: 10px 16px;
      font-size: 13.5px; font-weight: 700; cursor: pointer;
      transition: transform .18s ease, box-shadow .22s ease, background-color .2s, border-color .2s, color .2s;
      white-space: nowrap;
    }
    .lg-btn:active { transform: translateY(0) scale(0.985); }
    .lg-btn:disabled { opacity: .6; cursor: not-allowed; }
    .lg-btn-gold {
      background: linear-gradient(135deg, #ffe799 0%, #f6c453 48%, #d78f1d 100%);
      color: var(--badge-ink);
      box-shadow: 0 10px 28px var(--gold-glow);
      position: relative;
      overflow: hidden;
    }
    .lg-btn-gold::before {
      content: ""; position: absolute; inset: 0;
      background: linear-gradient(110deg, transparent 30%, rgba(255,255,255,0.42) 50%, transparent 70%);
      transform: translateX(-120%); transition: transform .65s ease;
    }
    .lg-btn-gold:hover { transform: translateY(-1.5px); box-shadow: 0 14px 36px rgba(246,196,83,0.34); }
    .lg-btn-gold:hover::before { transform: translateX(120%); }

    .lg-btn-emerald {
      background: linear-gradient(135deg, #2dd4bf, #0d9488);
      color: #052622;
      box-shadow: 0 10px 26px rgba(20, 184, 166, 0.22);
    }
    [data-theme="light"] .lg-btn-emerald { color: #ffffff; }
    .lg-btn-emerald:hover { transform: translateY(-1.5px); box-shadow: 0 14px 32px rgba(20, 184, 166, 0.30); }

    .lg-btn-ghost {
      background: var(--bg-soft); color: var(--text);
      border: 1px solid var(--line);
    }
    .lg-btn-ghost:hover { border-color: var(--line-strong); transform: translateY(-1px); }

    .lg-bal-pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 999px;
      background: var(--emerald-soft); border: 1px solid rgba(45, 212, 191, 0.32);
      color: var(--emerald); font-size: 12.5px; font-weight: 800; font-family: var(--font-mono);
    }

    /* Surface Card */
    .lg-card {
      position: relative;
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-radius: 26px;
      box-shadow: var(--shadow-card);
      transition: transform .26s cubic-bezier(.22,1,.36,1), border-color .25s ease, background-color .35s ease;
    }
    .lg-card:hover { border-color: var(--line-strong); }
    .lg-card-featured {
      border-color: var(--line-strong);
      background: linear-gradient(180deg, rgba(246,196,83,0.10), transparent 36%), var(--bg-card);
    }

    /* Typography & Layout */
    .lg-hero { padding: 54px 0 38px; display: grid; grid-template-columns: 1.08fr .92fr; gap: 38px; align-items: center; }
    .lg-pill {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 14px; border-radius: 999px;
      background: rgba(246, 196, 83, 0.12);
      border: 1px solid var(--line-strong);
      color: var(--gold);
      font-size: 12.5px; font-weight: 700;
    }
    .lg-hero h1 {
      margin: 18px 0 14px;
      font-size: clamp(32px, 4.3vw, 52px);
      line-height: 1.08;
      letter-spacing: -0.032em;
      font-weight: 800;
    }
    .lg-serif-accent {
      font-family: var(--font-serif);
      font-style: italic;
      font-weight: 600;
      background: linear-gradient(125deg, var(--gold-hi) 0%, var(--gold) 52%, #ff9369 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .lg-hero p { margin: 0 0 24px; font-size: 15.8px; color: var(--muted); max-width: 560px; }
    .lg-hero-cta { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 22px; }
    .lg-trust-row { display: flex; flex-wrap: wrap; gap: 10px 18px; font-size: 13px; color: var(--muted); font-weight: 600; }
    .lg-trust-item { display: inline-flex; align-items: center; gap: 7px; }
    .lg-trust-item svg { color: var(--emerald); flex-shrink: 0; }

    /* Interactive Locket Gold Showcase Frame */
    .lg-showcase { position: relative; display: flex; flex-direction: column; align-items: center; }
    .lg-seg-wrap {
      display: inline-flex; padding: 4px; border-radius: 999px;
      background: var(--bg-soft); border: 1px solid var(--line);
      margin-bottom: 18px; gap: 4px; backdrop-filter: blur(10px);
    }
    .lg-seg-btn {
      border: none; border-radius: 999px; padding: 8px 16px;
      font-size: 12.5px; font-weight: 700; cursor: pointer;
      color: var(--muted); background: transparent; transition: all .22s ease;
    }
    .lg-seg-btn.active {
      background: linear-gradient(135deg, #ffe696, #f6c453);
      color: #1b1204;
      box-shadow: 0 4px 14px var(--gold-glow);
    }

    .lg-stage { position: relative; width: 100%; max-width: 360px; display: flex; flex-direction: column; align-items: center; gap: 14px; }
    .lg-stage::before {
      content: ""; position: absolute; width: 290px; height: 290px; top: 36px; left: 50%; transform: translateX(-50%);
      border-radius: 50%; background: radial-gradient(circle, var(--gold-glow) 0%, transparent 72%);
      filter: blur(22px); z-index: 0; pointer-events: none;
    }
    .lg-device {
      position: relative; z-index: 1; width: 302px; border-radius: 44px; padding: 11px;
      background: var(--phone-shell);
      border: 1.5px solid rgba(255, 226, 158, 0.24);
      box-shadow: 0 28px 66px rgba(0, 0, 0, 0.48), inset 0 1px 1px rgba(255, 255, 255, 0.16);
    }
    .lg-screen {
      border-radius: 34px; background: var(--phone-screen); color: #fbf6ee;
      padding: 12px 13px 16px; overflow: hidden; border: 1px solid rgba(255,255,255,0.06);
    }
    .lg-statusbar {
      display: flex; align-items: center; justify-content: space-between;
      font-size: 11px; font-weight: 700; color: rgba(255,255,255,0.78); padding: 0 4px 8px;
    }
    .lg-island { width: 84px; height: 22px; border-radius: 999px; background: #000000; display: flex; align-items: center; justify-content: flex-end; padding-right: 7px; }
    .lg-lens { width: 9px; height: 9px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #60a5fa, #111827 72%); }

    .lg-app-topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      margin: 4px 0 10px;
    }
    .lg-app-user {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px 4px 5px;
      border-radius: 999px; background: rgba(255,255,255,0.09); font-size: 11px; font-weight: 700; white-space: nowrap;
    }
    .lg-gold-pill-badge {
      display: inline-flex; align-items: center; gap: 4px; padding: 4px 9px; border-radius: 999px;
      background: linear-gradient(135deg, #ffe799, #f6c453); color: #201404;
      font-size: 9.8px; font-weight: 800; letter-spacing: 0.02em; white-space: nowrap;
    }

    .lg-viewfinder {
      position: relative; height: 228px; border-radius: 26px; overflow: hidden;
      background:
        radial-gradient(circle at 75% 24%, rgba(255, 198, 92, 0.56), transparent 44%),
        radial-gradient(circle at 22% 76%, rgba(255, 114, 94, 0.44), transparent 50%),
        linear-gradient(145deg, #2e201b 0%, #43281d 48%, #1d2c28 100%);
      border: 1px solid rgba(255, 232, 180, 0.20);
      display: flex; flex-direction: column; justify-content: space-between; padding: 12px;
    }
    .lg-vf-aurora {
      position: absolute; inset: 0; pointer-events: none;
      background: radial-gradient(circle at 30% 25%, rgba(246,196,83,0.16), transparent 60%),
                  radial-gradient(circle at 75% 75%, rgba(45,212,191,0.12), transparent 55%);
    }

    .lg-vf-head { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    .lg-vf-timer {
      padding: 4px 9px; border-radius: 999px; background: rgba(12, 9, 8, 0.65);
      backdrop-filter: blur(8px); border: 1px solid rgba(255,255,255,0.14);
      font-size: 9.8px; font-weight: 800; color: #ffe799; font-family: var(--font-mono); white-space: nowrap;
    }
    .lg-vf-music {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 4px 9px; border-radius: 999px; background: rgba(12, 9, 8, 0.62);
      border: 1px solid rgba(255,255,255,0.12); font-size: 9.8px; font-weight: 600; color: #f8fafc; white-space: nowrap;
    }

    .lg-vf-center {
      position: relative; z-index: 2; align-self: center;
      display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%;
    }
    .lg-mini-frames {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; width: 86%;
      padding: 5px; border-radius: 12px; background: rgba(255,255,255,0.12); backdrop-filter: blur(6px);
      transition: opacity .25s, transform .25s;
    }
    .lg-mini-cell { height: 28px; border-radius: 7px; }

    .lg-vf-caption {
      display: inline-flex; align-items: center; gap: 6px; padding: 7px 13px; border-radius: 999px;
      background: linear-gradient(135deg, #ffe38f, #f6c453 55%, #ff9b6b);
      color: #201404; font-size: 11.2px; font-weight: 800;
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.36);
      max-width: 100%; text-align: center; white-space: nowrap;
    }

    .lg-shutter-bar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 13px 10px 2px;
    }
    .lg-app-tool {
      font-size: 10.5px; font-weight: 700; color: rgba(255,255,255,0.74);
      display: flex; flex-direction: column; align-items: center; gap: 3px; width: 72px; text-align: center;
    }
    .lg-shutter-btn {
      width: 54px; height: 54px; border-radius: 50%; padding: 4px;
      border: 2.5px solid #f6c453; background: transparent;
      box-shadow: 0 0 20px rgba(246,196,83,0.30);
    }
    .lg-shutter-core {
      width: 100%; height: 100%; border-radius: 50%;
      background: radial-gradient(circle at 30% 30%, #fff4cf, #f6c453);
    }

    .lg-stage-badges {
      position: relative; z-index: 2; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px;
    }
    .lg-float-chip {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 8px 13px; border-radius: 999px;
      background: var(--bg-card); border: 1px solid var(--line-strong);
      backdrop-filter: blur(12px); box-shadow: 0 10px 26px rgba(0,0,0,0.14);
      font-size: 12px; font-weight: 700; color: var(--text); white-space: nowrap;
    }

    /* Sections & Pricing */
    .lg-sec { padding: 44px 0; }
    .lg-sec-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; flex-wrap: wrap; }
    .lg-sec-head h2 { margin: 0 0 6px; font-size: clamp(24px, 3vw, 33px); letter-spacing: -0.025em; font-weight: 800; }
    .lg-sec-head p { margin: 0; font-size: 14.5px; color: var(--muted); }

    .lg-pricing { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
    .lg-plan { padding: 30px; display: flex; flex-direction: column; }
    .lg-plan-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .lg-plan-badge {
      display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px;
      font-size: 11.5px; font-weight: 800;
    }
    .lg-badge-std { background: var(--emerald-soft); color: var(--emerald); border: 1px solid rgba(45,212,191,0.3); }
    .lg-badge-full { background: rgba(246,196,83,0.16); color: var(--gold); border: 1px solid var(--line-strong); }

    .lg-plan h3 { margin: 14px 0 8px; font-size: 24px; font-weight: 800; letter-spacing: -0.025em; }
    .lg-plan-desc { margin: 0 0 18px; font-size: 14px; color: var(--muted); min-height: 44px; }
    .lg-price-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin-bottom: 20px; padding-bottom: 18px; border-bottom: 1px dashed var(--line); }
    .lg-price { font-size: 36px; font-weight: 800; letter-spacing: -0.03em; color: var(--gold); white-space: nowrap; flex-shrink: 0; }
    .lg-plan-std .lg-price { color: var(--emerald); }
    .lg-price-sub { font-size: 13px; color: var(--muted); font-weight: 600; }

    .lg-feat-list { list-style: none; padding: 0; margin: 0 0 24px; display: grid; gap: 11px; flex: 1; }
    .lg-feat-list li { display: flex; align-items: flex-start; gap: 10px; font-size: 13.8px; color: var(--text); }
    .lg-chk {
      width: 21px; height: 21px; border-radius: 50%; flex-shrink: 0; margin-top: 1px;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--emerald-soft); color: var(--emerald);
    }
    .lg-plan-featured .lg-chk { background: rgba(246,196,83,0.16); color: var(--gold); }

    /* Table & Steps */
    .lg-table-card { overflow: hidden; }
    .lg-table { width: 100%; border-collapse: collapse; font-size: 14px; }
    .lg-table th, .lg-table td { padding: 14px 18px; text-align: left; border-bottom: 1px solid var(--line); }
    .lg-table th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); background: var(--bg-soft); }
    .lg-table tr:last-child td { border-bottom: none; }
    .lg-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
    .lg-step-card { padding: 24px; }
    .lg-step-num {
      width: 36px; height: 36px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center;
      background: rgba(246,196,83,0.14); border: 1px solid var(--line-strong);
      color: var(--gold); font-family: var(--font-mono); font-weight: 800; font-size: 13px; margin-bottom: 14px;
    }

    /* Footer */
    .lg-foot {
      margin-top: 46px; padding: 26px 0 42px;
      border-top: 1px solid var(--line);
      display: flex; flex-wrap: wrap; gap: 14px; align-items: center; justify-content: space-between;
      font-size: 13px; color: var(--muted);
    }

    /* Modal & Form Validation */
    .lg-modal-mask {
      position: fixed; inset: 0; z-index: 80; display: none; align-items: center; justify-content: center;
      padding: 16px; background: rgba(8, 6, 5, 0.78);
    }
    .lg-modal-mask.open { display: flex; }
    .lg-modal {
      width: 100%; max-width: 430px; background: var(--bg-card-solid);
      border: 1px solid var(--line-strong); border-radius: 24px; padding: 26px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48);
    }

    .lg-modal-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 16px; }
    .lg-tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 4px; border-radius: 13px; background: var(--bg-soft); border: 1px solid var(--line); margin-bottom: 18px; }
    .lg-tab {
      border: none; border-radius: 10px; padding: 10px; font-weight: 700; font-size: 13.5px; cursor: pointer;
      color: var(--muted); background: transparent; transition: all .18s;
    }
    .lg-tab.active { background: rgba(246,196,83,0.18); color: var(--gold); }

    .lg-field { margin-bottom: 15px; }
    .lg-field label { display: block; font-size: 12.5px; font-weight: 700; color: var(--muted); margin-bottom: 7px; }
    .lg-input {
      width: 100%; padding: 12px 14px; border-radius: 13px;
      border: 1px solid var(--line); background: var(--input-bg); color: var(--text);
      font-size: 14.5px; outline: none; transition: border-color .18s, box-shadow .18s;
    }
    .lg-input:focus { border-color: var(--gold); box-shadow: 0 0 0 3px var(--gold-glow); }
    .lg-input.is-invalid { border-color: var(--rose); box-shadow: 0 0 0 3px var(--rose-soft); }
    .lg-field-err { min-height: 0; font-size: 12px; font-weight: 600; color: var(--rose); margin-top: 6px; display: none; }
    .lg-field-err.show { display: block; }

    .lg-msg { min-height: 18px; font-size: 13px; font-weight: 600; color: var(--rose); margin: 6px 0 12px; }
    .lg-msg.ok { color: var(--emerald); }

    .lg-reveal { opacity: 1; transform: none; }

    @media (max-width: 960px) {
      .lg-hero { grid-template-columns: 1fr; padding-top: 28px; gap: 26px; }
      .lg-pricing { grid-template-columns: 1fr; }
      .lg-steps { grid-template-columns: 1fr; }
      .lg-nav-links { display: none; }
    }
    @media (max-width: 600px) {
      .lg-wrap { padding: 0 14px; }
      .lg-nav-inner { min-height: 60px; gap: 6px; }
      .lg-brand { gap: 8px; }
      .lg-brand-mark { width: 32px !important; height: 32px !important; border-radius: 9px; }
      .lg-brand-mark svg { width: 32px !important; height: 32px !important; }
      .lg-brand-sub { display: none; }
      .lg-brand-txt { font-size: 15px; }
      .lg-nav-actions { gap: 5px; }
      .lg-nav-actions .lg-btn { padding: 7px 10px; font-size: 11.5px; border-radius: 10px; }
      .lg-nav-actions .lg-theme-btn { padding: 7px 9px; font-size: 11.5px; }
      #lgThemeLabel { display: none; }
      .lg-nav-actions .lg-bal-pill { padding: 6px 8px; font-size: 11px; }
      .lg-sec { padding: 32px 0; }
      .lg-plan { padding: 22px 18px; border-radius: 22px; }
      .lg-plan h3 { font-size: 21px; }
      .lg-plan-desc { min-height: 0; }
      .lg-price { font-size: 29px; }
      .lg-seg-btn { padding: 7px 12px; font-size: 12px; }
      .lg-device { width: 288px; }
      .lg-table th, .lg-table td { padding: 11px 12px; font-size: 13px; }
    }
  </style>
</head>`;
}

function renderNavbar(user) {
  const userControls = user
    ? `<a href="/topup" class="lg-bal-pill" title="Nạp thêm vào ví">${escapeHtml(formatVnd(user.balance || 0))} · +Nạp</a>
       <a href="/orders" class="lg-btn lg-btn-ghost">Đơn (${escapeHtml(user.username)})</a>
       <button type="button" class="lg-btn lg-btn-ghost" onclick="lgLogout()">Thoát</button>`
    : `<button type="button" class="lg-btn lg-btn-ghost" onclick="openAuthModal('login')">Đăng nhập</button>
       <button type="button" class="lg-btn lg-btn-gold" onclick="openAuthModal('register')">Đăng ký</button>`;

  return `<header class="lg-nav">
    <div class="lg-wrap lg-nav-inner">
      <a href="/" class="lg-brand">
        ${renderLocketBrandMark(38)}
        <span>
          <span class="lg-brand-txt">Locket Gold</span>
          <span class="lg-brand-sub">Dùng theo thời hạn web</span>
        </span>
      </a>
      <nav class="lg-nav-links" aria-label="Điều hướng chính">
        <a href="/#pricing">Bảng giá</a>
        <a href="/#compare">Tính năng</a>
        <a href="/#guide">Kích hoạt</a>
        ${user ? '<a href="/topup">Nạp ví</a><a href="/orders">Đơn hàng</a>' : ''}
      </nav>
      <div class="lg-nav-actions">
        <button type="button" class="lg-theme-btn" id="lgThemeToggle" onclick="toggleLgTheme()" aria-label="Chuyển giao diện Sáng Tối">
          <span id="lgThemeIcon">${svgIcon('sun', 15)}</span>
          <span id="lgThemeLabel">Sáng</span>
        </button>
        ${userControls}
      </div>
    </div>
  </header>`;
}

function renderAuthModalAndBaseJs() {
  return `
  <a href="https://www.facebook.com/datphan16012002" target="_blank" rel="noopener noreferrer" aria-label="Liên hệ hỗ trợ Facebook" title="Hỗ trợ trực tiếp qua Facebook"
     style="position:fixed;right:18px;bottom:18px;z-index:85;display:inline-flex;align-items:center;gap:8px;padding:10px 14px;border-radius:999px;background:#1877F2;color:#fff;font-weight:800;font-size:13px;text-decoration:none;box-shadow:0 10px 26px rgba(24,119,242,.38);border:1px solid rgba(255,255,255,.22);transition:transform .15s ease;">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22 12.07C22 6.49 17.52 2 12 2S2 6.49 2 12.07c0 4.99 3.66 9.13 8.44 9.93v-7.02H7.9v-2.91h2.54V9.85c0-2.51 1.49-3.9 3.78-3.9 1.1 0 2.24.2 2.24.2v2.47h-1.26c-1.24 0-1.63.77-1.63 1.56v1.88h2.78l-.44 2.91h-2.34V22c4.78-.8 8.44-4.94 8.44-9.93z"/></svg>
    <span>Hỗ trợ</span>
  </a>
  <div class="lg-modal-mask" id="authModalMask" role="dialog" aria-modal="true" onclick="if(event.target===this)closeAuthModal()">
    <div class="lg-modal" onclick="event.stopPropagation()">
      <div class="lg-modal-head">
        <div>
          <h3 style="margin:0;font-size:20px;font-weight:800;" id="authModalTitle">Tạo tài khoản</h3>
          <div style="font-size:13px;color:var(--muted);margin-top:3px;">Quản lý đơn hàng, số dư ví &amp; tải lại khi đổi máy</div>
        </div>
        <button type="button" class="lg-btn lg-btn-ghost" style="padding:7px 11px;" onclick="closeAuthModal()" aria-label="Đóng">${svgIcon('cross', 15)}</button>
      </div>

      <div class="lg-tabs">
        <button type="button" class="lg-tab" id="tabBtnLogin" onclick="switchAuthTab('login')">Đăng nhập</button>
        <button type="button" class="lg-tab active" id="tabBtnReg" onclick="switchAuthTab('register')">Tạo tài khoản</button>
      </div>

      <form id="lgAuthForm" novalidate onsubmit="submitLgAuth(event)">
        <div class="lg-field">
          <label for="authUser">Tên đăng nhập</label>
          <input class="lg-input" id="authUser" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" />
          <div class="lg-field-err" id="authUserErr"></div>
        </div>
        <div class="lg-field">
          <label for="authPass">Mật khẩu</label>
          <input class="lg-input" id="authPass" name="password" type="password" autocomplete="current-password" />
          <div class="lg-field-err" id="authPassErr"></div>
        </div>
        <div class="lg-msg" id="authMsg"></div>
        <button type="submit" class="lg-btn lg-btn-gold" style="width:100%;padding:13px 18px;font-size:15px;" id="authSubmitBtn">Tạo tài khoản &amp; Tiếp tục</button>
      </form>
    </div>
  </div>

  <div class="lg-modal-mask" id="payChoiceMask" role="dialog" aria-modal="true" onclick="if(event.target===this)closePayChoice()">
    <div class="lg-modal" onclick="event.stopPropagation()">
      <div class="lg-modal-head">
        <h3 style="margin:0;font-size:19px;font-weight:800;">Chọn phương thức thanh toán</h3>
        <button type="button" class="lg-btn lg-btn-ghost" style="padding:7px 11px;" onclick="closePayChoice()" aria-label="Đóng">${svgIcon('cross', 15)}</button>
      </div>
      <p style="font-size:14px;color:var(--muted);margin:0 0 18px;" id="payChoiceDesc"></p>
      <div style="display:grid;gap:10px;">
        <button type="button" class="lg-btn lg-btn-emerald" style="width:100%;padding:13px;" onclick="confirmCreateOrder(true)">Trừ số dư ví (Mở khóa ngay)</button>
        <button type="button" class="lg-btn lg-btn-gold" style="width:100%;padding:13px;" onclick="confirmCreateOrder(false)">Thanh toán qua mã QR tự động</button>
      </div>
    </div>
  </div>

  <script>
    var lgAuthMode = 'register';
    var lgPendingPlanAfterAuth = '';
    var lgChosenPlan = '';
    var lgOpLock = false;
    var lgTouched = { user: false, pass: false };

    function syncThemeBtn() {
      var cur = document.documentElement.getAttribute('data-theme') || 'dark';
      var lbl = document.getElementById('lgThemeLabel');
      var ico = document.getElementById('lgThemeIcon');
      var mc = document.querySelector('meta[name="theme-color"]');
      if (mc) mc.setAttribute('content', cur === 'light' ? '#fcf8f1' : '#0e0b0a');
      if (lbl) lbl.textContent = cur === 'light' ? 'Tối' : 'Sáng';
      if (ico) ico.innerHTML = cur === 'light' ? ${JSON.stringify(svgIcon('moon', 15))} : ${JSON.stringify(svgIcon('sun', 15))};
    }
    function toggleLgTheme() {
      var cur = document.documentElement.getAttribute('data-theme') || 'dark';
      var next = cur === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('lg_theme', next); } catch(e) {}
      syncThemeBtn();
    }
    syncThemeBtn();

    function makeIdempKey(prefix) {
      try {
        if (crypto && crypto.randomUUID) return prefix + ':' + crypto.randomUUID();
      } catch(e) {}
      return prefix + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 10);
    }

    function setFieldErr(inputId, errId, msg) {
      var inp = document.getElementById(inputId);
      var box = document.getElementById(errId);
      if (!inp || !box) return !msg;
      if (msg) {
        inp.classList.add('is-invalid');
        box.textContent = msg;
        box.classList.add('show');
        return false;
      }
      inp.classList.remove('is-invalid');
      box.textContent = '';
      box.classList.remove('show');
      return true;
    }

    function validateAuthUser(forceShow) {
      if (!forceShow && !lgTouched.user) return true;
      var raw = (document.getElementById('authUser')?.value || '').trim();
      if (!raw) return setFieldErr('authUser', 'authUserErr', 'Vui lòng nhập tên đăng nhập.');
      if (/[A-Z]/.test(raw)) return setFieldErr('authUser', 'authUserErr', 'Tên đăng nhập chỉ dùng chữ thường, không dùng chữ in hoa.');
      if (/\\s/.test(raw)) return setFieldErr('authUser', 'authUserErr', 'Tên đăng nhập không được chứa khoảng trắng.');
      if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(raw)) {
        return setFieldErr('authUser', 'authUserErr', 'Chỉ gồm 3 đến 32 ký tự chữ thường, số, dấu chấm, gạch dưới hoặc gạch ngang.');
      }
      return setFieldErr('authUser', 'authUserErr', '');
    }

    function validateAuthPass(forceShow) {
      if (!forceShow && !lgTouched.pass) return true;
      var pw = document.getElementById('authPass')?.value || '';
      if (!pw) return setFieldErr('authPass', 'authPassErr', 'Vui lòng nhập mật khẩu.');
      if (lgAuthMode === 'register' && pw.length < 6) {
        return setFieldErr('authPass', 'authPassErr', 'Mật khẩu cần tối thiểu 6 ký tự.');
      }
      if (pw.length > 128) return setFieldErr('authPass', 'authPassErr', 'Mật khẩu không vượt quá 128 ký tự.');
      return setFieldErr('authPass', 'authPassErr', '');
    }

    (function bindAuthValidation() {
      var uInp = document.getElementById('authUser');
      var pInp = document.getElementById('authPass');
      if (uInp) {
        uInp.addEventListener('input', function() { lgTouched.user = true; validateAuthUser(true); });
        uInp.addEventListener('blur', function() { if ((uInp.value || '').trim()) { lgTouched.user = true; validateAuthUser(true); } });
      }
      if (pInp) {
        pInp.addEventListener('input', function() { lgTouched.pass = true; validateAuthPass(true); });
        pInp.addEventListener('blur', function() { if (pInp.value) { lgTouched.pass = true; validateAuthPass(true); } });
      }
    })();

    function openAuthModal(mode, planAfter) {
      lgPendingPlanAfterAuth = planAfter || '';
      lgTouched = { user: false, pass: false };
      setFieldErr('authUser', 'authUserErr', '');
      setFieldErr('authPass', 'authPassErr', '');
      var m = document.getElementById('authMsg');
      if (m) { m.className = 'lg-msg'; m.textContent = ''; }
      switchAuthTab(mode || 'register');
      document.getElementById('authModalMask').classList.add('open');
      setTimeout(function() { document.getElementById('authUser')?.focus(); }, 60);
    }
    function closeAuthModal() {
      document.getElementById('authModalMask').classList.remove('open');
    }
    function switchAuthTab(mode) {
      lgAuthMode = mode === 'login' ? 'login' : 'register';
      document.getElementById('tabBtnLogin').classList.toggle('active', lgAuthMode === 'login');
      document.getElementById('tabBtnReg').classList.toggle('active', lgAuthMode === 'register');
      document.getElementById('authModalTitle').textContent = lgAuthMode === 'login' ? 'Đăng nhập tài khoản' : 'Tạo tài khoản';
      document.getElementById('authSubmitBtn').textContent = lgAuthMode === 'login' ? 'Đăng nhập ngay' : 'Tạo tài khoản & Tiếp tục';
      var passEl = document.getElementById('authPass');
      if (passEl) passEl.autocomplete = lgAuthMode === 'login' ? 'current-password' : 'new-password';
      document.getElementById('authMsg').textContent = '';
      if (lgTouched.pass) validateAuthPass(true);
    }

    async function submitLgAuth(ev) {
      ev.preventDefault();
      lgTouched = { user: true, pass: true };
      var uOk = validateAuthUser(true);
      var pOk = validateAuthPass(true);
      var msg = document.getElementById('authMsg');
      msg.className = 'lg-msg';
      if (!uOk || !pOk) {
        msg.textContent = 'Vui lòng kiểm tra lại thông tin đã đánh dấu ở trên.';
        return;
      }
      var btn = document.getElementById('authSubmitBtn');
      var username = (document.getElementById('authUser').value || '').trim();
      var password = document.getElementById('authPass').value || '';
      msg.textContent = '';
      btn.disabled = true;
      try {
        var endpoint = lgAuthMode === 'register' ? '/api/auth/register' : '/api/auth/login';
        var r = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username, password: password }),
        });
        var j = await r.json();
        if (!r.ok || !j.ok) {
          msg.textContent = j.error || 'Thông tin chưa hợp lệ.';
          btn.disabled = false;
          return;
        }
        msg.className = 'lg-msg ok';
        msg.textContent = 'Thành công! Đang chuyển...';
        if (lgPendingPlanAfterAuth) {
          window.__LG_USER__ = j.user;
          await createOrderAndRedirect(lgPendingPlanAfterAuth, false, makeIdempKey('ord'));
          return;
        }
        try {
          var nextPath = new URLSearchParams(location.search).get('next') || '';
          if (nextPath && nextPath.charAt(0) === '/' && nextPath.charAt(1) !== '/') {
            location.href = nextPath;
            return;
          }
        } catch (e) {}
        location.reload();
      } catch (e) {
        msg.textContent = 'Lỗi kết nối: ' + (e && e.message ? e.message : 'unknown');
        btn.disabled = false;
      }
    }

    async function lgLogout() {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(function(){});
      location.href = '/';
    }
    function closePayChoice() {
      document.getElementById('payChoiceMask').classList.remove('open');
    }
    async function confirmCreateOrder(payWithBalance) {
      if (lgOpLock || !lgChosenPlan) return;
      lgOpLock = true;
      await createOrderAndRedirect(lgChosenPlan, Boolean(payWithBalance), makeIdempKey('ord'));
      lgOpLock = false;
    }
    async function createOrderAndRedirect(plan, payWithBalance, idempotencyKey) {
      var r = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: plan, payWithBalance: Boolean(payWithBalance), idempotencyKey: idempotencyKey }),
      });
      if (r.status === 401) {
        openAuthModal('register', plan);
        return;
      }
      var j = await r.json();
      if (!r.ok || !j.ok || !j.order || !j.order.orderCode) {
        alert(j.error || 'Không tạo được đơn hàng.');
        return;
      }
      location.href = '/payment?order=' + encodeURIComponent(j.order.orderCode);
    }
    function handleSelectPlan(plan, price) {
      if (!window.__LG_USER__) {
        openAuthModal('register', plan);
        return;
      }
      var paidOrd = window.__LG_PAID_ORDER__;
      if (paidOrd && paidOrd.orderCode) {
        location.href = '/payment?order=' + encodeURIComponent(paidOrd.orderCode);
        return;
      }
      var bal = Number(window.__LG_USER__.balance || 0);
      if (bal >= Number(price || 0)) {
        lgChosenPlan = plan;
        document.getElementById('payChoiceDesc').innerHTML =
          'Số dư ví hiện có <strong style="color:var(--emerald);">' + bal.toLocaleString('vi-VN') + ' đ</strong>, đủ thanh toán ngay gói <strong>' + Number(price).toLocaleString('vi-VN') + ' đ</strong>.';
        document.getElementById('payChoiceMask').classList.add('open');
        return;
      }
      createOrderAndRedirect(plan, false, makeIdempKey('ord'));
    }

    async function quickDownloadPaidProfile(orderCode, usernameVal, msgElId, copyMode) {
      var msgEl = msgElId ? document.getElementById(msgElId) : null;
      var u = String(usernameVal || '').trim().replace(/^@+/, '').toLowerCase();
      if (!u) {
        location.href = '/payment?order=' + encodeURIComponent(orderCode);
        return;
      }
      if (msgEl) { msgEl.className = 'lg-msg'; msgEl.textContent = 'Đang lấy link cấu hình cho @' + u + '...'; }
      try {
        var r = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCode: orderCode, username: u }),
        });
        var j = await r.json();
        if (!r.ok || !j.ok || !j.downloadUrl) {
          if (msgEl) msgEl.textContent = j.error || 'Không lấy được cấu hình.';
          else alert(j.error || 'Không lấy được cấu hình.');
          return;
        }
        if (copyMode) {
          await navigator.clipboard?.writeText(j.downloadUrl);
          if (msgEl) { msgEl.className = 'lg-msg ok'; msgEl.textContent = 'Đã copy link cấu hình cho @' + u + '! Hãy dán vào Safari để tải & cài đặt.'; }
          return;
        }
        if (msgEl) { msgEl.className = 'lg-msg ok'; msgEl.textContent = 'Đang tải cấu hình cho @' + u + '...'; }
        location.href = j.downloadUrl;
      } catch (e) {
        if (msgEl) msgEl.textContent = 'Lỗi kết nối: ' + (e && e.message ? e.message : 'unknown');
      }
    }

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        closeAuthModal();
        closePayChoice();
      }
    });
  </script>`;
}

export function renderStorefrontHome({ user = null, orders = [], siteConfig }) {
  const stdPrice = Number(siteConfig?.stdPrice || 20000);
  const stdMax = 1;
  const fullPrice = Number(siteConfig?.fullPrice || 40000);
  const fullMax = 1;
  const noticeText = String(siteConfig?.noticeText || '').trim();
  const orderList = Array.isArray(orders) ? orders : [];
  const paidOrders = orderList.filter((o) => o && o.status === 'paid');
  const activePaidOrder = paidOrders[0] || null;
  const pendingOrder = !activePaidOrder ? orderList.find((o) => o && o.status === 'pending') : null;
  const activeBoundUser = activePaidOrder && Array.isArray(activePaidOrder.boundUsernames) && activePaidOrder.boundUsernames[0]
    ? activePaidOrder.boundUsernames[0]
    : '';
  const activePlanLabel = activePaidOrder
    ? (activePaidOrder.plan === 'full' ? 'Locket Gold Ultimate' : 'Locket Gold Classic')
    : '';

  return `<!DOCTYPE html>
<html lang="vi">
${renderSharedHead('Locket Gold — Mở khóa trọn vẹn tính năng cao cấp')}
<body>
  <div class="lg-ambient" aria-hidden="true"></div>
  <div class="lg-dots" aria-hidden="true"></div>
  ${noticeText ? `<div class="lg-banner">${escapeHtml(noticeText)}</div>` : ''}
  ${renderNavbar(user)}

  <main class="lg-wrap">
    <section class="lg-hero">
      <div class="lg-reveal">
        <div class="lg-pill">
          ${svgIcon('shield', 14)}
          <span>Không cần phần mềm thứ 3 · Không cần iCloud</span>
        </div>
        <h1>Mở khóa <span class="lg-serif-accent">Locket Gold</span> ngay trên app chính thức.</h1>
        <p>Cam kết không phần mềm thứ 3, không cần đăng nhập iCloud. Mở khóa đổi icon &amp; giao diện độc quyền, xem người đã xem Locket, kết bạn không giới hạn và quay video 60 giây có tiếng.</p>

        <div class="lg-hero-cta">
          ${activePaidOrder ? `
            ${activeBoundUser
              ? `<button type="button" onclick="quickDownloadPaidProfile(${JSON.stringify(activePaidOrder.orderCode)}, ${JSON.stringify(activeBoundUser)}, 'homePaidMsg', false)" class="lg-btn lg-btn-gold" style="padding:14px 24px;font-size:15px;">Tải cấu hình @${escapeHtml(activeBoundUser)} ngay ${svgIcon('arrow', 16)}</button>`
              : `<a href="/payment?order=${encodeURIComponent(activePaidOrder.orderCode)}" class="lg-btn lg-btn-gold" style="padding:14px 24px;font-size:15px;">Nhập @username &amp; Tải cấu hình ${svgIcon('arrow', 16)}</a>`}
            <a href="/orders" class="lg-btn lg-btn-emerald" style="padding:14px 22px;font-size:14.5px;">Đơn hàng của tôi</a>
          ` : `
            <a href="#pricing" class="lg-btn lg-btn-gold" style="padding:14px 24px;font-size:15px;">Chọn gói ngay ${svgIcon('arrow', 16)}</a>
            ${user
              ? `<a href="/topup" class="lg-btn lg-btn-emerald" style="padding:14px 22px;font-size:14.5px;">${svgIcon('wallet', 16)} Nạp tiền vào ví</a>`
              : `<button type="button" onclick="openAuthModal('login')" class="lg-btn lg-btn-ghost" style="padding:14px 22px;font-size:14.5px;">Đăng nhập tài khoản</button>`}
          `}
        </div>

        ${activePaidOrder ? `
          <div class="lg-card" style="margin-top:18px;padding:18px 20px;border-color:rgba(45,212,191,0.38);background:var(--emerald-soft);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
              <strong style="color:var(--emerald);font-size:15px;">Đã mở khóa ${escapeHtml(activePlanLabel)} · Mã ${escapeHtml(activePaidOrder.orderCode)}</strong>
              ${activeBoundUser ? `<span class="lg-plan-badge lg-badge-std">@${escapeHtml(activeBoundUser)}</span>` : '<span class="lg-plan-badge lg-badge-full">Chưa nhập @username</span>'}
            </div>
            <div style="font-size:13.5px;color:var(--text);margin-bottom:12px;">
              ${activeBoundUser
                ? `Cấu hình đã gắn với <strong>@${escapeHtml(activeBoundUser)}</strong>. Nếu mở từ Zalo/Messenger hoặc chưa thấy hồ sơ, hãy bấm <strong>Copy link dán Safari</strong> rồi mở bằng Safari để cài đặt.`
                : `Đơn hàng đã thanh toán thành công. Hãy bấm vào nút bên dưới để nhập username Locket và tải cấu hình về iPhone.`}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${activeBoundUser ? `
                <button type="button" class="lg-btn lg-btn-gold" style="padding:10px 16px;font-size:13.5px;" onclick="quickDownloadPaidProfile(${JSON.stringify(activePaidOrder.orderCode)}, ${JSON.stringify(activeBoundUser)}, 'homePaidMsg', false)">Tải cấu hình (.mobileconfig)</button>
                <button type="button" class="lg-btn lg-btn-ghost" style="padding:10px 14px;font-size:13px;" onclick="quickDownloadPaidProfile(${JSON.stringify(activePaidOrder.orderCode)}, ${JSON.stringify(activeBoundUser)}, 'homePaidMsg', true)">Copy link dán Safari</button>
              ` : ''}
              <a href="/payment?order=${encodeURIComponent(activePaidOrder.orderCode)}" class="lg-btn lg-btn-emerald" style="padding:10px 14px;font-size:13px;">${activeBoundUser ? 'Xem chi tiết đơn' : 'Nhập @username ngay'}</a>
            </div>
            <div class="lg-msg" id="homePaidMsg" style="margin:8px 0 0;"></div>
          </div>
        ` : (pendingOrder ? `
          <div class="lg-card" style="margin-top:18px;padding:16px 20px;border-color:var(--line-strong);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
              <div style="font-size:13.5px;">Đơn <strong style="color:var(--gold);font-family:var(--font-mono);">${escapeHtml(pendingOrder.orderCode)}</strong> đang chờ thanh toán.</div>
              <a href="/payment?order=${encodeURIComponent(pendingOrder.orderCode)}" class="lg-btn lg-btn-gold" style="padding:9px 14px;font-size:13px;">Mở lại mã QR</a>
            </div>
          </div>
        ` : '')}

        <div class="lg-trust-row">
          <span class="lg-trust-item">${svgIcon('check', 15)} Không cần phần mềm thứ 3</span>
          <span class="lg-trust-item">${svgIcon('check', 15)} Không cần iCloud</span>
          <span class="lg-trust-item">${svgIcon('check', 15)} Thời hạn tới khi web còn hoạt động</span>
        </div>
      </div>

      <div class="lg-showcase lg-reveal">
        <div class="lg-seg-wrap" role="tablist" aria-label="Xem trước tính năng hai gói">
          <button type="button" class="lg-seg-btn" id="prevStdBtn" onclick="switchLocketShowcase('std')">Classic (${escapeHtml(formatVnd(stdPrice))})</button>
          <button type="button" class="lg-seg-btn active" id="prevFullBtn" onclick="switchLocketShowcase('full')">Ultimate (${escapeHtml(formatVnd(fullPrice))})</button>
        </div>

        <div class="lg-stage">
          <div class="lg-device">
            <div class="lg-screen">
              <div class="lg-statusbar">
                <span>09:41</span>
                <div class="lg-island"><div class="lg-lens"></div></div>
                <span>5G</span>
              </div>

              <div class="lg-app-topbar">
                <div class="lg-app-user">
                  ${renderLocketBrandMark(22)}
                  <span>@locket.gold</span>
                </div>
                <span class="lg-gold-pill-badge">
                  ${svgIcon('heart', 10)}
                  <span id="pvBadge">GOLD · ULTIMATE</span>
                </span>
              </div>

              <div class="lg-viewfinder">
                <div class="lg-vf-aurora"></div>
                <div class="lg-vf-head">
                  <span class="lg-vf-timer" id="pvTimer">00:60 · CÓ TIẾNG</span>
                  <span class="lg-vf-music" id="pvMusic">${svgIcon('music', 11)} Đang phát</span>
                </div>

                <div class="lg-vf-center">
                  <div class="lg-mini-frames" id="pvPhotobooth">
                    <div class="lg-mini-cell" style="background:linear-gradient(135deg,#f6c453,#d97706);"></div>
                    <div class="lg-mini-cell" style="background:linear-gradient(135deg,#fb7185,#e11d48);"></div>
                    <div class="lg-mini-cell" style="background:linear-gradient(135deg,#2dd4bf,#0f766e);"></div>
                    <div class="lg-mini-cell" style="background:linear-gradient(135deg,#a78bfa,#6d28d9);"></div>
                  </div>
                  <div class="lg-vf-caption" id="pvCaption">
                    ${svgIcon('sparkle', 13)}
                    <span id="pvCapText">Golden Hour · Caption sắc màu</span>
                  </div>
                </div>
              </div>

              <div class="lg-shutter-bar">
                <div class="lg-app-tool" id="pvToolLeft">
                  ${svgIcon('video', 16)}
                  <span>Video 60s</span>
                </div>
                <div class="lg-shutter-btn"><div class="lg-shutter-core"></div></div>
                <div class="lg-app-tool" id="pvToolRight">
                  ${svgIcon('grid', 16)}
                  <span>Photobooth</span>
                </div>
              </div>
            </div>
          </div>

          <div class="lg-stage-badges">
            <div class="lg-float-chip">
              <span style="color:var(--gold);display:inline-flex;">${svgIcon('crown', 14)}</span>
              <span id="floatTopText">Video 60s + Âm thanh rõ</span>
            </div>
            <div class="lg-float-chip">
              <span style="color:var(--emerald);display:inline-flex;">${svgIcon('sparkle', 14)}</span>
              <span id="floatBotText">Photobooth &amp; Caption màu</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="lg-sec lg-reveal" id="pricing">
      <div class="lg-sec-head">
        <div>
          <h2>Chọn gói Locket Gold</h2>
          <p>Thanh toán 1 lần — thời hạn sử dụng tới khi website còn hoạt động.</p>
        </div>
        ${user
          ? `<a href="/topup" class="lg-btn lg-btn-emerald">${svgIcon('wallet', 15)} Ví của bạn: ${escapeHtml(formatVnd(user.balance || 0))}</a>`
          : `<button type="button" class="lg-btn lg-btn-ghost" onclick="openAuthModal('register')">Tạo tài khoản nhanh</button>`}
      </div>

      <div class="lg-pricing">
        <article class="lg-card lg-plan lg-plan-std">
          <div class="lg-plan-top">
            <span class="lg-plan-badge lg-badge-std">Gói 01 · Classic</span>
            <span style="font-size:12px;color:var(--muted);font-weight:700;">Duy nhất 1 Username</span>
          </div>
          <h3>Locket Gold Classic</h3>
          <p class="lg-plan-desc">Giữ trải nghiệm quay 3 giây chuẩn mặc định &amp; đăng ảnh từ thư viện, mở khóa toàn bộ quyền riêng tư và giao diện Locket Gold.</p>
          <div class="lg-price-row">
            <span class="lg-price">${escapeHtml(formatVnd(stdPrice))}</span>
            <span class="lg-price-sub">Thời hạn tới khi web còn hoạt động</span>
          </div>
          <ul class="lg-feat-list">
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Hỗ trợ duy nhất <strong>1 Username / 1 Tài khoản</strong></span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span><strong>Không cần phần mềm thứ 3 · Không cần iCloud</strong></span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Quay video <strong>3 giây</strong> chuẩn app &amp; đăng ảnh từ thư viện</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Đổi biểu tượng ứng dụng &amp; giao diện Locket Gold độc quyền</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Xem danh sách bạn bè đã xem Locket của bạn</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span><strong>Không giới hạn kết bạn</strong> &amp; chế độ Bạn thân</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Ẩn quảng cáo lịch sử &amp; viết caption dài hơn</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Kích hoạt lại miễn phí trong thời gian website còn hoạt động</span></li>
          </ul>
          <button type="button" class="lg-btn lg-btn-emerald" style="width:100%;padding:14px;font-size:15px;" onclick="handleSelectPlan('standard', ${stdPrice})">Mua Locket Gold Classic · ${escapeHtml(formatVnd(stdPrice))}</button>
        </article>

        <article class="lg-card lg-card-featured lg-plan lg-plan-featured">
          <div class="lg-plan-top">
            <span class="lg-plan-badge lg-badge-full">${svgIcon('crown', 13)} Gói 02 · Ultimate</span>
            <span style="font-size:12px;color:var(--gold);font-weight:700;">Duy nhất 1 Username</span>
          </div>
          <h3>Locket Gold Ultimate</h3>
          <p class="lg-plan-desc">Có toàn bộ tính năng của gói Classic và mở thêm quay video 60 giây có tiếng, đăng video từ thư viện, Photobooth &amp; bộ caption sắc màu.</p>
          <div class="lg-price-row">
            <span class="lg-price">${escapeHtml(formatVnd(fullPrice))}</span>
            <span class="lg-price-sub">Thời hạn tới khi web còn hoạt động</span>
          </div>
          <ul class="lg-feat-list">
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Hỗ trợ duy nhất <strong>1 Username / 1 Tài khoản</strong></span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span><strong>Không cần phần mềm thứ 3 · Không cần iCloud</strong></span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Đổi biểu tượng ứng dụng &amp; giao diện Locket Gold độc quyền</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Xem danh sách bạn bè đã xem Locket của bạn</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span><strong>Không giới hạn kết bạn</strong> &amp; chế độ Bạn thân</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Ẩn quảng cáo lịch sử &amp; viết caption dài hơn</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Quay &amp; đăng ảnh + video từ thư viện dài tới <strong>60 giây</strong></span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Hỗ trợ <strong>âm thanh &amp; thu mic rõ nét</strong> cho video Locket</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Bộ lọc màu nổi bật &amp; khung <strong>Photobooth 4 ô</strong> Hàn Quốc</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Mở khóa bộ <strong>caption sắc màu</strong> &amp; khung chữ trang trí</span></li>
            <li><span class="lg-chk">${svgIcon('check', 13)}</span><span>Kích hoạt lại miễn phí trong thời gian website còn hoạt động</span></li>
          </ul>
          <button type="button" class="lg-btn lg-btn-gold" style="width:100%;padding:14px;font-size:15px;" onclick="handleSelectPlan('full', ${fullPrice})">Mua Locket Gold Ultimate · ${escapeHtml(formatVnd(fullPrice))}</button>
        </article>
      </div>
    </section>

    <section class="lg-sec lg-reveal" id="compare">
      <div class="lg-sec-head">
        <div>
          <h2>So sánh tính năng trong Locket</h2>
          <p>Gói ${escapeHtml(formatVnd(fullPrice))} có toàn bộ quyền lợi gói ${escapeHtml(formatVnd(stdPrice))} kèm loạt tính năng nâng cao.</p>
        </div>
      </div>
      <div class="lg-card lg-table-card">
        <div style="overflow-x:auto;">
          <table class="lg-table">
            <thead>
              <tr>
                <th>Tính năng trong Locket</th>
                <th>Classic (${escapeHtml(formatVnd(stdPrice))})</th>
                <th>Ultimate (${escapeHtml(formatVnd(fullPrice))})</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Không cần phần mềm thứ 3 · Không cần iCloud</td><td style="color:var(--emerald);font-weight:700;">Có</td><td style="color:var(--gold);font-weight:700;">Có</td></tr>
              <tr><td>Số lượng sử dụng</td><td>Duy nhất 1 Username</td><td>Duy nhất 1 Username</td></tr>
              <tr><td>Đổi Icon app &amp; giao diện Locket Gold</td><td style="color:var(--emerald);">Có</td><td style="color:var(--gold);">Có</td></tr>
              <tr><td>Xem danh sách ai đã xem Locket</td><td style="color:var(--emerald);">Có</td><td style="color:var(--gold);">Có</td></tr>
              <tr><td>Kết bạn không giới hạn &amp; Bạn thân</td><td style="color:var(--emerald);">Có</td><td style="color:var(--gold);">Có</td></tr>
              <tr><td>Ẩn quảng cáo lịch sử &amp; caption dài</td><td style="color:var(--emerald);">Có</td><td style="color:var(--gold);">Có</td></tr>
              <tr><td>Quay &amp; đăng video từ thư viện 60 giây có tiếng</td><td style="color:var(--muted);">Quay 3s &amp; up ảnh</td><td style="color:var(--gold);font-weight:700;">Quay &amp; up video 60s có mic</td></tr>
              <tr><td>Photobooth 4 ô &amp; Bộ lọc màu nổi bật</td><td style="color:var(--muted);">Mặc định</td><td style="color:var(--gold);font-weight:700;">Trọn bộ</td></tr>
              <tr><td>Bộ caption sắc màu &amp; mẫu trang trí</td><td style="color:var(--muted);">Mặc định</td><td style="color:var(--gold);font-weight:700;">Mở khóa đầy đủ</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="lg-sec lg-reveal" id="guide">
      <div class="lg-sec-head">
        <div>
          <h2>Quy trình nhận Locket Gold</h2>
          <p>Ba bước đơn giản, tự động hoàn toàn trong vài giây.</p>
        </div>
      </div>
      <div class="lg-steps">
        <div class="lg-card lg-step-card">
          <div class="lg-step-num">01</div>
          <h4 style="margin:0 0 8px;font-size:17px;">Đăng ký &amp; chọn gói</h4>
          <p style="margin:0;font-size:13.5px;color:var(--muted);">Tạo nhanh tài khoản bằng tên đăng nhập để lưu lịch sử đơn và kích hoạt lại khi đổi máy.</p>
        </div>
        <div class="lg-card lg-step-card">
          <div class="lg-step-num">02</div>
          <h4 style="margin:0 0 8px;font-size:17px;">Hệ thống thanh toán tự động</h4>
          <p style="margin:0;font-size:13.5px;color:var(--muted);">Chuyển khoản qua mã QR tự động hoặc trừ từ ví. Hệ thống xác nhận giao dịch ngay tức thì.</p>
        </div>
        <div class="lg-card lg-step-card">
          <div class="lg-step-num">03</div>
          <h4 style="margin:0 0 8px;font-size:17px;">Nhập @username &amp; dùng</h4>
          <p style="margin:0;font-size:13.5px;color:var(--muted);">Điền đúng tên tài khoản Locket của bạn để hoàn tất mở khóa ngay trong vài chạm.</p>
        </div>
      </div>
    </section>

    <footer class="lg-foot">
      <div>© ${new Date().getFullYear()} Locket Gold · Mở khóa trọn vẹn tính năng cao cấp.</div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;">
        <a href="/#pricing">Bảng giá</a>
        <a href="/#compare">Tính năng</a>
        ${user ? '<a href="/topup">Nạp ví</a><a href="/orders">Đơn hàng</a>' : '<a href="javascript:void(0)" onclick="openAuthModal(\'login\')">Đăng nhập</a>'}
      </div>
    </footer>
  </main>

  <script>
    window.__LG_USER__ = ${user ? JSON.stringify({ username: user.username, balance: Number(user.balance || 0) }) : 'null'};
    window.__LG_PAID_ORDER__ = ${activePaidOrder ? JSON.stringify({ orderCode: activePaidOrder.orderCode, boundUser: activeBoundUser }) : 'null'};
  </script>
  ${renderAuthModalAndBaseJs()}
  <script>
    function switchLocketShowcase(mode) {
      var isFull = mode === 'full';
      document.getElementById('prevStdBtn').classList.toggle('active', !isFull);
      document.getElementById('prevFullBtn').classList.toggle('active', isFull);
      document.getElementById('pvBadge').textContent = isFull ? 'GOLD · ULTIMATE' : 'GOLD · CLASSIC';
      document.getElementById('pvTimer').textContent = isFull ? '00:60 · CÓ TIẾNG' : '00:03 · CHUẨN APP';
      document.getElementById('pvMusic').style.display = isFull ? 'inline-flex' : 'none';
      var pb = document.getElementById('pvPhotobooth');
      if (pb) {
        pb.style.opacity = isFull ? '1' : '0';
        pb.style.transform = isFull ? 'scale(1)' : 'scale(0.92)';
      }
      document.getElementById('pvCapText').textContent = isFull ? 'Golden Hour · Caption sắc màu' : 'Locket Gold · Lưu giữ khoảnh khắc';
      document.getElementById('pvToolLeft').innerHTML = isFull ? ${JSON.stringify(svgIcon('video', 16))} + '<span>Video 60s</span>' : ${JSON.stringify(svgIcon('heart', 16))} + '<span>Đăng ảnh</span>';
      document.getElementById('pvToolRight').innerHTML = isFull ? ${JSON.stringify(svgIcon('grid', 16))} + '<span>Photobooth</span>' : ${JSON.stringify(svgIcon('crown', 16))} + '<span>Đổi Icon</span>';
      document.getElementById('floatTopText').textContent = isFull ? 'Video 60s + Âm thanh rõ' : 'Đổi Icon & Giao diện Gold';
      document.getElementById('floatBotText').textContent = isFull ? 'Photobooth & Caption màu' : 'Tối đa ' + ${stdMax} + ' Username';
    }
    if (location.search.indexOf('auth=login') >= 0 && !window.__LG_USER__) {
      openAuthModal('login');
    }
  </script>
</body>
</html>`;
}

export function renderTopupPage({ user, topup, transactions = [], siteConfig }) {
  const bankAcc = siteConfig?.bankAccount || '0782771712';
  const bankOwner = siteConfig?.bankOwner || 'PHAN THANH DAT';
  const amounts = [20000, 40000, 50000, 100000, 200000];
  const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(siteConfig?.bankCode || 'MB')}-${encodeURIComponent(bankAcc)}-compact2.png?amount=${encodeURIComponent(topup.suggestedAmount)}&addInfo=${encodeURIComponent(topup.topupCode)}&accountName=${encodeURIComponent(bankOwner)}&n=${Number(topup.qrNonce || 1)}`;

  return `<!DOCTYPE html>
<html lang="vi">
${renderSharedHead('Nạp tiền vào ví — Locket Gold')}
<body>
  <div class="lg-ambient" aria-hidden="true"></div>
  <div class="lg-dots" aria-hidden="true"></div>
  ${renderNavbar(user)}

  <main class="lg-wrap" style="padding-top:34px;padding-bottom:64px;max-width:980px;">
    <style>
      .top-grid { display:grid; grid-template-columns:1fr 1fr; gap:24px; }
      .qr-box { padding:16px; border-radius:20px; background:#ffffff; display:inline-block; box-shadow:0 16px 40px rgba(0,0,0,0.22); }
      .qr-box img { width:260px; max-width:100%; display:block; border-radius:10px; }
      .kv-row { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:11px 0; border-bottom:1px dashed var(--line); font-size:13.5px; }
      .amt-grid { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:16px; }
      .timer-pill { display:inline-flex; align-items:center; gap:6px; padding:5px 12px; border-radius:999px; background:rgba(246,196,83,0.14); border:1px solid var(--line-strong); color:var(--gold); font-size:12px; font-weight:800; font-family:var(--font-mono); }
      @media (max-width:860px) { .top-grid { grid-template-columns:1fr; } }
    </style>

    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px;">
      <div>
        <h1 style="margin:0 0 4px;font-size:28px;font-weight:800;">Nạp tiền vào ví tài khoản</h1>
        <div style="font-size:14px;color:var(--muted);">Tài khoản: <strong>${escapeHtml(user.username)}</strong> · Số dư hiện có: <strong style="color:var(--emerald);">${escapeHtml(formatVnd(user.balance || 0))}</strong></div>
      </div>
      <div style="display:flex;gap:8px;">
        <a href="/orders" class="lg-btn lg-btn-ghost">Đơn hàng</a>
        <a href="/" class="lg-btn lg-btn-gold">Chọn gói ngay</a>
      </div>
    </div>

    <div class="top-grid">
      <section class="lg-card" style="padding:26px;text-align:center;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <strong style="font-size:16px;">Quét mã QR MB Bank</strong>
          <span class="timer-pill" id="topupTimerBadge">QR còn: <span id="topupCountdown">05:00</span></span>
        </div>
        <div class="qr-box"><img id="topupQrImg" src="${qrUrl}" alt="VietQR MB Bank" /></div>
        <div style="font-size:12.5px;color:var(--muted);margin-top:12px;">
          Mỗi mã QR có hiệu lực 5 phút và tự động tạo mã mới khi hết giờ. Chuyển đúng nội dung bên phải để hệ thống cộng tiền tức thì.
        </div>
      </section>

      <section class="lg-card" style="padding:26px;">
        <h3 style="margin:0 0 12px;font-size:17px;">Chọn mệnh giá nạp gợi ý</h3>
        <div class="amt-grid">
          ${amounts.map((a) => `<button type="button" class="lg-btn lg-btn-ghost" style="padding:8px 14px;" onclick="createNewTopupAmt(${a})">${escapeHtml(formatVnd(a))}</button>`).join('')}
        </div>
        <div class="kv-row"><span style="color:var(--muted);">Ngân hàng</span><strong>MB Bank Quân Đội</strong></div>
        <div class="kv-row"><span style="color:var(--muted);">Số tài khoản</span><strong style="font-family:var(--font-mono);font-size:15px;">${escapeHtml(bankAcc)}</strong></div>
        <div class="kv-row"><span style="color:var(--muted);">Chủ tài khoản</span><strong>${escapeHtml(bankOwner)}</strong></div>
        <div class="kv-row"><span style="color:var(--muted);">Số tiền gợi ý</span><strong id="topupAmtLbl" style="color:var(--gold);">${escapeHtml(formatVnd(topup.suggestedAmount))}</strong></div>
        <div class="kv-row" style="border-bottom:none;"><span style="color:var(--muted);">Nội dung bắt buộc</span><strong id="topupCodeLbl" style="color:var(--emerald);font-family:var(--font-mono);font-size:15.5px;">${escapeHtml(topup.topupCode)}</strong></div>

        <div style="margin-top:14px;padding:12px 14px;border-radius:14px;background:var(--emerald-soft);border:1px solid rgba(45,212,191,0.28);font-size:13px;">
          Khi chuyển khoản ghi đúng nội dung <strong id="topupCodeInline" style="font-family:var(--font-mono);">${escapeHtml(topup.topupCode)}</strong>, tiền sẽ tự động cộng vào ví trong vài giây.
        </div>
      </section>
    </div>

    <section class="lg-card" style="padding:24px;margin-top:24px;">
      <h3 style="margin:0 0 12px;font-size:17px;">Biến động số dư gần đây</h3>
      ${transactions.length ? `<div style="overflow-x:auto;"><table class="lg-table">
        <thead><tr><th>Thời gian</th><th>Loại</th><th>Số tiền</th><th>Số dư sau</th><th>Nội dung</th></tr></thead>
        <tbody>${transactions.map((t) => `<tr>
          <td>${escapeHtml(String(t.createdAt || '').slice(0, 19).replace('T', ' '))}</td>
          <td>${escapeHtml(t.kind)}</td>
          <td style="font-weight:700;color:${Number(t.amount) >= 0 ? 'var(--emerald)' : 'var(--gold)'};">${Number(t.amount) >= 0 ? '+' : ''}${escapeHtml(formatVnd(t.amount))}</td>
          <td>${escapeHtml(formatVnd(t.balanceAfter))}</td>
          <td style="color:var(--muted);">${escapeHtml(t.note)}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : `<div style="color:var(--muted);font-size:13.5px;">Chưa có giao dịch ví nào.</div>`}
    </section>
  </main>

  ${renderAuthModalAndBaseJs()}
  <script>
    var activeTopupCode = ${JSON.stringify(topup.topupCode)};
    var topupExpiresMs = Date.parse(${JSON.stringify(topup.qrExpiresAt)}) || (Date.now() + 300000);
    var rotatingTopup = false;

    function fmtClock(sec) {
      var s = Math.max(0, Math.floor(sec));
      return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }

    async function autoRotateTopupQr() {
      if (rotatingTopup) return;
      rotatingTopup = true;
      try {
        var r = await fetch('/api/wallet/refresh-qr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ topupCode: activeTopupCode, force: true }),
        });
        var j = await r.json();
        if (j && j.ok && j.topup) applyNewTopupView(j.topup);
      } catch (e) {}
      rotatingTopup = false;
    }

    function applyNewTopupView(tp) {
      activeTopupCode = tp.topupCode;
      topupExpiresMs = Date.parse(tp.qrExpiresAt) || (Date.now() + 300000);
      if (tp.qrUrl) document.getElementById('topupQrImg').src = tp.qrUrl;
      document.getElementById('topupAmtLbl').textContent = Number(tp.suggestedAmount || 0).toLocaleString('vi-VN') + ' đ';
      document.getElementById('topupCodeLbl').textContent = tp.topupCode;
      document.getElementById('topupCodeInline').textContent = tp.topupCode;
    }

    async function createNewTopupAmt(amt) {
      var r = await fetch('/api/wallet/topup-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: amt, idempotencyKey: makeIdempKey('top') }),
      });
      var j = await r.json();
      if (j && j.ok && j.topup) applyNewTopupView(j.topup);
    }

    setInterval(function() {
      var remSec = Math.ceil((topupExpiresMs - Date.now()) / 1000);
      document.getElementById('topupCountdown').textContent = fmtClock(remSec);
      if (remSec <= 0) autoRotateTopupQr();
    }, 1000);

    setInterval(async function() {
      try {
        var r = await fetch('/api/wallet/status?code=' + encodeURIComponent(activeTopupCode));
        var j = await r.json();
        if (j && j.ok && j.topup && j.topup.status === 'paid') {
          location.reload();
        }
      } catch (e) {}
    }, 3000);
  </script>
</body>
</html>`;
}

export function renderPaymentPage({ user, order, siteConfig }) {
  const isPaid = order.status === 'paid';
  const planTitle = order.plan === 'full' ? 'Locket Gold Ultimate' : 'Locket Gold Classic';
  const bankAcc = siteConfig?.bankAccount || '0782771712';
  const bankOwner = siteConfig?.bankOwner || 'PHAN THANH DAT';
  const canPayWallet = Number(user.balance || 0) >= Number(order.amount || 0);
  const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(siteConfig?.bankCode || 'MB')}-${encodeURIComponent(bankAcc)}-compact2.png?amount=${encodeURIComponent(order.amount)}&addInfo=${encodeURIComponent(order.orderCode)}&accountName=${encodeURIComponent(bankOwner)}&n=${Number(order.qrNonce || 1)}`;
  const boundList = Array.isArray(order.boundUsernames) ? order.boundUsernames : [];

  return `<!DOCTYPE html>
<html lang="vi">
${renderSharedHead(`Đơn hàng ${order.orderCode} — Locket Gold`)}
<body>
  <div class="lg-ambient" aria-hidden="true"></div>
  <div class="lg-dots" aria-hidden="true"></div>
  ${renderNavbar(user)}

  <main class="lg-wrap" style="padding-top:30px;padding-bottom:64px;max-width:1040px;">
    <style>
      .pay-grid { display:grid; grid-template-columns:1fr 1fr; gap:24px; }
      .qr-box { padding:16px; border-radius:20px; background:#ffffff; display:inline-block; box-shadow:0 16px 40px rgba(0,0,0,0.22); }
      .qr-box img { width:260px; max-width:100%; display:block; border-radius:10px; }
      .kv { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:11px 0; border-bottom:1px dashed var(--line); font-size:13.5px; }
      .copy-btn { border:1px solid var(--line); background:var(--bg-soft); color:var(--text); border-radius:8px; padding:4px 10px; font-size:11.5px; font-weight:700; cursor:pointer; }
      .locked-gate { padding:26px; text-align:center; border-radius:18px; background:var(--bg-soft); border:1px dashed var(--line-strong); }
      .slot-pill { display:inline-flex; align-items:center; gap:8px; padding:7px 12px; border-radius:999px; background:var(--emerald-soft); border:1px solid rgba(45,212,191,0.34); color:var(--emerald); font-size:13px; font-weight:700; margin:4px 6px 4px 0; }
      .timer-pill { display:inline-flex; align-items:center; gap:6px; padding:5px 12px; border-radius:999px; background:rgba(246,196,83,0.14); border:1px solid var(--line-strong); color:var(--gold); font-size:12px; font-weight:800; font-family:var(--font-mono); }
      @media (max-width:860px) { .pay-grid { grid-template-columns:1fr; } }
    </style>

    <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:12px;margin-bottom:20px;">
      <div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:4px;">Tài khoản: <strong>${escapeHtml(user.username)}</strong> · Ví: <strong style="color:var(--emerald);">${escapeHtml(formatVnd(user.balance || 0))}</strong> · <a href="/orders" style="color:var(--gold);text-decoration:underline;">Đơn hàng của tôi</a></div>
        <h1 style="margin:0;font-size:27px;font-weight:800;">Đơn hàng <span style="color:var(--gold);font-family:var(--font-mono);">${escapeHtml(order.orderCode)}</span></h1>
      </div>
      <span class="lg-plan-badge ${isPaid ? 'lg-badge-std' : 'lg-badge-full'}" style="padding:8px 14px;font-size:13px;" id="orderStatusBadge">
        ${isPaid ? 'Đã thanh toán · Đã mở khóa' : 'Đang chờ chuyển khoản MB Bank'}
      </span>
    </div>

    <div class="pay-grid">
      <section class="lg-card" style="padding:26px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;font-size:18px;">${isPaid ? 'Thông tin giao dịch' : 'Quét VietQR MB Bank'}</h3>
          ${!isPaid ? `<span class="timer-pill">QR còn: <span id="qrTimer">05:00</span></span>` : ''}
        </div>

        ${isPaid ? `
          <div style="padding:20px;border-radius:18px;background:var(--emerald-soft);border:1px solid rgba(45,212,191,0.34);margin-bottom:16px;">
            <strong style="color:var(--emerald);font-size:16px;">Thanh toán thành công</strong>
            <div style="font-size:13.5px;color:var(--text);margin-top:6px;">Số tiền ${escapeHtml(formatVnd(order.amount))} đã được xác nhận. Bạn có thể nhập username Locket ở khung bên cạnh.</div>
          </div>
          <div class="kv"><span style="color:var(--muted);">Gói đã mua</span><strong>${escapeHtml(planTitle)}</strong></div>
          <div class="kv"><span style="color:var(--muted);">Số lượng Username</span><strong>${boundList.length} / ${order.maxUsernames}</strong></div>
          <div class="kv" style="border-bottom:none;"><span style="color:var(--muted);">Mã tham chiếu</span><strong style="font-family:var(--font-mono);">${escapeHtml(order.bankTxId || order.orderCode)}</strong></div>
        ` : `
          <div style="text-align:center;margin-bottom:16px;">
            <div class="qr-box"><img id="orderQrImg" src="${qrUrl}" alt="VietQR MB Bank" /></div>
          </div>
          <div class="kv"><span style="color:var(--muted);">Ngân hàng</span><strong>MB Bank Quân Đội</strong></div>
          <div class="kv"><span style="color:var(--muted);">Số tài khoản</span><span><strong style="font-family:var(--font-mono);font-size:15px;">${escapeHtml(bankAcc)}</strong> <button type="button" class="copy-btn" onclick="copyText('${escapeHtml(bankAcc)}', this)">Copy</button></span></div>
          <div class="kv"><span style="color:var(--muted);">Chủ tài khoản</span><strong>${escapeHtml(bankOwner)}</strong></div>
          <div class="kv"><span style="color:var(--muted);">Số tiền</span><span><strong style="color:var(--gold);font-size:16px;">${escapeHtml(formatVnd(order.amount))}</strong> <button type="button" class="copy-btn" onclick="copyText('${order.amount}', this)">Copy</button></span></div>
          <div class="kv" style="border-bottom:none;"><span style="color:var(--muted);">Nội dung CK</span><span><strong style="color:var(--emerald);font-family:var(--font-mono);font-size:15.5px;">${escapeHtml(order.orderCode)}</strong> <button type="button" class="copy-btn" onclick="copyText('${escapeHtml(order.orderCode)}', this)">Copy</button></span></div>

          <div style="display:grid;gap:10px;margin-top:14px;">
            ${canPayWallet ? `<button type="button" class="lg-btn lg-btn-emerald" style="width:100%;" onclick="payOrderWithWallet()">Thanh toán bằng ví (${escapeHtml(formatVnd(user.balance))})</button>` : ''}
            <button type="button" class="lg-btn lg-btn-gold" style="width:100%;" onclick="pollOrderStatusNow(true)">Tôi đã chuyển khoản · Kiểm tra ngay</button>
          </div>
        `}
      </section>

      <section class="lg-card" style="padding:26px;">
        <h3 style="margin:0 0 8px;font-size:18px;">Nhập @username &amp; Kích hoạt</h3>
        <div style="font-size:13.5px;color:var(--muted);">Gói <strong>${escapeHtml(planTitle)}</strong> · Tối đa <strong>${order.maxUsernames}</strong> username</div>

        ${isPaid ? `
          ${boundList.length >= order.maxUsernames ? `
            <div style="margin-top:18px;padding:20px;border-radius:18px;background:var(--emerald-soft);border:1px solid rgba(45,212,191,0.34);">
              <div style="font-size:13px;color:var(--emerald);font-weight:700;margin-bottom:6px;">Đã gắn cố định với tài khoản Locket:</div>
              <div style="font-size:20px;font-weight:800;margin-bottom:14px;">@${escapeHtml(boundList[0])}</div>
              <div style="display:grid;gap:10px;">
                <button type="button" class="lg-btn lg-btn-gold" style="width:100%;padding:13px;" id="dlBtn" onclick="triggerProfileDownload(${JSON.stringify(boundList[0])})">Tải lại cấu hình cho @${escapeHtml(boundList[0])}</button>
                <button type="button" class="lg-btn lg-btn-ghost" style="width:100%;padding:11px;" onclick="quickDownloadPaidProfile(${JSON.stringify(order.orderCode)}, ${JSON.stringify(boundList[0])}, 'dlMsg', true)">Copy link tải (mở bằng Safari)</button>
              </div>
              <div class="lg-msg" id="dlMsg" style="margin-top:10px;"></div>
            </div>
          ` : `
            <form onsubmit="submitDownloadProfile(event)" novalidate style="margin-top:18px;">
              <div class="lg-field">
                <label for="locketUserInput">Username Locket của bạn (không cần nhập @)</label>
                <input class="lg-input" id="locketUserInput" autocomplete="off" autocapitalize="none" spellcheck="false" />
                <div class="lg-field-err" id="locketUserErr"></div>
              </div>
              <button type="submit" class="lg-btn lg-btn-gold" style="width:100%;padding:13px;" id="dlBtn">Kích hoạt &amp; Tải về ngay</button>
              <div class="lg-msg" id="dlMsg" style="margin-top:10px;"></div>
            </form>
          `}

          <div style="margin-top:20px;padding:15px;border-radius:16px;background:var(--bg-soft);border:1px solid var(--line);font-size:13px;color:var(--muted);">
            <strong style="color:var(--text);">Hướng dẫn nhanh trên iPhone:</strong>
            <div>1. Nhấn tải cấu hình bằng <strong>trình duyệt Safari</strong> (nếu đang mở trong Zalo/Messenger hãy bấm Copy link rồi dán vào Safari).</div>
            <div>2. Chọn <em>Cho phép</em> → Mở <em>Cài đặt → Đã tải về hồ sơ → Cài đặt</em> để hoàn tất kích hoạt.</div>
            <div style="margin-top:6px;"><a href="/profile/ca.mobileconfig" style="color:var(--gold);text-decoration:underline;">Tải gói hỗ trợ bổ sung</a></div>
          </div>
        ` : `
          <div class="locked-gate" style="margin-top:18px;">
            <h4 style="margin:0 0 8px;font-size:16px;color:var(--gold);">Đang khóa cho tới khi nhận đủ thanh toán</h4>
            <p style="margin:0;font-size:13.5px;color:var(--muted);">
              Chuyển khoản MB Bank đúng nội dung <strong style="color:var(--text);font-family:var(--font-mono);">${escapeHtml(order.orderCode)}</strong>. Trang này tự động mở khóa khung nhập username ngay sau vài giây.
            </p>
          </div>
        `}
      </section>
    </div>
  </main>

  ${renderAuthModalAndBaseJs()}
  <script>
    var ORDER_CODE = ${JSON.stringify(order.orderCode)};
    var IS_PAID = ${isPaid ? 'true' : 'false'};
    var orderQrExpiresMs = Date.parse(${JSON.stringify(order.qrExpiresAt || '')}) || (Date.now() + 300000);
    var orderQrRefreshing = false;

    function fmtQrClock(sec) {
      var s = Math.max(0, Math.floor(sec));
      return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }

    async function autoRefreshOrderQr() {
      if (orderQrRefreshing || IS_PAID) return;
      orderQrRefreshing = true;
      try {
        var r = await fetch('/api/orders/refresh-qr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCode: ORDER_CODE, force: true }),
        });
        var j = await r.json();
        if (j && j.ok && j.order) {
          orderQrExpiresMs = Date.parse(j.order.qrExpiresAt) || (Date.now() + 300000);
          if (j.qrUrl) document.getElementById('orderQrImg').src = j.qrUrl;
        }
      } catch (e) {}
      orderQrRefreshing = false;
    }

    var walletPayInFlight = false;
    async function payOrderWithWallet() {
      if (walletPayInFlight) return;
      walletPayInFlight = true;
      try {
        var r = await fetch('/api/orders/pay-balance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCode: ORDER_CODE, idempotencyKey: makeIdempKey('paybal:' + ORDER_CODE) }),
        });
        var j = await r.json();
        if (!r.ok || !j.ok) { alert(j.error || 'Thanh toán bằng ví thất bại.'); return; }
        location.reload();
      } finally {
        walletPayInFlight = false;
      }
    }

    function copyText(text, btn) {
      navigator.clipboard?.writeText(text).then(function() {
        if (!btn) return;
        var old = btn.textContent;
        btn.textContent = 'Đã copy';
        setTimeout(function() { btn.textContent = old; }, 1400);
      }).catch(function(){});
    }

    async function pollOrderStatusNow(manual) {
      try {
        var r = await fetch('/api/orders/status?order=' + encodeURIComponent(ORDER_CODE));
        var j = await r.json();
        if (j && j.ok && j.order && j.order.status === 'paid') {
          location.reload();
          return;
        }
        if (manual) alert('Hệ thống chưa nhận được giao dịch cho mã ' + ORDER_CODE + '. Vui lòng đợi vài giây rồi thử lại.');
      } catch (e) {}
    }

    if (!IS_PAID) {
      setInterval(function() {
        var rem = Math.ceil((orderQrExpiresMs - Date.now()) / 1000);
        var el = document.getElementById('qrTimer');
        if (el) el.textContent = fmtQrClock(rem);
        if (rem <= 0) autoRefreshOrderQr();
      }, 1000);
      setInterval(function() { pollOrderStatusNow(false); }, 3200);
    }

    function validateLocketUsernameField(showEmpty) {
      var inp = document.getElementById('locketUserInput');
      if (!inp) return true;
      var raw = String(inp.value || '').trim().replace(/^@+/, '');
      if (!raw) {
        return showEmpty ? setFieldErr('locketUserInput', 'locketUserErr', 'Vui lòng nhập username Locket của bạn.') : setFieldErr('locketUserInput', 'locketUserErr', '');
      }
      if (/\\s/.test(raw)) return setFieldErr('locketUserInput', 'locketUserErr', 'Username Locket không được chứa khoảng trắng.');
      if (!/^[a-zA-Z0-9._-]{2,40}$/.test(raw)) {
        return setFieldErr('locketUserInput', 'locketUserErr', 'Username chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.');
      }
      return setFieldErr('locketUserInput', 'locketUserErr', '');
    }

    var luInp = document.getElementById('locketUserInput');
    if (luInp) {
      luInp.addEventListener('input', function() { validateLocketUsernameField(false); });
    }

    async function triggerProfileDownload(usernameVal) {
      var msg = document.getElementById('dlMsg');
      var btn = document.getElementById('dlBtn');
      var u = String(usernameVal || '').trim().replace(/^@+/, '').toLowerCase();
      if (!u || !/^[a-z0-9._-]{2,40}$/.test(u)) {
        validateLocketUsernameField(true);
        return;
      }
      if (msg) { msg.className = 'lg-msg'; msg.textContent = 'Đang tạo gói cài đặt cho @' + u + '...'; }
      if (btn) btn.disabled = true;
      try {
        var r = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCode: ORDER_CODE, username: u }),
        });
        var j = await r.json();
        if (!r.ok || !j.ok || !j.downloadUrl) {
          if (msg) msg.textContent = j.error || 'Không tạo được gói cài đặt.';
          if (btn) btn.disabled = false;
          return;
        }
        if (msg) { msg.className = 'lg-msg ok'; msg.textContent = 'Đã tạo thành công cho @' + (j.username || u) + '! Đang tải xuống...'; }
        location.href = j.downloadUrl;
        setTimeout(function() { location.reload(); }, 1600);
      } catch (e) {
        if (msg) msg.textContent = 'Lỗi kết nối: ' + (e && e.message ? e.message : 'unknown');
        if (btn) btn.disabled = false;
      }
    }
    function submitDownloadProfile(ev) {
      ev.preventDefault();
      if (!validateLocketUsernameField(true)) return;
      triggerProfileDownload(document.getElementById('locketUserInput')?.value || '');
    }
  </script>
</body>
</html>`;
}

export function renderOrdersPage({ user, orders, siteConfig }) {
  const list = Array.isArray(orders) ? orders : [];
  return `<!DOCTYPE html>
<html lang="vi">
${renderSharedHead('Đơn hàng của tôi — Locket Gold')}
<body>
  <div class="lg-ambient" aria-hidden="true"></div>
  <div class="lg-dots" aria-hidden="true"></div>
  ${renderNavbar(user)}

  <main class="lg-wrap" style="padding-top:34px;padding-bottom:64px;max-width:960px;">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px;">
      <div>
        <h1 style="margin:0 0 4px;font-size:28px;font-weight:800;">Đơn hàng của <span style="color:var(--gold);">${escapeHtml(user.username)}</span></h1>
        <div style="font-size:14px;color:var(--muted);">Số dư ví: <strong style="color:var(--emerald);">${escapeHtml(formatVnd(user.balance || 0))}</strong></div>
      </div>
      <div style="display:flex;gap:8px;">
        <a href="/topup" class="lg-btn lg-btn-emerald">+ Nạp tiền vào ví</a>
        <a href="/#pricing" class="lg-btn lg-btn-gold">+ Mua gói mới</a>
      </div>
    </div>

    ${list.length ? `<div style="display:grid;gap:14px;">${list.map((o, idx) => {
      const paid = o.status === 'paid';
      const title = o.plan === 'full' ? 'Locket Gold Ultimate' : 'Locket Gold Classic';
      const bound = Array.isArray(o.boundUsernames) ? o.boundUsernames : [];
      const firstU = bound[0] || '';
      const msgId = `ordMsg_${idx}`;
      return `<article class="lg-card" style="padding:20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px;">
        <div>
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
            <strong style="font-family:var(--font-mono);font-size:16px;color:var(--gold);">${escapeHtml(o.orderCode)}</strong>
            <span class="lg-plan-badge ${paid ? 'lg-badge-std' : 'lg-badge-full'}">${paid ? 'Đã mở khóa' : 'Chờ chuyển khoản'}</span>
          </div>
          <div style="font-weight:700;font-size:15px;">${escapeHtml(title)} · ${escapeHtml(formatVnd(o.amount))}</div>
          <div style="font-size:13px;color:var(--muted);margin-top:4px;">Đã liên kết: ${bound.length}/${o.maxUsernames} username ${bound.length ? '(' + bound.map((u) => '@' + escapeHtml(u)).join(', ') + ')' : ''}</div>
          <div class="lg-msg" id="${msgId}" style="margin:6px 0 0;"></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${paid && firstU ? `
            <button type="button" class="lg-btn lg-btn-gold" onclick="quickDownloadPaidProfile(${JSON.stringify(o.orderCode)}, ${JSON.stringify(firstU)}, ${JSON.stringify(msgId)}, false)">Tải cấu hình @${escapeHtml(firstU)}</button>
            <button type="button" class="lg-btn lg-btn-ghost" onclick="quickDownloadPaidProfile(${JSON.stringify(o.orderCode)}, ${JSON.stringify(firstU)}, ${JSON.stringify(msgId)}, true)">Copy link Safari</button>
          ` : ''}
          <a href="/payment?order=${encodeURIComponent(o.orderCode)}" class="lg-btn ${paid ? 'lg-btn-emerald' : 'lg-btn-gold'}">${paid ? (firstU ? 'Chi tiết đơn' : 'Nhập @username & Tải ngay') : 'Quét QR thanh toán'}</a>
        </div>
      </article>`;
    }).join('')}</div>` : `<div class="lg-card" style="padding:40px;text-align:center;">
      <p style="color:var(--muted);margin:0 0 18px;">Bạn chưa có đơn hàng nào.</p>
      <a href="/#pricing" class="lg-btn lg-btn-gold">Xem bảng giá Locket Gold</a>
    </div>`}
  </main>

  ${renderAuthModalAndBaseJs()}
</body>
</html>`;
}
