#!/bin/bash
# Legacy note: ChalkLedger no longer installs a launchd Python API.
# Use ./serve.sh for local static hosting, or Firebase Hosting (see SETUP.md).
echo "ChalkLedger is now a static Firebase app."
echo "  Local:   ./serve.sh"
echo "  Setup:   see SETUP.md"
echo "  Hosting: firebase deploy --only hosting"
exit 0
