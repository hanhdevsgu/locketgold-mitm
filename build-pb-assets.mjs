// Build real Photobooth frame assets + mappings from locketgoldvn.cloud studio catalog.
// Outputs into locketgold-data/assets/real/{studio.json,pb-map.json,src,overlay} and replaces app frame PNGs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const DESK = 'C:/Users/DAT/Desktop';
const DATA = path.join(DESK, 'locketgold-data');
const REAL = path.join(DATA, 'assets', 'real');
const APP_FRAMES_DIR = path.join(DATA, 'assets', 'assets', 'frames');
const SRC_DIR = path.join(REAL, 'src');
const OVL_DIR = path.join(REAL, 'overlay');
const SVG_DIR = path.join(REAL, 'svg');
for (const d of [REAL, SRC_DIR, OVL_DIR, SVG_DIR, APP_FRAMES_DIR]) fs.mkdirSync(d, { recursive: true });

const FFMPEG = process.env.FFMPEG || 'C:/Users/DAT/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.0.2-full_build/bin/ffmpeg.exe';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const STUDIO_BASE = 'https://locketgoldvn.cloud';

const FOUR_CUT = {
  frame_berry_days: 'l4c-strawberry-01',
  frame_happy_snap: 'l4c-vintage-01',
  frame_sky_diary: 'vps-photobooth_silver_stars',
  photobooth_4cut: 'vps-pb_khung4_4cut',
  photobooth_cute: 'vps-photobooth_hello_kitty_pink',
  pb_holo_4cut: 'l4c-y2k-01',
  pb_scrapbook_ripped_4cut: 'vps-pb_khung4_scrapbook',
  pb_ripped_paper_4cut: 'l4c-scrapbook-01',
  pb_denim_ripped_2x2: 'vps-photobooth_denim_b_n_trong_su_t',
  frame_classic_pb: 'vps-pb_khung4_film',
};

const SINGLE = {
  sticker_b_nh_lu_n_minh_tu: null,
  cmt_locket: 'vps-cmt_locket',
  khung_hello_kitty_pastel_ng_t_ng_o: 'vps-khung_hello_kitty_pastel_ng_t_ng_o',
  khung_hello_kitty_h_ng_pastel: 'vps-khung_hello_kitty_h_ng_pastel',
  khung_nh_n_pastel_vi_n_ren: 'vps-khung_nh_n_pastel_vi_n_ren',
  khung_nh_hoa_pastel_vi_n_xanh_m_nh: 'vps-khung_nh_hoa_pastel_vi_n_xanh_m_nh',
  khung_nh_vu_ng_m_ng_nh_n_b_c: 'vps-khung_nh_vu_ng_m_ng_nh_n_b_c',
  khung_kh_ng_gian_xanh_pastel: 'vps-khung_kh_ng_gian_xanh_pastel',
  khung_vu_ng_ng_i_sao_h_ng_pastel: 'vps-khung_vu_ng_ng_i_sao_h_ng_pastel',
  khung_nh_pastel_vi_n_s_h_i_c_u: 'vps-khung_nh_pastel_vi_n_s_h_i_c_u',
  khung_nh_shin_chan_vi_n_m_nh: null,
  khung_anh_o_kitty_v_sao: 'vps-khung_anh_o_kitty_v_sao',
  khung_xanh_v_tay_sao_v_ng: 'vps-khung_xanh_v_tay_sao_v_ng',
  sinh_nh_t_hello_kitty_ho_i_c: 'vps-pb_khung1_sinh_nhat_hello_kitty',
  pb_single_y2k_silver_holo: 'vps-pb_khung1_y2k_silver_holo',
  pb_single_denim_ripped: 'vps-pb_khung1_denim_ripped',
  pb_single_film_nostalgia: 'vps-pb_khung1_film_nostalgia',
};

