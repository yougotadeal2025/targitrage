// Profit phone app: dashboard, products, orders and receipts, synced with the Profit
// extension through a hidden app folder in your Google Drive. Same profit math as the extension
// (sales.js), so the numbers match.
const $ = (id) => document.getElementById(id);
const S = self.SalesLib;
const MARKETS = { amazon: "Amazon", walmart: "Walmart", ebay: "eBay" };
const PAGE = 100;
const r2 = (n) => Math.round(n * 100) / 100;
const money = (n) => (n == null || !Number.isFinite(Number(n)) ? "—" : (n < 0 ? "-$" : "$") + Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (n) => (n == null || !Number.isFinite(n) ? "—" : (n * 100).toFixed(1) + "%");
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
};
const norm = (x) => String(x ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const words = (q) => norm(q).split(" ").filter(Boolean);
const hayMatch = (hay, ws) => ws.every((w) => hay.includes(w) || (w.length > 3 && w.endsWith("s") && hay.includes(w.slice(0, -1))));
function toast(msg, ms = 3500) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => (t.hidden = true), ms);
}

// ---------- local storage (IndexedDB: the data can be several MB) ----------
const DB = (() => {
  let db;
  const open = () =>
    db ||
    (db = new Promise((ok, bad) => {
      const r = indexedDB.open("profit-phone", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => bad(r.error);
    }));
  const tx = async (mode, f) => {
    const d = await open();
    return new Promise((ok, bad) => {
      const t = d.transaction("kv", mode);
      const req = f(t.objectStore("kv"));
      t.oncomplete = () => ok(req?.result);
      t.onerror = () => bad(t.error);
    });
  };
  return { get: (k) => tx("readonly", (s) => s.get(k)), set: (k, v) => tx("readwrite", (s) => s.put(v, k)), del: (k) => tx("readwrite", (s) => s.delete(k)) };
})();
const prefs = (() => {
  let p = {};
  try {
    p = JSON.parse(localStorage.getItem("profitPrefs")) || {};
  } catch {}
  // same web address as the Profit phone app: reuse its Google client ID
  if (!p.clientId)
    try {
      p.clientId = JSON.parse(localStorage.getItem("ttPrefs"))?.clientId || undefined;
    } catch {}
  return { get: (k, d) => (p[k] ?? d), set: (k, v) => ((p[k] = v), localStorage.setItem("profitPrefs", JSON.stringify(p))) };
})();

// ---------- data ----------
let raw = { live: {}, stock: {}, orders: {}, sales: {}, salesLabels: {}, salesTracking: {}, salesFiles: [], salesCfg: {} };
let dataVer = 0, // bumps on any change (caches key on it)
  editVer = 0; // bumps on edits made on this phone (sync checks it)
async function loadLocal() {
  const d = await DB.get("data");
  if (d) raw = { ...raw, ...d };
  dataVer++;
}
async function saveLocal(fromSync) {
  await DB.set("data", raw);
  dataVer++;
  if (!fromSync) {
    editVer++;
    prefs.set("pending", (prefs.get("pending", 0) || 0) + 1);
    scheduleSync();
  }
  render();
}
function cfgOf() {
  const c = raw.salesCfg || {};
  return {
    target: 22, basis: "roi", fixed: 0, useEff: true, skuLinks: {}, costOverride: {}, mappings: {}, unsellable: {},
    ...c,
    fee: { amazon: 15, walmart: 15, ebay: 13.6, ...(c.fee || {}) },
    orderFee: { amazon: 0, walmart: 0, ebay: 0.4, ...(c.orderFee || {}) },
    range: prefs.get("range", "month"), // the phone keeps its own date choice
  };
}

// ---------- year ----------
// The year picked at the top: sales and profit everywhere show only that year. This year unless changed.
const pickedYear = () => String(prefs.get("year") || new Date().getFullYear());
const inYear = (date, y = pickedYear()) => y === "all" || (date || "").startsWith(y);
function fillYears() {
  const sel = $("yearPick");
  const years = new Set([String(new Date().getFullYear()), pickedYear()]);
  for (const l of Object.values(raw.sales)) if (l.date) years.add(l.date.slice(0, 4));
  years.delete("all");
  sel.replaceChildren(...[...years].sort().reverse().map((y) => new Option(y, y)), new Option("All years", "all"));
  sel.value = pickedYear();
  sel.onchange = () => {
    prefs.set("year", sel.value);
    if (/^[myd]:/.test(prefs.get("range", "month"))) prefs.set("range", "all");
    prefs.set("card", "");
    rangeFillVer = -1;
    pageNo = 0;
    render();
  };
}

const allName = () => (pickedYear() === "all" ? "All time" : "All of " + pickedYear());

// ---------- dates ----------
function rangeOf(r) {
  const now = new Date(),
    day = (n) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  if (r?.startsWith("d:")) return [r.slice(2), r.slice(2), r.slice(2)];
  if (r === "yesterday") return [day(1), day(1), "yesterday"];
  if (r === "today") return [day(0), day(0), "today"];
  if (r === "7") return [day(6), day(0), "last 7 days"];
  if (r === "30") return [day(29), day(0), "last 30 days"];
  if (r === "month") return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), day(0), "this month"];
  if (r === "lastmonth") return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0)), "last month"];
  let m = /^m:(\d{4})-(\d{2})$/.exec(r || "");
  if (m) return [ymd(new Date(+m[1], +m[2] - 1, 1)), ymd(new Date(+m[1], +m[2], 0)), new Date(+m[1], +m[2] - 1, 15).toLocaleString([], { month: "long", year: "numeric" })];
  m = /^y:(\d{4})$/.exec(r || "");
  if (m) return [m[1] + "-01-01", m[1] + "-12-31", m[1]];
  return ["", "9999", pickedYear() === "all" ? "all time" : "in " + pickedYear()];
}
let rangeFillVer = -1;
function fillRange() {
  const sel = $("range");
  if (rangeFillVer === dataVer && sel.options.length) return (sel.value = prefs.get("range", "month"));
  rangeFillVer = dataVer;
  const months = [...new Set(Object.values(raw.sales).map((l) => (l.date || "").slice(0, 7)).filter((x) => x.length === 7 && inYear(x)))].sort().reverse();
  sel.replaceChildren(
    ...[["today", "Today"], ["yesterday", "Yesterday"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["month", "This month"], ["lastmonth", "Last month"], ["all", allName()]].map(([v, t]) => new Option(t, v)),
    ...(months.length ? [el("optgroup", { label: "Pick a month" }, months.map((mo) => new Option(new Date(mo + "-15T12:00:00").toLocaleString([], { month: "long", year: "numeric" }), "m:" + mo)))] : []),
    ...(months.length ? [el("optgroup", { label: "Pick a year" }, [...new Set(months.map((x) => x.slice(0, 4)))].map((y) => new Option(y, "y:" + y)))] : []),
  );
  sel.value = prefs.get("range", "month");
  if (!sel.value) sel.value = "month";
}
$("range").onchange = () => {
  prefs.set("range", $("range").value);
  pageNo = 0;
  render();
};

// ---------- ledger (cached until data or settings change) ----------
const ledgerCache = new Map();
function ledgerFor(range, everyYear) {
  const cfg = { ...cfgOf(), range };
  const year = everyYear ? "all" : pickedYear();
  const key = dataVer + "|" + range + "|" + year + "|" + JSON.stringify(raw.salesCfg || {});
  if (ledgerCache.has(key)) return ledgerCache.get(key);
  if (ledgerCache.size > 40) ledgerCache.clear();
  const all = allLines();
  const [from, to] = rangeOf(range);
  const lines = range === "all" && year === "all" ? all : all.filter((l) => (range === "all" || (l.date && l.date >= from && l.date <= to)) && inYear(l.date, year));
  const L = S.buildLedger({ orders: raw.orders, sales: lines, labels: self.VeeqoLib.withLabelCosts({ orders: raw.live }, Object.values(raw.sales), raw.salesLabels, S), cfg, history: all });
  // what's left in stock counts every sale, whatever year or days are shown
  if (!(range === "all" && year === "all")) {
    const left = new Map(ledgerFor("all", true).rows.map((r) => [r.sku, r.left]));
    for (const r of L.rows) if (left.has(r.sku)) r.left = left.get(r.sku);
  }
  ledgerCache.set(key, L);
  return L;
}
// report lines, plus Veeqo orders no report has yet (estimates), exactly as on the computer
let linesVer = -1,
  linesCache = [];
function allLines() {
  if (linesVer === dataVer) return linesCache;
  linesVer = dataVer;
  const report = Object.values(raw.sales);
  let avg = null;
  if (Object.keys(raw.live || {}).length && report.length)
    avg = new Map(S.buildLedger({ orders: raw.orders, sales: report, labels: self.VeeqoLib.withLabelCosts({ orders: raw.live }, report, raw.salesLabels, S), cfg: cfgOf(), history: report }).rows.filter((r) => r.shipAvg != null).map((r) => [r.sku, r.shipAvg]));
  return (linesCache = report.concat(self.VeeqoLib.liveLines({ orders: raw.live }, report, avg, S, new Date(), cfgOf().skuLinks || {})));
}

// ---------- views ----------
let view = "dash",
  pageNo = 0,
  query = { sales: "", items: "", receipts: "", stock: "" };
for (const b of document.querySelectorAll("#tabs button"))
  b.onclick = () => {
    view = b.dataset.v;
    pageNo = 0;
    for (const x of document.querySelectorAll("#tabs button")) x.classList.toggle("on", x === b);
    render();
    scrollTo(0, 0);
  };
function render() {
  syncTabs();
  fillYears();
  fillRange();
  $("range").hidden = !["sales", "items"].includes(view);
  paintSync();
  const v = $("view");
  v.replaceChildren();
  if (!Object.keys(raw.orders).length && !Object.keys(raw.sales).length && view !== "add") v.append(emptyState());
  else ({ dash: viewDash, sales: viewSales, items: viewItems, stock: viewStock, receipts: viewReceipts, add: viewAdd })[view](v);
}
function emptyState() {
  return el(
    "div",
    { className: "card" },
    el("h3", { textContent: "Nothing here yet" }),
    el("p", { className: "muted", textContent: prefs.get("clientId") ? "Tap the sync button at the top to bring in your receipts and sales from the extension." : "Set up sync first: you'll need the Google client ID from the setup guide." }),
    el("button", { className: "primary", textContent: linked() || prefs.get("clientId") ? "Sync now" : "Set up sync", onclick: () => (linked() || prefs.get("clientId") ? syncNow(true) : openSettings()) }),
  );
}
function searchBox(name, placeholder) {
  const i = el("input", { type: "search", placeholder, value: query[name] });
  let t;
  i.oninput = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      query[name] = i.value;
      pageNo = 0;
      render();
      const n = document.querySelector("#view input[type=search]");
      if (n) (n.focus(), n.setSelectionRange(n.value.length, n.value.length));
    }, 300);
  };
  return el("div", { className: "search" }, i);
}
function pager(total, noun, bottom) {
  if (total <= PAGE) return bottom ? "" : el("div", { className: "muted small", textContent: `${total.toLocaleString()} ${total === 1 ? noun.slice(0, -1) : noun}` });
  const last = Math.ceil(total / PAGE) - 1;
  const go = (n) => () => ((pageNo = Math.max(0, Math.min(last, n))), render(), scrollTo(0, 0));
  return el("div", { className: "pager" }, el("button", { textContent: "‹ Prev", disabled: pageNo === 0, onclick: go(pageNo - 1) }), el("span", { textContent: `${(pageNo * PAGE + 1).toLocaleString()}–${Math.min(total, pageNo * PAGE + PAGE).toLocaleString()} of ${total.toLocaleString()}` }), el("button", { textContent: "Next ›", disabled: pageNo === last, onclick: go(pageNo + 1) }));
}
const card = (n, l, cls = "") => el("div", { className: "card " + cls }, el("div", { className: "n", textContent: n }), el("div", { className: "l", textContent: l }));

