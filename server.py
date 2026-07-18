#!/usr/bin/env python3
"""
ChalkLedger — a tiny personal finance tracker that runs entirely on your Mac.
Zero dependencies: Python standard library only (http.server + sqlite3).

Run:      python3 server.py
Then open http://localhost:8323
"""
import json
import os
import re
import sqlite3
import sys
import threading
from datetime import date
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("CHALKLEDGER_PORT", "8323"))
APP_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(APP_DIR, "static")

# --- storage location -------------------------------------------------------
if sys.platform == "darwin":
    DATA_DIR = os.path.expanduser("~/Library/Application Support/ChalkLedger")
else:
    DATA_DIR = os.path.join(APP_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "ledger.db")

_local = threading.local()


def db():
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        _local.conn = conn
    return conn


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bank','card','cash')),
  opening_balance REAL NOT NULL DEFAULT 0,   -- banks/cash: starting balance; cards: starting outstanding due
  credit_limit REAL NOT NULL DEFAULT 0,      -- cards only
  color TEXT NOT NULL DEFAULT 'green',
  archived INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('expense','income')),
  icon TEXT NOT NULL DEFAULT '🏷️',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('expense','income','transfer')),
  amount REAL NOT NULL CHECK (amount >= 0),
  tx_date TEXT NOT NULL,                      -- YYYY-MM-DD
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  to_account_id INTEGER REFERENCES accounts(id),   -- transfers only (card payments = transfer to a card)
  category_id INTEGER REFERENCES categories(id),
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(tx_date);
"""

DEFAULT_EXPENSE = [("Clothes", "👕"), ("Eating Out", "🍴"), ("Entertainment", "🎬"),
                   ("Fuel", "⛽"), ("General", "🏷️"), ("Gifts", "🎁"), ("Holidays", "🧳"),
                   ("Kids", "🧒"), ("Shopping", "🛒"), ("Sports", "🏃"), ("Travel", "🚌"),
                   ("Groceries", "🥕"), ("Bills & Utilities", "💡"), ("Health", "🩺")]
DEFAULT_INCOME = [("Salary", "💼"), ("Freelance", "🧑‍💻"), ("Interest", "🏦"), ("Other", "🪙")]


def init_db():
    conn = db()
    conn.executescript(SCHEMA)
    if conn.execute("SELECT COUNT(*) c FROM categories").fetchone()["c"] == 0:
        for i, (n, ic) in enumerate(DEFAULT_EXPENSE):
            conn.execute("INSERT INTO categories(name,type,icon,sort) VALUES(?,?,?,?)", (n, "expense", ic, i))
        for i, (n, ic) in enumerate(DEFAULT_INCOME):
            conn.execute("INSERT INTO categories(name,type,icon,sort) VALUES(?,?,?,?)", (n, "income", ic, i))
    if conn.execute("SELECT COUNT(*) c FROM accounts").fetchone()["c"] == 0:
        conn.execute("INSERT INTO accounts(name,kind,opening_balance,color,sort) VALUES(?,?,?,?,?)",
                     ("My Bank Account", "bank", 0, "blue", 0))
        conn.execute("INSERT INTO accounts(name,kind,opening_balance,credit_limit,color,sort) VALUES(?,?,?,?,?,?)",
                     ("My Credit Card", "card", 0, 100000, "red", 1))
        conn.execute("INSERT INTO accounts(name,kind,opening_balance,color,sort) VALUES(?,?,?,?,?)",
                     ("Cash in Hand", "cash", 0, "yellow", 2))
    if conn.execute("SELECT COUNT(*) c FROM settings WHERE key='currency'").fetchone()["c"] == 0:
        conn.execute("INSERT INTO settings(key,value) VALUES('currency','LKR')")
    conn.commit()


# --- balance math -----------------------------------------------------------
def account_balances():
    """Return {account_id: computed} — banks/cash: current balance; cards: current outstanding."""
    conn = db()
    out = {r["id"]: r["opening_balance"] for r in conn.execute("SELECT id, opening_balance FROM accounts")}
    kinds = {r["id"]: r["kind"] for r in conn.execute("SELECT id, kind FROM accounts")}
    for t in conn.execute("SELECT type, amount, account_id, to_account_id FROM transactions"):
        a, amt = t["account_id"], t["amount"]
        if t["type"] == "income":
            out[a] += -amt if kinds.get(a) == "card" else amt      # income to a card = refund reduces due
        elif t["type"] == "expense":
            out[a] += amt if kinds.get(a) == "card" else -amt      # spend on a card grows what you owe
        elif t["type"] == "transfer":
            b = t["to_account_id"]
            out[a] += amt if kinds.get(a) == "card" else -amt      # money leaves source
            if b is not None:
                out[b] += -amt if kinds.get(b) == "card" else amt  # arriving at a card pays it down
    return out


def serialize_accounts(include_archived=False):
    conn = db()
    bal = account_balances()
    rows = conn.execute("SELECT * FROM accounts ORDER BY sort, id").fetchall()
    result = []
    for r in rows:
        if r["archived"] and not include_archived:
            continue
        d = dict(r)
        if r["kind"] == "card":
            d["outstanding"] = round(bal[r["id"]], 2)
            d["available"] = round(r["credit_limit"] - bal[r["id"]], 2)
        else:
            d["balance"] = round(bal[r["id"]], 2)
        result.append(d)
    return result


def month_summary(month):
    conn = db()
    like = month + "-%"
    inc = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='income' AND tx_date LIKE ?",
                       (like,)).fetchone()["s"]
    exp = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND tx_date LIKE ?",
                       (like,)).fetchone()["s"]
    by_cat = [dict(r) for r in conn.execute(
        """SELECT c.id, c.name, c.icon, t.type, COALESCE(SUM(t.amount),0) total
           FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
           WHERE t.tx_date LIKE ? AND t.type IN ('expense','income')
           GROUP BY t.category_id, t.type ORDER BY total DESC""", (like,))]
    return {"month": month, "income": round(inc, 2), "expense": round(exp, 2),
            "balance": round(inc - exp, 2), "by_category": by_cat}


# --- HTTP handler -----------------------------------------------------------
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # keep the background service quiet

    # helpers
    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def translate_path(self, path):
        # serve static files from ./static
        path = urlparse(path).path
        if path in ("/", ""):
            path = "/index.html"
        return os.path.join(STATIC_DIR, path.lstrip("/"))

    # routing
    def do_GET(self):
        p = urlparse(self.path)
        if not p.path.startswith("/api/"):
            return super().do_GET()
        q = parse_qs(p.query)
        conn = db()
        if p.path == "/api/health":
            return self._json({"ok": True, "db": DB_PATH})
        if p.path == "/api/bootstrap":
            cur = conn.execute("SELECT value FROM settings WHERE key='currency'").fetchone()
            return self._json({
                "currency": cur["value"] if cur else "LKR",
                "accounts": serialize_accounts(include_archived=True),
                "categories": [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY type, sort, name")],
                "today": date.today().isoformat(),
            })
        if p.path == "/api/summary":
            month = q.get("month", [date.today().strftime("%Y-%m")])[0]
            return self._json(month_summary(month))
        if p.path == "/api/transactions":
            month = q.get("month", [date.today().strftime("%Y-%m")])[0]
            rows = conn.execute(
                """SELECT t.*, a.name account_name, a.kind account_kind,
                          b.name to_account_name, c.name category_name, c.icon category_icon
                   FROM transactions t
                   JOIN accounts a ON a.id = t.account_id
                   LEFT JOIN accounts b ON b.id = t.to_account_id
                   LEFT JOIN categories c ON c.id = t.category_id
                   WHERE t.tx_date LIKE ? ORDER BY t.tx_date DESC, t.id DESC""",
                (month + "-%",)).fetchall()
            return self._json([dict(r) for r in rows])
        return self._json({"error": "not found"}, 404)

    def do_POST(self):
        p = urlparse(self.path).path
        d = self._body()
        conn = db()
        try:
            if p == "/api/transactions":
                conn.execute(
                    "INSERT INTO transactions(type,amount,tx_date,account_id,to_account_id,category_id,note) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (d["type"], float(d["amount"]), d["tx_date"], int(d["account_id"]),
                     d.get("to_account_id"), d.get("category_id"), d.get("note", "")))
                conn.commit()
                return self._json({"ok": True, "accounts": serialize_accounts(True)})
            if p == "/api/accounts":
                conn.execute(
                    "INSERT INTO accounts(name,kind,opening_balance,credit_limit,color,sort) VALUES(?,?,?,?,?,?)",
                    (d["name"].strip(), d["kind"], float(d.get("opening_balance") or 0),
                     float(d.get("credit_limit") or 0), d.get("color", "green"), int(d.get("sort") or 0)))
                conn.commit()
                return self._json({"ok": True, "accounts": serialize_accounts(True)})
            if p == "/api/categories":
                conn.execute("INSERT INTO categories(name,type,icon,sort) VALUES(?,?,?,?)",
                             (d["name"].strip(), d["type"], d.get("icon", "🏷️"), int(d.get("sort") or 99)))
                conn.commit()
                return self._json({"ok": True})
        except (KeyError, ValueError) as e:
            return self._json({"error": str(e)}, 400)
        except sqlite3.Error as e:
            return self._json({"error": str(e)}, 400)
        return self._json({"error": "not found"}, 404)

    def do_PUT(self):
        p = urlparse(self.path).path
        d = self._body()
        conn = db()
        m = re.match(r"^/api/(transactions|accounts|categories)/(\d+)$", p)
        if p == "/api/settings":
            conn.execute("INSERT INTO settings(key,value) VALUES('currency',?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (d.get("currency", "LKR"),))
            conn.commit()
            return self._json({"ok": True})
        if not m:
            return self._json({"error": "not found"}, 404)
        table, rid = m.group(1), int(m.group(2))
        try:
            if table == "transactions":
                to_acct = d.get("to_account_id")
                cat = d.get("category_id")
                conn.execute(
                    "UPDATE transactions SET type=?,amount=?,tx_date=?,account_id=?,to_account_id=?,category_id=?,note=? WHERE id=?",
                    (d["type"], float(d["amount"]), d["tx_date"], int(d["account_id"]),
                     int(to_acct) if to_acct is not None else None,
                     int(cat) if cat is not None else None,
                     d.get("note", ""), rid))
            elif table == "accounts":
                conn.execute(
                    "UPDATE accounts SET name=?,kind=?,opening_balance=?,credit_limit=?,color=?,archived=? WHERE id=?",
                    (d["name"].strip(), d["kind"], float(d.get("opening_balance") or 0),
                     float(d.get("credit_limit") or 0), d.get("color", "green"), int(d.get("archived") or 0), rid))
            else:
                conn.execute("UPDATE categories SET name=?,icon=? WHERE id=?",
                             (d["name"].strip(), d.get("icon", "🏷️"), rid))
            conn.commit()
            return self._json({"ok": True, "accounts": serialize_accounts(True)})
        except (KeyError, ValueError, TypeError) as e:
            return self._json({"error": str(e)}, 400)
        except sqlite3.Error as e:
            return self._json({"error": str(e)}, 400)

    def do_DELETE(self):
        p = urlparse(self.path).path
        conn = db()
        m = re.match(r"^/api/(transactions|accounts|categories)/(\d+)$", p)
        if not m:
            return self._json({"error": "not found"}, 404)
        table, rid = m.group(1), int(m.group(2))
        if table == "transactions":
            conn.execute("DELETE FROM transactions WHERE id=?", (rid,))
        elif table == "accounts":
            used = conn.execute("SELECT COUNT(*) c FROM transactions WHERE account_id=? OR to_account_id=?",
                                (rid, rid)).fetchone()["c"]
            if used:
                conn.execute("UPDATE accounts SET archived=1 WHERE id=?", (rid,))  # keep history intact
            else:
                conn.execute("DELETE FROM accounts WHERE id=?", (rid,))
        else:
            conn.execute("UPDATE transactions SET category_id=NULL WHERE category_id=?", (rid,))
            conn.execute("DELETE FROM categories WHERE id=?", (rid,))
        conn.commit()
        return self._json({"ok": True, "accounts": serialize_accounts(True)})


class ThreadingHTTPServer(HTTPServer):
    daemon_threads = True


def main():
    try:
        init_db()
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError as e:
        print(f"ChalkLedger could not start on port {PORT}: {e}\n"
              f"If another app uses this port, reinstall with a different one, e.g.\n"
              f"  CHALKLEDGER_PORT=9000 ./install.sh", flush=True)
        raise SystemExit(1)
    except Exception as e:  # make any crash visible in the launchd log
        import traceback
        traceback.print_exc()
        raise SystemExit(1)
    print(f"ChalkLedger running → http://localhost:{PORT}   (data: {DB_PATH})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