const appRelByUid = {};
try {
  const nm = JSON.parse(fs.readFileSync(path.join(DATA, 'rc-nightmarket.json'), 'utf8'));
  const cfc = JSON.parse(nm.camera_filter_config || '{}');
  for (const f of [...(cfc.filters || []), ...(cfc.remote_filters || [])]) {
    if (!f || !f.uid) continue;
    const raw = String(f.overlayImageUrl || f.overlayImageURL || f.imageUrl || '');
    appRelByUid[f.uid] = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+/, '');
  }
} catch (e) { console.log('rc-nightmarket warn:', e.message); }

async function fetchBuf(url, timeout = 30000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
  return Buffer.from(await r.arrayBuffer());
}

function renderSvgToPng(svgPath, pngPath, w, h) {
  const prof = path.join(os.tmpdir(), 'edge-pb-prof-' + process.pid);
  const url = 'file:///' + svgPath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--default-background-color=00000000',
    `--window-size=${w},${h}`, `--user-data-dir=${prof}`, `--screenshot=${pngPath}`, url,
  ];
  try { execFileSync(EDGE, args, { timeout: 45000, stdio: 'ignore' }); } catch (e) { /* Edge exits nonzero on stderr noise */ }
  if (!fs.existsSync(pngPath) || fs.statSync(pngPath).size < 500) throw new Error('edge render failed ' + svgPath);
}

function svgDims(svgText, fallback) {
  const mw = svgText.match(/\bwidth\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i);
  const mh = svgText.match(/\bheight\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i);
  const w = mw ? Math.round(Number(mw[1])) : fallback;
  const h = mh ? Math.round(Number(mh[1])) : fallback;
  return [w || fallback, h || fallback];
}

function ffmpegScaleWebpToPng(srcPath, outPath, w, h) {
  const args = ['-y', '-loglevel', 'error', '-i', srcPath];
  if (w && h) args.push('-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`);
  args.push('-pix_fmt', 'rgba', outPath);
  execFileSync(FFMPEG, args, { timeout: 45000, stdio: 'pipe' });
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 500) throw new Error('ffmpeg failed ' + srcPath);
}

function pngDims(file) {
  const b = fs.readFileSync(file);
  if (b[0] !== 0x89 || b[1] !== 0x50) return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25], size: b.length };
}

