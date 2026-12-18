#!/usr/bin/env bash
# deploy-vps.sh - One-command 24/7 Ubuntu/Debian installer (Oracle Cloud Always Free / any $0 IPv4 VPS)
# Run on VPS: sudo bash deploy-vps.sh [PUBLIC_IPV4]
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash deploy-vps.sh"
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="/opt/locketgold"

echo "[1/6] Checking RAM & creating 2GB swap if < 1.8GB (prevents OOM under multi-user 60s video/4-cut ffmpeg)..."
MEM_MB=$(free -m | awk '/^Mem:/ {print $2}')
if [ "${MEM_MB:-0}" -lt 1800 ] && [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "[2/6] Installing Node.js 22, ffmpeg & DejaVu fonts..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends curl ca-certificates gnupg ffmpeg fonts-dejavu-core
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v\([0-9]*\).*/\1/')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "[3/6] Syncing LocketGold server, assets, and paired CA cert into ${APP_DIR}..."
mkdir -p "${APP_DIR}/locketgold-data"
cp -f "${SRC_DIR}/locketgold.mjs" "${SRC_DIR}/package.json" "${APP_DIR}/"
rm -rf "${APP_DIR}/locketgold-data/assets"
cp -a "${SRC_DIR}/locketgold-data/assets" "${APP_DIR}/locketgold-data/"
[ -f "${SRC_DIR}/locketgold-data/ca.crt.pem" ] && cp -f "${SRC_DIR}/locketgold-data/ca.crt.pem" "${APP_DIR}/locketgold-data/"
[ -f "${SRC_DIR}/locketgold-data/ca.key.pem" ] && cp -f "${SRC_DIR}/locketgold-data/ca.key.pem" "${APP_DIR}/locketgold-data/"
chmod 600 "${APP_DIR}/locketgold-data/ca.key.pem" 2>/dev/null || true

echo "[4/6] Detecting Public IPv4..."
PUB_IP="${1:-$(curl -4 -fsS --max-time 5 https://api4.ipify.org || hostname -I | awk '{print $1}')}"
if [ -z "${PUB_IP}" ]; then
  echo "Could not auto-detect Public IPv4. Pass manually: sudo bash deploy-vps.sh <PUBLIC_IPV4>"
  exit 1
fi

echo "[5/6] Opening Firewall TCP 443 & 8787 (including Oracle Cloud iptables rule 1)..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -qi "Status: active"; then
  ufw allow 443/tcp || true
  ufw allow 8787/tcp || true
fi
iptables -C INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport 443 -j ACCEPT || true
iptables -C INPUT -p tcp --dport 8787 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport 8787 -j ACCEPT || true
command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save || true

echo "[6/6] Installing 24/7 systemd service..."
cat >/etc/systemd/system/locketgold.service <<EOF
[Unit]
Description=LocketGold MITM + Photobooth 24/7 Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=NODE_OPTIONS=--max-old-space-size=384
Environment=LOCKETGOLD_FFMPEG_CONCURRENCY=2
ExecStart=/usr/bin/node ${APP_DIR}/locketgold.mjs --ip ${PUB_IP} --tls-port 443 --web-port 8787
Restart=always
RestartSec=2
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable locketgold.service
systemctl restart locketgold.service
sleep 2
systemctl status locketgold.service --no-pager -l | head -n 18

echo ""
echo "================================================================"
echo "LocketGold 24/7 VPS READY! Public IPv4: ${PUB_IP}"
echo "Verify Health: curl -s http://${PUB_IP}:8787/health"
echo "Point Vercel DoH to this VPS (run once on PC):"
echo "  npx vercel env add LOCKETGOLD_MITM_IP production"
echo "  (enter ${PUB_IP}, then run: node build-vercel.mjs && npx vercel deploy --prebuilt --prod)"
echo "================================================================"
