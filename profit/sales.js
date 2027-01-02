// Sales-report parsing and the SKU ledger math. Pure functions (no DOM), tested in Node.
(function (root) {
  // shipCharged = shipping the buyer paid you (income). shipping = what YOU paid to ship (cost; order
  // reports rarely have it). fee = marketplace fees if the report has them, otherwise estimated from %.
  const FIELDS = ["orderId", "date", "sku", "title", "qty", "price", "discount", "shipCharged", "shipDiscount", "shipping", "fee", "status"];
  const LABELS = {
    orderId: "Order ID", date: "Order date", sku: "SKU / custom label", title: "Product name", qty: "Quantity",
    price: "Item price", discount: "Item discount / promotion (optional)", shipDiscount: "Shipping discount (optional)", shipCharged: "Shipping charged to buyer", shipping: "Your shipping cost (optional)", fee: "Fees (optional)", status: "Status (optional)",
  };
  const MARKETS = ["amazon", "walmart", "ebay"];
  const SYN = {
    orderId: [/^amazon[-_ ]order[-_ ]id$/i, /^order[-_ ]?id$/i, /^order[-_ ]?(number|no\.?|#)$/i, /^po[-_ ]?#?$/i, /^order$/i, /^customer[-_ ]order/i],
    date: [/^sale[-_ ]?date$/i, /purchase[-_ ]date/i, /order[-_ ]date/i, /^date$/i, /^date[-_ ]/i, /purchase/i],
    sku: [/^custom[-_ ]?label/i, /^seller[-_ ]?sku$/i, /^merchant[-_ ]?sku$/i, /^(item[-_ ]?)?sku$/i, /^sku/i],
    title: [/^item[-_ ]?title$/i, /^product[-_ ]?name$/i, /^item[-_ ]?description$/i, /^title$/i, /item[-_ ]?name/i, /product/i],
    qty: [/^quantity[-_ ]?(purchased|ordered|shipped)?$/i, /^qty$/i, /^units([-_ ]ordered)?$/i, /quantity/i],
    price: [/^sold[-_ ]?for$/i, /^item[-_ ]?price$/i, /^unit[-_ ]?price$/i, /^item[-_ ]?cost$/i, /^price$/i, /^product[-_ ]?sales$/i, /^item[-_ ]?total$/i],
    discount: [/^item[-_ ]?promotion[-_ ]?discount$/i, /^(item[-_ ]?)?(discount|promotion)s?$/i, /promotion[-_ ]?discount(?!.*ship)/i, /^coupon/i],
    shipDiscount: [/^ship(ping)?[-_ ]?promotion[-_ ]?discount$/i, /^ship(ping)?[-_ ]?discount$/i],
    shipCharged: [/^shipping[-_ ]?(and|&)[-_ ]?handling$/i, /^shipping[-_ ]?(price|charged?|cost)$/i, /^shipping$/i, /^postage/i],
    shipping: [/label[-_ ]?(cost|fee)/i, /^(my|your|seller)[-_ ]?shipping/i, /postage[-_ ]?(cost|paid)/i],
    fee: [/referral[-_ ]?fee/i, /commission/i, /^(amazon[-_ ])?fees?$/i, /selling[-_ ]?fee/i],
    status: [/^(order|item)[-_ ]?status$/i, /^status$/i],
  };

  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const first = text.split(/\r?\n/, 1)[0] || "";
    const cnt = (c) => first.split(c).length - 1;
    const delim = cnt("\t") >= Math.max(cnt(","), cnt(";")) && cnt("\t") > 0 ? "\t" : cnt(";") > cnt(",") ? ";" : ",";
    const rows = [];
    let row = [],
      cell = "",
      q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') (cell += '"'), i++;
          else q = false;
        } else cell += c;
      } else if (c === '"') q = true;
      else if (c === delim) (row.push(cell), (cell = ""));
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell);
        cell = "";
        if (row.some((x) => x.trim() !== "")) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    const headers = (rows.shift() || []).map((h) => h.trim());
    return { headers, rows };
  }

  function detectMapping(headers) {
    const map = {},
      used = new Set();
    for (const f of FIELDS) {
      map[f] = -1;
      for (const re of SYN[f]) {
        const i = headers.findIndex((h, k) => !used.has(k) && re.test(h));
        if (i >= 0) {
          map[f] = i;
          used.add(i);
          break;
        }
      }
    }
    return map;
  }

  const num = (v) => {
    if (v == null) return null;
    let s = String(v).trim();
    if (!s) return null;
    // money only: "$1,234.56", "-8.20", "(3.00)", "8.20 USD", "3.00-". An order number, ZIP+4, phone or
    // date ("113-1234567-7654321", "22801-1234", "12/14/2026") is not a number here.
    const core = s.replace(/^(?:[A-Z]{3}\s*)|(?:\s*[A-Z]{3})$/g, "").replace(/[$€£\s]/g, "");
    if (!/^\(?[-+]?\d{0,3}(?:,?\d{3})*(?:\.\d+)?\)?-?$|^\(?[-+]?\d+(?:\.\d+)?\)?-?$/.test(core) || !/\d/.test(core)) return null;
    const neg = /^\(.*\)$/.test(core) || /^-/.test(core) || /-$/.test(core);
    s = core.replace(/[^0-9.]/g, "");
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? (neg ? -n : n) : null;
  };
  function parseDate(v) {
    const s = String(v || "").trim();
    if (!s) return "";
    // A time with a zone (Amazon's purchase-date is UTC): the day it was in your time zone.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
      const d = new Date(s);
      if (!isNaN(d)) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    const d = new Date(s.replace(/\b(PST|PDT|EST|EDT|CST|CDT|MST|MDT)\b/, (z) => ({ PST: "-0800", PDT: "-0700", EST: "-0500", EDT: "-0400", CST: "-0600", CDT: "-0500", MST: "-0700", MDT: "-0600" })[z]));
    return isNaN(d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const normSku = (s) => String(s || "").trim().toUpperCase();

  // opts: { market, fileId, map, priceMode: "line"|"unit", shipMode: "line"|"unit" }
  // Rows repeating the same order+SKU inside one file are added together; across files the newer upload replaces.
  function buildLines(parsed, opts) {
    const { map, market, fileId } = opts;
    const get = (r, f) => (map[f] >= 0 ? r[map[f]] : undefined);
    const out = new Map();
    parsed.rows.forEach((r, idx) => {
      const orderId0 = String(get(r, "orderId") || "").trim();
      const title0 = String(get(r, "title") || "").trim();
      // No SKU (e.g. an eBay listing without a custom label): keep it under its title so it can be linked.
      const sku = normSku(get(r, "sku")) || (orderId0 && title0 && /[a-z]/i.test(title0) ? "TITLE: " + title0.toUpperCase().replace(/\s+/g, " ").slice(0, 60) : "");
      if (!sku) return;
      let qty = Math.round(num(get(r, "qty")) ?? 1);
      if (!(qty > 0)) qty = 1;
      const status = String(get(r, "status") || "").trim();
      const p = num(get(r, "price")),
        s = num(get(r, "shipping")),
        sc = num(get(r, "shipCharged")),
        disc = num(get(r, "discount")),
        sdisc = num(get(r, "shipDiscount")),
        fee = num(get(r, "fee"));
      const orderId = String(get(r, "orderId") || "").trim();
      const key = orderId ? `${market}|${orderId}|${sku}` : `${market}|${fileId}|${idx}`;
      const line = {
        key, market, fileId, orderId, sku,
        title: String(get(r, "title") || "").trim().slice(0, 140),
        date: parseDate(get(r, "date")),
        qty,
        // promotions you paid for come off the sale (reports show them as negative or positive)
        revenue: p == null ? null : (opts.priceMode === "unit" ? p * qty : p) - Math.abs(disc || 0),
        shipping: s == null ? null : opts.shipMode === "unit" ? s * qty : s,
        shipCharged: sc == null ? null : Math.max(0, (opts.shipMode === "unit" ? sc * qty : sc) - Math.abs(sdisc || 0)),
        fee: fee == null ? null : Math.abs(fee),
        status,
      };
      const prev = out.get(key);
      if (prev) {
        prev.qty += line.qty;
        for (const k of ["revenue", "shipping", "shipCharged", "fee"]) if (line[k] != null) prev[k] = (prev[k] || 0) + line[k];
      } else out.set(key, line);
    });
    return [...out.values()];
  }

  const r2 = (n) => Math.round(n * 100) / 100;

  // ---------- shipping label reports (eBay/Amazon/Walmart labels, Pirate Ship, ShipStation…) ----------
  const LABEL_FIELDS = ["orderId", "cost", "date", "tracking", "carrier", "status"];
  const LABEL_LABELS = { orderId: "Order ID / number", cost: "Label cost", date: "Date (optional)", tracking: "Tracking (optional)", carrier: "Carrier (optional)", status: "Status (optional: voided/refunded labels are skipped)" };
  const LABEL_SYN = {
    orderId: [/^order[-_ ]?(id|number|no\.?|#)$/i, /^amazon[-_ ]order/i, /^(po|order)[-_ ]?#?$/i, /order/i, /reference/i],
    cost: [/^(label[-_ ]?)?(cost|price|amount|total)$/i, /postage/i, /label[-_ ]?(cost|fee|price)/i, /^net[-_ ]?amount$/i, /cost|amount|total/i],
    date: [/date/i],
    tracking: [/tracking[-_ ]?(id|no|number|#)/i, /^tracking$/i, /tracking(?!.*status)/i],
    carrier: [/^carrier$/i, /carrier/i, /service/i],
    status: [/status/i, /^type$/i],
  };
  const normOrder = (s) => String(s || "").trim().replace(/^#/, "").toUpperCase();
  function detectLabelMapping(headers) {
    const map = {},
      used = new Set();
    for (const f of LABEL_FIELDS) {
      map[f] = -1;
      for (const re of LABEL_SYN[f]) {
        const i = headers.findIndex((h, k) => !used.has(k) && re.test(h));
        if (i >= 0) ((map[f] = i), used.add(i));
        if (i >= 0) break;
      }
    }
    return map;
  }
  // Tracking numbers per order from any label/shipping export (also rows without a cost, e.g. Veeqo
  // rows for labels bought elsewhere): -> { ORDER: [{ number, carrier, status, date }] }
  function buildTracking(parsed, { map }) {
    const get = (r, f) => (map[f] >= 0 ? r[map[f]] : undefined);
    const out = {};
    for (const r of parsed.rows) {
      const id = normOrder(get(r, "orderId"));
      const number = String(get(r, "tracking") || "").replace(/\s+/g, "").trim();
      if (!id || !number || number.length < 8 || /^-+$/.test(number)) continue;
      const status = String(get(r, "status") || "").trim();
      if (/void|refund|cancel/i.test(status)) continue;
      const carrier = String(get(r, "carrier") || "").replace(/^buy shipping\s*-\s*/i, "").trim();
      const list = (out[id] ||= []);
      if (!list.some((t) => t.number === number)) list.push({ number, carrier, status, date: parseDate(get(r, "date")) });
    }
    return out;
  }
  // -> { [ORDER]: { cost, labels, date, tracking: [] } } ; several labels on one order add up
  function buildLabels(parsed, { map, fileId }) {
    const get = (r, f) => (map[f] >= 0 ? r[map[f]] : undefined);
    const out = {};
    for (const r of parsed.rows) {
      const id = normOrder(get(r, "orderId"));
      const cost = num(get(r, "cost"));
      if (!id || cost == null) continue;
      if (/void|refund|cancel/i.test(String(get(r, "status") || ""))) continue;
      const x = (out[id] ||= { cost: 0, labels: 0, date: "", tracking: [], fileId, list: [] });
      const t = String(get(r, "tracking") || "").replace(/\s+/g, "").trim();
      const dt = parseDate(get(r, "date"));
      // each label once: the same label in two overlapping reports is matched by its tracking number
      const k = t || `row:${dt}:${Math.abs(cost)}:${x.list.length}`;
      if (x.list.some((l) => l.k === k)) continue;
      x.list.push({ k, cost: Math.abs(cost) });
      x.cost = r2(x.cost + Math.abs(cost));
      x.labels++;
      x.date = x.date || dt;
      if (t && !x.tracking.includes(t)) x.tracking.push(t);
    }
    return out;
  }

  // What you actually paid per $1 of listed item price: order total (after discounts, plus tax) / item subtotal.
  // Example: items listed at $450.31, you paid $417.47 -> 0.927. Every unit's cost is scaled by this.
  function effFactor(o) {
    const itemsSum = (o.items || []).reduce((n, i) => n + (i.lineTotal ?? (i.unitPrice != null ? i.unitPrice * (i.qty || 1) : 0)), 0);
    // cancelled items aren't charged: compare the total with the items as ordered
    const base = o.subtotal > 0 ? o.subtotal : itemsSum + (o.cancelValue || 0);
    return o.total > 0 && base > 0 ? o.total / base : 1;
  }
  // Per-item shipping and paid-per-unit. Shipping can be set per item (it.shipEach, e.g. a flat $1/unit);
  // whatever order shipping is left is spread over the other items by their value. Discounts and tax are
  // spread by value as before. A typed Paid/unit (it.paidEach) wins over everything.
  function unitCosts(o) {
    const items = o.items || [];
    const lineOf = (i) => i.lineTotal ?? (i.unitPrice != null ? i.unitPrice * (i.qty || 1) : 0);
    const itemsSum = items.reduce((n, i) => n + lineOf(i), 0);
    const setShip = items.reduce((n, i) => n + (i.shipEach != null ? i.shipEach * (i.qty || 1) : 0), 0);
    const anySet = items.some((i) => i.shipEach != null);
    if (o.shipping == null && !anySet) {
      const f = effFactor(o);
      return items.map((i) => ({ ship: null, shipSet: false, paid: i.paidEach ?? (i.unitPrice != null ? i.unitPrice * f : null), paidSet: i.paidEach != null, factor: f, ...spread(i) }));
    }
    const S = o.shipping != null ? o.shipping : setShip;
    const base = o.subtotal > 0 ? o.subtotal : itemsSum + (o.cancelValue || 0);
    const f = o.total > 0 && base > 0 ? (o.total - S) / base : 1;
    const left = Math.max(0, S - setShip);
    const restSum = items.reduce((n, i) => n + (i.shipEach == null ? lineOf(i) : 0), 0);
    return items.map((i) => {
      const q = i.qty || 1;
      const ship = i.shipEach != null ? i.shipEach : restSum > 0 ? (left * lineOf(i)) / restSum / q : 0;
      return { ship, shipSet: i.shipEach != null, paid: i.paidEach ?? (i.unitPrice != null ? i.unitPrice * f + ship : null), paidSet: i.paidEach != null, factor: f, ...spread(i) };
    });
  }
  // Lost units: cost per unit you actually got = paid/unit × ordered ÷ (ordered − lost)
  function spread(i) {
    const q = i.qty || 1,
      lost = Math.min(Math.max(0, Math.floor(i.lost || 0)), q);
    return lost ? { lost, gotFactor: lost < q ? q / (q - lost) : null } : {};
  }
  // ---------- inventory set aside for a year ----------
  // it.forYear = { "2027": 3 }: 3 units of this receipt line are that year's stock. Once an item has such a mark,
  // that year's sales are costed from those units (plus what was bought during the year), and earlier years
  // from the rest. Items with no mark keep the average of everything bought.
  // lots: [{ year, qty, eff, list, forYear }] (eff/list: what the line's qty units cost). null = use the average.
  function yearCost(lots, year, useEff) {
    const marked = [...new Set(lots.flatMap((l) => Object.entries(l.forYear || {}).filter(([, n]) => n > 0).map(([y]) => y)))].sort();
    if (!marked.length || !year) return null;
    const unitsFor = (l, y) => Math.max(0, Math.min(l.qty, l.forYear?.[y] ?? (l.year === y && !Object.values(l.forYear || {}).some((n) => n > 0) ? l.qty : 0)));
    let take;
    if (marked.includes(year)) take = (l) => unitsFor(l, year);
    else {
      const later = marked.filter((y) => y > year);
      if (!later.length) return null;
      take = (l) => Math.max(0, l.qty - later.reduce((n, y) => n + unitsFor(l, y), 0));
    }
    let units = 0,
      money = 0;
    for (const l of lots) {
      const n = take(l);
      if (!n) continue;
      units += n;
      money += ((useEff ? l.eff : l.list) / l.qty) * n;
    }
    return units ? money / units : null;
  }
  // ---------- match the shelf to receipts ----------
  // For every item with units available, set aside the latest units bought as this year's stock: available
  // now plus what already sold this year. rows: ledger rows; items: Veeqo stock items.
  // Units bought but not here yet: a recent order (45 days) that isn't delivered, minus what was marked
  // received. Lost units are already left out of qty.
  function onWayUnits(o, it, qty, now = Date.now()) {
    if (/deliver|cancel|return|refund|picked/i.test(o.status || "")) return 0;
    if (!(now - Date.parse(o.date || "") < 45 * 864e5)) return 0;
    return Math.max(0, qty - (it.received || 0));
  }
  function matchStock(rows, items, year) {
    const avail = new Map();
    for (const x of items) {
      const k = normSku(x.sku);
      if (x.avail > 0) avail.set(k || "id:" + avail.size, (avail.get(k) || 0) + x.avail);
    }
    const bySku = new Map();
    for (const r of rows) for (const k of [r.sku, ...(r.aliases || [])]) if (k && !bySku.has(normSku(k))) bySku.set(normSku(k), r);
    const out = { marks: [], matched: 0, units: 0, short: [], none: [] };
    const done = new Set();
    for (const [sku, n] of avail) {
      const r = bySku.get(sku);
      if (!r || !r.lots?.length) { out.none.push({ sku, units: n }); continue; }
      if (done.has(r)) continue;
      done.add(r);
      const have = [r.sku, ...(r.aliases || [])].reduce((t, k, i, all) => t + (all.findIndex((q) => normSku(q) === normSku(k)) === i ? avail.get(normSku(k)) || 0 : 0), 0);
      // units still on the way aren't in Veeqo yet, but they are the newest receipts
      let need = Math.max(0, have + (r.yearNet || 0) + r.lots.reduce((t, l) => t + (l.onWay || 0), 0));
      const total = need;
      for (const l of [...r.lots].sort((a, b) => b.date.localeCompare(a.date) || String(b.key).localeCompare(String(a.key)))) {
        const take = Math.min(l.qty, need);
        need -= take;
        out.marks.push({ key: l.key, idx: l.idx, year, n: take });
      }
      out.units += total - need;
      if (need) out.short.push({ sku: r.sku, title: r.title, missing: need });
      else out.matched++;
    }
    return out;
  }

  const ceil2 = (n) => Math.ceil(n * 100 - 1e-9) / 100;

  // Lowest price that still hits the target. basis "roi": profit >= target% of cost. "margin": profit >= target% of price.
  function minPrice({ cost, ship, feePct, fixed, target, basis }) {
    if (cost == null || !(cost >= 0)) return null;
    const f = (feePct || 0) / 100,
      t = (target || 0) / 100;
    const extra = (ship || 0) + (fixed || 0);
    const d = basis === "margin" ? 1 - f - t : 1 - f;
    if (d <= 0) return null;
    const need = basis === "margin" ? cost + extra : cost * (1 + t) + extra;
    return ceil2(need / d);
  }

  const tokens = (s) => new Set(String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  function similarity(a, b) {
    const A = tokens(a),
      B = tokens(b);
    if (!A.size || !B.size) return 0;
    let i = 0;
    for (const w of A) if (B.has(w)) i++;
    return i / (A.size + B.size - i);
  }

  // orders: saved orders object; sales: array of lines;
  // cfg: { target, basis, fee:{amazon,walmart,ebay} %, orderFee:{…} $ per order, fixed $/unit, useEff, skuLinks, costOverride }
  // Cost per unit = the average of every unit you bought of that SKU (what you actually paid, if useEff).
  // Profit per sale line = item price + shipping charged − fees − your shipping cost − other cost − units × cost.
  // Label costs from a labels report become the shipping cost of that order's lines (spread by sale value).
  function withLabels(lines, labels) {
    const labelOf = {};
    if (!labels || !Object.keys(labels).length) return { lines, labelOf };
    const out = lines.map((l) => ({ ...l }));
    const byId = {};
    for (const l of out) (byId[normOrder(l.orderId)] ||= []).push(l);
    for (const [id, ls] of Object.entries(byId)) {
      const lab = labels[id];
      if (!id || !lab) continue;
      labelOf[id] = lab;
      // the label belongs to the sale lines; refunds and fee lines in the same order don't share it
      // (an order sold and refunded nets to ~$0, and dividing by that gave absurd shares)
      const sale = ls.filter((l) => !l.kind || l.kind === "sale");
      const to = sale.length ? sale : ls;
      const gOf = (l) => Math.max(0, (l.revenue || 0) + (l.shipCharged || 0));
      const g = to.reduce((n, l) => n + gOf(l), 0);
      for (const l of to) l.shipping = g >= 0.5 ? (lab.cost * gOf(l)) / g : lab.cost / to.length;
    }
    return { lines: out, labelOf };
  }
  // sales = the lines to count (e.g. today's); history = every line you have, used for shipping averages.
  function buildLedger({ orders, sales, labels, cfg, history }) {
    // orders still awaiting payment are listed as pending and count nowhere until they're paid
    const waiting = (sales || []).filter((l) => l.pending);
    sales = (sales || []).filter((l) => !l.pending);
    if (history) history = history.filter((l) => !l.pending);
    const c = { target: 22, basis: "roi", fixed: 0, useEff: true, skuLinks: {}, costOverride: {}, unsellable: {}, replaced: {}, ...cfg };
    c.fee = { amazon: 15, walmart: 15, ebay: 13.6, ...(cfg?.fee || {}) };
    c.orderFee = { amazon: 0, walmart: 0, ebay: 0.4, ...(cfg?.orderFee || {}) };
    const blank = () => ({ units: 0, revenue: 0, revUnits: 0, shipCharged: 0, shipping: 0, shipUnits: 0, fees: 0, feeRevenue: 0, profit: 0, profitUnits: 0, gross: 0 });
    const rows = new Map();
    const row = (sku) => {
      if (!rows.has(sku)) rows.set(sku, { sku, title: "", returned: 0, lost: 0, notBack: 0, replaced: 0, bought: 0, received: 0, spend: 0, effSpend: 0, priced: 0, orders: new Set(), stores: new Set(), noSku: false, sold: Object.fromEntries(MARKETS.map((m) => [m, blank()])), aliases: new Set(), refs: [], recovered: 0, recLines: 0, lots: [], cogsSum: 0 });
      return rows.get(sku);
    };
    const mkOf = (l) => (MARKETS.includes(l.market) ? l.market : "amazon");

    // Held receipts (saved for later) aren't counted as bought; their units are listed per item so
    // you can see what's in reserve. Moving a receipt out of "held" makes it count.
    const heldBy = new Map();
    for (const o of Object.values(orders || {})) {
      if (!o.held || o.status === "Cancelled" || o.category === "supplies") continue;
      for (const it of o.items || []) {
        let sku = normSku(it.sku);
        if (sku && c.skuLinks[sku]) sku = c.skuLinks[sku];
        if (!sku) continue;
        const h = heldBy.get(sku) || { units: 0, orders: 0, keys: new Set() };
        h.units += it.qty || 1;
        h.keys.add(o.key);
        h.orders = h.keys.size;
        heldBy.set(sku, h);
      }
    }
    for (const o of Object.values(orders || {})) {
      if (o.status === "Cancelled" || o.category === "supplies" || o.held) continue; // supplies are an expense, not stock; held receipts wait
      const costs = unitCosts(o);
      for (const [idx, it] of (o.items || []).entries()) {
        let sku = normSku(it.sku);
        const noSku = !sku;
        if (sku && c.skuLinks[sku]) {
          row(c.skuLinks[sku]).aliases.add(sku); // merged: this receipt SKU counts toward the main item
          sku = c.skuLinks[sku];
        }
        if (noSku) {
          // No SKU on the receipt: group identical titles under a title key so the item still shows up.
          const t = String(it.title || "").toLowerCase().replace(/\s+/g, " ").trim();
          if (!t) continue;
          sku = "NOSKU: " + t.slice(0, 60);
        }
        const ordered = it.qty || 1;
        // Units paid for that never arrived (it.lost): you still paid for them, so the order's cost is
        // spread over the units you got. 5 bought at $1, 2 lost -> 3 units at $1.67.
        const lostIn = Math.min(Math.max(0, Math.floor(it.lost || 0)), ordered);
        const qty = ordered - lostIn;
        const line = it.lineTotal ?? (it.unitPrice != null ? it.unitPrice * ordered : null);
        const r = row(sku);
        r.noSku = noSku;
        r.title = r.title || it.title;
        r.bought += qty;
        r.lostTransit = (r.lostTransit || 0) + lostIn;
        r.refs.push([o.key, idx]); // which receipt lines make up this item (for editing their SKU)
        r.received += Math.min(it.received || 0, qty);
        r.orders.add(o.key);
        r.stores.add(o.store || o.site);
        if (line != null) {
          r.priced += qty; // all lost: the money still counts and spreads over this item's other receipts
          r.spend += line;
          r.effSpend += (costs[idx].paid ?? line / ordered) * ordered;
          if (qty > 0) r.lots.push({ year: String(o.date || "").slice(0, 4), qty, eff: (costs[idx].paid ?? line / ordered) * ordered, list: line, forYear: it.forYear, onWay: onWayUnits(o, it, qty), key: o.key, idx, date: String(o.date || "") });
        }
      }
    }
    const notCancelled = (l) => !/cancel/i.test(l.status || "");
    // a label kept as a fee line (its sale wasn't in that report) is dropped when another report has
    // the same label attached to the sale
    const inLabels = (l) => {
      const lab = labels?.[normOrder(l.orderId)];
      if (!lab || !l.labelKeys?.length) return false;
      const keys = new Set(Object.values(lab.parts || { x: lab }).flatMap((p) => (p.list || []).map((x) => x.k)));
      return l.labelKeys.some((k) => keys.has(k));
    };
    // Guard against impossible numbers (an order number or ZIP read as a shipping cost in an older import):
    // they're ignored and counted, so one bad cell can't wreck every total.
    const bad = { ship: 0, labels: 0, examples: [] };
    const MAXSHIP = 1000;
    const fin = (v) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
    const cleanLines = (ls, count) =>
      (ls || []).map((l) => {
        const x = { ...l, revenue: fin(l.revenue), shipCharged: fin(l.shipCharged) ?? 0, fee: fin(l.fee), qty: fin(l.qty) ?? 0 };
        const sh = fin(l.shipping);
        if (l.shipping != null && (sh == null || Math.abs(sh) > MAXSHIP)) {
          x.shipping = null;
          if (count) (bad.ship++, bad.examples.length < 5 && bad.examples.push(`${l.market} ${l.orderId || l.key}: ${String(l.shipping).slice(0, 24)}`));
        } else x.shipping = sh;
        return x;
      });
    const okLabels = {};
    for (const [id, lab] of Object.entries(labels || {})) {
      const cst = fin(lab?.cost);
      if (cst == null || Math.abs(cst) > MAXSHIP * Math.max(1, lab.labels || 1)) {
        bad.labels++;
        if (bad.examples.length < 5) bad.examples.push(`label ${id}: ${String(lab?.cost).slice(0, 24)}`);
        continue;
      }
      okLabels[id] = { ...lab, cost: cst };
    }
    // shipping you typed on an order (Sales & Profit, Your shipping cell) counts like a label for it
    for (const [id, v] of Object.entries(c.shipTyped || {})) {
      const n = fin(v);
      // a real label from a report wins over what you typed
      if (n != null && n >= 0 && n <= MAXSHIP && !okLabels[normOrder(id)]) okLabels[normOrder(id)] = { cost: n, labels: 1, tracking: [], typed: true };
    }
    labels = okLabels;
    sales = cleanLines(sales, true);
    if (history) history = cleanLines(history, false);
    // The same sale from two different reports (e.g. an orders report and a transaction report, or
    // Walmart's two formats) gets two different keys. Same market, order, item and kind, from different
    // files, with the same units and amount: count it once, keeping the report with real fees.
    const dupes = { lines: 0, units: 0, examples: [] };
    const dedupe = (list, count) => {
      const groups = new Map();
      for (const l of list) {
        if (!l.orderId || (l.kind && l.kind !== "sale" && l.kind !== "refund")) continue;
        const g = `${l.market}|${normOrder(l.orderId)}|${String(l.sku || "").replace(/^TITLE: /, "").toUpperCase()}|${l.kind || "sale"}`;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(l);
      }
      const drop = new Set();
      for (const ls of groups.values()) {
        const files = new Map();
        for (const l of ls) {
          const f = l.fileId || "?";
          if (!files.has(f)) files.set(f, { lines: [], qty: 0, ret: 0, money: 0, hasMoney: false, fees: 0 });
          const x = files.get(f);
          x.lines.push(l);
          x.qty += l.qty || 0;
          x.ret += l.returned || 0;
          if (l.revenue != null) ((x.money += l.revenue), (x.hasMoney = true));
          if (l.fee != null) x.fees++;
        }
        if (files.size < 2) continue;
        // best report first: has real fees, then has amounts, then more lines
        const ranked = [...files.values()].sort((a, b) => (b.fees > 0) - (a.fees > 0) || b.hasMoney - a.hasMoney || b.lines.length - a.lines.length);
        const kept = [ranked[0]];
        for (const x of ranked.slice(1)) {
          const same = kept.some((k) => k.qty === x.qty && k.ret === x.ret && (!k.hasMoney || !x.hasMoney || Math.abs(k.money - x.money) < 0.05));
          if (same) {
            for (const l of x.lines) drop.add(l);
            if (count) {
              dupes.lines += x.lines.length;
              dupes.units += x.qty || x.ret;
              if (dupes.examples.length < 8) dupes.examples.push(`${x.lines[0].market} ${x.lines[0].orderId} ${x.lines[0].sku} (${x.lines[0].kind || "sale"})`);
            }
          } else kept.push(x); // a different part of the order (e.g. shipped in two parts): keep it
        }
      }
      return drop.size ? list.filter((l) => !drop.has(l)) : list;
    };
    sales = dedupe(sales, true);
    if (history) history = dedupe(history, false);
    // a refund with no SKU belongs to the item its order sold (so the return counts against that item)
    {
      const skuOf = new Map();
      for (const l of [...(history || []), ...sales]) if ((!l.kind || l.kind === "sale") && l.sku && !/^TITLE: $/.test(l.sku)) skuOf.set(normOrder(l.orderId), l.sku);
      const fill = (l) => (l.kind === "refund" && (!l.sku || /^TITLE: $/.test(l.sku)) && skuOf.has(normOrder(l.orderId)) ? { ...l, sku: skuOf.get(normOrder(l.orderId)) } : l);
      sales = sales.map(fill);
      if (history) history = history.map(fill);
      // a claim or chargeback with no quantity covers the units its order sold
      const soldIn = new Map();
      for (const l of [...(history || []), ...sales]) if ((!l.kind || l.kind === "sale") && l.qty > 0) soldIn.set(normOrder(l.orderId), Math.max(soldIn.get(normOrder(l.orderId)) || 0, l.qty));
      const units = (l) => (l.kind === "refund" && !l.returned && /^refund: /i.test(l.status || "") && soldIn.get(normOrder(l.orderId)) ? { ...l, returned: soldIn.get(normOrder(l.orderId)) } : l);
      sales = sales.map(units);
      if (history) history = history.map(units);
    }
    const { lines: live, labelOf } = withLabels((sales || []).filter((l) => notCancelled(l) && !inLabels(l)), labels);
    const histW = history ? withLabels(history.filter(notCancelled), labels) : { lines: live, labelOf };
    const hist = histW.lines,
      labelOfH = histW.labelOf;
    for (const l of hist) if (l.shipping != null && Math.abs(l.shipping) > MAXSHIP * Math.max(1, Math.abs(l.qty || 0))) l.shipping = null;
    for (const l of live)
      if (l.shipping != null && Math.abs(l.shipping) > MAXSHIP * Math.max(1, Math.abs(l.qty || 0))) {
        bad.ship++;
        if (bad.examples.length < 5) bad.examples.push(`${l.market} ${l.orderId || l.key}: ${l.shipping}`);
        l.shipping = null;
      }
    // your shipping per unit, learned from every sale with a known shipping cost
    const shipHist = new Map();
    let gShip = 0,
      gUnits = 0;
    for (const l of hist) {
      if (l.shipping == null || l.fba || (l.kind && l.kind !== "sale")) continue;
      const sku = c.skuLinks[l.sku] || l.sku;
      const h = shipHist.get(sku) || { ship: 0, units: 0, files: new Set(), labels: 0 };
      h.ship += l.shipping;
      h.units += l.qty;
      if (labelOfH[normOrder(l.orderId)]) h.labels += l.qty;
      else if (l.fileId) h.files.add(l.fileId); // the shipping cost came from this report's own column
      shipHist.set(sku, h);
      gShip += l.shipping;
      gUnits += l.qty;
    }
    for (const l of live) {
      if (l.kind === "charge" || l.kind === "orderfee") continue;
      const sku = c.skuLinks[l.sku] || l.sku;
      const r = row(sku);
      if (sku !== l.sku) r.aliases.add(l.sku);
      if (!r.title) r.title = String(l.title || "").replace(/^TITLE: /, "");
      if (!r.soldTitle) r.soldTitle = l.title;
      if (l.kind === "refund") {
        // refunds count in profit (by order), not in units sold or average price; sellable returns go back to stock
        r.returned += l.returned || 0;
        // only units that actually came back can be lost (a money-only refund has none)
        // unsellable[key]: true = came back but can't be sold, "lost" = never came back
        if (c.unsellable[l.key]) r.lost += l.returned || 0;
        if (c.unsellable[l.key] === "lost") r.notBack += l.returned || 0;
        continue;
      }
      const m = r.sold[mkOf(l)];
      m.units += l.qty;
      if (l.revenue != null) ((m.revenue += l.revenue), (m.revUnits += l.qty), (m.shipCharged += l.shipCharged || 0));
      if (l.shipping != null) ((m.shipping += l.shipping), (m.shipUnits += l.qty));
      if (l.fee != null && l.revenue) ((m.fees += l.fee), (m.feeRevenue += l.revenue + (l.shipCharged || 0)));
    }

    // Your shipping cost per unit when a line doesn't say: this SKU's average, else the setting, else everyone's average, else 0.
    // "Est. shipping/unit" setting, when given, beats the all-items average for items with no history.
    const globalShip = c.shipEst != null && c.shipEst !== "" && Number.isFinite(Number(c.shipEst)) ? Number(c.shipEst) : gUnits ? gShip / gUnits : 0;
    const costOf = new Map();
    for (const r of rows.values()) {
      const override = c.costOverride[r.sku];
      let cost = null,
        costSource = "none";
      if (override != null && override !== "" && Number.isFinite(Number(override))) (cost = Number(override)), (costSource = "manual");
      else if (r.bought > 0 && r.priced) (cost = (c.useEff ? r.effSpend : r.spend) / r.priced), (costSource = "receipts");
      const average = cost;
      // the cost of a sale made in a given year; a typed cost always wins
      const byYear = new Map();
      const costIn = (y) => {
        if (costSource !== "receipts") return average;
        if (!byYear.has(y)) byYear.set(y, yearCost(r.lots, y, c.useEff) ?? average);
        return byYear.get(y);
      };
      const thisYear = String(c.nowYear || new Date().getFullYear());
      const marked = r.lots.some((l) => Object.values(l.forYear || {}).some((n) => n > 0));
      cost = costIn(thisYear); // what the next sale costs
      const h = shipHist.get(r.sku);
      const shipFrom = h?.units
        ? { kind: "sku", units: h.units, total: r2(h.ship), files: [...h.files], labels: h.labels }
        : c.shipEst != null && c.shipEst !== "" && Number.isFinite(Number(c.shipEst))
          ? { kind: "setting" }
          : { kind: "all", units: gUnits, total: r2(gShip) };
      costOf.set(r.sku, { cost, costIn, marked, costSource, shipUnit: h?.units ? h.ship / h.units : globalShip, shipAvg: h?.units ? h.ship / h.units : null, shipFrom });
    }

    // ---- every sale line priced out, then grouped by order ----
    const byOrder = new Map();
    for (const l of live) {
      const k = l.kind === "charge" ? l.market + "|charges|" + l.date : l.market + "|" + (l.orderId || l.key);
      if (!byOrder.has(k)) byOrder.set(k, []);
      byOrder.get(k).push(l);
    }
    // a refund or adjustment line often has no item title: borrow it from the order's sale (any date)
    const titleByOrder = new Map(),
      skuByOrder = new Map();
    for (const l of hist)
      if ((!l.kind || l.kind === "sale") && l.orderId) {
        const k = normOrder(l.orderId);
        if (l.title && !titleByOrder.has(k)) titleByOrder.set(k, String(l.title).replace(/^TITLE: /, ""));
        if (l.sku && !skuByOrder.has(k)) skuByOrder.set(k, l.sku);
      }
    const ordersOut = [];
    // a refund is costed like the sale it undoes
    const soldYear = new Map();
    for (const l of hist) if ((!l.kind || l.kind === "sale") && l.orderId && l.date) soldYear.set(normOrder(l.orderId), l.date.slice(0, 4));
    const yearOf = (l) => (l.kind === "refund" && soldYear.get(normOrder(l.orderId))) || String(l.date || "").slice(0, 4);
    for (const [k, lines] of byOrder) {
      const mk = mkOf(lines[0]);
      const grossOf = (l) => (l.revenue || 0) + (l.shipCharged || 0);
      const gross = lines.reduce((n, l) => n + grossOf(l), 0);
      const isCharges = lines[0].kind === "charge";
      const o = { key: k, charges: isCharges, label: labelOf[normOrder(lines[0].orderId)] || null, market: mk, orderId: lines[0].orderId, date: lines.map((l) => l.date).filter(Boolean).sort()[0] || "", status: lines[0].status || "", items: [], units: 0, sale: 0, shipCharged: 0, fees: 0, feesEstimated: false, shipping: 0, noShipInfo: false, cogs: 0, other: 0, profit: null, missingCost: false };
      const saleLines = lines.filter((l) => !l.kind || l.kind === "sale");
      // placed in an earlier year than it counts in
      const early = saleLines.find((l) => l.from);
      if (early) ((o.from = early.from), (o.paid = early.live ? "" : early.date));
      const saleGross = saleLines.reduce((n, l) => n + grossOf(l), 0);
      for (const l of lines) {
        const extra = l.kind && l.kind !== "sale"; // refund, order fee, account charge: no cost of goods
        const sku = c.skuLinks[l.sku] || l.sku;
        const cs = costOf.get(sku) || { cost: null, shipUnit: globalShip };
        const g = grossOf(l);
        const share = saleGross > 0 ? g / saleGross : 1 / (saleLines.length || 1);
        // the per-order fee is only added to estimates; a report's real fees already include it
        const fee = l.fee != null ? l.fee : (g * c.fee[mk]) / 100 + (extra ? 0 : c.orderFee[mk] * share);
        // no label and no shipping in the report: nothing is added (the order is marked "no shipping info")
        const ship = l.shipping != null ? l.shipping : 0;
        const other = c.fixed * l.qty;
        // Returns: the sale already counted the item's cost. A sellable return puts the item back on
        // your shelf, so its cost comes back (negative cost of goods). An unsellable one doesn't: the
        // cost stays lost, and that's the whole difference.
        const isRefund = l.kind === "refund";
        const unit = cs.costIn ? cs.costIn(yearOf(l)) : cs.cost;
        const lostUnits = isRefund && c.unsellable[l.key] ? l.returned || 0 : 0;
        const backUnits = isRefund && !lostUnits ? l.returned || 0 : 0;
        const cogs = isRefund ? (backUnits && unit != null ? -unit * backUnits : 0) : extra ? 0 : unit == null ? null : unit * l.qty;
        const profit = l.revenue == null || cogs == null ? null : g - fee - ship - other - cogs;
        o.items.push({ fba: !!l.fba, kind: l.kind || "sale", key: l.key, unsellable: !!c.unsellable[l.key] && c.unsellable[l.key] !== "lost", notReturned: c.unsellable[l.key] === "lost", lostCost: lostUnits && unit != null ? unit * lostUnits : 0, reason: l.status || "", returned: l.returned || 0, sku: sku || (l.kind === "refund" ? skuByOrder.get(normOrder(l.orderId)) || "" : ""), title: String(l.title || (l.kind === "refund" ? titleByOrder.get(normOrder(l.orderId)) : "") || "").replace(/^TITLE: /, ""), qty: l.qty, sale: l.revenue, shipCharged: l.shipCharged || 0, fee, ship, cogs, cost: unit, profit });
        o.units += l.qty;
        o.sale += l.revenue || 0;
        o.shipCharged += l.shipCharged || 0;
        o.fees += fee;
        if (l.fee == null && !extra) o.feesEstimated = true;
        if (l.kind === "refund") o.refunded = (o.refunded || 0) + -(l.revenue || 0) - (l.shipCharged || 0);
        o.shipping += ship;
        if (l.shipping == null && !extra) o.noShipInfo = true;
        o.other += other;
        if (cogs == null) o.missingCost = true;
        else o.cogs += cogs;
        // per-SKU totals
        const m = rows.get(sku)?.sold[mk];
        if (m && profit != null) ((m.profit += profit), (m.profitUnits += l.qty), (m.gross += g), (rows.get(sku).cogsSum += cogs));
        // money recovered: what the sale brought back after fees and your shipping (refunds take it back)
        const rr = rows.get(sku);
        if (rr && !isCharges && l.kind !== "orderfee") ((rr.recovered += g - fee - ship), rr.recLines++);
      }
      // a replacement you sent for this order: one more unit out of stock, its cost and shipping on this order
      const rep = !isCharges && c.replaced[normOrder(o.orderId)];
      const repQty = rep ? Number(typeof rep === "object" ? rep.qty : rep) || 0 : 0;
      if (repQty > 0) {
        const sl = saleLines[0] || lines[0];
        const sku = c.skuLinks[sl.sku] || sl.sku || skuByOrder.get(normOrder(o.orderId)) || "";
        const cs = costOf.get(sku) || { cost: null, shipUnit: globalShip };
        const typedShip = typeof rep === "object" && rep.ship != null && rep.ship !== "" ? Number(rep.ship) : null;
        const ship = typedShip != null ? typedShip : (cs.shipUnit || 0) * repQty;
        const unit = cs.costIn ? cs.costIn(String(o.date || "").slice(0, 4)) : cs.cost;
        const cogs = unit == null ? null : unit * repQty;
        o.items.push({ kind: "replacement", key: "rep|" + normOrder(o.orderId), sku, title: String(sl.title || titleByOrder.get(normOrder(o.orderId)) || "").replace(/^TITLE: /, ""), qty: repQty, sale: 0, shipCharged: 0, fee: 0, ship, shipEstimated: typedShip == null, cogs, cost: unit, profit: cogs == null ? null : -ship - cogs });
        o.replaced = repQty;
        o.shipping += ship;
        if (cogs == null) o.missingCost = true;
        else o.cogs += cogs;
        const rr = rows.get(sku);
        if (rr) {
          rr.replaced += repQty;
          const m = rr.sold[mk];
          if (m && cogs != null) m.profit -= ship + cogs;
          if (!isCharges) rr.recovered -= ship;
        }
      }
      if (isCharges) ((o.orderId = "Account fees"), (o.date = lines[0].date));
      if (!o.missingCost) {
        o.profit = r2(o.sale + o.shipCharged - o.fees - o.shipping - o.other - o.cogs);
        o.roi = o.cogs > 0 ? o.profit / o.cogs : null;
        o.margin = o.sale + o.shipCharged > 0 ? o.profit / (o.sale + o.shipCharged) : null;
      }
      ordersOut.push(o);
    }
    const pend = new Map();
    for (const l of waiting) {
      const k = l.market + "|" + l.orderId;
      if (!pend.has(k)) pend.set(k, { key: k, pending: true, amount: 0, charges: false, label: null, market: mkOf(l), orderId: l.orderId, date: l.date || "", from: l.from, paid: "", status: "Pending", items: [], units: 0, sale: 0, shipCharged: 0, fees: 0, feesEstimated: false, shipping: 0, noShipInfo: false, cogs: 0, other: 0, profit: null, missingCost: false });
      const o = pend.get(k);
      o.amount += l.revenue || 0;
      o.items.push({ kind: "pending", key: l.key, sku: c.skuLinks[l.sku] || l.sku, title: String(l.title || "").replace(/^TITLE: /, ""), qty: l.qty, sale: 0, shipCharged: 0, fee: 0, ship: 0, cogs: 0, cost: null, profit: null });
    }
    ordersOut.push(...pend.values());
    ordersOut.sort((a, b) => (b.date || "").localeCompare(a.date || "") || String(b.orderId).localeCompare(String(a.orderId)));

    const boughtList = [...rows.values()].filter((r) => r.bought > 0);
    const yearNow = String(c.nowYear || new Date().getFullYear());
    const netThisYear = new Map();
    for (const o of ordersOut)
      for (const i of o.items) {
        const sku = c.skuLinks[i.sku] || i.sku;
        let n = 0;
        if ((i.kind === "sale" || i.kind === "replacement") && String(o.date || "").slice(0, 4) === yearNow) n = i.qty || 0;
        else if (i.kind === "refund" && !i.unsellable && !i.notReturned && (soldYear.get(normOrder(o.orderId)) || String(o.date || "").slice(0, 4)) === yearNow) n = -(i.returned || 0);
        if (n) netThisYear.set(sku, (netThisYear.get(sku) || 0) + n);
      }
    const out = [];
    for (const r of rows.values()) {
      const soldTotal = MARKETS.reduce((n, mk) => n + r.sold[mk].units, 0);
      const { cost, costSource, shipUnit: shipFallback, shipAvg } = costOf.get(r.sku);
      const per = {};
      let totalProfit = 0,
        profitUnits = 0,
        gross = 0;
      for (const mk of MARKETS) {
        const m = r.sold[mk];
        const avgSell = m.revUnits ? m.revenue / m.revUnits : null;
        const shipUnit = m.shipUnits ? m.shipping / m.shipUnits : shipFallback;
        const feePct = m.feeRevenue ? (100 * m.fees) / m.feeRevenue : c.fee[mk];
        per[mk] = {
          units: m.units, avgSell, shipUnit, feePct, hasShip: m.shipUnits > 0 || shipAvg != null,
          avgShipCharged: m.revUnits ? m.shipCharged / m.revUnits : 0,
          // assumes one unit per order for the per-order fee; shipping the buyer pays counts toward the price
          minPrice: minPrice({ cost, ship: shipUnit - (m.revUnits ? m.shipCharged / m.revUnits : 0), feePct, fixed: c.fixed + c.orderFee[mk], target: c.target, basis: c.basis }),
          profit: m.profitUnits ? r2(m.profit) : null,
        };
        totalProfit += m.profit;
        profitUnits += m.profitUnits;
        gross += m.gross;
      }
      // Stock of an item with units set aside for this year counts only those units (plus anything bought this
      // year) against this year's sales: what was sold before belongs to earlier stock.
      const yearNet = netThisYear.get(r.sku) || 0;
      let left = r.bought - soldTotal + r.returned - r.lost - r.replaced;
      if (r.lots.some((l) => l.forYear?.[yearNow] > 0)) {
        const marks = (l) => Object.values(l.forYear || {}).some((n) => n > 0);
        left = r.lots.reduce((n, l) => n + Math.max(0, Math.min(l.qty, l.forYear?.[yearNow] ?? (l.year === yearNow && !marks(l) ? l.qty : 0))), 0) - yearNet;
      }
      const yearStock = r.lots.some((l) => l.forYear?.[yearNow] > 0);
      const onWay = r.lots.reduce((n, l) => n + Math.min(l.onWay || 0, yearStock ? l.forYear?.[yearNow] || 0 : l.qty), 0);
      // items with year stock have different costs per year: use what the sales actually cost
      const spentOnSold = costOf.get(r.sku).marked ? r.cogsSum : cost * profitUnits;
      const roi = cost > 0 && profitUnits && spentOnSold > 0 ? totalProfit / spentOnSold : null;
      const margin = gross > 0 ? totalProfit / gross : null;
      const metric = c.basis === "margin" ? margin : roi;
      let suggestion = null;
      if (cost == null && soldTotal) {
        let best = { score: 0 };
        for (const b of boughtList) {
          const score = similarity(r.soldTitle || r.title, b.title);
          if (score > best.score) best = { score, sku: b.sku, title: b.title };
        }
        if (best.score >= 0.4) suggestion = best;
      }
      out.push({
        refs: r.refs, recovered: r2(r.recovered), hasSales: r.recLines > 0, soldTitleShow: r.soldTitle || "",
        sku: r.sku, noSku: r.noSku, orders: r.orders.size, stores: [...r.stores], listed: r.priced ? r.spend / r.priced : null, spent: r.effSpend, lostTransit: r.lostTransit || 0, aliases: [...r.aliases], title: r.title, held: heldBy.get(r.sku)?.units || 0, heldOrders: heldBy.get(r.sku)?.orders || 0, bought: r.bought, received: r.received, spend: r2(r.spend),
        cost, costSource, soldTotal, netSold: soldTotal - r.returned, returned: r.returned, lost: r.lost, notBack: r.notBack, replaced: r.replaced, left, onWay, yearNet, lots: r.lots, per,
        shipAvg,
        profitPerUnit: profitUnits ? totalProfit / profitUnits : null,
        totalProfit: profitUnits ? r2(totalProfit) : null, roi, margin,
        below: metric != null && metric * 100 < c.target - 1e-9,
        suggestion,
      });
    }
    out.sort((a, b) => b.soldTotal - a.soldTotal || a.sku.localeCompare(b.sku));
    const totals = out.reduce(
      (t, x) => ({
        units: t.units + x.soldTotal,
        profit: t.profit + (x.totalProfit || 0),
        below: t.below + (x.below ? 1 : 0),
        unpriced: t.unpriced + (x.cost == null && x.soldTotal ? 1 : 0),
      }),
      { units: 0, profit: 0, below: 0, unpriced: 0 },
    );
    totals.orders = ordersOut.length;
    totals.bad = bad;
    totals.ordersMissing = ordersOut.filter((o) => o.missingCost).length;
    totals.sales = r2(ordersOut.reduce((n, o) => n + o.sale + o.shipCharged, 0));
    return { rows: out, totals, orders: ordersOut, dupes };
  }

  const api = { matchStock, buildTracking, LABEL_FIELDS, LABEL_LABELS, detectLabelMapping, buildLabels, normOrder, parseDate, MARKETS, effFactor, unitCosts, FIELDS, LABELS, parseCSV, detectMapping, buildLines, buildLedger, yearCost, minPrice, similarity, normSku, num };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SalesLib = api;
})(typeof self !== "undefined" ? self : this);
