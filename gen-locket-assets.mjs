// Node 18+, Windows. Sinh bo PNG frame/sticker cho camera_filter_config (thay worker da chet).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = process.argv[2] || path.join(process.env.LOCALAPPDATA || process.env.APPDATA, 'locketgold', 'assets');
const RC_FILE = path.join('C:/Users/DAT/Desktop/locketgold-data/rc-nightmarket.json');

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.b = Buffer.alloc(w * h * 4); }
  px(x, y, r, g, b, a = 255) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    const sa = a / 255;
    const da = this.b[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    if (oa <= 0) return;
    this.b[i] = Math.round((r * sa + this.b[i] * da * (1 - sa)) / oa);
    this.b[i + 1] = Math.round((g * sa + this.b[i + 1] * da * (1 - sa)) / oa);
    this.b[i + 2] = Math.round((b * sa + this.b[i + 2] * da * (1 - sa)) / oa);
    this.b[i + 3] = Math.round(oa * 255);
  }
  fillRect(x, y, w, h, c, a = 255) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.px(xx, yy, c[0], c[1], c[2], a);
  }
  fillRoundRect(x, y, w, h, rad, c, a = 255) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const dx = Math.min(Math.abs(xx + 0.5 - (x + rad)), Math.abs(xx + 0.5 - (x + w - rad)));
        const dy = Math.min(Math.abs(yy + 0.5 - (y + rad)), Math.abs(yy + 0.5 - (y + h - rad)));
        const cx = xx + 0.5 < x + rad ? x + rad : (xx + 0.5 > x + w - rad ? x + w - rad : xx + 0.5);
        const cy = yy + 0.5 < y + rad ? y + rad : (yy + 0.5 > y + h - rad ? y + h - rad : yy + 0.5);
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        if (d <= rad) this.px(xx, yy, c[0], c[1], c[2], a);
        else if (d <= rad + 1.2) this.px(xx, yy, c[0], c[1], c[2], Math.round(a * 0.5));
      }
    }
  }
  clearRoundRect(x, y, w, h, rad) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const cx = xx + 0.5 < x + rad ? x + rad : (xx + 0.5 > x + w - rad ? x + w - rad : xx + 0.5);
        const cy = yy + 0.5 < y + rad ? y + rad : (yy + 0.5 > y + h - rad ? y + h - rad : yy + 0.5);
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        if (d <= rad) { const i = (yy * this.w + xx) * 4; this.b[i + 3] = 0; }
      }
    }
  }
  fillCircle(cx, cy, r, c, a = 255) {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) this.px(x, y, c[0], c[1], c[2], a);
  }
  ring(cx, cy, r, th, c, a = 255) {
    for (let y = Math.floor(cy - r - th); y <= Math.ceil(cy + r + th); y++)
      for (let x = Math.floor(cx - r - th); x <= Math.ceil(cx + r + th); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= r && d >= r - th) this.px(x, y, c[0], c[1], c[2], a);
      }
  }
}

const hex = (h) => { const s = h.replace('#', ''); return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]; };
const seedOf = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

const FRAME_W = 900, FRAME_H = 1200;
function drawFrame(name, opts) {
  const c = new Canvas(FRAME_W, FRAME_H);
  const r = rng(seedOf(name));
  const base = opts.colors[0], accent = opts.colors[1] || base;
  const c1 = hex(base), c2 = hex(accent);
  // Nen vien ngoai
  c.fillRoundRect(0, 0, FRAME_W, FRAME_H, 48, c1);
  // Gradient nhe + dom
  for (let y = 0; y < FRAME_H; y++) {
    const t = y / FRAME_H;
    for (let x = 0; x < FRAME_W; x += 2) {
      if ((x + y) % 3 === 0) c.px(x, y, Math.round(c1[0] * (1 - t) + c2[0] * t), Math.round(c1[1] * (1 - t) + c2[1] * t), Math.round(c1[2] * (1 - t) + c2[2] * t), 70);
    }
  }
  // Dom trang tri
  for (let i = 0; i < 26; i++) {
    const x = r() * FRAME_W, y = r() * FRAME_H, rad = 6 + r() * 18;
    c.fillCircle(x, y, rad, [255, 255, 255], 45 + Math.floor(r() * 60));
  }
  for (let i = 0; i < 7; i++) {
    c.ring(FRAME_W * 1.02, FRAME_H * 0.05 + i * 26, 90 + i * 9, 6, [255, 255, 255], 55);
  }
  const pad = 46, bottom = opts.fourCut ? 150 : 86;
  if (opts.fourCut) {
    const gap = 26;
    const w = (FRAME_W - pad * 2 - gap) / 2;
    const h = (FRAME_H - pad - bottom - gap) / 2;
    for (let i = 0; i < 4; i++) {
      const gx = pad + (i % 2) * (w + gap);
      const gy = pad + Math.floor(i / 2) * (h + gap);
      c.fillRoundRect(gx - 10, gy - 10, w + 20, h + 20, 26, [255, 255, 255], 235);
      c.clearRoundRect(gx, gy, w, h, 18);
    }
    // Nhan duoi
    c.fillRoundRect(pad, FRAME_H - bottom + 24, FRAME_W - pad * 2, bottom - 62, 28, [255, 255, 255], 230);
    for (let i = 0; i < 5; i++) c.fillCircle(pad + 70 + i * 74, FRAME_H - bottom + 24 + (bottom - 62) / 2, 15, i % 2 ? c2 : c1, 210);
  } else {
    const gx = pad + 18, gy = pad + 18;
    const w = FRAME_W - gx * 2, h = FRAME_H - gy - bottom;
    c.fillRoundRect(gx - 12, gy - 12, w + 24, h + 24, 34, [255, 255, 255], 240);
    c.clearRoundRect(gx, gy, w, h, 24);
    // Goc sticker
    const corner = 120;
    c.fillCircle(corner, corner, 52, [255, 255, 255], 235);
    c.fillCircle(corner, corner, 36, c2, 235);
    c.fillCircle(FRAME_W - corner, FRAME_H - bottom / 2, 42, [255, 255, 255], 235);
    c.fillCircle(FRAME_W - corner, FRAME_H - bottom / 2, 28, c1, 235);
  }
  return encodePng(FRAME_W, FRAME_H, c.b);
}

