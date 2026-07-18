#!/bin/bash
# Serve the static ChalkLedger frontend (Firebase Auth + Firestore).
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${CHALKLEDGER_PORT:-8323}"
cd "$ROOT/static"
echo "ChalkLedger static server → http://localhost:${PORT}"
echo "Press Ctrl-C to stop."
echo ""
open "http://localhost:${PORT}" 2>/dev/null || true
exec python3 -m http.server "$PORT"
