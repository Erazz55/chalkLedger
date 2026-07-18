/**
 * ChalkLedger — vanilla JS frontend on Firebase Auth + Cloud Firestore.
 * No build step. Load as ES module from index.html.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  collection,
  onSnapshot,
  writeBatch,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig, isConfigPlaceholder } from "./firebase-config.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const DEFAULT_EXPENSE = [
  ["Clothes", "👕"], ["Eating Out", "🍴"], ["Entertainment", "🎬"],
  ["Fuel", "⛽"], ["General", "🏷️"], ["Gifts", "🎁"], ["Holidays", "🧳"],
  ["Kids", "🧒"], ["Shopping", "🛒"], ["Sports", "🏃"], ["Travel", "🚌"],
  ["Groceries", "🥕"], ["Bills & Utilities", "💡"], ["Health", "🩺"],
];
const DEFAULT_INCOME = [
  ["Salary", "💼"], ["Freelance", "🧑‍💻"], ["Interest", "🏦"], ["Other", "🪙"],
];

const state = {
  uid: null,
  currency: "LKR",
  month: new Date().toISOString().slice(0, 7),
  accountsRaw: [],      // from Firestore (no computed balances)
  categories: [],
  transactions: [],     // ALL transactions
  catType: "expense",
  view: "spending",
  ready: false,
  unsubs: [],
};

let app, auth, db;
let navBound = false;
let modalSaveHandler = null;

const fmt = (n) =>
  `${state.currency} ${Number(n).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function sameId(a, b) {
  if (a == null || b == null || b === "") return false;
  return String(a) === String(b);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m])
  );
}

function col(...parts) {
  return collection(db, "users", state.uid, ...parts);
}

function refDoc(...parts) {
  return doc(db, "users", state.uid, ...parts);
}

/* ── balance math (ledger-derived, never stored) ───────── */
function computeBalances(accountsRaw, transactions) {
  const kinds = Object.fromEntries(accountsRaw.map((a) => [a.id, a.kind]));
  const out = Object.fromEntries(
    accountsRaw.map((a) => [a.id, Number(a.openingBalance) || 0])
  );
  for (const t of transactions) {
    const a = t.accountId;
    const amt = Number(t.amount) || 0;
    if (!(a in out)) continue;
    if (t.type === "income") {
      out[a] += kinds[a] === "card" ? -amt : amt;
    } else if (t.type === "expense") {
      out[a] += kinds[a] === "card" ? amt : -amt;
    } else if (t.type === "transfer") {
      out[a] += kinds[a] === "card" ? amt : -amt;
      const b = t.toAccountId;
      if (b != null && b in out) {
        out[b] += kinds[b] === "card" ? -amt : amt;
      }
    }
  }
  return out;
}