// Dashboard: the same four cards, chart and top products as the computer
const PERIODS = [["today", "Today", "#2457b8"], ["yesterday", "Yesterday", "#1d6f78"], ["month", "Month to date", "#4b4aa8"], ["lastmonth", "Last month", "#46536e"]];
function totalsOf(list) {
  const t = { profit: 0, sales: 0, refunds: 0, costs: 0, cogs: 0, units: 0, noCost: 0, noCostSales: 0 };
  // a refund or fee credit for a sale that is left out (no cost) is left out with it
  const leftOut = new Set(ledgerFor("all", true).orders.filter((o) => o.missingCost && !o.charges).map((o) => o.key));
  for (const o of list) {
    const sale = o.items.some((i) => i.kind === "sale");
    if (!sale && !o.charges && leftOut.has(o.key)) continue;
    if (o.missingCost) {
      if (sale) ((t.noCost += 1), (t.noCostSales += o.sale + o.shipCharged));
      continue;
    }
    if (sale) t.units += o.items.reduce((n, i) => n + (i.kind === "sale" ? i.qty || 0 : 0), 0);
    t.sales += o.sale + o.shipCharged + (o.refunded || 0);
    t.refunds += o.refunded || 0;
    t.costs += o.fees + o.shipping + o.other;
    t.cogs += o.cogs;
    t.profit += o.profit || 0;
  }
  return t;
}
const signed = (n) => money(n ? -n : 0);
function viewDash(v) {
  const data = PERIODS.map(([r, name, color]) => ({ r, name, color, t: totalsOf(ledgerFor(r).orders) }));
  const pick = prefs.get("card") || (data.find((d) => d.r === "month" && d.t.units) || data[2]).r;
  const reportDate = Object.values(raw.sales).map((l) => l.date).filter(Boolean).sort().at(-1);
  v.append(el("p", { className: "muted small", textContent: reportDate ? `Sales reports through ${reportDate}. Newer Veeqo orders are estimates.` : "No sales reports yet." }));
  const cards = el("div", { className: "pCards" });
  for (const d of data) {
    const t = d.t;
    cards.append(
      el("button", { className: "pCard" + (pick === d.r ? " on" : ""), onclick: () => (prefs.set("card", d.r), render()) },
        el("span", { className: "pHead", textContent: d.name, style: "background:" + d.color }),
        el("span", { className: "big " + (t.profit < 0 ? "neg" : "pos"), textContent: money(t.profit) }),
        el("span", { className: "muted small", textContent: `${t.units} units · sales ${money(t.sales)}` })),
    );
  }
  const sel = data.find((d) => d.r === pick) || data[3];
  const t = sel.t;
  const kv = el("table", { className: "kv" });
  const row = (a, b, cls) => kv.append(el("tr", { className: cls || "" }, el("td", { textContent: a }), el("td", { textContent: b })));
  row("Sales", money(t.sales));
  row("Cost of goods", signed(t.cogs), "sub");
  row("Fees + labels", signed(t.costs), "sub");
  row("Refunds", signed(t.refunds), "sub");
  row("Net profit", money(t.profit), "tot");
  row("ROI", t.cogs > 0 ? pct(t.profit / t.cogs) : "—");
  if (t.noCost) row(`${t.noCost} orders without a cost`, money(t.noCostSales) + " left out", "sub");
  v.append(cards, el("div", { className: "card" }, el("h3", { textContent: sel.name }), kv));

  const today = ymd(new Date());
  const lastDate = allLines().map((l) => l.date).filter((d) => d && inYear(d)).sort().at(-1) || "";
  const end = lastDate && lastDate < ymd(new Date(Date.now() - 13 * 864e5)) ? lastDate : today;
  const base = new Date(end + "T12:00:00");
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(ymd(new Date(base.getFullYear(), base.getMonth(), base.getDate() - i)));
  const vals = days.map((d) => totalsOf(ledgerFor("d:" + d).orders).profit);
  const max = Math.max(1, ...vals.map(Math.abs));
  const bars = el("div", { className: "bars" });
  days.forEach((d, i) => {
    const bar = el("i", { className: vals[i] < 0 ? "lossbar" : "" });
    bar.style.height = Math.round((90 * Math.abs(vals[i])) / max) + "px";
    bars.append(el("button", { title: `${d}: ${money(vals[i])}`, onclick: () => toast(`${d}: ${money(vals[i])}`) }, bar, el("span", { textContent: String(+d.slice(8)) })));
  });
  v.append(el("h2", { textContent: "Net profit, 14 days" }), el("div", { className: "card" }, bars));

  const top = ledgerFor(sel.r).rows.filter((r) => r.soldTotal > 0).sort((a, b) => (b.totalProfit ?? -1e12) - (a.totalProfit ?? -1e12)).slice(0, 8);
  if (top.length)
    v.append(el("h2", { textContent: "Top products, " + sel.name.toLowerCase() }), el("div", { className: "list" }, top.map((r) =>
      el("div", { className: "row" + (r.cost == null ? " nocost" : ""), onclick: () => openItem(r.sku) },
        el("div", { className: "t", textContent: r.title || r.sku }),
        el("div", { className: "v " + (r.totalProfit < 0 ? "neg" : "pos"), textContent: r.totalProfit == null ? "no cost" : money(r.totalProfit) }),
        el("div", { className: "s", textContent: `sold ${r.soldTotal}` })))));

  v.append(el("h2", { textContent: "By month" }));
  const months = [...new Set(allLines().map((l) => (l.date || "").slice(0, 7)).filter((m) => m.length === 7 && inYear(m)))].sort().reverse().slice(0, 12);
  v.append(el("div", { className: "list" }, months.map((m) => {
    const x = totalsOf(ledgerFor("m:" + m).orders);
    return el("div", { className: "row", onclick: () => (prefs.set("range", "m:" + m), (view = "sales"), render()) },
      el("div", { className: "t", textContent: new Date(m + "-15T12:00:00").toLocaleString([], { month: "short", year: "numeric" }) }),
      el("div", { className: "v " + (x.profit < 0 ? "neg" : "pos"), textContent: money(x.profit) }),
      el("div", { className: "s", textContent: `${x.units} units · sales ${money(x.sales)}${x.noCost ? ` · ${x.noCost} missing cost` : ""}` }));
  })));
}
function syncTabs() {
  for (const x of document.querySelectorAll("#tabs button")) x.classList.toggle("on", x.dataset.v === view);
}

