#!/bin/bash
# Stops the background service and removes it from startup.
# Your data file is NOT deleted (it stays in ~/Library/Application Support/ChalkLedger).
PLIST=~/Library/LaunchAgents/com.chalkledger.server.plist
launchctl unload "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
echo "🛑 ChalkLedger background service removed."
echo "   Your data was kept at: ~/Library/Application Support/ChalkLedger/ledger.db"
