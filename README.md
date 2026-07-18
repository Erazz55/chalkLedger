# ChalkLedger 🖍️

A minimal personal income & expense tracker that runs entirely on your Mac —
no accounts, no cloud, no installs. Styled after the classic chalkboard
spending-tracker look: a dark chalk dashboard for the numbers, warm paper
lists for everything else.

**What it adds over the mobile app:** bank accounts, credit cards, and cash —
with a live view of the **available balance on every account** and the
**available credit on every card** (limit − outstanding), right on the
dashboard.

## Requirements

- macOS (tested on Apple Silicon MacBook Air) — uses the Python 3 that ships
  with macOS. Nothing to install.

## Quick start (try it once)

```bash
cd chalkledger
python3 server.py
```

Open **http://localhost:8323** in your browser. Press `Ctrl-C` to stop.

> First run of `python3` on a fresh Mac may prompt to install the Command
> Line Developer Tools — click Install once and you're done forever.

## Install as a background service (starts on power-on)

```bash
cd chalkledger
chmod +x install.sh uninstall.sh
./install.sh
```

That registers a `launchd` agent, so the tracker:
- starts automatically every time the Mac boots / you log in,
- restarts itself if it ever crashes,
- runs silently in the background — just keep `http://localhost:8323`
  bookmarked (or add it to your Dock via Safari → File → Add to Dock).

To stop and remove from startup: `./uninstall.sh` (your data is kept).

## Using it

| Tab | What it does |
|---|---|
| **Spending** | Chalkboard dashboard: month income / expense / balance, month-progress bar, every account & card with its available amount, and category breakdown bars. `+ Expense`, `+ Income`, `⇄ Transfer`. |
| **Transactions** | All entries for the month, grouped by day. Edit ✏️ / delete 🗑️ any entry — balances recalculate automatically. |
| **Accounts** | Add your real bank accounts, credit cards (with credit limit + current outstanding), and cash. |
| **Categories** | Expense / Income categories with emoji icons, same segmented layout as the reference app. |
| **Settings** | Currency symbol (default LKR). |

### How credit cards work

- Add the card with its **credit limit** and **what you currently owe**.
- Spending *from the card* increases the outstanding and reduces available credit.
- Paying the card = a **Transfer** from a bank account **to** the card —
  it lowers the bank balance and the card outstanding in one entry.

### Where your data lives

`~/Library/Application Support/ChalkLedger/ledger.db` — a single SQLite file.
Back it up by copying that file (it's also covered by Time Machine).
The server binds to `127.0.0.1` only, so nothing is reachable from outside
your Mac.

## Changing the port

```bash
CHALKLEDGER_PORT=9000 ./install.sh
```
