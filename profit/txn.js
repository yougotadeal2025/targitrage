// Transaction / payout reports: every money movement per order, so fees, refunds and labels are real.
//  - Amazon: Payments → Reports Repository → Date Range → Transaction (CSV)
//  - eBay:   Payments → Reports → Transaction report (CSV)
//  - Walmart: Payments → Reconciliation report (one row per amount, "Amount Type")
// parseTxn(parsed) -> null (not a transaction report) or
//   { market, lines: [sales lines], labels: { ORDER: {cost, labels, date, tracking:[]} }, summary }
// Sales line kinds: "sale" (default), "refund", "orderfee" (extra fee on an order, e.g. promoted
// listings), "charge" (account fee not tied to an order, e.g. subscription or storage).
(function (root) {
  const S = root.SalesLib || (typeof require !== "undefined" ? require("./sales.js") : null);
  const num = (v) => S.num(v) ?? 0;
  const low = (h) => String(h || "").trim().toLowerCase();

  // The real header row can sit under a few lines of text (Amazon, eBay).
  function rebase(parsed, want) {
    const all = [parsed.headers, ...parsed.rows];
    for (let i = 0; i < Math.min(all.length, 25); i++) {
      const h = all[i].map(low);
      if (want.every((w) => h.some((x) => (w instanceof RegExp ? w.test(x) : x === w)))) return { headers: all[i].map((x) => String(x).trim()), rows: all.slice(i + 1) };
    }
    return null;
  }
  const colGetter = (headers) => {
    const H = headers.map(low);
    const idx = (...names) => {
      for (const n of names) {
        const i = H.findIndex((h) => (n instanceof RegExp ? n.test(h) : h === n));
        if (i >= 0) return i;
      }
      return -1;
    };
    return { H, idx };
  };
  const keyOf = (...p) => p.map((x) => String(x ?? "")).join("|");

  // ---------------- Amazon ----------------
  function amazon(parsed) {
    const t = rebase(parsed, ["type", "order id", "sku", "product sales", "total"]);
    if (!t) return null;
    const { H, idx } = colGetter(t.headers);
    const c = {
      date: idx("date/time", /date/), type: idx("type"), order: idx("order id"), sku: idx("sku"), desc: idx("description"), qty: idx("quantity"),
      fulfil: idx("fulfillment", "fulfilment"), sales: idx("product sales"), ship: idx("shipping credits"), gift: idx("gift wrap credits"), promo: idx("promotional rebates"), total: idx("total"),
    };
    // every fee column: selling fees, fba fees, other transaction fees, other, regulatory fee (+ its tax)
    const feeCols = H.map((h, i) => (/fees?$|^other$|regulatory fee/.test(h) ? i : -1)).filter((i) => i >= 0);
    const out = { market: "amazon", lines: [], labels: {}, summary: { rows: 0, orders: 0, refunds: 0, labels: 0, charges: 0, skipped: 0 } };
    for (const r of t.rows) {
      const type = String(r[c.type] || "").trim();
      if (!type) continue;
      out.summary.rows++;
      const order = String(r[c.order] || "").trim();
      const date = S.parseDate(r[c.date]);
      const total = num(r[c.total]);
      const sku = S.normSku(r[c.sku]);
      const desc = String(r[c.desc] || "").trim();
      if (/^transfer$/i.test(type)) {
        out.summary.skipped++;
        continue;
      }
      if (/shipping services/i.test(type) || (/adjustment/i.test(type) && /shipping|label|carrier/i.test(desc) && order)) {
        if (!order) {
          out.lines.push(charge("amazon", date, desc || type, -total, r));
          continue;
        }
        addLabel(out, order, -total, date, "amz:" + r[c.date] + ":" + total + ":" + desc);
        continue;
      }
      // Refund-like rows: "Refund", "Chargeback Refund", "A-to-z Guarantee Claim" (money back to the buyer)
      const refundLike = /^refund$|chargeback refund|a-to-z|guarantee claim/i.test(type);
      if ((/^order$/i.test(type) || refundLike) && order) {
        const refund = refundLike;
        let sale = num(r[c.sales]) + num(r[c.promo]) + (c.gift >= 0 ? num(r[c.gift]) : 0);
        const shipC = num(r[c.ship]);
        let fees = -feeCols.reduce((n, i) => n + num(r[i]), 0);
        // claim rows (A-to-z, chargebacks) often carry only the total, in "other": that's money back to
        // the buyer, not a fee
        if (refund && !sale && !shipC && total) ((sale = total), (fees = 0));
        const qty = Math.abs(Math.round(num(r[c.qty]))) || (refund ? 0 : 1);
        out.lines.push({
          key: keyOf("amazon", type.toLowerCase(), order, sku, r[c.date], total), market: "amazon", kind: refund ? "refund" : "sale", orderId: order, sku: sku || "TITLE: " + desc.toUpperCase().slice(0, 60), title: desc.slice(0, 140), date,
          qty: refund ? 0 : qty, returned: refund ? qty : 0, revenue: sale, shipCharged: shipC, fee: fees, shipping: /amazon/i.test(r[c.fulfil] || "") ? 0 : null, fba: /amazon/i.test(r[c.fulfil] || ""), status: refund ? (/^refund$/i.test(type) ? "Refund" : "Refund: " + type) : "", net: total,
        });
        refund ? out.summary.refunds++ : out.summary.orders++;
        continue;
      }
      // anything else: a fee or credit on an order, or on the account. FBA shipment ids (FBA19…)
      // and other non-order ids count as account fees.
      if (/^\d{3}-\d{7}-\d{7}$/.test(order)) out.lines.push(orderFee("amazon", order, date, desc || type, -total, r));
      else out.lines.push(charge("amazon", date, desc || type, -total, r));
    }
    return finish(out);
  }

  // ---------------- eBay ----------------
  function ebay(parsed) {
    const t = rebase(parsed, ["type", "order number", "net amount"]);
    if (!t) return null;
    const { idx } = colGetter(t.headers);
    const c = {
      date: idx("transaction creation date", /date/), type: idx("type"), order: idx("order number"), sku: idx("custom label"), title: idx("item title"), qty: idx("quantity"),
      sub: idx("item subtotal"), ship: idx("shipping and handling"), sellerTax: idx("seller collected tax"), net: idx("net amount"), paid: idx("payout date"), desc: idx("description"), ref: idx("reference id"), item: idx("item id"), tid: idx("transaction id"),
    };
    const out = { market: "ebay", lines: [], labels: {}, tracking: {}, summary: { rows: 0, orders: 0, refunds: 0, labels: 0, charges: 0, skipped: 0 } };
    for (const r of t.rows) {
      const type = String(r[c.type] || "").trim();
      if (!type) continue;
      const order = String(r[c.order] || "").trim().replace(/^--$/, "");
      let date = S.parseDate(r[c.date]);
      // paid out in a later year than it was placed: it counts in the year you were paid
      const paidOn = c.paid >= 0 ? S.parseDate(r[c.paid]) : "";
      let from = "";
      if (paidOn && date && paidOn.slice(0, 4) > date.slice(0, 4)) ((from = date), (date = paidOn));
      if (!date && !order) continue; // footer lines
      out.summary.rows++;
      const net = num(r[c.net]);
      const desc = String(r[c.desc] || "").trim().replace(/^--$/, "");
      if (/payout|transfer|hold|reserve/i.test(type)) {
        out.summary.skipped++;
        continue;
      }
      if (/shipping label/i.test(type)) {
        const tn = String(r[c.ref] || "").match(/tracking\s*no\.?\s*([A-Z0-9]{8,40})/i)?.[1];
        if (tn && order && !/void/i.test(desc)) ((out.tracking[S.normOrder(order)] ||= []).push({ number: tn, carrier: desc.replace(/^.*,\s*/, ""), status: "", date }));
        if (order) addLabel(out, order, -net, date, "ebay:" + (r[c.ref] || "") + ":" + r[c.date] + ":" + net + ":" + desc);
        else out.lines.push(charge("ebay", date, desc || type, -net, r));
        continue;
      }
      if (/^order$|^refund$/i.test(type) && order) {
        const refund = /refund/i.test(type);
        const sale = num(r[c.sub]);
        const shipC = num(r[c.ship]);
        // fees = what came off before the payout (works whatever eBay calls each fee column)
        const fees = sale + shipC + (c.sellerTax >= 0 ? num(r[c.sellerTax]) : 0) - net;
        const qty = Math.abs(Math.round(num(r[c.qty]))) || (refund ? 0 : 1);
        const title = String(r[c.title] || "").trim().replace(/^--$/, "");
        const sku = S.normSku(String(r[c.sku] || "").replace(/^--$/, ""));
        out.lines.push({
          key: keyOf("ebay", type.toLowerCase(), order, r[c.tid], r[c.item], r[c.date], net), market: "ebay", kind: refund ? "refund" : "sale", orderId: order, sku: sku || (title ? "TITLE: " + title.toUpperCase().replace(/\s+/g, " ").slice(0, 60) : "EBAY ITEM " + (r[c.item] || "")), title: title.slice(0, 140), date,
          qty: refund ? 0 : qty, returned: refund ? qty : 0, revenue: sale, shipCharged: shipC, fee: fees, shipping: null, status: refund ? "Refund" : "", net, ...(from && !refund ? { from } : {}),
        });
        refund ? out.summary.refunds++ : out.summary.orders++;
        continue;
      }
      if (order) out.lines.push(orderFee("ebay", order, date, desc || type, -net, r));
      else out.lines.push(charge("ebay", date, desc || type, -net, r));
    }
    return finish(out);
  }

  // ---------------- Walmart (Reconciliation report, legacy: one wide row per transaction) ----------------
  // SALE = a shipped order line; ADJMNT = shipping labels (Walmart Shipping Label Service Charge),
  // return shipping charges and credits; REFUNDED = a return. "Payable to Partner from Sale" is what
  // Walmart pays you for the row; "Commission from Sale" is the fee (on label rows it repeats the charge).
  function walmartWide(parsed) {
    const t = rebase(parsed, [/transaction type/, /payable to partner/, /commission from sale/]);
    if (!t) return null;
    const { idx } = colGetter(t.headers);
    const c = {
      order: idx("walmart.com order #", /order #$/), line: idx("walmart.com order line #", /order line/), po: idx("walmart.com po #"), type: idx("transaction type"), date: idx("transaction date time", /date/),
      qty: idx("shipped qty", /qty/), sku: idx("partner item id"), title: idx("partner item name"), payable: idx("payable to partner from sale"), commission: idx("commission from sale"),
      sales: idx("gross sales revenue"), refunded: idx("refunded retail sales"), ship: idx("gross shipping revenue"), shipRef: idx("gross shipping refunded"), fee: idx("gross fee revenue"),
      desc: idx("adjustment description"), fulfil: idx("fulfillment type"), reason: idx("return reason description"),
    };
    const out = { market: "walmart", lines: [], labels: {}, summary: { rows: 0, orders: 0, refunds: 0, labels: 0, charges: 0, skipped: 0 } };
    for (const r of t.rows) {
      const type = String(r[c.type] || "").trim().toUpperCase();
      if (!type) continue;
      out.summary.rows++;
      const order = String(r[c.order] || r[c.po] || "").trim();
      const date = S.parseDate(r[c.date]);
      const pay = num(r[c.payable]);
      const desc = String(r[c.desc] || "").trim();
      const sku = S.normSku(r[c.sku]);
      const title = String(r[c.title] || "").trim();
      const wfs = /wfs|walmart fulfilled/i.test(r[c.fulfil] || "");
      const qty = Math.abs(Math.round(num(r[c.qty])));
      if (type === "SALE" || type === "REFUNDED") {
        const refund = type === "REFUNDED";
        const sale = refund ? num(r[c.refunded]) : num(r[c.sales]);
        const shipC = refund ? num(r[c.shipRef]) : num(r[c.ship]);
        const fee = num(r[c.commission]) - num(r[c.fee]); // commission (negative on a refund = given back)
        out.lines.push({
          key: keyOf("walmart", type, order, r[c.line], date, pay), market: "walmart", kind: refund ? "refund" : "sale", orderId: order, sku: sku || "TITLE: " + title.toUpperCase().slice(0, 60), title: title.slice(0, 140), date,
          qty: refund ? 0 : qty || 1, returned: refund ? qty : 0, revenue: sale, shipCharged: shipC, fee, shipping: wfs ? 0 : null, fba: wfs, status: refund ? "Refund" + (r[c.reason] ? ": " + r[c.reason] : "") : "", net: pay,
        });
        refund ? out.summary.refunds++ : out.summary.orders++;
        continue;
      }
      if (!pay) continue;
      if (/shipping label/i.test(desc) && order) {
        addLabel(out, order, -pay, date, "wmt:" + r[c.line] + ":" + r[c.date] + ":" + pay); // a later credit (positive payable) lowers the label cost
        continue;
      }
      // return shipping charges, return reversals and other adjustments
      if (order) out.lines.push(orderFee("walmart", order, date, desc || type, -pay, [r[c.line], type]));
      else out.lines.push(charge("walmart", date, desc || type, -pay, [type]));
    }
    return finish(out);
  }

  // ---------------- Walmart (Reconciliation report, one row per amount) ----------------
  function walmart(parsed) {
    const t = rebase(parsed, ["amount", "amount type", /transaction type/]);
    if (!t) return null;
    const { idx } = colGetter(t.headers);
    const c = {
      date: idx("transaction posted timestamp", /date|timestamp/), type: idx("transaction type"), desc: idx("transaction description"), order: idx("customer order #", "customer order number", /customer order/),
      po: idx("purchase order #", /purchase order/), line: idx("purchase order line #", "customer order line #", /line/), amount: idx("amount"), atype: idx("amount type"), qty: idx("ship qty", /qty|quantity/),
      sku: idx("partner item id", /sku/), title: idx("partner item name", /item name/), fulfil: idx("fulfillment type"), key: idx("transaction key"),
    };
    const out = { market: "walmart", lines: [], labels: {}, summary: { rows: 0, orders: 0, refunds: 0, labels: 0, charges: 0, skipped: 0 } };
    const groups = new Map();
    for (const r of t.rows) {
      const atype = String(r[c.atype] || "").trim();
      const ttype = String(r[c.type] || "").trim();
      if (!atype && !ttype) continue;
      out.summary.rows++;
      const order = String(r[c.order] || r[c.po] || "").trim();
      const g = keyOf(ttype, order, r[c.line], r[c.key]);
      if (!groups.has(g)) groups.set(g, { ttype, desc: String(r[c.desc] || "").trim(), order, date: S.parseDate(r[c.date]), sku: S.normSku(r[c.sku]), title: String(r[c.title] || "").trim(), qty: Math.abs(Math.round(num(r[c.qty]))), wfs: /wfs|walmart/i.test(r[c.fulfil] || ""), amounts: [], line: r[c.line], tkey: r[c.key] });
      groups.get(g).amounts.push([atype, num(r[c.amount])]);
    }
    for (const x of groups.values()) {
      let sale = 0,
        shipC = 0,
        fee = 0,
        label = 0;
      for (const [a, v] of x.amounts) {
        if (/tax/i.test(a)) continue; // marketplace-collected tax and its withholding cancel out
        if (/^product price$|item price|^product$/i.test(a)) sale += v;
        else if (/^shipping price$|shipping charge/i.test(a)) shipC += v;
        else if (/label/i.test(a)) label += -v;
        else fee += -v; // commissions, fees, reimbursements (credits make this negative)
      }
      if (/payout|transfer|deposit/i.test(x.ttype)) {
        out.summary.skipped++;
        continue;
      }
      if (label && x.order) addLabel(out, x.order, label, x.date);
      if (/label|shipping/i.test(x.ttype + " " + x.desc) && !sale && !shipC && fee && x.order) {
        addLabel(out, x.order, fee, x.date);
        continue;
      }
      const refund = /refund|return/i.test(x.ttype);
      if ((/sale/i.test(x.ttype) || refund) && x.order && (sale || shipC)) {
        out.lines.push({
          key: keyOf("walmart", x.ttype.toLowerCase(), x.order, x.line, x.sku, x.tkey, sale), market: "walmart", kind: refund ? "refund" : "sale", orderId: x.order, sku: x.sku || "TITLE: " + x.title.toUpperCase().slice(0, 60), title: x.title.slice(0, 140), date: x.date,
          qty: refund ? 0 : x.qty || 1, returned: refund ? x.qty : 0, revenue: sale, shipCharged: shipC, fee, shipping: x.wfs ? 0 : null, fba: x.wfs, status: refund ? "Refund" : "", net: sale + shipC - fee,
        });
        refund ? out.summary.refunds++ : out.summary.orders++;
        continue;
      }
      if (!fee) continue;
      if (x.order) out.lines.push(orderFee("walmart", x.order, x.date, x.desc || x.ttype, fee, [x.tkey, x.line]));
      else out.lines.push(charge("walmart", x.date, x.desc || x.ttype, fee, [x.tkey]));
    }
    return finish(out);
  }

  // k identifies the label row so overlapping reports (two date ranges covering the same day) count it once
  function addLabel(out, order, cost, date, k) {
    const id = S.normOrder(order);
    const x = (out.labels[id] ||= { cost: 0, labels: 0, date: "", tracking: [], list: [] });
    const base = k || `${date}:${cost}`;
    k = base + "#" + x.list.filter((l) => l.k.split("#")[0] === base).length; // identical rows in one report stay separate
    x.list.push({ k, cost });
    x.cost = Math.round((x.cost + cost) * 100) / 100;
    if (cost > 0) x.labels++;
    x.date = x.date || date;
    out.summary.labels++;
  }
  function orderFee(market, order, date, desc, fee, r) {
    return { key: keyOf(market, "orderfee", order, date, desc, fee, [].concat(r).join("~").length), market, kind: "orderfee", orderId: order, sku: "", title: desc, date, qty: 0, revenue: 0, shipCharged: 0, fee, shipping: 0, status: "" };
  }
  function charge(market, date, desc, fee, r) {
    return { key: keyOf(market, "charge", date, desc, fee, [].concat(r).join("~").length), market, kind: "charge", orderId: "", sku: "", title: desc, date, qty: 0, revenue: 0, shipCharged: 0, fee, shipping: 0, status: "" };
  }
  function finish(out) {
    // A label (or a voided-label refund / return postage) for an order with no sale or refund in this
    // report belongs to an earlier sale: keep it as its own fee row on its day so it still counts.
    const withSale = new Set(out.lines.filter((l) => l.kind === "sale" || l.kind === "refund").map((l) => S.normOrder(l.orderId)));
    for (const [id, lab] of Object.entries(out.labels)) {
      if (withSale.has(id)) continue;
      const what = lab.cost < 0 ? "Shipping label refund (voided)" : "Shipping label / return postage (sale in an earlier report)";
      const line = orderFee(out.market, id, lab.date, what, lab.cost, ["label", id]);
      line.labelKeys = (lab.list || []).map((l) => l.k); // dropped if another report has this label on the sale
      line.shipping = line.fee; // it's a shipping cost, shown with shipping
      line.fee = 0;
      out.lines.push(line);
      delete out.labels[id];
    }
    out.summary.charges = out.lines.filter((l) => l.kind === "charge" || l.kind === "orderfee").length;
    // the same key twice in one file (identical rows) is kept once per occurrence
    const seen = new Map();
    for (const l of out.lines) {
      const n = (seen.get(l.key) || 0) + 1;
      seen.set(l.key, n);
      if (n > 1) l.key += "#" + n;
    }
    return out;
  }

  function parseTxn(parsed) {
    return amazon(parsed) || ebay(parsed) || walmartWide(parsed) || walmart(parsed);
  }
  const api = { parseTxn };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TxnLib = api;
})(typeof self !== "undefined" ? self : this);
