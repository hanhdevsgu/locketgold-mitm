// export-vercel-env.mjs
// language: JavaScript (ESM), runtime: Node >= 20, zero dependencies
// Tao/doc locketgold-data/ca.crt.pem (chi public cert) va in ra bien moi truong cho Vercel Dashboard / CLI.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CA_PEM = path.join(HERE, 'locketgold-data', 'ca.crt.pem');

function detectLanIp() {
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/radmin|hamachi|zerotier|tailscale|vethernet|wsl|loopback/i.test(name)) continue;
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) candidates.push(i.address);
    }
  }
  return candidates.find((a) => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(a)) || candidates[0] || '127.0.0.1';
}

if (!fs.existsSync(CA_PEM)) {
  console.error('Chua co locketgold-data/ca.crt.pem. Hay chay `node locketgold.mjs --selftest` 1 lan de sinh CA.');
  process.exit(1);
}

const pem = fs.readFileSync(CA_PEM, 'utf8').trim();
const x = new crypto.X509Certificate(pem);
const sha256 = crypto.createHash('sha256').update(x.raw).digest('hex').slice(0, 16);
const b64 = x.raw.toString('base64');
const ip = process.argv[2] || detectLanIp();

console.log('=== LocketGold Vercel Environment Variables ===');
console.log(`CA Fingerprint (SHA-256): ${sha256}`);
console.log(`LOCKETGOLD_MITM_IP=${ip}`);
console.log(`LOCKETGOLD_CA_PEM=${b64}`);
console.log('\n(Luu y: locketgold-data/ca.crt.pem da duoc dong goi san cho Vercel, ca.key.pem duoc chan boi .vercelignore/.gitignore)');
