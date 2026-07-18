/* ChalkLedger front-end — vanilla JS, no build step. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  currency: "LKR",
  month: new Date().toISOString().slice(0, 7),   // YYYY-MM
  accounts: [],
  categories: [],
  catType: "expense",
  view: "spending",
};

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

const fmt = (n) =>
  `${state.currency} ${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const api = async (path, opts = {}) => {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json()).error || res.statusText);
  return res.json();
};

/* ── boot ─────────────────────────────────────────────── */
async function boot() {
  const b = await api("/api/bootstrap");
  state.currency = b.currency;
  state.accounts = b.accounts;
  state.categories = b.categories;
  $("#currencyBadge").textContent = state.currency;
  $("#currencyInput").value = state.currency;
  bindNav();
  render();
}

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
  $$("[data-add]").forEach((b) => b.addEventListener("click", () => openTxModal(b.dataset.add)));
  $("#addAccountBtn").addEventListener("click", () => openAccountModal());
  $("#accountsBack").addEventListener("click", () => $(`.tab[data-view="spending"]`).click());
  $("#addCategoryBtn").addEventListener("click", () => openCategoryModal());
  $$("#catSeg .seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      state.catType = b.dataset.cattype;
      $$("#catSeg .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      renderCategories();
    })
  );
  $("#modalClose").addEventListener("click", closeModal);
  $("#modalBackdrop").addEventListener("click", (e) => { if (e.target.id === "modalBackdrop") closeModal(); });
  $("#saveSettings").addEventListener("click", async () => {
    state.currency = $("#currencyInput").value.trim() || "LKR";
    await api("/api/settings", { method: "PUT", body: { currency: state.currency } });
    $("#currencyBadge").textContent = state.currency;
    render();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
}

function shiftMonth(delta) {
  const [y, m] = state.month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  render();
}

/* ── rendering ───────────────────────────────────────── */
async function render() {
  const [y, m] = state.month.split("-").map(Number);
  $("#monthLabel").textContent = `${MONTHS[m - 1]} ${y}`;
  if (state.view === "spending") await renderSpending();
  if (state.view === "transactions") await renderTransactions();
  if (state.view === "accounts") renderAccounts();
  if (state.view === "categories") renderCategories();
}

function goToTransactions() {
  $(`.tab[data-view="transactions"]`).click();
}

async function renderSpending() {
  const s = await api(`/api/summary?month=${state.month}`);
  $("#sumIncome").textContent = fmt(s.income);
  $("#sumExpense").textContent = fmt(s.expense);
  $("#sumBalance").textContent = fmt(s.balance);

  // month progress (how far through the month we are)
  const [y, m] = state.month.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const now = new Date();
  let pct = 100;
  if (now.getFullYear() === y && now.getMonth() + 1 === m) pct = (now.getDate() / days) * 100;
  else if (new Date(y, m - 1, 1) > now) pct = 0;
  $("#monthProgress").style.width = pct + "%";

  // Income / Expense summary → Transactions for this month
  $$(".board-row[data-jump='transactions']").forEach((row) => {
    row.classList.add("jumpable");
    row.title = "View transactions";
    row.onclick = goToTransactions;
  });

  // account chips
  const chips = $("#acctChips");
  chips.innerHTML = "";
  state.accounts.filter((a) => !a.archived).forEach((a) => {
    const chip = document.createElement("div");
    chip.className = "acct-chip";
    chip.title = "Open Accounts tab";
    if (a.kind === "card") {
      const usedPct = a.credit_limit > 0 ? Math.min(100, Math.max(0, (a.outstanding / a.credit_limit) * 100)) : 0;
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

  // category bars → Transactions for this month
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

async function renderTransactions() {
  const txs = await api(`/api/transactions?month=${state.month}`);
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
      h.textContent = new Date(t.tx_date + "T00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
      list.appendChild(h);
    }
    const row = document.createElement("div");
    row.className = "row";
    const desc =
      t.type === "transfer"
        ? `${esc(t.account_name)} → ${esc(t.to_account_name || "?")}`
        : `${esc(t.account_name)}${t.note ? " · " + esc(t.note) : ""}`;
    const label = t.type === "transfer"
      ? (t.to_account_name && state.accounts.find((a) => sameId(a.id, t.to_account_id))?.kind === "card" ? "Card payment" : "Transfer")
      : (t.category_name || "Uncategorised");
    const cls = t.type === "income" ? "pos" : t.type === "expense" ? "neg" : "";
    const sign = t.type === "income" ? "+" : t.type === "expense" ? "−" : "";
    row.innerHTML = `
      <span class="ic">${t.type === "transfer" ? "⇄" : (t.category_icon || "🏷️")}</span>
      <div class="grow"><div class="title">${esc(label)}</div><div class="sub">${desc}</div></div>
      <span class="amount ${cls}">${sign}${fmt(t.amount)}</span>
      <div class="row-actions">
        <button class="icon-btn" title="Edit">✏️</button>
        <button class="icon-btn" title="Delete">🗑️</button>
      </div>`;
    row.querySelector('[title="Edit"]').addEventListener("click", () => openTxModal(t.type, t));
    row.querySelector('[title="Delete"]').addEventListener("click", async () => {
      if (!confirm("Delete this transaction?")) return;
      const r = await api(`/api/transactions/${t.id}`, { method: "DELETE" });
      state.accounts = r.accounts;
      render();
    });
    list.appendChild(row);
  });
}

function renderAccounts() {
  const list = $("#acctList");
  list.innerHTML = "";
  const visible = state.accounts.filter((a) => !a.archived);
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
      const r = await api(`/api/accounts/${a.id}`, { method: "DELETE" });
      state.accounts = r.accounts;
      render();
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
      if (!confirm(`Delete "${c.name}"? Transactions keep their history as Uncategorised.`)) return;
      await api(`/api/categories/${c.id}`, { method: "DELETE" });
      state.categories = state.categories.filter((x) => x.id !== c.id);
      renderCategories();
    });
    list.appendChild(row);
  });
}