function enrichedAccounts() {
  const bal = computeBalances(state.accountsRaw, state.transactions);
  return state.accountsRaw
    .slice()
    .sort((a, b) => (a.sort - b.sort) || String(a.id).localeCompare(String(b.id)))
    .map((a) => {
      const base = {
        id: a.id,
        name: a.name,
        kind: a.kind,
        opening_balance: Number(a.openingBalance) || 0,
        credit_limit: Number(a.creditLimit) || 0,
        archived: a.archived ? 1 : 0,
        sort: a.sort || 0,
      };
      const v = round2(bal[a.id] ?? base.opening_balance);
      if (a.kind === "card") {
        base.outstanding = v;
        base.available = round2(base.credit_limit - v);
      } else {
        base.balance = v;
      }
      return base;
    });
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function getAccounts() {
  return enrichedAccounts();
}

function monthSummary(month) {
  const txs = state.transactions.filter(
    (t) => t.txDate && t.txDate.startsWith(month)
  );
  let income = 0;
  let expense = 0;
  const byCatMap = new Map();
  for (const t of txs) {
    if (t.type === "income") {
      income += Number(t.amount) || 0;
      accumCat(byCatMap, t);
    } else if (t.type === "expense") {
      expense += Number(t.amount) || 0;
      accumCat(byCatMap, t);
    }
  }
  const by_category = [...byCatMap.values()].sort((a, b) => b.total - a.total);
  return {
    month,
    income: round2(income),
    expense: round2(expense),
    balance: round2(income - expense),
    by_category,
  };
}

function accumCat(map, t) {
  const key = `${t.categoryId || "none"}:${t.type}`;
  const cat = state.categories.find((c) => sameId(c.id, t.categoryId));
  if (!map.has(key)) {
    map.set(key, {
      id: cat?.id ?? null,
      name: cat?.name ?? null,
      icon: cat?.icon ?? null,
      type: t.type,
      total: 0,
    });
  }
  map.get(key).total += Number(t.amount) || 0;
}

function monthTransactions(month) {
  const acctMap = Object.fromEntries(state.accountsRaw.map((a) => [a.id, a]));
  const catMap = Object.fromEntries(state.categories.map((c) => [c.id, c]));
  return state.transactions
    .filter((t) => t.txDate && t.txDate.startsWith(month))
    .slice()
    .sort((a, b) => {
      if (a.txDate !== b.txDate) return a.txDate < b.txDate ? 1 : -1;
      return String(b.id).localeCompare(String(a.id));
    })
    .map((t) => {
      const from = acctMap[t.accountId];
      const to = t.toAccountId ? acctMap[t.toAccountId] : null;
      const cat = t.categoryId ? catMap[t.categoryId] : null;
      return {
        id: t.id,
        type: t.type,
        amount: Number(t.amount) || 0,
        tx_date: t.txDate,
        account_id: t.accountId,
        to_account_id: t.toAccountId ?? null,
        category_id: t.categoryId ?? null,
        note: t.note || "",
        account_name: from?.name || "?",
        to_account_name: to?.name || null,
        category_name: cat?.name || null,
        category_icon: cat?.icon || null,
      };
    });
}

/* ── auth + firestore boot ───────────────────────────── */
function initFirebase() {
  if (isConfigPlaceholder()) {
    showSetupNeeded();
    return false;
  }
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch (e) {
    // Fallback if persistence already initialized in this tab
    db = initializeFirestore(app);
  }
  return true;
}

function showSetupNeeded() {
  $("#authScreen").hidden = false;
  $("#appShell").hidden = true;
  $("#authHint").hidden = false;
  $("#authHint").textContent =
    "Firebase is not configured yet. Open SETUP.md, create a project, then paste your config into static/firebase-config.js.";
  $("#googleSignIn").disabled = true;
}

function showAuth() {
  $("#authScreen").hidden = false;
  $("#appShell").hidden = true;
  $("#authUser").textContent = "";
}

function showApp(user) {
  $("#authScreen").hidden = true;
  $("#appShell").hidden = false;
  $("#authUser").textContent = user.email || user.displayName || "";
  $("#signOutBtn").hidden = false;
}

async function signInGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  await signInWithPopup(auth, provider);
}

async function doSignOut() {
  tearDownListeners();
  state.uid = null;
  state.ready = false;
  await signOut(auth);
}

function tearDownListeners() {
  state.unsubs.forEach((u) => {
    try { u(); } catch (_) {}
  });
  state.unsubs = [];
}

async function ensureDefaults() {
  const settingsSnap = await getDoc(refDoc("settings", "app"));
  if (!settingsSnap.exists()) {
    await setDoc(refDoc("settings", "app"), { currency: "LKR" });
  }

  const catsSnap = await getDocs(col("categories"));
  if (catsSnap.empty) {
    const batch = writeBatch(db);
    DEFAULT_EXPENSE.forEach(([name, icon], i) => {
      batch.set(doc(col("categories")), { name, type: "expense", icon, sort: i });
    });
    DEFAULT_INCOME.forEach(([name, icon], i) => {
      batch.set(doc(col("categories")), { name, type: "income", icon, sort: i });
    });
    await batch.commit();
  }

  const acctsSnap = await getDocs(col("accounts"));
  if (acctsSnap.empty) {
    const batch = writeBatch(db);
    const defaults = [
      { name: "My Bank Account", kind: "bank", openingBalance: 0, creditLimit: 0, archived: false, sort: 0 },
      { name: "My Credit Card", kind: "card", openingBalance: 0, creditLimit: 100000, archived: false, sort: 1 },
      { name: "Cash in Hand", kind: "cash", openingBalance: 0, creditLimit: 0, archived: false, sort: 2 },
    ];
    defaults.forEach((d) => {
      batch.set(doc(col("accounts")), { ...d, createdAt: serverTimestamp() });
    });
    await batch.commit();
  }
}

