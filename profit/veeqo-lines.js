// Turns Veeqo orders into sales lines that haven't shown up in an uploaded report yet.
// An order is left out once a report has it, so it is never counted twice.
(function (root) {
  const local = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(+d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const dayNo = (s) => Math.round(Date.parse(s + "T12:00:00Z") / 864e5);
  function liveLines(veeqo, reportLines, shipAvg, S) {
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
      // a report already covers this day and later ones exist: the order is in it (or never sold)
      if (through[o.market] && date < through[o.market]) continue;
      for (const [i, it] of o.items.entries()) {
        const sku = S.normSku(it.sku);
        // reports that number orders differently from Veeqo: same item, quantity and day or two
        const twin = (loose.get(`${o.market}|${sku}|${it.qty}`) || []).find((x) => !x.used && !known.has(x.id) && Math.abs(x.day - dayNo(date)) <= 2);
        if (twin) {
          twin.used = true;
          continue;
        }
        const avg = shipAvg?.get(sku);
        out.push({ key: `veeqo|${o.market}|${o.n}|${i}`, market: o.market, orderId: o.n, date, sku: sku || "TITLE: " + it.title.toUpperCase(), title: it.title, qty: it.qty, revenue: Math.round(it.price * it.qty * 100) / 100, shipCharged: 0, fee: null, shipping: o.fba || avg == null ? null : Math.round(avg * it.qty * 100) / 100, fba: o.fba, status: "Live from Veeqo (estimate)", kind: "sale", live: true });
      }
    }
    return out;
  }
  const api = { liveLines };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VeeqoLib = api;
})(typeof self !== "undefined" ? self : globalThis);
