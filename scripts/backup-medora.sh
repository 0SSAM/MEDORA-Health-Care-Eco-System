#!/usr/bin/env bash
# Nightly encrypted MEDORA database backup.
# Usage (from the repository root on the server):
#   BACKUP_PASSPHRASE='...' ./scripts/backup-medora.sh
# Optional: BACKUP_DIR=/var/backups/medora BACKUP_REMOTE=remote:medora-backups
# Schedule with cron, e.g.:  15 2 * * *  cd /opt/medora && ./scripts/backup-medora.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE for backup encryption}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
stamp="$(date +%Y%m%d-%H%M%S)"
out="$BACKUP_DIR/medora-$stamp.sql.gz.enc"

docker compose exec -T db sh -c 'exec mariadb-dump -umedora -p"$MARIADB_PASSWORD" --single-transaction --routines --triggers medora' \
  | gzip -9 \
  | openssl enc -aes-256-cbc -salt -pbkdf2 -pass env:BACKUP_PASSPHRASE -out "$out"

# Keep the last 14 nightly backups locally.
ls -1t "$BACKUP_DIR"/medora-*.sql.gz.enc 2>/dev/null | tail -n +15 | xargs -r rm -f

if [ -n "${BACKUP_REMOTE:-}" ] && command -v rclone >/dev/null 2>&1; then
  rclone copy "$out" "$BACKUP_REMOTE"
fi
echo "backup written: $out"
