#!/usr/bin/env bash
#
# Bootstrap an Ubuntu 22.04/24.04 Oracle Cloud Always Free VM for the
# WhatsApp AI Agent.
#
# Usage (as root):
#   REPO_URL="https://github.com/<you>/<repo>.git" \
#   DOMAIN="140.238.1.23.sslip.io" \
#   bash deploy/bootstrap-ubuntu.sh
#
# Then create /opt/whatsapp-ai-agent/.env (see .env.example) and run:
#   systemctl restart whatsapp-agent
#
set -euo pipefail

REPO_URL="${REPO_URL:-}"
DOMAIN="${DOMAIN:-}"
APP_DIR="${APP_DIR:-/opt/whatsapp-ai-agent}"
APP_USER="${APP_USER:-whatsapp}"
NODE_MAJOR="${NODE_MAJOR:-22}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo bash deploy/bootstrap-ubuntu.sh)" >&2
  exit 1
fi
if [ -z "$REPO_URL" ] || [ -z "$DOMAIN" ]; then
  echo "Both REPO_URL and DOMAIN are required." >&2
  echo "Example: REPO_URL=https://github.com/you/repo.git DOMAIN=1.2.3.4.sslip.io bash deploy/bootstrap-ubuntu.sh" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

echo "==> Installing base packages"
apt-get update
apt-get install -y ca-certificates curl gnupg git build-essential python3 rsync \
  debian-keyring debian-archive-keyring apt-transport-https

echo "==> Adding swap when RAM is small (helps 1 GB micro instances)"
mem_kb="$(awk '/MemTotal/{print $2}' /proc/meminfo)"
if [ "$mem_kb" -lt 1900000 ] && ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "    swap enabled"
fi

echo "==> Installing Node.js ${NODE_MAJOR}.x"
curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
apt-get install -y nodejs

echo "==> Installing Caddy"
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  > /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

echo "==> Opening ports 80/443 (also allow these in the Oracle VCN Security List)"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp
  ufw allow 443/tcp
else
  apt-get install -y iptables-persistent
  iptables -I INPUT -p tcp --dport 80 -j ACCEPT
  iptables -I INPUT -p tcp --dport 443 -j ACCEPT
  netfilter-persistent save
fi

echo "==> Creating service user and app directory"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$APP_DIR"

echo "==> Fetching code"
git config --global --add safe.directory "$APP_DIR" 2>/dev/null || true
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  if [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ]; then
    echo "    $APP_DIR is not empty and not a git repo; aborting." >&2
    exit 1
  fi
  git clone "$REPO_URL" "$APP_DIR"
fi
mkdir -p "$APP_DIR/data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

echo "==> Installing production dependencies"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR' && npm ci --omit=dev"

if [ ! -f "$APP_DIR/.env" ]; then
  chown "$APP_USER:$APP_USER" "$APP_DIR"
  echo
  echo "!! $APP_DIR/.env is missing."
  echo "   Copy .env.example, fill values, set:"
  echo "     NODE_ENV=production"
  echo "     SQLITE_PATH=$APP_DIR/data/agent.sqlite"
  echo "   Do not set PORT. Then: systemctl restart whatsapp-agent"
  echo
fi

echo "==> Installing systemd service"
install -m 0644 "$APP_DIR/deploy/whatsapp-agent.service" /etc/systemd/system/whatsapp-agent.service
systemctl daemon-reload
systemctl enable whatsapp-agent

echo "==> Configuring Caddy for https://${DOMAIN}"
sed "s/CHANGE_ME.sslip.io/${DOMAIN}/g" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
systemctl enable caddy
systemctl restart caddy

if [ -f "$APP_DIR/.env" ]; then
  systemctl restart whatsapp-agent
  echo "==> Service started. Health: https://${DOMAIN}/health"
else
  echo "==> Skipped starting whatsapp-agent until .env exists."
fi

echo "==> Done."
