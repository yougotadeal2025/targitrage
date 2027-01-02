// Turns Veeqo orders into sales lines that haven't shown up in an uploaded report yet.
// An order is left out once a report has it, so it is never counted twice.
(function (root) {
  const local = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(+d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const dayNo = (s) => Math.round(Date.parse(s + "T12:00:00Z") / 864e5);
  // An order that isn't in a report yet (not shipped or paid out) stays counted this long after it was placed,
  // even when the report already has newer sales.
  const WAIT_DAYS = 14;
  function liveLines(veeqo, reportLines, shipAvg, S, now = new Date(), links = {}) {
    // The past shipping average may be filed under the linked SKU, or (no SKU) under the title as a report
    // writes it: single spaces and cut to 60 characters.
    const pastShip = (sku, title) => {
      if (!shipAvg) return undefined;
      const names = [sku];
      if (sku.startsWith("TITLE: ") || !sku) {
        const t = String(title || "").toUpperCase();
        const one = t.replace(/\s+/g, " ").trim();
        for (const v of [t, t.slice(0, 60), one, one.slice(0, 60)]) names.push("TITLE: " + v, ("TITLE: " + v).trim());
      }
      for (const n of names) {
        const a = shipAvg.get(links[n] || n);
        if (a != null) return a;
      }
    };
    const today = dayNo(local(now));
    const ids = new Set(),
      through = {},
      loose = new Map();
    for (const l of reportLines) {
      if (l.kind && l.kind !== "sale") continue;
      ids.add(l.market + "|" + S.normOrder(l.orderId));
      if (l.date > (through[l.market] || "")) through[l.market] = l.date;
      const k = `${l.market}|${S.normSku(l.sku)}|${l.qty}`;
      if (!loose.has(k)) loose.set(k, []);
      loose.get(k).push({ day: dayNo(l.date), used: false, id: l.market + "|" + S.normOrder(l.orderId) });
    }
    const orders = Object.values(veeqo?.orders || {});
    const known = new Set(orders.map((o) => o.market + "|" + S.normOrder(o.n)));
    const out = [];
    for (const o of orders) {
      if (/cancel|refund/i.test(o.status)) continue;
      const date = local(o.at);
      if (!date || ids.has(o.market + "|" + S.normOrder(o.n))) continue;
      // reports go past this day and it's still missing after the wait: it never sold
      if (!(o.carry && !/^shipped$/i.test(o.status)) && through[o.market] && date < through[o.market] && today - dayNo(date) > WAIT_DAYS) continue;
      // Veeqo's fee is for the whole order: split it over the items by price
      const total = o.items.reduce((t, it) => t + it.price * it.qty, 0);
      for (const [i, it] of o.items.entries()) {
        const sku = S.normSku(it.sku);
        // reports that number orders differently from Veeqo: same item, quantity and day or two
        const twin = (loose.get(`${o.market}|${sku}|${it.qty}`) || []).find((x) => !x.used && !known.has(x.id) && Math.abs(x.day - dayNo(date)) <= 2);
        if (twin) {
          twin.used = true;
          continue;
        }
        const avg = pastShip(sku || "TITLE: " + it.title.toUpperCase(), it.title);
        out.push({ key: `veeqo|${o.market}|${o.n}|${i}`, market: o.market, orderId: o.n, date: o.carry ? o.done || `${o.carry}-01-01` : date, sku: sku || "TITLE: " + it.title.toUpperCase(), title: it.title, qty: it.qty, revenue: Math.round(it.price * it.qty * 100) / 100, shipCharged: 0, fee: o.fee && total ? Math.round(((o.fee * it.price * it.qty) / total) * 100) / 100 : null, shipping: o.fba || avg == null ? null : Math.round(avg * it.qty * 100) / 100, fba: o.fba, status: "Live from Veeqo (estimate)", kind: "sale", live: true, ...(o.carry ? { from: date } : {}), ...(o.status === "awaiting_payment" ? { pending: true } : {}) });
      }
    }
    return out;
  }
  // Label costs read from Veeqo, added to the uploaded label costs. Anything from your own reports wins: an
  // uploaded label, or a report line that already carries that order's shipping or label charge.
  function withLabelCosts(veeqo, reportLines, labels, S) {
    const covered = new Set();
    for (const l of reportLines || []) if (l.shipping != null || l.labelKeys?.length) covered.add(S.normOrder(l.orderId));
    const out = {};
    for (const o of Object.values(veeqo?.orders || {})) {
      const id = S.normOrder(o.n);
      if (!(o.label > 0) || covered.has(id) || /cancel/i.test(o.status)) continue;
      out[id] = { cost: o.label, labels: 1, tracking: [], veeqo: true };
    }
    return { ...out, ...(labels || {}) };
  }
  const api = { liveLines, withLabelCosts };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VeeqoLib = api;
})(typeof self !== "undefined" ? self : globalThis);