// Sales: orders for the picked dates (search looks at all dates), 100 per page
const hayCache = new WeakMap();
function orderHay(o) {
  let h = hayCache.get(o);
  if (!h) hayCache.set(o, (h = norm(o.orderId + " " + o.market + " " + o.items.map((i) => i.sku + " " + i.title + " " + (i.reason || "")).join(" "))));
  return h;
}
function viewSales(v) {
  v.append(searchBox("sales", "Search item, SKU or order #"));
  const q = query.sales.trim();
  const L = ledgerFor(q ? "all" : prefs.get("range", "month"));
  const ws = words(q);
  const list = L.orders.filter((o) => !o.charges && (!q || hayMatch(orderHay(o), ws)));
  if (q) {
    const units = list.reduce((n, o) => n + o.items.filter((i) => i.kind === "sale").reduce((m, i) => m + (i.qty || 0), 0), 0);
    v.append(el("p", { className: "muted small", textContent: `All dates: ${list.filter((o) => o.items.some((i) => i.kind === "sale")).length} orders, ${units} units, profit ${money(list.reduce((n, o) => n + (o.profit || 0), 0))}` }));
  }
  v.append(pager(list.length, "orders"));
  const box = el("div", { className: "list" });
  let last = null;
  for (const o of list.slice(pageNo * PAGE, pageNo * PAGE + PAGE)) {
    if (o.date !== last) ((last = o.date), box.append(el("div", { className: "day", textContent: o.date || "No date" })));
    const sale = o.items.find((i) => i.kind === "sale") || o.items[0];
    const units = o.pending ? o.items.reduce((n, i) => n + i.qty, 0) : o.units;
    const refund = o.items.some((i) => i.kind === "refund");
    box.append(
      el(
        "div",
        { className: "row " + (o.missingCost ? "nocost" : o.profit < 0 ? "loss" : ""), onclick: () => openOrder(o) },
        el("div", { className: "t", textContent: (units > 1 ? units + "× " : "") + (sale?.title || sale?.sku || o.orderId) }),
        el("div", { className: "v " + (o.profit == null ? "" : o.profit < 0 ? "neg" : "pos"), textContent: o.pending ? "pending" : o.profit == null ? "no cost" : money(o.profit) }),
        el("div", { className: "s", textContent: `${MARKETS[o.market] || o.market} · ${money(o.pending ? o.amount : o.sale + o.shipCharged)}${o.pending ? " · awaiting payment, not counted" : ""}${refund ? " · refunded" : ""}${o.from ? ` · ${o.from.slice(0, 4)} order (${o.from})` + (o.paid ? `, paid ${o.paid}` : ", not in a report yet") : ""}` }),
        el("div", { className: "v2 muted", textContent: o.roi != null ? pct(o.roi) + " ROI" : "" }),
      ),
    );
  }
  v.append(box, pager(list.length, "orders", true));
}
function openOrder(o) {
  if (o.pending)
    return openSheet(
      el("h3", { textContent: `${MARKETS[o.market] || o.market} ${o.orderId}` }),
      el("p", { className: "muted", textContent: `Pending: awaiting payment. ${money(o.amount)}, not counted in sales or profit until it's paid.` }),
      ...o.items.map((i) => el("p", { textContent: `${i.qty}× ${i.title || i.sku}` })),
    );
  const t = el("table", { className: "kv" });
  const row = (a, b, cls) => t.append(el("tr", { className: cls || "" }, el("td", { textContent: a }), el("td", { textContent: b })));
  for (const it of o.items) row((it.kind === "refund" ? "↩ refund " : it.kind === "sale" ? `${it.qty}× ` : "fee: ") + (it.title || it.sku), money((it.sale || 0) + (it.shipCharged || 0)), it.kind === "refund" ? "sub" : "");
  row("Fees", "−" + money(o.fees).replace("-", ""), "sub");
  row("Your shipping", o.noShipInfo ? "no label" : "−" + money(o.shipping).replace("-", ""), "sub");
  row("Cost of goods", o.missingCost ? "missing" : "−" + money(o.cogs).replace("-", ""), "sub");
  row("Profit", o.profit == null ? "—" : money(o.profit), "tot");
  const sku = o.items.find((i) => i.kind === "sale")?.sku;
  openSheet(
    el("h3", { textContent: `${MARKETS[o.market] || o.market} ${o.orderId}` }),
    el("p", { className: "muted", textContent: o.date }),
    t,
    o.missingCost && sku ? costEditor(sku) : null,
    sku ? el("p", {}, el("button", { textContent: "Item summary", onclick: () => openItem(sku) })) : null,
  );
}
// cost per unit typed for a SKU (same as the extension's cost box)
function costEditor(sku) {
  const cur = (raw.salesCfg.costOverride || {})[sku];
  const i = el("input", { type: "number", step: "0.01", min: "0", inputMode: "decimal", placeholder: "cost per unit $", value: cur ?? "" });
  return el(
    "div",
    { className: "form" },
    el("label", { textContent: `Cost per unit for ${sku} (when there's no receipt)` }, i),
    el("button", {
      className: "primary",
      textContent: "Save cost",
      onclick: async () => {
        const o = { ...(raw.salesCfg.costOverride || {}) };
        if (i.value === "") delete o[sku];
        else o[sku] = Number(i.value);
        raw.salesCfg = { ...raw.salesCfg, costOverride: o };
        closeSheet();
        await saveLocal();
        toast("Cost saved");
      },
    }),
  );
}