/* ── modals ──────────────────────────────────────────── */
let modalSaveHandler = null;

function openModal(title, bodyHTML, onSave) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHTML;
  // Wrap so async failures surface instead of a silent no-op Save
  modalSaveHandler = async () => {
    try {
      await onSave();
    } catch (err) {
      alert(err.message || String(err));
    }
  };
  $("#modalBackdrop").hidden = false;
  const first = $("#modalBody input, #modalBody select");
  if (first) first.focus();
}
function closeModal() { $("#modalBackdrop").hidden = true; modalSaveHandler = null; }
document.addEventListener("click", (e) => {
  if (e.target.closest && e.target.closest("#modalSave") && modalSaveHandler) modalSaveHandler();
});

/** Compare option / row ids whether they arrived as numbers or strings. */
function sameId(a, b) {
  if (a == null || b == null || b === "") return false;
  return Number(a) === Number(b);
}

function accountOptions(selected, exclude) {
  return state.accounts
    .filter((a) => !a.archived && !sameId(a.id, exclude))
    .map((a) => `<option value="${a.id}" ${sameId(a.id, selected) ? "selected" : ""}>${esc(a.name)} (${a.kind})</option>`)
    .join("");
}
function categoryOptions(type, selected) {
  return state.categories
    .filter((c) => c.type === type)
    .map((c) => `<option value="${c.id}" ${sameId(c.id, selected) ? "selected" : ""}>${c.icon} ${esc(c.name)}</option>`)
    .join("");
}

