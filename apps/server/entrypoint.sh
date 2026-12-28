#!/bin/sh
# Restores the database when the volume is empty, then keeps it replicated while the server runs.
set -eu
mkdir -p "$DATA_DIR"
litestream restore -if-db-not-exists -if-replica-exists "$DATA_DIR/sooth.db"
exec litestream replicate -exec "bun /app/apps/server/src/index.ts"