// Veeqo stock, as the computer last read it
function viewStock(v) {
  const bySku = new Map();
  for (const r of ledgerFor("all", true).rows) for (const k of [r.sku, ...(r.aliases || [])]) if (k && !bySku.has(S.normSku(k))) bySku.set(S.normSku(k), r);
  const all = Object.values(raw.stock || {});
  if (!all.length) return v.append(el("p", { className: "muted", textContent: "No Veeqo inventory yet. Open Profit on the computer, then sync." }));
  const out = el("div"),
    search = searchBox("stock", "Search name, SKU or UPC");
  const paint = () => {
    const words = query.stock.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows = all.filter((x) => (words.length ? words.every((w) => `${x.title} ${x.sku} ${x.upc}`.toLowerCase().includes(w)) : x.on > 0)).sort((a, b) => b.on - a.on);
    out.replaceChildren(
      el("p", { className: "muted", textContent: `${all.reduce((n, x) => n + Math.max(0, x.on), 0).toLocaleString()} units on hand in Veeqo${words.length ? "" : ` · ${rows.length} products in stock (search finds the rest)`}` }),
      el("div", { className: "list" }, rows.slice(pageNo * PAGE, pageNo * PAGE + PAGE).map((x) => {
        const r = x.sku ? bySku.get(S.normSku(x.sku)) : null;
        const left = r && r.bought > 0 ? r.left : null;
        const way = left == null ? 0 : Math.min(r.onWay || 0, Math.max(0, left - x.avail));
        return el("div", { className: "row" },
          el("div", { className: "t", textContent: x.title || x.sku }),
          el("div", { className: "v", textContent: `${x.on} on hand` }),
          el("div", { className: "s", textContent: [x.sku || "no SKU", x.avail !== x.on && `${x.avail} available`, x.inc && `${x.inc} incoming`, left != null && left - way !== x.avail && `receipts say ${left - way}`, way && `+${way} on the way`].filter(Boolean).join(" · ") }),
        );
      })),
      pager(rows.length, "products", true),
    );
  };
  v.append(search, out);
  paint();
}

