#!/usr/bin/env python3
"""
Export the legacy ChalkLedger SQLite DB to JSON for Firestore import.

Default DB path (macOS):
  ~/Library/Application Support/ChalkLedger/ledger.db

Usage:
  python3 migrate_sqlite_to_firestore.py
  python3 migrate_sqlite_to_firestore.py --db "/path/to/ledger.db"
  python3 migrate_sqlite_to_firestore.py --out chalkledger-export.json

Then sign in to the web app → Settings → Import JSON… and choose the file.
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone


DEFAULT_DB = os.path.expanduser(
    "~/Library/Application Support/ChalkLedger/ledger.db"
)


def export_db(db_path: str) -> dict:
    if not os.path.isfile(db_path):
        raise FileNotFoundError(f"Database not found: {db_path}")

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row

    cur = conn.execute("SELECT value FROM settings WHERE key='currency'").fetchone()
    currency = cur["value"] if cur else "LKR"

    accounts = []
    for r in conn.execute("SELECT * FROM accounts ORDER BY sort, id"):
        accounts.append(
            {
                "id": r["id"],
                "name": r["name"],
                "kind": r["kind"],
                "openingBalance": r["opening_balance"],
                "creditLimit": r["credit_limit"],
                "archived": bool(r["archived"]),
                "sort": r["sort"],
            }
        )

    categories = []
    for r in conn.execute("SELECT * FROM categories ORDER BY type, sort, id"):
        categories.append(
            {
                "id": r["id"],
                "name": r["name"],
                "type": r["type"],
                "icon": r["icon"],
                "sort": r["sort"],
            }
        )

    transactions = []
    for r in conn.execute("SELECT * FROM transactions ORDER BY tx_date, id"):
        transactions.append(
            {
                "id": r["id"],
                "type": r["type"],
                "amount": r["amount"],
                "txDate": r["tx_date"],
                "accountId": r["account_id"],
                "toAccountId": r["to_account_id"],
                "categoryId": r["category_id"],
                "note": r["note"] or "",
            }
        )

    conn.close()
    return {
        "version": 1,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "source": db_path,
        "currency": currency,
        "accounts": accounts,
        "categories": categories,
        "transactions": transactions,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Export ChalkLedger SQLite → JSON")
    ap.add_argument("--db", default=DEFAULT_DB, help="Path to ledger.db")
    ap.add_argument(
        "--out",
        default="",
        help="Write JSON to this file (default: print to stdout)",
    )
    args = ap.parse_args()

    try:
        payload = export_db(args.db)
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1

    text = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
            f.write("\n")
        print(
            f"Wrote {len(payload['accounts'])} accounts, "
            f"{len(payload['categories'])} categories, "
            f"{len(payload['transactions'])} transactions → {args.out}",
            file=sys.stderr,
        )
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
