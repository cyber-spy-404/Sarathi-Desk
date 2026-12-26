#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="${BACKUP_DIR:-$ROOT/backups}/sarathidesk-$STAMP"
mkdir -p "$DEST"
chmod 700 "$DEST"

if [ -f "$ROOT/data/sarathidesk.db" ]; then
  node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('VACUUM INTO ' + JSON.stringify(process.argv[2])); db.close();" \
    "$ROOT/data/sarathidesk.db" "$DEST/sarathidesk.db"
  chmod 600 "$DEST/sarathidesk.db"
fi

for d in uploads screenshots service_files; do
  if [ -d "$ROOT/data/$d" ]; then
    cp -r "$ROOT/data/$d" "$DEST/$d"
  fi
done
echo "Backup complete: $DEST (store .env secrets separately in an encrypted vault!)"