function startListeners() {
  tearDownListeners();

  const mark = (key) => {
    got[key] = true;
    if (got.settings && got.accounts && got.categories && got.transactions) {
      resolveReady();
    }
  };
  const got = { settings: false, accounts: false, categories: false, transactions: false };
  let resolveReady = () => {};
  const readyPromise = new Promise((r) => { resolveReady = r; });

  state.unsubs.push(
    onSnapshot(
      refDoc("settings", "app"),
      (snap) => {
        const cur = snap.exists() ? snap.data().currency || "LKR" : "LKR";
        state.currency = cur;
        $("#currencyBadge").textContent = cur;
        $("#currencyInput").value = cur;
        mark("settings");
        if (state.ready) render();
      },
      (err) => {
        console.error(err);
        mark("settings");
      }
    )
  );

  state.unsubs.push(
    onSnapshot(
      col("accounts"),
      (snap) => {
        state.accountsRaw = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        mark("accounts");
        if (state.ready) render();
      },
      (err) => {
        console.error(err);
        mark("accounts");
      }
    )
  );

  state.unsubs.push(
    onSnapshot(
      col("categories"),
      (snap) => {
        state.categories = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
        mark("categories");
        if (state.ready) render();
      },
      (err) => {
        console.error(err);
        mark("categories");
      }
    )
  );

  state.unsubs.push(
    onSnapshot(
      col("transactions"),
      (snap) => {
        state.transactions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        mark("transactions");
        if (state.ready) render();
      },
      (err) => {
        console.error(err);
        mark("transactions");
      }
    )
  );

  return readyPromise;
}

async function onSignedIn(user) {
  state.uid = user.uid;
  showApp(user);
  await ensureDefaults();
  const readyPromise = startListeners();
  await Promise.race([
    readyPromise,
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  state.ready = true;
  if (!navBound) {
    bindNav();
    navBound = true;
  }
  render();
}

/* ── navigation / UI ─────────────────────────────────── */
function bindNav() {
  $$(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      state.view = t.dataset.view;
      $$(".tab").forEach((x) => x.classList.toggle("active", x === t));
      $$(".view").forEach((v) => (v.hidden = v.id !== `view-${state.view}`));
      render();
    })
  );
  $("#prevMonth").addEventListener("click", () => shiftMonth(-1));
  $("#nextMonth").addEventListener("click", () => shiftMonth(1));
  $$("[data-add]").forEach((b) =>
    b.addEventListener("click", () => openTxModal(b.dataset.add))
  );
  $("#addAccountBtn").addEventListener("click", () => openAccountModal());
  $("#accountsBack").addEventListener("click", () =>
    $(`.tab[data-view="spending"]`).click()
  );
  $("#addCategoryBtn").addEventListener("click", () => openCategoryModal());
  $$("#catSeg .seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      state.catType = b.dataset.cattype;
      $$("#catSeg .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      renderCategories();
    })
  );
  $("#modalClose").addEventListener("click", closeModal);
  $("#modalBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });
  $("#saveSettings").addEventListener("click", async () => {
    const currency = $("#currencyInput").value.trim() || "LKR";
    await setDoc(refDoc("settings", "app"), { currency }, { merge: true });
  });
  $("#importJsonBtn")?.addEventListener("click", () => $("#importJsonFile").click());
  $("#importJsonFile")?.addEventListener("change", onImportJsonFile);
  $("#exportJsonBtn")?.addEventListener("click", exportJson);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });
}

function shiftMonth(delta) {
  const [y, m] = state.month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  render();
}

function render() {
  if (!state.ready) return;
  const [y, m] = state.month.split("-").map(Number);
  $("#monthLabel").textContent = `${MONTHS[m - 1]} ${y}`;
  if (state.view === "spending") renderSpending();
  if (state.view === "transactions") renderTransactions();
  if (state.view === "accounts") renderAccounts();
  if (state.view === "categories") renderCategories();
}

function goToTransactions() {
  $(`.tab[data-view="transactions"]`).click();
}