// Items: one line per item (inventory), with profit and break-even
function shipFor(r, m) {
  return r.per?.[m]?.shipUnit ?? r.shipAvg ?? 0;
}
function viewItems(v) {
  v.append(searchBox("items", "Search item, SKU or store"));
  const range = prefs.get("range", "month");
  const A = ledgerFor("all");
  const R = range === "all" ? A : ledgerFor(range);
  const inRange = new Map(R.rows.map((r) => [r.sku, r]));
  const ws = words(query.items);
  const rows = A.rows
    .filter((r) => r.bought > 0 || r.soldTotal > 0)
    .filter((r) => !ws.length || hayMatch(norm(r.sku + " " + r.title + " " + r.aliases.join(" ") + " " + (r.stores || []).join(" ")), ws))
    .sort((a, b) => (inRange.get(b.sku)?.soldTotal || 0) - (inRange.get(a.sku)?.soldTotal || 0) || (b.left || 0) - (a.left || 0));
  v.append(pager(rows.length, "items"));
  const box = el("div", { className: "list" });
  for (const r of rows.slice(pageNo * PAGE, pageNo * PAGE + PAGE)) {
    const x = inRange.get(r.sku);
    const sold = x?.soldTotal || 0;
    box.append(
      el(
        "div",
        { className: "row " + (r.cost == null && r.soldTotal ? "nocost" : ""), onclick: () => openItem(r.sku) },
        el("div", { className: "t", textContent: r.title || r.sku }),
        el("div", { className: "v", textContent: `${Math.max(0, (r.left ?? 0) - (r.onWay || 0))} left` + (r.onWay ? ` · +${r.onWay} on the way` : "") }),
        el("div", { className: "s", textContent: `${r.noSku ? "no SKU" : r.sku} · paid ${r.cost == null ? "—" : money(r.cost)} · sold ${sold} ${rangeOf(range)[2]}` }),
        el("div", { className: "v2 " + ((x?.totalProfit || 0) < 0 ? "neg" : "pos"), textContent: x?.totalProfit ? money(x.totalProfit) : "" }),
      ),
    );
  }
  v.append(box, pager(rows.length, "items", true));
}
function itemTotals(L, sku) {
  const t = { units: 0, sales: 0, refunds: 0, returned: 0, fees: 0, ship: 0, cogs: 0, costBack: 0, profit: 0, noCost: 0, by: {} };
  for (const o of L.orders)
    for (const it of o.items) {
      if (it.sku !== sku || (it.kind !== "sale" && it.kind !== "refund")) continue;
      const b = t.by[o.market] || (t.by[o.market] = { units: 0, profit: 0, sales: 0 });
      const g = (it.sale || 0) + (it.shipCharged || 0);
      t.fees += it.fee || 0;
      t.ship += it.ship || 0;
      if (it.kind === "sale") {
        t.units += it.qty || 0;
        b.units += it.qty || 0;
        t.sales += g;
        b.sales += g;
        if (it.cogs == null) t.noCost += it.qty || 0;
        else t.cogs += it.cogs;
      } else {
        t.refunds += -g;
        b.sales += g;
        t.returned += it.returned || 0;
        if (it.cogs < 0) t.costBack += -it.cogs;
      }
      if (it.profit != null) ((t.profit += it.profit), (b.profit += it.profit));
    }
  return t;
}
function openItem(sku) {
  const range = prefs.get("range", "month");
  const A = ledgerFor("all");
  const r = A.rows.find((x) => x.sku === sku);
  if (!r) return toast("Item not found");
  const cols = range === "all" ? [[allName(), itemTotals(A, sku)]] : [[rangeOf(range)[2], itemTotals(ledgerFor(range), sku)], [allName(), itemTotals(A, sku)]];
  const t = el("table", { className: "kv" });
  t.append(el("tr", {}, el("td", {}), ...cols.map(([n]) => el("td", { className: "muted small", textContent: n }))));
  const line = (label, f, cls) => t.append(el("tr", { className: cls || "" }, el("td", { textContent: label }), ...cols.map(([, x]) => el("td", { textContent: f(x) }))));
  line("Units sold", (x) => x.units + (x.returned ? ` (${x.returned} back)` : ""));
  line("Sales", (x) => money(x.sales));
  line("− refunds", (x) => (x.refunds ? "−" + money(x.refunds).replace("-", "") : "—"), "sub");
  line("− fees", (x) => "−" + money(x.fees).replace("-", ""), "sub");
  line("− shipping", (x) => "−" + money(x.ship).replace("-", ""), "sub");
  line("− cost of goods", (x) => "−" + money(x.cogs - x.costBack).replace("-", "") + (x.noCost ? ` (+${x.noCost} no cost)` : ""), "sub");
  line("Profit", (x) => money(x.profit), "tot");
  line("Profit / unit", (x) => (x.units ? money(x.profit / x.units) : "—"));
  line("ROI", (x) => (x.cogs - x.costBack > 0 ? pct(x.profit / (x.cogs - x.costBack)) : "—"));
  const cfg = cfgOf();
  const prices = el("table", { className: "kv" }, el("tr", {}, el("td", { className: "muted small", textContent: "Lowest price" }), el("td", { className: "muted small", textContent: "Break-even" }), el("td", { className: "muted small", textContent: `${cfg.target}% ${cfg.basis === "roi" ? "ROI" : "margin"}` })));
  if (r.cost != null)
    for (const m of ["amazon", "walmart", "ebay"]) {
      const p = r.per?.[m];
      if (!p) continue;
      const base = { cost: r.cost, ship: shipFor(r, m), feePct: p.feePct, fixed: (cfg.fixed || 0) + (cfg.orderFee[m] || 0), basis: cfg.basis };
      prices.append(el("tr", {}, el("td", { textContent: `${MARKETS[m]} (${p.feePct.toFixed(1)}% fee, ship ${money(base.ship)})` }), el("td", { textContent: money(S.minPrice({ ...base, target: 0 })) }), el("td", { textContent: money(S.minPrice({ ...base, target: cfg.target })) })));
    }
  const left = Math.max(0, r.left || 0);
  openSheet(
    el("h3", { textContent: r.title || sku }),
    el("p", { className: "muted small", textContent: `${r.noSku ? "no SKU" : sku} · bought ${r.bought}${r.lostTransit ? ` (+${r.lostTransit} lost)` : ""} · paid ${r.cost == null ? "—" : money(r.cost)}/unit · ${left} left${r.cost != null && left ? ` (${money(left * r.cost)} at cost)` : ""}` }),
    t,
    el("h2", { textContent: "Lowest prices" }),
    r.cost == null ? el("p", { className: "muted", textContent: "No cost yet: add a receipt or type a cost." }) : prices,
    r.cost == null || cfg.costOverride[sku] != null ? costEditor(sku) : null,
    el("h2", { textContent: "Receipts" }),
    el("div", { className: "list" }, (r.refs || []).map(([key]) => raw.orders[key]).filter((o, i, a) => o && a.indexOf(o) === i).map(receiptRow)),
  );
}

// Receipts
function viewReceipts(v) {
  v.append(el("div", { className: "actions", style: "margin-bottom:10px" }, el("button", { className: "primary", textContent: "＋ Add receipt", onclick: () => ((view = "add"), syncTabs(), render()) })));
  v.append(searchBox("receipts", "Search store, order #, item, SKU"));
  const ws = words(query.receipts);
  const list = Object.values(raw.orders)
    .filter((o) => !ws.length || hayMatch(norm([o.orderNumber, o.store, o.status, o.notes, ...(o.items || []).flatMap((i) => [i.title, i.sku, i.upc])].join(" ")), ws))
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || String(b.firstSeen || "").localeCompare(String(a.firstSeen || "")));
  v.append(pager(list.length, "receipts"));
  v.append(el("div", { className: "list" }, list.slice(pageNo * PAGE, pageNo * PAGE + PAGE).map(receiptRow)), pager(list.length, "receipts", true));
}
function receiptRow(o) {
  const items = o.items || [];
  const units = items.reduce((n, i) => n + (i.qty || 1), 0);
  const noSku = items.some((i) => !i.sku);
  return el(
    "div",
    { className: "row" + (noSku ? " nocost" : ""), onclick: () => editReceipt(o.key) },
    el("div", { className: "t", textContent: items[0]?.title ? items[0].title + (items.length > 1 ? ` +${items.length - 1} more` : "") : "(no items)" }),
    el("div", { className: "v", textContent: money(o.total) }),
    el("div", { className: "s", textContent: `${o.date || "no date"} · ${o.store || o.site} ${o.orderNumber || ""} · ${units} unit${units === 1 ? "" : "s"} · ${o.status || ""}${noSku ? " · needs SKU" : ""}` }),
  );
}

