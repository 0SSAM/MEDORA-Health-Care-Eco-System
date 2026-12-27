#!/usr/bin/env bash
# MEDORA deployment on an Oracle Cloud Always Free Ampere A1 (ARM64) VM
# running Ubuntu. Run on the VM after pointing your domain DNS at its public
# IP and opening ports 80/443 in the Oracle security list.
#
#   MEDORA_DOMAIN=medora.example.com ./scripts/deploy-oracle.sh
#
# The script installs Docker if needed, generates .env secrets on first run
# (never committed), opens the host firewall for SSH/HTTP/HTTPS only, and
# starts the Compose stack (Caddy TLS + app + MariaDB).
set -euo pipefail
cd "$(dirname "$0")/.."

: "${MEDORA_DOMAIN:?set MEDORA_DOMAIN to your domain, e.g. medora.example.com}"

if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl gnupg ufw
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
  sudo usermod -aG docker "$USER" || true
fi

# Host firewall: SSH + HTTP/HTTPS only. The database and app ports are not
# published publicly (Compose binds the app to 127.0.0.1 behind Caddy).
if command -v ufw >/dev/null 2>&1; then
  sudo ufw allow OpenSSH
  sudo ufw allow 80/tcp
  sudo ufw allow 443/tcp
  sudo ufw --force enable
fi

if [ ! -f .env ]; then
  umask 077
  cat > .env <<EOF
MEDORA_DOMAIN=$MEDORA_DOMAIN
PUBLIC_BASE_URL=https://$MEDORA_DOMAIN
MARIADB_PASSWORD=$(openssl rand -hex 24)
MARIADB_ROOT_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 48)
AUDIT_SIGNING_KEY=$(openssl rand -hex 48)
MEDORA_ADMIN_USERNAME=admin
MEDORA_ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | head -c 20)Aa1
BACKUP_PASSPHRASE=$(openssl rand -hex 24)
EOF
  echo "Generated .env with random secrets. Read MEDORA_ADMIN_PASSWORD from .env, log in, and change it."
fi

sudo docker compose --profile tls up -d --build
echo "MEDORA starting at https://$MEDORA_DOMAIN (first boot seeds the database; allow a few minutes)."
echo "Health: curl https://$MEDORA_DOMAIN/healthz"
