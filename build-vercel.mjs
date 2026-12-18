// build-vercel.mjs
// language: JavaScript (ESM), runtime: Node >= 20, zero dependencies
// Sinh cau truc Vercel Build Output API v3 (.vercel/output) khong dung symlink -> chay muot tren Windows khong can Developer Mode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, '.vercel', 'output');
const STATIC_DIR = path.join(OUT, 'static');
const FUNC_DIR = path.join(OUT, 'functions', 'api', 'index.func');

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) count += copyDir(s, d);
    else if (ent.isFile()) { fs.copyFileSync(s, d); count++; }
  }
  return count;
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(STATIC_DIR, { recursive: true });
fs.mkdirSync(path.join(FUNC_DIR, 'api'), { recursive: true });
fs.mkdirSync(path.join(FUNC_DIR, 'locketgold-data', 'assets', 'real'), { recursive: true });

// 1) Static CDN: /lg-assets/* -> phuc vu truc tiep tu Vercel Edge CDN
const staticAssetsCount = copyDir(
  path.join(ROOT, 'locketgold-data', 'assets'),
  path.join(STATIC_DIR, 'lg-assets'),
);

// 2) Serverless Function: /api/index.func
fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(FUNC_DIR, 'package.json'));
fs.copyFileSync(path.join(ROOT, 'api', 'index.mjs'), path.join(FUNC_DIR, 'api', 'index.mjs'));

const caPem = path.join(ROOT, 'locketgold-data', 'ca.crt.pem');
if (fs.existsSync(caPem)) {
  fs.copyFileSync(caPem, path.join(FUNC_DIR, 'locketgold-data', 'ca.crt.pem'));
}
const pbMap = path.join(ROOT, 'locketgold-data', 'assets', 'real', 'pb-map.json');
if (fs.existsSync(pbMap)) {
  fs.copyFileSync(pbMap, path.join(FUNC_DIR, 'locketgold-data', 'assets', 'real', 'pb-map.json'));
}

fs.writeFileSync(path.join(FUNC_DIR, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x',
  handler: 'api/index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  maxDuration: 30,
  memory: 1024,
}, null, 2));

// 3) Build Output API v3 config.json
fs.writeFileSync(path.join(OUT, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    {
      src: '^/lg-assets/(.*)$',
      headers: {
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
        'Access-Control-Allow-Origin': '*',
      },
      continue: true,
    },
    { handle: 'filesystem' },
    { src: '^/(.*)$', dest: '/api/index' },
  ],
}, null, 2));

console.log(`[build-vercel] .vercel/output ready (static assets: ${staticAssetsCount}, private key excluded)`);