// Receipt editor (new or existing). Same fields as the extension's receipts.
const STORE_LIST = [["target", "Target"], ["homedepot", "Home Depot"], ["walmart", "Walmart"], ["costco", "Costco"], ["lowes", "Lowe's"], ["kohls", "Kohl's"], ["amazon", "Amazon"], ["samsclub", "Sam's Club"], ["bestbuy", "Best Buy"], ["lots888", "888lots"], ["other", "Other"]];
const STATUSES = ["Ordered", "Shipped", "Ready for pickup", "Delivered", "Received", "Cancelled"];
function editReceipt(key, draft) {
  const o = draft || JSON.parse(JSON.stringify(raw.orders[key]));
  const isNew = !raw.orders[key];
  o.items = o.items || [];
  const storeSel = el("select", {}, STORE_LIST.map(([v, t]) => new Option(t, v)));
  storeSel.value = STORE_LIST.some(([v]) => v === o.site) ? o.site : "other";
  const storeName = el("input", { value: o.store || "", placeholder: "Store name" });
  storeSel.onchange = () => storeSel.value !== "other" && (storeName.value = STORE_LIST.find(([v]) => v === storeSel.value)[1]);
  const num = el("input", { value: o.orderNumber || "", placeholder: "Order / receipt #" });
  const date = el("input", { type: "date", value: o.date || ymd(new Date()) });
  const status = el("select", {}, STATUSES.map((s) => new Option(s, s)));
  status.value = o.status || (isNew ? "Received" : "Ordered");
  const tax = el("input", { type: "number", step: "0.01", inputMode: "decimal", value: o.tax ?? "", placeholder: "0.00" });
  const total = el("input", { type: "number", step: "0.01", inputMode: "decimal", value: o.total ?? "", placeholder: "0.00" });
  const notes = el("textarea", { rows: 2, value: o.notes || "", placeholder: "Notes" });
  const itemsBox = el("div", { className: "form" });
  const sumLine = el("p", { className: "muted small" });
  const paint = () => {
    itemsBox.replaceChildren(...o.items.map((it, i) => itemEditor(o, it, i, paint)));
    const sum = r2(o.items.reduce((n, i) => n + (Number(i.lineTotal) || 0), 0));
    sumLine.textContent = `Items add up to ${money(sum)}` + (total.value ? (Math.abs(sum + (Number(tax.value) || 0) - Number(total.value)) < 0.05 ? " ✓ matches the total with tax" : ` · total with tax ${money(Number(total.value))}`) : "");
  };
  total.oninput = tax.oninput = paint;
  paint();
  openSheet(
    el("h3", { textContent: isNew ? "New receipt" : `${o.store || o.site} ${o.orderNumber || ""}` }),
    el(
      "div",
      { className: "form" },
      el("div", { className: "two" }, el("label", { textContent: "Store" }, storeSel), el("label", { textContent: "Name" }, storeName)),
      el("div", { className: "two" }, el("label", { textContent: "Order / receipt #" }, num), el("label", { textContent: "Date" }, date)),
      el("h2", { textContent: "Items" }),
      itemsBox,
      el("div", { className: "actions" }, el("button", { textContent: "＋ Item", onclick: () => (o.items.push({ title: "", qty: 1, unitPrice: null, lineTotal: null }), paint()) }), el("button", { textContent: "▦ Scan barcode", onclick: () => self.Scan?.barcodeInto(o, paint) })),
      sumLine,
      el("div", { className: "two" }, el("label", { textContent: "Tax" }, tax), el("label", { textContent: "Total paid" }, total)),
      el("label", { textContent: "Status" }, status),
      el("label", { textContent: "Notes" }, notes),
      o._ocr ? el("details", {}, el("summary", { className: "muted small", textContent: "Text that was read" }), el("pre", { className: "small muted", style: "white-space:pre-wrap", textContent: o._ocr })) : null,
      el(
        "div",
        { className: "actions" },
        el("button", {
          className: "primary",
          textContent: "Save receipt",
          onclick: async () => {
            const site = storeSel.value;
            const n = num.value.trim() || o.orderNumber || "R" + Date.now().toString(36).toUpperCase();
            const k = isNew ? `${site}:${n}` : o.key;
            if (isNew && raw.orders[k] && !confirm(`A receipt ${n} already exists for this store. Replace it?`)) return;
            const items = o.items.filter((i) => String(i.title || "").trim() || i.upc);
            if (!items.length) return alert("Add at least one item.");
            const now = new Date().toISOString();
            const out = {
              ...o,
              key: k, site, store: storeName.value.trim() || STORE_LIST.find(([v]) => v === site)?.[1] || site, orderNumber: n, date: date.value,
              status: status.value, statusManual: true, tax: tax.value === "" ? null : Number(tax.value), total: total.value === "" ? r2(items.reduce((s, i) => s + (Number(i.lineTotal) || 0), 0)) : Number(total.value), totalManual: total.value !== "",
              subtotal: r2(items.reduce((s, i) => s + (Number(i.lineTotal) || 0), 0)), notes: notes.value.trim(), items, itemsManual: true,
              source: o.source || "phone", firstSeen: o.firstSeen || now, lastSeen: now, tracking: o.tracking || [],
            };
            delete out._ocr;
            if (out.status === "Received") for (const it of out.items) it.received = Math.max(it.received || 0, (it.qty || 1) - (it.lost || 0));
            raw.orders[k] = out;
            // a SKU typed here also goes on items with the exact same title on other receipts
            const n2 = shareSkus(out);
            closeSheet();
            await saveLocal();
            toast(isNew ? "Receipt saved" : "Saved" + (n2 ? ` · SKU set on ${n2} more item${n2 === 1 ? "" : "s"}` : ""));
          },
        }),
        isNew
          ? null
          : el("button", {
              className: "danger",
              textContent: "Delete",
              onclick: async () => {
                if (!confirm("Delete this receipt here and on your computer?")) return;
                delete raw.orders[o.key];
                closeSheet();
                await saveLocal();
                toast("Deleted");
              },
            }),
      ),
    ),
  );
}
function itemEditor(o, it, i, repaint) {
  const title = el("input", { value: it.title || "", placeholder: "Item name" });
  const sku = el("input", { value: it.sku || "", placeholder: "Your SKU", autocapitalize: "characters" });
  const qty = el("input", { type: "number", min: "1", step: "1", inputMode: "numeric", value: it.qty || 1 });
  const unit = el("input", { type: "number", step: "0.01", inputMode: "decimal", value: it.unitPrice ?? "", placeholder: "each $" });
  const line = el("input", { type: "number", step: "0.01", inputMode: "decimal", value: it.lineTotal ?? "", placeholder: "line $" });
  const rec = el("input", { type: "number", min: "0", step: "1", inputMode: "numeric", value: it.received ?? "", placeholder: "got" });
  title.onchange = () => (it.title = title.value.trim());
  sku.onchange = () => ((it.sku = sku.value.trim()), it.sku ? (it.skuSet = true) : delete it.skuSet);
  const recalc = (from) => {
    it.qty = Math.max(1, Math.floor(Number(qty.value)) || 1);
    if (from === "line" && line.value !== "") ((it.lineTotal = r2(Number(line.value))), (it.unitPrice = r2(it.lineTotal / it.qty)), (unit.value = it.unitPrice));
    else if (unit.value !== "") ((it.unitPrice = r2(Number(unit.value))), (it.lineTotal = r2(it.unitPrice * it.qty)), (line.value = it.lineTotal));
    repaint && setTimeout(() => {}, 0);
  };
  qty.onchange = () => recalc("unit");
  unit.onchange = () => recalc("unit");
  line.onchange = () => recalc("line");
  rec.onchange = () => (it.received = rec.value === "" ? 0 : Math.min(it.qty || 1, Math.max(0, Math.floor(Number(rec.value)))));
  const missing = (it.qty || 1) - (it.received || 0) - (it.lost || 0);
  return el(
    "div",
    { className: "itemEd" },
    el("div", { className: "top" }, title, el("button", { textContent: "✕", title: "Remove item", onclick: () => (o.items.splice(i, 1), repaint()) })),
    el("div", { className: "three" }, sku, qty, unit),
    el("div", { className: "two" }, el("label", { textContent: "Line total" }, line), el("label", { textContent: "Received" }, rec)),
    it.upc ? el("div", { className: "muted small", textContent: "UPC " + it.upc }) : null,
    it.lost
      ? el("div", { className: "small warn" }, `${it.lost} lost (never arrived) · cost spread over the rest `, el("button", { textContent: "↺ undo", onclick: () => (delete it.lost, repaint()) }))
      : (it.received || 0) > 0 && missing > 0
        ? el("button", { textContent: `${missing} never arrived: mark lost`, onclick: () => ((it.lost = missing), repaint()) })
        : null,
  );
}
function shareSkus(out) {
  const by = new Map(out.items.filter((i) => i.skuSet && i.sku && String(i.title || "").trim()).map((i) => [String(i.title).trim(), i.sku]));
  if (!by.size) return 0;
  let n = 0;
  for (const ord of Object.values(raw.orders)) {
    if (ord === out) continue;
    let changed = false;
    for (const it of ord.items || []) {
      const s = by.get(String(it.title || "").trim());
      if (s && (it.sku !== s || !it.skuSet)) ((it.sku = s), (it.skuSet = true), (changed = true), n++);
    }
    if (changed) raw.orders[ord.key] = { ...ord };
  }
  return n;
}