async function main() {
  // 1) Studio catalog: try fresh, fall back to cached temp dump.
  let studio;
  try {
    studio = await fetchBuf(STUDIO_BASE + '/api/studio', 25000).then((b) => JSON.parse(b.toString('utf8')));
    console.log('studio fetched live, frames:', (studio.vpsFrames || []).length);
  } catch (e) {
    console.log('studio live fetch failed:', e.message, '-> temp cache');
    studio = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'pb_studio.json'), 'utf8'));
  }
  fs.writeFileSync(path.join(REAL, 'studio.json'), JSON.stringify(studio));
  const byId = new Map((studio.vpsFrames || []).map((f) => [f.id, f]));

  const allSids = new Set([...Object.values(FOUR_CUT), ...Object.values(SINGLE)].filter(Boolean));
  const info = {};
  for (const sid of allSids) {
    const f = byId.get(sid);
    if (!f) { console.log('MISSING studio frame', sid); continue; }
    const cw = Number(f.canvasWidth) || 1600;
    const ch = Number(f.canvasHeight) || cw;
    const overlayUrl = STUDIO_BASE + f.overlayDataUrl;
    const overlayPng = path.join(OVL_DIR, sid + '.png');
    try {
      const raw = await fetchBuf(overlayUrl, 40000);
      if (f.overlayDataUrl.endsWith('.svg')) {
        const svgPath = path.join(SVG_DIR, sid + '.svg');
        fs.writeFileSync(svgPath, raw);
        renderSvgToPng(svgPath, overlayPng, cw, ch);
      } else {
        const srcPath = path.join(SRC_DIR, sid + path.extname(f.overlayDataUrl));
        fs.writeFileSync(srcPath, raw);
        ffmpegScaleWebpToPng(srcPath, overlayPng, cw, ch);
      }
      const d = pngDims(overlayPng);
      console.log('overlay OK', sid.padEnd(42), `${d.w}x${d.h} ct=${d.colorType} ${Math.round(d.size / 1024)}KB`);
      info[sid] = {
        sid, name: f.name || '', cw, ch,
        bgColor: f.bgColor || '#FFF9EF', borderColor: f.borderColor || '#F3D9C9', accentColor: f.accentColor || '#FFB6C1',
        textColor: f.textColor || '#65483D', badgeText: f.badgeText || '',
        overlayPng: 'overlay/' + sid + '.png',
        overlayW: d.w, overlayH: d.h,
        slots: (f.customSlots || []).map((s) => ({ x: Number(s.x), y: Number(s.y), w: Number(s.w), h: Number(s.h), mask: s.mask || 'rect' })),
      };
    } catch (e) {
      console.log('overlay FAIL', sid, e.message);
    }
  }

  // 2) Copy overlay PNGs to the app's expected /lg-assets/assets/frames/<name>.png paths.
  const pbMap = { builtAt: new Date().toISOString(), fourcut: {}, single: {}, stickers: {}, frames: info };
  for (const [fid, sid] of Object.entries(FOUR_CUT)) {
    const fi = info[sid];
    if (!fi) { console.log('fourcut mapping missing asset', fid, sid); continue; }
    pbMap.fourcut[fid] = sid;
    const rel = appRelByUid[fid];
    if (rel) {
      const dest = path.join(DATA, 'assets', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(REAL, fi.overlayPng), dest);
      console.log('app icon <-', fid, '=>', rel, path.basename(dest));
    }
  }
  for (const [fid, sid] of Object.entries(SINGLE)) {
    if (!sid) { pbMap.single[fid] = null; continue; }
    const fi = info[sid];
    if (!fi) { console.log('single mapping missing asset', fid, sid); continue; }
    pbMap.single[fid] = sid;
    const rel = appRelByUid[fid];
    if (rel) {
      const dest = path.join(DATA, 'assets', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(REAL, fi.overlayPng), dest);
      console.log('app icon <-', fid, '=>', rel);
    }
  }

  // 3) Real sticker PNGs for AI stk_* filters (uplocket.io.vn).
  const nm = JSON.parse(fs.readFileSync(path.join(DATA, 'rc-nightmarket.json'), 'utf8'));
  const cfc = JSON.parse(nm.camera_filter_config || '{}');
  const uniq = new Map();
  for (const f of [...(cfc.filters || []), ...(cfc.remote_filters || [])]) if (f && f.uid) uniq.set(f.uid, f);
  const stkDir = path.join(REAL, 'stickers');
  fs.mkdirSync(stkDir, { recursive: true });
  const stkIds = [...uniq.keys()].filter((k) => k.startsWith('stk_'));
  let okN = 0; const miss = [];
  for (const id of stkIds) {
    const short = id.replace(/^stk_/, '');
    const cands = [
      `https://uplocket.io.vn/uploads/stickers/${id}.png`,
      `https://uplocket.io.vn/uploads/stickers/${short}.png`,
    ];
    let saved = false;
    for (const u of cands) {
      try {
        const b = await fetchBuf(u, 15000);
        if (b.length > 500 && b[0] === 0x89) {
          fs.writeFileSync(path.join(stkDir, id + '.png'), b);
          pbMap.stickers[id] = 'stickers/' + id + '.png';
          saved = true; okN++; break;
        }
      } catch { /* try next */ }
    }
    if (!saved) miss.push(id);
  }
  console.log('stickers saved', okN, '/', stkIds.length, 'missing:', miss.slice(0, 30).join(','));

  fs.writeFileSync(path.join(REAL, 'pb-map.json'), JSON.stringify(pbMap, null, 1));
  console.log('pb-map.json written; frames:', Object.keys(info).length, 'fourcut:', Object.keys(pbMap.fourcut).length, 'single:', Object.keys(pbMap.single).length);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