function drawSticker(name, colors) {
  const S = 400;
  const c = new Canvas(S, S);
  const r = rng(seedOf(name));
  const c1 = hex(colors[0] || '#FFB6C1'), c2 = hex(colors[1] || '#FF69B4');
  // Shape blob trung tam
  c.fillCircle(S / 2, S / 2, 150, [255, 255, 255], 240);
  c.fillCircle(S / 2, S / 2, 132, c1, 255);
  c.ring(S / 2, S / 2, 132, 14, c2, 255);
  // Hoa van ngau nhien
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2, rad = 26 + r() * 62;
    c.fillCircle(S / 2 + Math.cos(a) * rad, S / 2 + Math.sin(a) * rad, 14 + r() * 16, i % 2 ? c2 : [255, 255, 255], 190);
  }
  // Sao nho
  for (let i = 0; i < 6; i++) c.ring(S / 2, S / 2, 168 + i * 8, 4, [255, 255, 255], 70);
  return encodePng(S, S, c.b);
}

function drawBadge() {
  const S = 256;
  const c = new Canvas(S, S);
  const gold = [245, 189, 41], dark = [120, 82, 6];
  c.fillCircle(S / 2, S / 2, 118, gold, 255);
  c.ring(S / 2, S / 2, 118, 10, dark, 255);
  c.fillCircle(S / 2, S / 2, 84, [255, 224, 130], 255);
  c.ring(S / 2, S / 2, 84, 8, dark, 255);
  // V
  const t = 18;
  for (let i = 0; i < 70; i++) {
    for (let k = 0; k < t; k++) {
      c.px(80 + i, 88 + i + k, ...dark, 255);
      c.px(176 - i, 88 + i + k, ...dark, 255);
    }
  }
  return encodePng(S, S, c.b);
}

// ---- Thu thap URL paths tu RC ----
const entries = JSON.parse(fs.readFileSync(RC_FILE, 'utf8'));
const urls = new Map();
const walk = (o) => {
  if (!o) return;
  if (typeof o === 'string') {
    if (/^https?:\/\//.test(o) && /workers\.dev|uplocket\.io\.vn/.test(o)) urls.set(o.replace(/^https?:\/\/[^/]+/, ''), true);
    return;
  }
  if (typeof o === 'object') for (const v of Object.values(o)) walk(v);
};
for (const [k, v] of Object.entries(entries)) {
  if (k === 'camera_filter_config' || k === 'celebrity_filter_config' || k === 'widget_frames_config' || k === 'overlay_items' || k === 'feature_discovery_popup_config') {
    try { walk(JSON.parse(v)); } catch { /* ignore */ }
  }
}
const colorsByFrame = {};
try {
  const cfc = JSON.parse(entries.camera_filter_config);
  for (const f of cfc.filters || cfc.remote_filters || []) {
    const names = [f.imageUrl, f.iconUrl, f.overlayImageUrl, f.overlayImageURL].filter(Boolean);
    for (const u of names) {
      const p = u.replace(/^https?:\/\/[^/]+/, '');
      colorsByFrame[p] = f.colors && f.colors.length ? f.colors : [f.tintColor || '#FFB6C1', f.tintColor || '#FF69B4'];
    }
  }
} catch { /* ignore */ }

let made = 0;
for (const rel of urls.keys()) {
  const dest = path.join(OUT, rel.replace(/^\/+/, ''));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let png;
  if (rel.startsWith('/assets/frames/') || rel.startsWith('/uploads/frames/')) {
    const base = path.basename(rel, '.png').toLowerCase();
    const fourCut = /4cut|2x2|photobooth_cute/.test(base);
    png = drawFrame(base, { fourCut, colors: colorsByFrame[rel] || ['#FFD6E0', '#FFB6C1'] });
  } else if (rel === '/assets/verified_badge.png') {
    png = drawBadge();
  } else {
    png = drawSticker(path.basename(rel, '.png'), colorsByFrame[rel] || ['#FFB6C1', '#FF69B4']);
  }
  fs.writeFileSync(dest, png);
  made++;
}
console.log(`generated ${made} assets into ${OUT}`);
