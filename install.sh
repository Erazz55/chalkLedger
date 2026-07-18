#!/bin/bash
# ChalkLedger installer — registers the app as a background service (launchd)
# so it starts automatically every time your Mac powers on / you log in.
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST=~/Library/LaunchAgents/com.chalkledger.server.plist
LOG="$HOME/Library/Logs/chalkledger.log"
PORT="${CHALKLEDGER_PORT:-8323}"
UID_NUM="$(id -u)"

# ── 1. find a Python that actually runs ─────────────────────────────
PYTHON=""
for cand in /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3 "$(command -v python3 2>/dev/null)"; do
  if [ -n "$cand" ] && "$cand" -c 'import sqlite3' >/dev/null 2>&1; then
    PYTHON="$cand"; break
  fi
done
if [ -z "$PYTHON" ]; then
  echo "❌ No working python3 found."
  echo "   Run:  xcode-select --install    (installs Apple's command line tools)"
  echo "   then run ./install.sh again."
  exit 1
fi
echo "Using Python: $PYTHON ($("$PYTHON" -V 2>&1))"

# ── 2. sanity-check the server starts at all ────────────────────────
if ! "$PYTHON" -c "import ast,sys; ast.parse(open('$APP_DIR/server.py').read())" 2>/dev/null; then
  echo "❌ server.py failed to parse with $PYTHON. Please re-download the app folder."
  exit 1
fi

mkdir -p ~/Library/LaunchAgents ~/Library/Logs
: > "$LOG"   # start with a fresh log so errors below are easy to read

# ── 3. write the launchd job ────────────────────────────────────────
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.chalkledger.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>${PYTHON}</string>
    <string>${APP_DIR}/server.py</string>
  </array>
  <key>WorkingDirectory</key><string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict><key>CHALKLEDGER_PORT</key><string>${PORT}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
</dict>
</plist>
EOF

# ── 4. (re)load it — modern launchctl first, legacy as fallback ─────
launchctl bootout   "gui/${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
launchctl unload    "$PLIST"                  >/dev/null 2>&1 || true
if ! launchctl bootstrap "gui/${UID_NUM}" "$PLIST" 2>/dev/null; then
  launchctl load "$PLIST"
fi
launchctl kickstart "gui/${UID_NUM}/com.chalkledger.server" 2>/dev/null || true

# ── 5. verify it is really answering ────────────────────────────────
echo -n "Starting"
OK=""
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1; echo -n "."
  if curl -s --max-time 2 "http://127.0.0.1:${PORT}/api/health" | grep -q '"ok"'; then OK=1; break; fi
done
echo ""

if [ -n "$OK" ]; then
  echo ""
  echo "✅ ChalkLedger is installed, running, and verified."
  echo "   It will start automatically whenever this Mac is on."
  echo ""
  echo "   Open:  http://localhost:${PORT}   (or http://127.0.0.1:${PORT})"
  echo "   Data:  ~/Library/Application Support/ChalkLedger/ledger.db"
  echo "   Logs:  $LOG"
  echo ""
  open "http://127.0.0.1:${PORT}" 2>/dev/null || true
else
  echo ""
  echo "⚠️  The service was registered but is not answering yet. Diagnostics:"
  echo "──────────────────────────────────────────────────────────────"
  launchctl print "gui/${UID_NUM}/com.chalkledger.server" 2>/dev/null | grep -E "state|last exit|pid" | sed 's/^/   /' || true
  echo "── last log lines ────────────────────────────────────────────"
  tail -n 20 "$LOG" | sed 's/^/   /'
  echo "──────────────────────────────────────────────────────────────"
  echo "Try running it directly to see the error live:"
  echo "   $PYTHON $APP_DIR/server.py"
  exit 1
fi
