#!/usr/bin/env bash
set -euo pipefail

# Idempotent Ubuntu/Debian VPS bootstrap for Namecheap Spark (1 vCPU, 1 GB RAM, 20 GB SSD).
# Safe to re-run: adds a 1 GB swapfile (prevents OOM during Docker build/run),
# installs Docker if missing, ensures SSH/HTTP/HTTPS firewall rules, and prepares .env.

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (e.g. sudo bash scripts/setup-vps.sh)." >&2
  exit 1
fi

echo "==> Checking swap (recommended on 1 GB RAM VPS)..."
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
  echo "    1 GB swap enabled."
else
  echo "    Swap already active."
fi

echo "==> Installing Docker if missing..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
else
  echo "    Docker already installed."
fi

if command -v ufw >/dev/null 2>&1; then
  echo "==> Allowing SSH (22), HTTP (80), HTTPS (443/tcp & 443/udp) in UFW..."
  ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null
fi

if [[ ! -f .env ]]; then
  cp .env.example .env
  chmod 600 .env
  echo ""
  echo "==> Created .env from .env.example (chmod 600)."
  echo "    Next steps:"
  echo "      1. Generate 3 random secrets (use for APP_SECRET, QR_SIGNING_SECRET, DATA_ENCRYPTION_KEY):"
  echo "         openssl rand -hex 32"
  echo "      2. Edit .env:  nano .env"
  echo "         Set DOMAIN, APP_BASE_URL, secrets, PRIMEAPI_API_KEY, SMTP_* (leave BREVO/RESEND blank for own SMTP), PAYMENT_APPROVAL_EMAIL, SUPPORT_WHATSAPP_NUMBER, ADMIN_*."
  echo "      3. Launch 24x7 with auto-HTTPS:"
  echo "         docker compose up -d --build"
else
  chmod 600 .env
  echo "==> Existing .env preserved (permissions set to 600)."
  echo "    To build/restart: docker compose up -d --build"
fi
