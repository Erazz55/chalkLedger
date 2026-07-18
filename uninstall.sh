#!/bin/bash
# Removes any leftover launchd agent from the old Python/SQLite version.
PLIST=~/Library/LaunchAgents/com.chalkledger.server.plist
UID_NUM="$(id -u)"
launchctl bootout "gui/${UID_NUM}" "$PLIST" 2>/dev/null || true
launchctl unload "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
echo "Removed legacy ChalkLedger launchd agent (if it was present)."
echo "Your old SQLite file (if any) is still at:"
echo "  ~/Library/Application Support/ChalkLedger/ledger.db"
echo "Export it with: python3 migrate_sqlite_to_firestore.py --out export.json"
