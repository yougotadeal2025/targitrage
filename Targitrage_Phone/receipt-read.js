// Turns text read from a receipt photo or an order screenshot into a receipt to review.
// Online orders (screenshots of an order page / email) go through the same reader the extension uses
// for order emails; paper receipts use the line reader below. Everything is shown in a form to check
// and fix before it's saved.
(function (root) {
  const STORES = [
    ["target", "Target", /\btarget\b|\bcircle\s*card\b/i],
    ["homedepot", "Home Depot", /home\s*depot|homedepot/i],
    ["walmart", "Walmart", /wal[\s-]*mart|walmart/i],
    ["costco", "Costco", /costco/i],
    ["lowes", "Lowe's", /lowe'?s/i],
    ["kohls", "Kohl's", /kohl'?s/i],
    ["amazon", "Amazon", /amazon/i],
    ["samsclub", "Sam's Club", /sam'?s\s*club/i],
    ["bestbuy", "Best Buy", /best\s*buy/i],
    ["lots888", "888lots", /888\s*lots/i],
    ["walgreens", "Walgreens", /walgreens/i],
    ["cvs", "CVS", /\bcvs\b/i],
    ["tjmaxx", "TJ Maxx", /t\.?j\.?\s*maxx/i],
    ["ross", "Ross", /\bross\b.*dress|ross stores/i],
    ["dollartree", "Dollar Tree", /dollar\s*tree/i],
  ];
  const money = (s) => {
    const n = Number(String(s).replace(/[$,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  const r2 = (n) => Math.round(n * 100) / 100;

  function detectStore(text) {
    const head = text.slice(0, 600);
    for (const [site, name, re] of STORES) if (re.test(head)) return { site, store: name };
    for (const [site, name, re] of STORES) if (re.test(text)) return { site, store: name };
    return { site: "other", store: "" };
  }
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function findDate(text) {
    let m = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/.exec(text);
    if (m) {
      let y = +m[3];
      if (y < 100) y += 2000;
      const mo = +m[1], d = +m[2];
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i.exec(text);
    if (m) return `${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, "0")}-${String(+m[2]).padStart(2, "0")}`;
    return "";
  }
  function findNumber(text, site) {
    const pats = [
      /order\s*(?:number|no\.?|#)\s*:?\s*#?\s*([A-Z]{0,2}\d[\d-]{5,20})/i,
      /\b(W[A-Z]?\d{8,10})\b/, // Home Depot online
      /(?:receipt|rec|trans(?:action)?|invoice|ticket)\s*(?:number|no\.?|#|id)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{4,24})/i,
    ];
    for (const re of pats) {
      const m = re.exec(text);
      if (m && /\d{4}/.test(m[1])) return m[1].replace(/-+$/, "");
    }
    return "";
  }
  const NOT_ITEM = /\b(sub\s*-?\s*total|total|tax|change|cash|visa|mastercard|master card|amex|discover|debit|credit|balance|tender|card\s*#|auth|approval|payment|paid|savings|you saved|amount due|due|refund|account|redcard|circle|rewards|points|gift\s*card|coupon total|items?\s*sold|number of items|thank|store\s*#|reg\b|cashier|tel\b|phone)\b/i;
  const PRICE_END = /^(.*?)[\s.]+(-?\$?\d{1,5}[.,]\d{2})\s*(?:[A-Z]{1,2}|-)?\s*$/;
  const QTY_AT = /^\s*(\d{1,4})\s*(?:@|x|X|for)\s*\$?(\d{1,5}\.\d{2})/; // "2 @ 9.99"
  const QTY_AT_ANY = /(\d{1,4})\s*@\s*\$?(\d{1,5}\.\d{2})/;

  function cleanTitle(t) {
    return t
      .replace(/^\s*[\d-]{6,}\s+/, "") // SKU / DPCI / UPC at the start
      .replace(/(?:\s+(?:NF|N|T|TF|FN|X|E|F|A|B|O|<A>))+$/i, "")
      .replace(/[*#|_]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  function lineCode(t) {
    const m = /^\s*(\d{3}-\d{2}-\d{4}|\d{6,14})\b/.exec(t) || /\b(\d{11,14})\b/.exec(t); // DPCI / SKU / UPC
    return m ? m[1] : "";
  }
  const DISCOUNT = /coupon|discount|savings|circle|promo|markdown|price\s*adj|member|rollback|%\s*off|-\s*\$?\d/i;
  const NOT_DISCOUNT = /\b(total|change|tender|cash|visa|mastercard|amex|debit|credit|balance|due)\b/i;

  // Paper receipt: one line per item ending in a price; "2 @ 9.99" lines give quantities.
  function paperItems(lines) {
    const items = [];
    let pendingQty = null; // a "2 @ 9.99" line printed above its item
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const onlyQty = QTY_AT.test(line) && !/[a-z]{3}/i.test(line.replace(QTY_AT, ""));
      const m = onlyQty ? null : PRICE_END.exec(line);
      if (!m) {
        // quantity line under (or above) the item ("2 @ 9.99")
        const q = QTY_AT.exec(line);
        if (q) {
          const qty = +q[1], unit = money(q[2]);
          const it = items[items.length - 1];
          if (it && qty > 1 && Math.abs(qty * unit - it.lineTotal) < 0.005 && it.qty === 1) ((it.qty = qty), (it.unitPrice = unit));
          else pendingQty = { qty, unit };
        }
        continue;
      }
      let title = m[1];
      const price = money(m[2].replace(",", "."));
      if (price == null || !/[a-z]{2}/i.test(title)) continue;
      if (price < 0 && items.length && DISCOUNT.test(line) && !NOT_DISCOUNT.test(title)) {
        // a discount line under an item lowers that item
        const it = items[items.length - 1];
        it.lineTotal = r2(it.lineTotal + price);
        it.unitPrice = r2(it.lineTotal / it.qty);
        it.discount = r2((it.discount || 0) - price);
        continue;
      }
      if (NOT_ITEM.test(title)) continue;
      const qa = QTY_AT_ANY.exec(title);
      let qty = 1, unit = price;
      if (qa && Math.abs(+qa[1] * money(qa[2]) - price) < 0.05) ((qty = +qa[1]), (unit = money(qa[2])), (title = title.replace(qa[0], "")));
      if (qty === 1 && pendingQty && Math.abs(pendingQty.qty * pendingQty.unit - price) < 0.005) ((qty = pendingQty.qty), (unit = pendingQty.unit));
      pendingQty = null;
      const code = lineCode(title);
      if (code) title = title.replace(code, " ");
      title = cleanTitle(title);
      if (title.length < 2 || price < 0) continue;
      items.push({ title, qty, unitPrice: r2(unit), lineTotal: r2(price), ...(code ? { code } : {}) });
    }
    return items;
  }
  function amountAfter(text, re) {
    const lines = text.split(/\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!re.test(lines[i])) continue;
      const AMT = /(-?\$\d{1,6}(?:[.,]\d{2})?|-?\d{1,6}[.,]\d{2})\s*$/;
      const m = AMT.exec(lines[i]) || (!/\d/.test(lines[i]) ? /(-?\$?\d{1,6}[.,]\d{2})/.exec(lines[i + 1] || "") : null);
      if (m) return money(m[1].replace(",", "."));
    }
    return null;
  }

  function readReceiptText(text) {
    text = String(text || "").replace(/\r/g, "").replace(/[ \t]+/g, " ");
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const { site, store } = detectStore(text);
    let items = [];
    let kind = "paper";
    // online order (screenshot): the extension's email reader understands "Qty: 2 $9.98" layouts
    const E = root.EmailReceipts;
    if (E && /qty|quantity/i.test(text)) {
      try {
        items = (E.itemsFromEmail(text) || []).map((i) => ({ title: i.title, qty: i.qty || 1, unitPrice: i.unitPrice, lineTotal: i.lineTotal ?? (i.unitPrice != null ? r2(i.unitPrice * (i.qty || 1)) : null), ...(i.sku ? { code: i.sku } : {}) }));
        if (items.length) kind = "online";
      } catch {}
    }
    if (!items.length) items = paperItems(lines);
    const subtotal = amountAfter(text, /sub\s*-?\s*total/i);
    const tax = amountAfter(text, /\btax(es)?\b/i);
    let total = amountAfter(text, /^(?!.*sub).*\b(order\s+)?total\b(?!\s*(savings|items|discount))/i);
    if (total == null && subtotal != null) total = r2(subtotal + (tax || 0));
    const sum = r2(items.reduce((n, i) => n + (i.lineTotal || 0), 0));
    return {
      site, store, kind,
      orderNumber: findNumber(text, site),
      date: findDate(text),
      items,
      subtotal: subtotal ?? (items.length ? sum : null),
      tax,
      total,
      check: subtotal != null ? Math.abs(sum - subtotal) < 0.05 : null, // items add up to the subtotal?
    };
  }
  root.ReceiptRead = { readReceiptText, detectStore, findDate, paperItems, STORES };
  if (typeof module !== "undefined") module.exports = root.ReceiptRead;
})(typeof self !== "undefined" ? self : globalThis);
