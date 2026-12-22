#!/bin/bash
# Nightly backups for Inkvoice without Docker: a dated copy of the database,
# and copies older than BACKUP_RETENTION_DAYS (30) removed.
# With Docker, see docs/guide/deployment.md, "Backups".
# Usage: ./scripts/backup.sh [backup_dir]

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${1:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"

# The copy is made in packages/backend, like the app, so a path given relative
# to this folder has to be a full one there.
if [[ -n "${DATABASE_PATH:-}" && "$DATABASE_PATH" != /* && -f "$DATABASE_PATH" ]]; then
  export DATABASE_PATH="$PWD/$DATABASE_PATH"
fi

mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

# Stops here, with the old copies untouched, when there is no database.
(cd "$ROOT" && bun run backup "$BACKUP_DIR/invoice_$(date +%Y%m%d_%H%M%S).db")

# Remove backups older than retention period
DELETED=$(find "$BACKUP_DIR" -name "invoice_*.db" -mtime +"$RETENTION_DAYS" -delete -print | wc -l)
if [ "$DELETED" -gt 0 ]; then
  echo "Cleaned up $DELETED backup(s) older than $RETENTION_DAYS days"
fi