function renderSpending() {
  const s = monthSummary(state.month);
  $("#sumIncome").textContent = fmt(s.income);
  $("#sumExpense").textContent = fmt(s.expense);
  $("#sumBalance").textContent = fmt(s.balance);

  const [y, m] = state.month.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const now = new Date();
  let pct = 100;
  if (now.getFullYear() === y && now.getMonth() + 1 === m) pct = (now.getDate() / days) * 100;
  else if (new Date(y, m - 1, 1) > now) pct = 0;
  $("#monthProgress").style.width = pct + "%";

  $$(".board-row[data-jump='transactions']").forEach((row) => {
    row.classList.add("jumpable");
    row.title = "View transactions";
    row.onclick = goToTransactions;
  });

  const chips = $("#acctChips");
  chips.innerHTML = "";
  getAccounts().filter((a) => !a.archived).forEach((a) => {
    const chip = document.createElement("div");
    chip.className = "acct-chip";
    chip.title = "Open Accounts tab";
    if (a.kind === "card") {
      const usedPct =
        a.credit_limit > 0
          ? Math.min(100, Math.max(0, (a.outstanding / a.credit_limit) * 100))
          : 0;
      chip.innerHTML = `
        <div class="chalk name"><span>${esc(a.name)}</span><span class="kind-tag">CARD</span></div>
        <div class="chalk amount ${a.available < 0 ? "red" : "yellow"}">${fmt(a.available)}</div>
        <div class="chalk sub">available · owe ${fmt(a.outstanding)} of ${fmt(a.credit_limit)}</div>
        <div class="limit-track"><div class="limit-fill" style="width:${usedPct}%"></div></div>`;
    } else {
      chip.innerHTML = `
        <div class="chalk name"><span>${esc(a.name)}</span><span class="kind-tag">${a.kind === "cash" ? "CASH" : "BANK"}</span></div>
        <div class="chalk amount ${a.balance < 0 ? "red" : "green"}">${fmt(a.balance)}</div>
        <div class="chalk sub">available balance</div>`;
    }
    chip.addEventListener("click", () => $(`.tab[data-view="accounts"]`).click());
    chips.appendChild(chip);
  });

  const bars = $("#catBars");
  bars.innerHTML = "";
  const rows = s.by_category.filter((c) => c.total > 0);
  $("#catBoardTitle").hidden = rows.length === 0;
  const max = Math.max(...rows.map((c) => c.total), 1);
  rows.forEach((c) => {
    const div = document.createElement("div");
    div.className = "cat-bar-row jumpable";
    div.title = "View transactions";
    div.innerHTML = `
      <span class="chalk">${c.icon || "🏷️"} ${esc(c.name || "Uncategorised")}</span>
      <div class="cat-track"><div class="cat-fill ${c.type}" style="width:${(c.total / max) * 100}%"></div></div>
      <span class="chalk amt ${c.type === "income" ? "green" : "red"}">${fmt(c.total)}</span>`;
    div.addEventListener("click", goToTransactions);
    bars.appendChild(div);
  });
}

