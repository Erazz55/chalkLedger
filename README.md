# ChalkLedger 🖍️

A personal income & expense tracker with a chalkboard dashboard and warm paper
lists. Data lives in **Cloud Firestore** under your Google account; the UI is
plain static files (vanilla JS, no build step).

**Highlights:** bank / card / cash accounts with **available balance** and
**available credit** (limit − outstanding), live multi-tab sync, and offline
cache via the Firebase SDK.

## Architecture

| Piece | Role |
|---|---|
| `static/` | Frontend (HTML / CSS / JS modules) |
| Firebase Auth | Google Sign-In |
| Cloud Firestore | Accounts, categories, transactions, settings |
| `firestore.rules` | Per-user isolation (`users/{uid}/…`) |

Balances are **always derived** from opening balances + the transaction ledger.
Nothing stores a running total.

## Quick start

1. Complete **[SETUP.md](SETUP.md)** (Firebase project, Google auth, Firestore, paste config).
2. Serve the static app:

```bash
cd static
python3 -m http.server 8323
```

3. Open **http://localhost:8323** and sign in with Google.

Or: `./serve.sh` from the repo root.

## Optional: Firebase Hosting

```bash
firebase deploy --only hosting,firestore:rules
```

## Migrating from the old SQLite Mac app

```bash
python3 migrate_sqlite_to_firestore.py --out chalkledger-export.json
```

Then **Settings → Import JSON…** in the signed-in app. Details in SETUP.md.

## Using it

| Tab | What it does |
|---|---|
| **Spending** | Month income / expense / balance, account tiles, category bars. |
| **Transactions** | Month list; edit / delete. |
| **Accounts** | Banks, cards (limit + outstanding), cash. Delete archives if used. |
| **Categories** | Expense / income with emoji icons. |
| **Settings** | Currency, export / import JSON. |

### Credit cards

- Card **outstanding** grows with card expenses; **available** = limit − outstanding.
- Paying a card = **Transfer** from a bank account **to** the card.

## Local scripts

| Script | Purpose |
|---|---|
| `serve.sh` | `python3 -m http.server` on port 8323 from `static/` |
| `migrate_sqlite_to_firestore.py` | Export legacy `ledger.db` → JSON |

The old Python API (`server.py`) and launchd installers were removed; this is a
static Firebase client now.