// Add: scan a receipt, a screenshot, barcodes, type one in, or upload a sales report
function viewAdd(v) {
  const big = (e, t, s, f) => el("button", { onclick: f }, el("span", { className: "e", textContent: e }), el("span", {}, el("b", { textContent: t }), el("span", { className: "muted small", textContent: s })));
  v.append(
    el("h2", { textContent: "Add a receipt" }),
    el(
      "div",
      { className: "bigBtns" },
      big("📷", "Photo of a paper receipt", "Take a picture; store, date, items and total are read for you to check.", () => self.Scan?.photo("photo")),
      big("🖼", "Screenshot of an online order", "Pick a screenshot of an order page or confirmation email.", () => self.Scan?.photo("shot")),
      big("▦", "Scan item barcodes", "Scan each product to build a receipt. Items you bought before fill in by themselves.", () => self.Scan?.barcodeNew()),
      big("✎", "Type it in", "Store, items and prices by hand.", () => editReceipt(null, { site: "target", items: [{ title: "", qty: 1 }] })),
    ),
    el("h2", { textContent: "Look up" }),
    el("div", { className: "bigBtns" }, big("🔎", "Scan a barcode to find an item", "Shows what you paid, what's left and its profit.", () => self.Scan?.lookup())),
    el("h2", { textContent: "Sales" }),
    el("div", { className: "bigBtns" }, big("⬆", "Upload a sales report", "Amazon, Walmart or eBay transaction report (CSV), same as on the computer.", () => $("reportIn").click())),
    el("h2", { textContent: "Settings" }),
    el("div", { className: "bigBtns" }, big("⚙", "Sync settings", prefs.get("clientId") ? "Signed in with Google Drive sync." : "Set up Google Drive sync.", openSettings)),
  );
}

// ---------- sales report upload (transaction reports) ----------
$("reportIn").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const parsed = S.parseCSV(await f.text());
  const tx = self.TxnLib?.parseTxn(parsed);
  if (!tx) return alert("That isn't an Amazon, Walmart or eBay transaction report. Other report types: upload them on the computer.");
  let h = 5381;
  const text = f.name + f.size + JSON.stringify(parsed.rows.slice(0, 30));
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  const fileId = tx.market + "-tx-" + (h >>> 0).toString(36);
  for (const [k, l] of Object.entries(raw.sales)) if (l.fileId === fileId) delete raw.sales[k];
  let added = 0;
  for (const l of tx.lines) {
    l.fileId = fileId;
    if (!raw.sales[l.key]) added++;
    raw.sales[l.key] = l;
  }
  for (const [id, lab] of Object.entries(tx.labels || {})) mergeLabel(raw.salesLabels, id, lab, fileId);
  const dates = tx.lines.map((l) => l.date).filter(Boolean).sort();
  raw.salesFiles = (raw.salesFiles || []).filter((x) => x.id !== fileId);
  raw.salesFiles.push({ id: fileId, market: tx.market, txn: true, name: f.name, lines: tx.lines.length, units: tx.lines.reduce((n, l) => n + (l.qty || 0), 0), added, from: dates[0] || "", to: dates.at(-1) || "", at: new Date().toISOString(), summary: tx.summary });
  await saveLocal();
  toast(`${MARKETS[tx.market]} report: ${tx.lines.length} lines, ${added} new`);
};
function mergeLabel(labels, id, lab, fileId) {
  const cur = labels[id];
  const parts = { ...(cur?.parts || (cur ? { [cur.fileId || "old"]: { cost: cur.cost, labels: cur.labels, tracking: cur.tracking || [], date: cur.date } } : {})) };
  parts[fileId] = { cost: lab.cost, labels: lab.labels, tracking: lab.tracking || [], date: lab.date, list: lab.list };
  const seen = new Map();
  for (const p of Object.values(parts)) for (const l of p.list || [{ k: "part:" + Math.random(), cost: p.cost }]) seen.set(l.k, l.cost);
  const P = Object.values(parts);
  labels[id] = { cost: r2([...seen.values()].reduce((n, c) => n + c, 0)), labels: [...seen.values()].filter((c) => c > 0).length, tracking: [...new Set(P.flatMap((p) => p.tracking))], date: P.map((p) => p.date).filter(Boolean).sort()[0] || "", parts };
}

// ---------- sheet ----------
function openSheet(...kids) {
  $("sheetBody").replaceChildren(...kids.filter(Boolean));
  $("sheet").hidden = false;
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  $("sheet").hidden = true;
  document.body.style.overflow = "";
  self.Scan?.stopCamera?.();
}
$("sheetClose").onclick = closeSheet;
$("sheet").onclick = (e) => e.target === $("sheet") && closeSheet();

// ---------- Google sign-in & sync ----------
const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
let tokenClient = null,
  token = null,
  tokenExp = 0,
  syncing = false,
  syncT = null;