function renderTransactions() {
  const txs = monthTransactions(state.month);
  const list = $("#txList");
  list.innerHTML = "";
  if (!txs.length) {
    list.innerHTML = `<div class="empty">No transactions in this month yet.<br>Add your first one from the Spending board.</div>`;
    return;
  }
  let lastDate = null;
  txs.forEach((t) => {
    if (t.tx_date !== lastDate) {
      lastDate = t.tx_date;
      const h = document.createElement("div");
      h.className = "date-head";
      h.textContent = new Date(t.tx_date + "T00:00").toLocaleDateString(undefined, {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
      list.appendChild(h);
    }
    const row = document.createElement("div");
    row.className = "row";
    const desc =
      t.type === "transfer"
        ? `${esc(t.account_name)} → ${esc(t.to_account_name || "?")}`
        : `${esc(t.account_name)}${t.note ? " · " + esc(t.note) : ""}`;
    const label =
      t.type === "transfer"
        ? t.to_account_name &&
          getAccounts().find((a) => sameId(a.id, t.to_account_id))?.kind === "card"
          ? "Card payment"
          : "Transfer"
        : t.category_name || "Uncategorised";
    const cls = t.type === "income" ? "pos" : t.type === "expense" ? "neg" : "";
    const sign = t.type === "income" ? "+" : t.type === "expense" ? "−" : "";
    row.innerHTML = `
      <span class="ic">${t.type === "transfer" ? "⇄" : t.category_icon || "🏷️"}</span>
      <div class="grow"><div class="title">${esc(label)}</div><div class="sub">${desc}</div></div>
      <span class="amount ${cls}">${sign}${fmt(t.amount)}</span>
      <div class="row-actions">
        <button class="icon-btn" title="Edit">✏️</button>
        <button class="icon-btn" title="Delete">🗑️</button>
      </div>`;
    row.querySelector('[title="Edit"]').addEventListener("click", () => openTxModal(t.type, t));
    row.querySelector('[title="Delete"]').addEventListener("click", async () => {
      if (!confirm("Delete this transaction?")) return;
      await deleteDoc(refDoc("transactions", t.id));
    });
    list.appendChild(row);
  });
}

function renderAccounts() {
  const list = $("#acctList");
  list.innerHTML = "";
  const visible = getAccounts().filter((a) => !a.archived);
  if (!visible.length) {
    list.innerHTML = `<div class="empty">No accounts yet. Add your bank accounts and credit cards to start tracking.</div>`;
    return;
  }
  visible.forEach((a) => {
    const row = document.createElement("div");
    row.className = "row";
    if (a.kind === "card") {
      row.innerHTML = `
        <span class="ic">💳</span>
        <div class="grow">
          <div class="title">${esc(a.name)}</div>
          <div class="sub">Credit card · limit ${fmt(a.credit_limit)} · outstanding ${fmt(a.outstanding)}</div>
        </div>
        <span class="amount card-avail">${fmt(a.available)} free</span>`;
    } else {
      row.innerHTML = `
        <span class="ic">${a.kind === "cash" ? "💵" : "🏦"}</span>
        <div class="grow">
          <div class="title">${esc(a.name)}</div>
          <div class="sub">${a.kind === "cash" ? "Cash" : "Bank account"}</div>
        </div>
        <span class="amount ${a.balance < 0 ? "neg" : "pos"}">${fmt(a.balance)}</span>`;
    }
    const actions = document.createElement("div");
    actions.className = "row-actions";
    actions.innerHTML = `<button class="icon-btn" title="Edit">✏️</button><button class="icon-btn" title="Delete">🗑️</button>`;
    actions.querySelector('[title="Edit"]').addEventListener("click", () => openAccountModal(a));
    actions.querySelector('[title="Delete"]').addEventListener("click", async () => {
      if (!confirm(`Remove "${a.name}"?`)) return;
      const used = state.transactions.some(
        (t) => sameId(t.accountId, a.id) || sameId(t.toAccountId, a.id)
      );
      if (used) {
        await updateDoc(refDoc("accounts", a.id), { archived: true });
      } else {
        await deleteDoc(refDoc("accounts", a.id));
      }
    });
    row.appendChild(actions);
    list.appendChild(row);
  });
}

function renderCategories() {
  const list = $("#catList");
  list.innerHTML = "";
  const cats = state.categories.filter((c) => c.type === state.catType);
  cats.forEach((c) => {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `
      <span class="ic">${c.icon}</span>
      <div class="grow"><div class="title">${esc(c.name)}</div></div>
      <div class="row-actions">
        <button class="icon-btn" title="Edit">✏️</button>
        <button class="icon-btn" title="Delete">🗑️</button>
      </div>`;
    row.querySelector('[title="Edit"]').addEventListener("click", () => openCategoryModal(c));
    row.querySelector('[title="Delete"]').addEventListener("click", async () => {
      if (
        !confirm(
          `Delete "${c.name}"? Transactions keep their history as Uncategorised.`
        )
      )
        return;
      const batch = writeBatch(db);
      state.transactions
        .filter((t) => sameId(t.categoryId, c.id))
        .forEach((t) => {
          batch.update(refDoc("transactions", t.id), { categoryId: null });
        });
      batch.delete(refDoc("categories", c.id));
      await batch.commit();
    });
    list.appendChild(row);
  });
}

/* ── modals ──────────────────────────────────────────── */
function openModal(title, bodyHTML, onSave) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHTML;
  modalSaveHandler = async () => {
    try {
      await onSave();
    } catch (err) {
      console.error(err);
      alert(err.message || String(err));
    }
  };
  $("#modalBackdrop").hidden = false;
  const first = $("#modalBody input, #modalBody select");
  if (first) first.focus();
}
function closeModal() {
  $("#modalBackdrop").hidden = true;
  modalSaveHandler = null;
}
document.addEventListener("click", (e) => {
  if (e.target.closest && e.target.closest("#modalSave") && modalSaveHandler)
    modalSaveHandler();
});

function accountOptions(selected, exclude) {
  return getAccounts()
    .filter((a) => !a.archived && !sameId(a.id, exclude))
    .map(
      (a) =>
        `<option value="${a.id}" ${sameId(a.id, selected) ? "selected" : ""}>${esc(a.name)} (${a.kind})</option>`
    )
    .join("");
}
function categoryOptions(type, selected) {
  return state.categories
    .filter((c) => c.type === type)
    .map(
      (c) =>
        `<option value="${c.id}" ${sameId(c.id, selected) ? "selected" : ""}>${c.icon} ${esc(c.name)}</option>`
    )
    .join("");
}

function openTxModal(type, tx = null) {
  const today = new Date().toISOString().slice(0, 10);
  const isTransfer = type === "transfer";
  const initialCatType = type === "income" ? "income" : "expense";
  const body = `
    <div class="type-toggle" id="txType">
      <button type="button" data-t="expense" class="${type === "expense" ? "active" : ""}">Expense</button>
      <button type="button" data-t="income" class="${type === "income" ? "active" : ""}">Income</button>
      <button type="button" data-t="transfer" class="${isTransfer ? "active" : ""}">Transfer</button>
    </div>
    <div class="form-grid-2">
      <div class="form-row"><label>Amount</label><input id="fAmount" type="number" min="0" step="0.01" value="${tx ? tx.amount : ""}" placeholder="0.00"></div>
      <div class="form-row"><label>Date</label><input id="fDate" type="date" value="${tx ? tx.tx_date : today}"></div>
    </div>
    <div class="form-row"><label id="fromLabel">${isTransfer ? "From account" : "Account / card"}</label>
      <select id="fAccount">${accountOptions(tx ? tx.account_id : undefined)}</select></div>
    <div class="form-row" id="toRow" ${isTransfer ? "" : "hidden"}><label>To account / card (card = payment)</label>
      <select id="fToAccount">${accountOptions(tx ? tx.to_account_id : undefined)}</select></div>
    <div class="form-row" id="catRow" ${isTransfer ? "hidden" : ""}><label>Category</label>
      <select id="fCategory">${categoryOptions(initialCatType, tx ? tx.category_id : undefined)}</select></div>
    <div class="form-row"><label>Note (optional)</label><input id="fNote" value="${tx ? esc(tx.note) : ""}" placeholder="e.g. groceries at Keells"></div>`;

  let current = type;
  openModal(tx ? "Edit transaction" : `Add ${type}`, body, async () => {
    const accountId = $("#fAccount").value;
    const toId = current === "transfer" ? $("#fToAccount").value : null;
    const catRaw = current !== "transfer" ? $("#fCategory").value : "";
    const payload = {
      type: current,
      amount: parseFloat($("#fAmount").value || "0"),
      txDate: $("#fDate").value,
      accountId,
      toAccountId: current === "transfer" && toId ? toId : null,
      categoryId: current !== "transfer" && catRaw ? catRaw : null,
      note: $("#fNote").value.trim(),
    };
    if (!payload.amount || payload.amount <= 0)
      return alert("Enter an amount greater than zero.");
    if (!payload.txDate) return alert("Pick a date.");
    if (!payload.accountId) return alert("Choose an account.");
    if (current === "transfer" && payload.accountId === payload.toAccountId)
      return alert("Choose two different accounts for a transfer.");

    if (tx) {
      await updateDoc(refDoc("transactions", tx.id), payload);
    } else {
      await addDoc(col("transactions"), {
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
    closeModal();
  });

  if (tx) {
    if (tx.account_id != null) $("#fAccount").value = String(tx.account_id);
    if (tx.to_account_id != null) $("#fToAccount").value = String(tx.to_account_id);
    if (!isTransfer && tx.category_id != null)
      $("#fCategory").value = String(tx.category_id);
  }

  $$("#txType button").forEach((b) =>
    b.addEventListener("click", () => {
      current = b.dataset.t;
      $$("#txType button").forEach((x) => x.classList.toggle("active", x === b));
      $("#toRow").hidden = current !== "transfer";
      $("#catRow").hidden = current === "transfer";
      $("#fromLabel").textContent =
        current === "transfer" ? "From account" : "Account / card";
      if (current !== "transfer") {
        const keep = tx && current === tx.type ? tx.category_id : undefined;
        $("#fCategory").innerHTML = categoryOptions(
          current === "income" ? "income" : "expense",
          keep
        );
        if (keep != null) $("#fCategory").value = String(keep);
      }
    })
  );
}

function openAccountModal(a = null) {
  const body = `
    <div class="form-row"><label>Name</label><input id="aName" value="${a ? esc(a.name) : ""}" placeholder="e.g. Commercial Bank – Savings"></div>
    <div class="form-row"><label>Type</label>
      <select id="aKind" ${a ? "disabled" : ""}>
        <option value="bank" ${a?.kind === "bank" ? "selected" : ""}>Bank account</option>
        <option value="card" ${a?.kind === "card" ? "selected" : ""}>Credit card</option>
        <option value="cash" ${a?.kind === "cash" ? "selected" : ""}>Cash</option>
      </select></div>
    <div class="form-grid-2">
      <div class="form-row"><label id="aOpenLabel">Opening balance</label>
        <input id="aOpening" type="number" step="0.01" value="${a ? a.opening_balance : 0}"></div>
      <div class="form-row" id="aLimitRow"><label>Credit limit</label>
        <input id="aLimit" type="number" step="0.01" min="0" value="${a ? a.credit_limit : 0}"></div>
    </div>`;
  openModal(a ? "Edit account" : "Add account", body, async () => {
    const kind = $("#aKind").value;
    const name = $("#aName").value.trim();
    if (!name) return alert("Give the account a name.");
    const payload = {
      name,
      kind,
      openingBalance: parseFloat($("#aOpening").value || "0"),
      creditLimit: kind === "card" ? parseFloat($("#aLimit").value || "0") : 0,
      archived: a ? !!a.archived : false,
      sort: a ? a.sort || 0 : getAccounts().length,
    };
    if (a) {
      await updateDoc(refDoc("accounts", a.id), payload);
    } else {
      await addDoc(col("accounts"), { ...payload, createdAt: serverTimestamp() });
    }
    closeModal();
  });
  const syncKind = () => {
    const isCard = $("#aKind").value === "card";
    $("#aLimitRow").style.visibility = isCard ? "visible" : "hidden";
    $("#aOpenLabel").textContent = isCard
      ? "Current outstanding (what you owe now)"
      : "Opening balance";
  };
  $("#aKind").addEventListener("change", syncKind);
  syncKind();
}

function openCategoryModal(c = null) {
  const body = `
    <div class="form-grid-2">
      <div class="form-row"><label>Icon (emoji)</label><input id="cIcon" maxlength="4" value="${c ? c.icon : "🏷️"}"></div>
      <div class="form-row"><label>Name</label><input id="cName" value="${c ? esc(c.name) : ""}" placeholder="e.g. Groceries"></div>
    </div>
    ${
      c
        ? ""
        : `<div class="form-row"><label>Type</label>
      <select id="cType"><option value="expense" ${state.catType === "expense" ? "selected" : ""}>Expense</option>
      <option value="income" ${state.catType === "income" ? "selected" : ""}>Income</option></select></div>`
    }`;
  openModal(c ? "Edit category" : "Add category", body, async () => {
    const name = $("#cName").value.trim();
    if (!name) return alert("Give the category a name.");
    const icon = $("#cIcon").value || "🏷️";
    if (c) {
      await updateDoc(refDoc("categories", c.id), { name, icon });
    } else {
      await addDoc(col("categories"), {
        name,
        icon,
        type: $("#cType").value,
        sort: 99,
      });
    }
    closeModal();
  });
}

/* ── import / export ─────────────────────────────────── */
function exportJson() {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    currency: state.currency,
    accounts: state.accountsRaw.map(({ id, ...rest }) => ({ id, ...rest })),
    categories: state.categories.map(({ id, ...rest }) => ({ id, ...rest })),
    transactions: state.transactions.map(({ id, ...rest }) => ({ id, ...rest })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `chalkledger-export-${state.month}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function onImportJsonFile(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (
    !confirm(
      "Import will write accounts, categories, and transactions into your Firestore user. Continue?"
    )
  )
    return;
  try {
    const data = JSON.parse(await file.text());
    await importLedgerJson(data);
    alert("Import complete. The dashboard will refresh via live listeners.");
  } catch (err) {
    console.error(err);
    alert("Import failed: " + (err.message || err));
  }
}

async function importLedgerJson(data) {
  if (!state.uid) throw new Error("Sign in first.");
  const currency = data.currency || data.settings?.currency || "LKR";
  await setDoc(refDoc("settings", "app"), { currency }, { merge: true });

  const idMap = { accounts: {}, categories: {} };

  // Categories first
  for (const c of data.categories || []) {
    const payload = {
      name: c.name,
      type: c.type,
      icon: c.icon || "🏷️",
      sort: c.sort ?? 0,
    };
    if (c.id != null && String(c.id).length > 0 && !/^\d+$/.test(String(c.id))) {
      // Prefer stable Firestore ids when present
      await setDoc(refDoc("categories", String(c.id)), payload, { merge: true });
      idMap.categories[String(c.id)] = String(c.id);
    } else {
      const ref = await addDoc(col("categories"), payload);
      if (c.id != null) idMap.categories[String(c.id)] = ref.id;
    }
  }

  for (const a of data.accounts || []) {
    const payload = {
      name: a.name,
      kind: a.kind,
      openingBalance: Number(a.openingBalance ?? a.opening_balance ?? 0),
      creditLimit: Number(a.creditLimit ?? a.credit_limit ?? 0),
      archived: !!(a.archived),
      sort: a.sort ?? 0,
      createdAt: serverTimestamp(),
    };
    if (a.id != null && String(a.id).length > 0 && !/^\d+$/.test(String(a.id))) {
      await setDoc(refDoc("accounts", String(a.id)), payload, { merge: true });
      idMap.accounts[String(a.id)] = String(a.id);
    } else {
      const ref = await addDoc(col("accounts"), payload);
      if (a.id != null) idMap.accounts[String(a.id)] = ref.id;
    }
  }

  for (const t of data.transactions || []) {
    const accountId =
      idMap.accounts[String(t.accountId ?? t.account_id)] ||
      String(t.accountId ?? t.account_id);
    const toRaw = t.toAccountId ?? t.to_account_id;
    const catRaw = t.categoryId ?? t.category_id;
    const payload = {
      type: t.type,
      amount: Number(t.amount) || 0,
      txDate: t.txDate || t.tx_date,
      accountId,
      toAccountId: toRaw == null || toRaw === ""
        ? null
        : idMap.accounts[String(toRaw)] || String(toRaw),
      categoryId: catRaw == null || catRaw === ""
        ? null
        : idMap.categories[String(catRaw)] || String(catRaw),
      note: t.note || "",
      createdAt: serverTimestamp(),
    };
    if (!payload.txDate) continue;
    await addDoc(col("transactions"), payload);
  }
}

/* ── boot ────────────────────────────────────────────── */
function boot() {
  $("#googleSignIn").addEventListener("click", async () => {
    try {
      await signInGoogle();
    } catch (err) {
      console.error(err);
      alert(err.message || String(err));
    }
  });
  $("#signOutBtn").addEventListener("click", () => doSignOut());

  if (!initFirebase()) return;

  onAuthStateChanged(auth, async (user) => {
    if (user) {
      try {
        await onSignedIn(user);
      } catch (err) {
        console.error(err);
        alert("Failed to load ledger: " + (err.message || err));
      }
    } else {
      tearDownListeners();
      state.uid = null;
      state.ready = false;
      showAuth();
    }
  });
}

boot();