function openTxModal(type, tx = null) {
  const today = new Date().toISOString().slice(0, 10);
  const isTransfer = type === "transfer";
  // Income edits must load the income category list (not expense)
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
    const accountId = parseInt($("#fAccount").value, 10);
    const toId = current === "transfer" ? parseInt($("#fToAccount").value, 10) : null;
    const catRaw = current !== "transfer" ? $("#fCategory").value : "";
    const categoryId = catRaw === "" ? null : parseInt(catRaw, 10);
    const payload = {
      type: current,
      amount: parseFloat($("#fAmount").value || "0"),
      tx_date: $("#fDate").value,
      account_id: accountId,
      to_account_id: Number.isFinite(toId) ? toId : null,
      category_id: Number.isFinite(categoryId) ? categoryId : null,
      note: $("#fNote").value.trim(),
    };
    if (!payload.amount || payload.amount <= 0) return alert("Enter an amount greater than zero.");
    if (!payload.tx_date) return alert("Pick a date.");
    if (!Number.isFinite(payload.account_id)) return alert("Choose an account.");
    if (current === "transfer" && payload.account_id === payload.to_account_id)
      return alert("Choose two different accounts for a transfer.");
    const r = tx
      ? await api(`/api/transactions/${tx.id}`, { method: "PUT", body: payload })
      : await api("/api/transactions", { method: "POST", body: payload });
    state.accounts = r.accounts;
    closeModal();
    await render();
  });

  // Force <select> values after insert so number/string id mismatches still pre-fill
  if (tx) {
    if (tx.account_id != null) $("#fAccount").value = String(tx.account_id);
    if (tx.to_account_id != null) $("#fToAccount").value = String(tx.to_account_id);
    if (!isTransfer && tx.category_id != null) $("#fCategory").value = String(tx.category_id);
  }

  $$("#txType button").forEach((b) =>
    b.addEventListener("click", () => {
      current = b.dataset.t;
      $$("#txType button").forEach((x) => x.classList.toggle("active", x === b));
      $("#toRow").hidden = current !== "transfer";
      $("#catRow").hidden = current === "transfer";
      $("#fromLabel").textContent = current === "transfer" ? "From account" : "Account / card";
      if (current !== "transfer") {
        const keep = tx && current === tx.type ? tx.category_id : undefined;
        $("#fCategory").innerHTML = categoryOptions(current === "income" ? "income" : "expense", keep);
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
    const payload = {
      name: $("#aName").value.trim(),
      kind,
      opening_balance: parseFloat($("#aOpening").value || "0"),
      credit_limit: kind === "card" ? parseFloat($("#aLimit").value || "0") : 0,
      archived: a ? a.archived : 0,
    };
    if (!payload.name) return alert("Give the account a name.");
    const r = a
      ? await api(`/api/accounts/${a.id}`, { method: "PUT", body: payload })
      : await api("/api/accounts", { method: "POST", body: payload });
    state.accounts = r.accounts;
    closeModal();
    render();
  });
  const syncKind = () => {
    const isCard = $("#aKind").value === "card";
    $("#aLimitRow").style.visibility = isCard ? "visible" : "hidden";
    $("#aOpenLabel").textContent = isCard ? "Current outstanding (what you owe now)" : "Opening balance";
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
    ${c ? "" : `<div class="form-row"><label>Type</label>
      <select id="cType"><option value="expense" ${state.catType === "expense" ? "selected" : ""}>Expense</option>
      <option value="income" ${state.catType === "income" ? "selected" : ""}>Income</option></select></div>`}`;
  openModal(c ? "Edit category" : "Add category", body, async () => {
    const name = $("#cName").value.trim();
    if (!name) return alert("Give the category a name.");
    if (c) {
      await api(`/api/categories/${c.id}`, { method: "PUT", body: { name, icon: $("#cIcon").value || "🏷️" } });
      Object.assign(state.categories.find((x) => x.id === c.id), { name, icon: $("#cIcon").value || "🏷️" });
    } else {
      await api("/api/categories", { method: "POST", body: { name, icon: $("#cIcon").value || "🏷️", type: $("#cType").value } });
      const b = await api("/api/bootstrap");
      state.categories = b.categories;
    }
    closeModal();
    renderCategories();
  });
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

boot();