try {
  const t = JSON.parse(sessionStorage.getItem("profitTok") || "null");
  if (t && t.exp > Date.now() + 60e3) ((token = t.t), (tokenExp = t.exp));
} catch {}
function loadGis() {
  if (self.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((ok, bad) => document.head.append(el("script", { src: "https://accounts.google.com/gsi/client", onload: ok, onerror: () => bad(new Error("Couldn't load Google sign-in (are you online?)")) })));
}
// needs a tap the first time, and again after an hour (Google's rule for web apps)
async function getToken(interactive) {
  if (token && tokenExp > Date.now() + 60e3) return token;
  if (!interactive) throw Object.assign(new Error("Tap to sync"), { auth: true });
  const clientId = prefs.get("clientId");
  if (!clientId) throw Object.assign(new Error("Set up sync first"), { auth: true });
  await loadGis();
  return new Promise((ok, bad) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (r.error) return bad(Object.assign(new Error("Google sign-in: " + r.error), { auth: true }));
        token = r.access_token;
        tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
        sessionStorage.setItem("profitTok", JSON.stringify({ t: token, exp: tokenExp }));
        ok(token);
      },
      error_callback: (e) => bad(Object.assign(new Error("Google sign-in closed" + (e?.type ? ` (${e.type})` : "")), { auth: true })),
    });
    tokenClient.requestAccessToken({ prompt: prefs.get("signedInOnce") ? "" : "consent" });
  });
}
// the computer's sync script: nothing to sign in to
const linked = () => prefs.get("link", null);
const canSync = () => linked() || (token && tokenExp > Date.now() + 60e3);
async function syncNow(interactive) {
  if (syncing) return;
  if (!linked() && !prefs.get("clientId")) return openSettings();
  syncing = true;
  paintSync("Syncing…");
  let startVer = editVer;
  try {
    const io = {
      device: "phone",
      link: linked(),
      token: () => getToken(interactive),
      getLocal: async () => ((startVer = editVer), { ...raw }),
      async setLocal(newRaw, colls) {
        if (editVer !== startVer) throw Object.assign(new Error("changed during sync"), { retry: true });
        for (const c of colls) raw[c] = newRaw[c];
        await saveLocal(true);
      },
      getBase: () => DB.get("base"),
      setBase: (b) => DB.set("base", b),
    };
    const r = await SyncCore.syncOnce(io);
    prefs.set("signedInOnce", true);
    prefs.set("pending", editVer !== startVer ? 1 : 0);
    prefs.set("lastSync", new Date().toISOString());
    prefs.set("syncErr", "");
    if (interactive && (r.fromRemote || r.fromLocal)) toast(`Synced: ${r.fromRemote} from computer, ${r.fromLocal} sent`);
  } catch (e) {
    if (e.retry) setTimeout(() => syncNow(false), 1500);
    else {
      prefs.set("syncErr", e.auth ? "" : e.message);
      if (interactive && !e.auth) alert(e.message);
      if (e.auth) ((token = null), sessionStorage.removeItem("profitTok"));
    }
  } finally {
    syncing = false;
    paintSync();
  }
}
function scheduleSync() {
  clearTimeout(syncT);
  syncT = setTimeout(() => canSync() && syncNow(false), 3000);
}
function paintSync(text) {
  const p = $("syncPill");
  const pending = prefs.get("pending", 0);
  const err = prefs.get("syncErr", "");
  p.classList.toggle("ok", !text && !pending && !err && !!prefs.get("lastSync"));
  p.classList.toggle("err", !!err || (!!pending && !canSync()));
  if (text) return (p.textContent = text);
  if (!linked() && !prefs.get("clientId")) return (p.textContent = "Set up sync");
  if (err) return (p.textContent = "⚠ Sync");
  const signed = canSync();
  if (pending) return (p.textContent = signed ? "Syncing soon" : "Tap to sync ↑");
  const last = prefs.get("lastSync");
  if (!last) return (p.textContent = "Tap to sync");
  const m = Math.round((Date.now() - new Date(last).getTime()) / 60000);
  p.textContent = signed ? "✓ " + (m < 1 ? "now" : m < 60 ? m + "m" : Math.round(m / 60) + "h") : "↻ " + (m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d");
}
$("syncPill").onclick = () => (prefs.get("syncErr") ? alert(prefs.get("syncErr")) : null, syncNow(true));
function openSettings() {
  const code = el("input", { placeholder: linked() ? "Linked. Paste a new code to change" : "profit:…" });
  const useCode = () => {
    let link = null;
    try {
      link = JSON.parse(atob(code.value.trim().replace(/^profit:/, "")));
    } catch {}
    if (!link?.key || !SyncCore.isScriptUrl(link.url)) return alert("That isn't a phone code. Copy it again from the computer's Phone sync screen.");
    prefs.set("link", link);
    closeSheet();
    syncNow(true);
  };
  const id = el("input", { value: prefs.get("clientId", ""), placeholder: "1234567890-xxxx.apps.googleusercontent.com" });
  openSheet(
    el("h3", { textContent: "Sync settings" }),
    el("p", { className: "muted small", textContent: "Your receipts and sales sync with the Profit extension through a hidden folder in your own Google Drive. Use the same Google client ID and Google account as on the computer (see the setup guide)." }),
    el(
      "div",
      { className: "form" },
      el("label", { textContent: "Phone code from the computer (no sign-in)" }, code),
      el("button", { className: "primary", textContent: "Link", onclick: useCode }),
      el("label", { textContent: "Or: Google client ID" }, id),
      el("button", {
        className: "primary",
        textContent: "Save & sign in",
        onclick: () => {
          prefs.set("clientId", id.value.trim());
          prefs.set("signedInOnce", false);
          closeSheet();
          syncNow(true);
        },
      }),
      el("p", { className: "muted small", textContent: `Last sync: ${prefs.get("lastSync") ? new Date(prefs.get("lastSync")).toLocaleString() : "never"} · ${Object.keys(raw.orders).length} receipts · ${Object.keys(raw.sales).length.toLocaleString()} sales lines on this phone` }),
      el("button", {
        className: "danger",
        textContent: "Remove data from this phone",
        onclick: async () => {
          if (!confirm("Remove all receipts and sales from this phone? Your computer and Google Drive keep theirs; the next sync brings them back.")) return;
          raw = { live: {}, stock: {}, orders: {}, sales: {}, salesLabels: {}, salesTracking: {}, salesFiles: [], salesCfg: {} };
          await DB.del("data");
          await DB.del("base");
          prefs.set("pending", 0);
          prefs.set("lastSync", "");
          dataVer++;
          closeSheet();
          render();
        },
      }),
    ),
  );
}

// ---------- start ----------
(async () => {
  await loadLocal();
  render();
  if (canSync()) syncNow(false);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && canSync() && syncNow(false));
  // linked: also pick up the computer's changes while the app stays open
  setInterval(() => document.visibilityState === "visible" && linked() && syncNow(false), 5 * 60e3);
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
