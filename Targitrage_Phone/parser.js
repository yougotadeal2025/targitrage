// Pure text-based order parsing. Used by content.js in the page and by the Node test harness.
// Parsing works on visible page text (not CSS classes), so it survives most site redesigns.
(function (root) {
  const SITES = {
    target: {
      store: "Target",
      host: /(^|\.)target\.com$/i,
      urlHint: /\/(orders?|co-thankyou|checkout|account|purchase)/i,
      productHref: /\/p\//,
      extraNumbers: [/#\s?(\d{12,16})\b/g],
    },
    homedepot: {
      store: "Home Depot",
      host: /(^|\.)homedepot\.com$/i,
      urlHint: /(order|confirmation|purchase|myaccount|checkout)/i,
      productHref: /\/p\//,
      // Online order numbers start with W or C, in-store with H.
      extraNumbers: [/\b([WC][A-Z]?\d{8,12})\b/g, /\b(H\d{4}-\d{6,8})\b/g, /\b(H\d{9,12})\b/g],
    },
    costco: {
      store: "Costco",
      host: /(^|\.)costco\.com$/i,
      urlHint: /(order|myaccount|receipt|purchase|checkout|thank)/i,
      productHref: /\.product\.\d+\.html|\/p\//,
      extraNumbers: [/order\s*#?\s*(\d{9,12})\b/gi],
    },
    lots888: {
      store: "888lots",
      host: /(^|\.)888lots\.com$/i,
      urlHint: /(order|invoice|account|checkout|thank|cart)/i,
      productHref: /\/(products?|lots?|items?|collections)\b/,
      extraNumbers: [],
    },
  };

  const STATUS_RANK = { Ordered: 1, Shipped: 2, "Ready for pickup": 3, Delivered: 4, Received: 4, Cancelled: 5 };
  const STATUSES = ["Ordered", "Shipped", "Ready for pickup", "Delivered", "Received", "Cancelled"];

  function detectSite(hostname) {
    for (const [id, s] of Object.entries(SITES)) if (s.host.test(hostname)) return id;
    return null;
  }

  const LABELED =
    /(?:order|invoice|confirmation)\s*(?:number|no\.?|num|id|#)\s*[:#]?\s*#?\s*([A-Z0-9][A-Z0-9-]{5,24})/gi;

  function extractNumbers(text, siteId) {
    const found = [];
    const add = (n) => {
      n = String(n || "").trim();
      if (/\d/.test(n) && n.length >= 6 && !found.some((f) => f.n === n)) found.push({ n });
    };
    for (const m of text.matchAll(LABELED)) add(m[1]);
    for (const re of SITES[siteId]?.extraNumbers || []) for (const m of text.matchAll(re)) add(m[1]);
    return found.map((f) => f.n);
  }

  function toIso(str) {
    if (!str) return "";
    const d = new Date(str.replace(/\./g, "").replace(/(\d)(st|nd|rd|th)/, "$1"));
    if (isNaN(d)) return "";
    const y = d.getFullYear();
    if (y < 2015 || y > new Date().getFullYear() + 1) return "";
    return `${y}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const MONTH = /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b/i;
  const NUMERIC = /\b(\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2}))\b/;

  function findDate(chunk) {
    const rel = chunk.match(/(?:placed|ordered)[^\n]{0,40}?\b(yesterday|today)\b/i);
    if (rel) {
      const d = new Date();
      if (/yesterday/i.test(rel[1])) d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    const labeled = chunk.match(
      /(?:placed|ordered|order date|date placed|purchased|invoice date)[^\n]{0,20}?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2}))/i,
    );
    if (labeled) return toIso(labeled[1]);
    const m = chunk.match(MONTH) || chunk.match(NUMERIC);
    return m ? toIso(m[1]) : "";
  }

  function findTotal(chunk) {
    const m = chunk.match(
      /(?:order\s+total|grand\s+total|total\s+(?:paid|charged|amount|due)|amount\s+due|invoice\s+total|(?<![a-z])total)\s*(?:\([^)]*\))?\s*:?\s*\$\s*([\d,]+\.\d{2})/i,
    );
    return m ? Number(m[1].replace(/,/g, "")) : null;
  }

  function findBreakdown(chunk) {
    const n = (m) => (m ? Number(m[1].replace(/,/g, "")) : null);
    return {
      // "Subtotal (10 items)" / "Order Subtotal", with the amount on the same or a following line
      subtotal: n(chunk.match(/subtotal(?:\s*\([^)\n]*\))?\s*:?\s*\$\s*([\d,]+\.\d{2})/i)),
      // "Discounts\nSave 25% Off Toys\n-$92.50"
      discounts: n(chunk.match(/discounts?\s*:?\s*(?:\n[^\n$]{0,60})?\s*-\s*\$\s*([\d,]+\.\d{2})/i)),
      // "Estimated taxes\nBased on 22802\n$14.70", "Taxes $0", "Sales Tax: $3.20"
      tax: n(chunk.match(/(?:^|\n)\s*(?:estimated\s+)?(?:sales\s+)?tax(?:es)?\s*:?\s*(?:\n[^\n$]{0,40})?\s*\$\s*([\d,]+(?:\.\d{2})?)(?!\d)/i)),
    };
  }

  function mapStatus(text) {
    // Cancelled only when the order itself is cancelled: not a "Cancel order" button, a cancellation
    // policy, or one cancelled item in an order that's otherwise shipping or delivered.
    const cancelled =
      /\border (?:has been |was |is )?cancel(?:l)?ed\b|\bcancel(?:l)?ed order\b|^\s*cancel(?:l)?ed\s*$|\bcancel(?:l)?ed on\b|\bstatus:?\s*cancel(?:l)?ed\b|\bcancel(?:l)?ed\b/im.test(text) &&
      !/\b(?:delivered|shipped|arriving|out for delivery|in transit|picked up|ready for (?:order )?pick ?up|ready to pick ?up)\b/i.test(text);
    if (cancelled) return "Cancelled";
    if (/\bpicked up\b|\bpickup complete/i.test(text)) return "Received";
    if (/\bdelivered\b(?!\s+by)/i.test(text)) return "Delivered";
    if (/ready for (?:order )?(?:pick ?up|drive ?up)|ready to pick ?up|pick up (?:your order )?(?:now|today)/i.test(text))
      return "Ready for pickup";
    if (/\bshipped\b|out for delivery|on the way|in transit|\btracking (?:number|#)/i.test(text)) return "Shipped";
    return "Ordered";
  }

  function findFulfillment(text) {
    const out = [];
    if (/drive ?up/i.test(text)) out.push("Drive Up");
    else if (/order pick ?up|in-?store pick ?up|pick ?up in store|store pick ?up|ready for pick ?up|\bpickup\b/i.test(text)) out.push("Pickup");
    if (/\barriving\b|track package|fedex|\bups\b|usps|\bship(?:ping|ped|s)?\b|\bdeliver(?:y|ed|ing)?\b/i.test(text)) out.push("Shipping");
    return out.join(" + ");
  }

  function itemFromText(title, ctx) {
    title = String(title || "").replace(/\s+/g, " ").trim();
    if (title.length < 4 || /^(view|details|track|return|buy it again|see all)/i.test(title)) return null;
    const q = ctx.match(/(?:qty|quantity)\s*:?\s*(\d{1,3})|\b(\d{1,3})\s*x\b/i);
    const qty = q ? Number(q[1] || q[2]) || 1 : 1;
    const num = (s) => Number(String(s).replace(/,/g, ""));
    const r2 = (n) => Math.round(n * 100) / 100;
    const prices = [...ctx.matchAll(/\$\s*([\d,]+\.\d{2})/g)].map((m) => num(m[1]));
    const ea = ctx.match(/\$\s*([\d,]+\.\d{2})\s*(?:\/\s*|per\s+)?(?:ea\.?|each|unit)\b/i);
    let unitPrice = null,
      lineTotal = null,
      guess = false;
    if (ea) {
      unitPrice = num(ea[1]);
      lineTotal = r2(unitPrice * qty);
    } else if (prices.length >= 2 && qty > 1) {
      const lo = Math.min(...prices),
        hi = Math.max(...prices);
      if (Math.abs(lo * qty - hi) <= 0.02 * qty + 0.02) (unitPrice = lo), (lineTotal = hi);
    }
    if (unitPrice == null && prices.length) {
      // One price shown and we can't tell if it is per unit or for the line: assume per unit, flag it.
      unitPrice = prices[0];
      lineTotal = r2(unitPrice * qty);
      guess = qty > 1;
    }
    const skuText = ctx.match(/(?:sku|item\s*#|internet\s*#|dpci|tcin|model)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,24})/i);
    return { title: title.slice(0, 160), qty, unitPrice, lineTotal, guess, sku: skuText ? skuText[1] : "", received: 0 };
  }

  // Text fallback for pages that print "<title> / $21.99 unit price / Qty 6" line by line (Target order details).
  function itemsFromText(text) {
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const out = [];
    const skip = /^(?:\$|-\$|qty|quantity|arriving|ready for|on time|view invoice|track package|pick up|use the app|get the|cancel|extend|delivering|fix an|start a|rate &|buy it|get help)/i;
    lines.forEach((l, i) => {
      const m = l.match(/^\$\s*([\d,]+\.\d{2})\s*(?:\/\s*)?(?:unit price|per unit|each|ea\.?)\b/i);
      if (!m) return;
      let title = "";
      for (let k = i - 1; k >= Math.max(0, i - 3); k--) if (!skip.test(lines[k]) && lines[k].length > 3) { title = lines[k]; break; }
      const q = lines.slice(i + 1, i + 4).join(" ").match(/(?:qty|quantity)\s*:?\s*(\d{1,3})/i);
      const unit = Number(m[1].replace(/,/g, ""));
      const qty = q ? Number(q[1]) || 1 : 1;
      if (!title) return;
      const same = out.find((x) => x.title === title && x.unitPrice === unit);
      if (same) { same.qty += qty; same.lineTotal = Math.round(unit * same.qty * 100) / 100; }
      else out.push({ title: title.slice(0, 160), qty, unitPrice: unit, lineTotal: Math.round(unit * qty * 100) / 100, guess: false, sku: "", received: 0 });
    });
    return out;
  }

  // ---- tracking numbers ----
  function carrierOf(n, hint) {
    if (/ups\.com/i.test(hint || "") || /^1Z[0-9A-Z]{16}$/i.test(n)) return "UPS";
    if (/fedex/i.test(hint || "") || /^(?:\d{12}|\d{15})$/.test(n)) return "FedEx";
    if (/usps/i.test(hint || "") || /^(?:9[2-5]\d{18,20}|[A-Z]{2}\d{9}US)$/i.test(n)) return "USPS";
    if (/^TBA\d{9,15}$/i.test(n) || /amazon logistics/i.test(hint || "")) return "Amazon";
    return "";
  }
  function trackUrl(carrier, n) {
    const e = encodeURIComponent(n);
    if (carrier === "UPS") return "https://www.ups.com/track?tracknum=" + e;
    if (carrier === "FedEx") return "https://www.fedex.com/fedextrack/?trknbr=" + e;
    if (carrier === "USPS") return "https://tools.usps.com/go/TrackConfirmAction?tLabels=" + e;
    if (carrier === "Amazon") return "https://track.amazon.com/tracking/" + e;
    return "https://www.google.com/search?q=" + e;
  }
  // Only accepts numbers that are labeled "tracking", sit in a carrier/tracking link, or are UPS 1Z numbers,
  // so order numbers (also 12 or 15 digits) are never mistaken for tracking.
  function findTracking(text, links, orderNumbers) {
    const out = [];
    const skip = new Set(orderNumbers || []);
    const add = (n, hint) => {
      n = String(n || "").replace(/\s+/g, "").toUpperCase();
      if (n.length < 10 || n.length > 30 || !/\d{6}/.test(n) || skip.has(n) || out.some((t) => t.number === n)) return;
      const carrier = carrierOf(n, hint);
      out.push({ number: n, carrier, url: trackUrl(carrier, n) });
    };
    for (const m of text.matchAll(/\b(1Z[0-9A-Z]{16})\b/gi)) add(m[1]);
    for (const m of text.matchAll(/tracking\s*(?:number|#|id|no\.?)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9 ]{9,28})/gi)) add(m[1].trim().split(/\s{2,}|\n/)[0]);
    for (const h of links || []) {
      if (!/fedex|ups\.com|usps|track/i.test(h)) continue;
      const q = h.match(/(?:tracknum|trknbr|tlabels|trackingnumber|tracking_number|trackingnum|tracking|tn|trackNums)=([A-Za-z0-9]{10,30})/i);
      if (q) add(q[1], h);
    }
    return out;
  }
  // Copy SKU/ID from DOM-derived items onto text-derived items with the same (possibly truncated) title.
  function attachSkus(items, dom) {
    for (const it of items) {
      const key = it.title.toLowerCase().slice(0, 22);
      const d = (dom || []).find((x) => x.sku && x.title.toLowerCase().startsWith(key));
      if (d && !it.sku) it.sku = d.sku;
    }
    return items;
  }
  function skuFromHref(siteId, href) {
    if (siteId === "target") return href.match(/\/A-(\d{6,10})/)?.[1] || "";
    if (siteId === "homedepot") return href.match(/\/(\d{9})(?:[/?#]|$)/)?.[1] || "";
    if (siteId === "costco") return href.match(/\.product\.(\d+)\.html/)?.[1] || href.match(/\/p\/[^?#]*?\/(\d{6,})/)?.[1] || "";
    return href.match(/\/(?:products?|lots?|items?)\/([A-Za-z0-9_-]{4,})/)?.[1] || "";
  }

  function chunksByNumber(text, numbers) {
    const pos = numbers
      .map((n) => ({ n, i: text.indexOf(n) }))
      .filter((p) => p.i >= 0)
      .sort((a, b) => a.i - b.i);
    if (!pos.length) return [];
    const lastDateAt = (s) => {
      let best = -1;
      for (const re of [new RegExp(MONTH.source, "gi"), new RegExp(NUMERIC.source, "g")])
        for (const m of s.matchAll(re)) best = Math.max(best, m.index);
      return best;
    };
    // Some sites print "Placed <date>" above the order number, others below. Detect from the first order.
    const dateBefore = lastDateAt(text.slice(Math.max(0, pos[0].i - 250), pos[0].i)) >= 0;
    const cuts = pos.map((p, k) => {
      if (k === 0) return 0;
      const from = pos[k - 1].i + pos[k - 1].n.length;
      if (!dateBefore) return p.i;
      const gap = text.slice(from, p.i);
      const d = lastDateAt(gap);
      return d < 0 ? p.i : from + gap.lastIndexOf("\n", d) + 1;
    });
    return pos.map((p, k) => ({
      n: p.n,
      text: text.slice(cuts[k], Math.min(cuts[k + 1] ?? Infinity, cuts[k] + 1800)),
    }));
  }

  // kind: "confirmation" (just placed) | "page" (history list or detail). Returns array of partial orders.
  // Target store purchases (Purchase history › In-store). Receipt numbers look like 6333-2071-0172-6528.
  const STORE_RECEIPT = /\b(\d{4}-\d{4}-\d{4}-\d{4})\b/;
  function targetStorePurchases({ url, text, items, links }) {
    const storeAt = (t) => t.match(/(?:store trip at|purchased[^\n]*\n[^\n]*\n\s*at)\s+([A-Z][^\n]{1,40})/i)?.[1]?.trim() || t.match(/\bat\s+([A-Z][A-Za-z .'-]{1,40})\n/)?.[1]?.trim() || "";
    // One store receipt: /orders/stores/<receipt>
    const id = url.match(/\/orders\/stores\/(\d{4}-\d{4}-\d{4}-\d{4})/)?.[1] || (/receipt number:?\s*\n?\s*(\d{4}-\d{4}-\d{4}-\d{4})/i.exec(text) || [])[1];
    if (id && (/\/orders\/stores\//.test(url) || /purchase details/i.test(text))) {
      const byText = itemsFromText(text);
      const o = {
        site: "target",
        store: "Target",
        orderNumber: id,
        date: findDate(text),
        total: findTotal(text),
        ...findBreakdown(text),
        status: /\breturned\b/i.test(text.slice(0, 1500)) ? "Received" : "Received",
        fulfillment: "In store" + (storeAt(text) ? " · " + storeAt(text) : ""),
        inStore: true,
        items: (byText.length >= (items || []).length ? attachSkus(byText, items) : items || []).map((it) => ({ ...it, received: it.qty || 1 })),
        tracking: [],
        url,
      };
      return { kind: "detail", orders: [o] };
    }
    // The In-store list: each card links to /orders/stores/<receipt>; the card text has date + total.
    const ids = [...new Set((links || []).map((h) => h.match(/\/orders\/stores\/(\d{4}-\d{4}-\d{4}-\d{4})/)?.[1]).filter(Boolean))];
    if (!ids.length || !/store trip|in-?store/i.test(text)) return null;
    const cards = [...text.matchAll(/((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4})\s*\n(?:\s*View purchase\s*\n)?\s*\$\s*([\d,]+\.\d{2})((?:\n[^\n]*){0,4})/gi)];
    const orders = ids.map((rid, k) => {
      const c = cards[k];
      return {
        site: "target",
        store: "Target",
        orderNumber: rid,
        date: c ? toIso(c[1]) : "",
        total: c ? Number(c[2].replace(/,/g, "")) : null,
        status: "Received",
        fulfillment: "In store" + (c && storeAt(c[3]) ? " · " + storeAt(c[3]) : ""),
        inStore: true,
        items: [],
        tracking: [],
        url: "https://www.target.com/orders/stores/" + rid,
      };
    });
    return { kind: "list", orders };
  }

  // 888lots order page: "Order 2678344514", a product table (SKU | Description | Qty Ordered | Qty |
  // Unit Price | Total), Sales Total / Shipping / Total, and a tracking breakdown per package.
  // The address (/orders/order/182061) carries 888lots' internal id, which stays the saved key;
  // the order number people see is kept as displayNumber.
  function lots888Order({ url, text, lots }) {
    const id = url.match(/\/orders?\/order\/(\d+)/i)?.[1];
    if (!id || !lots) return null;
    const money = (x) => (x == null || x === "" ? null : Number(String(x).replace(/[$,\s]/g, "")));
    const total = money(text.match(/(?:^|\n)\s*Total:\s*\$?\s*([\d,]+\.\d{2})/i)?.[1]);
    const subtotal = money(text.match(/Sales Total:\s*\$?\s*([\d,]+\.\d{2})/i)?.[1]);
    const shipping = money(text.match(/Shipping:\s*\$?\s*([\d,]+\.\d{2})/i)?.[1]);
    const shipped = text.match(/(\d+)\s+out of\s+(\d+)\s+units[\s\S]{0,30}?have been shipped/i);
    const st = (text.match(/Order Status:\s*\n?\s*([^\n]+)/i)?.[1] || "").trim();
    let status = "Ordered";
    if (/cancel/i.test(st)) status = "Cancelled";
    else if (/deliver/i.test(st)) status = "Delivered";
    else if ((shipped && Number(shipped[1]) > 0) || /ship/i.test(st) && !/preparing|ready for ship|awaiting/i.test(st)) status = "Shipped";
    const tracking = [];
    for (const p of lots.packages || []) {
      const n = String(p.tracking || "").replace(/\s+/g, "").toUpperCase();
      if (!n || tracking.some((t) => t.number === n)) continue;
      const carrier = carrierOf(n, p.carrier);
      tracking.push({ number: n, carrier, url: trackUrl(carrier, n), qty: p.qty || null, expected: p.arriving || "" });
    }
    return {
      kind: "detail",
      orders: [
        {
          site: "lots888",
          store: "888lots",
          orderNumber: id,
          displayNumber: text.match(/\bOrder\s+(\d{6,})\b/)?.[1] || "",
          date: findDate(text.replace(/\[Date:\s*/i, "Placed ")),
          total,
          subtotal,
          shipping,
          status,
          statusNote: st + (shipped ? ` · ${shipped[1]} of ${shipped[2]} units shipped` : ""),
          fulfillment: "Shipping",
          items: lots.items,
          tracking,
          url,
        },
      ],
    };
  }


  // Costco in-warehouse receipt (Orders & Purchases > Warehouse > View Receipt). The receipt is a table:
  //   "6 @ 6.97"                              quantity for the next line
  //   [flag] 2066426 | TRUFFLES | 41.82 N      item number, name, line total (+ tax code; "41.82-" = returned)
  //   [ ] 345678 | /2066426 | 3.00-           instant savings on item 2066426
  //   SUBTOTAL / TAX / **** Total
  // rows: cell texts per table row. meta: { barcode, date ("12/14/2026 - 09:45am"), warehouse, kind ("In-Warehouse"/"Gas Station") }
  function costcoWarehouseReceipt(rows, meta = {}) {
    const r2 = (n) => Math.round(n * 100) / 100;
    const amt = (c) => {
      const m = String(c || "").replace(/[$,\s]/g, "").match(/^(-)?(\d+\.\d{2})(-)?[A-Z]?$/i);
      return m ? (m[1] || m[3] ? -1 : 1) * Number(m[2]) : null;
    };
    const items = [];
    let qtyNext = null,
      subtotal = null,
      tax = null,
      total = null,
      discounts = 0,
      member = "";
    for (const raw of rows || []) {
      const cells = raw.map((c) => String(c || "").replace(/\s+/g, " ").trim()).filter((c, i, a) => c !== "" || i < a.length - 1);
      const line = cells.join(" ").trim();
      if (!line) continue;
      if (/^member\s+\d+/i.test(line)) {
        member = line.match(/\d+/)[0];
        continue;
      }
      const q = line.match(/^(\d{1,4})\s*@\s*\$?([\d,]+\.\d{2})$/);
      if (q) {
        qtyNext = { qty: Number(q[1]), each: Number(q[2].replace(/,/g, "")) };
        continue;
      }
      const last = amt(cells[cells.length - 1]);
      if (/^subtotal\b/i.test(cells.filter(Boolean)[0] || "")) {
        subtotal = last;
        continue;
      }
      if (/^tax$/i.test(cells.filter(Boolean)[0] || "")) {
        tax = last;
        continue;
      }
      if (cells.some((c) => /^total$/i.test(c))) {
        total = last;
        continue;
      }
      const iNo = cells.findIndex((c) => /^\d{3,8}$/.test(c));
      if (iNo < 0 || last == null || iNo >= cells.length - 2) {
        qtyNext = null;
        continue;
      }
      const name = cells[iNo + 1];
      const disc = name.match(/^\/\s*(\d{3,8})$/);
      if (disc) {
        // instant savings: take it off the item it belongs to
        const it = [...items].reverse().find((x) => x.sku === disc[1]);
        discounts = r2(discounts + Math.abs(last));
        if (it) {
          it.lineTotal = r2(it.lineTotal - Math.abs(last) * Math.sign(it.lineTotal || 1));
          it.unitPrice = it.qty ? r2(it.lineTotal / it.qty) : it.unitPrice;
          it.discount = r2((it.discount || 0) + Math.abs(last));
        }
        qtyNext = null;
        continue;
      }
      let qty = qtyNext ? qtyNext.qty : 1;
      if (last < 0) qty = -qty; // returned at the warehouse
      const unit = qtyNext ? qtyNext.each : Math.abs(last) / Math.abs(qty);
      const same = items.find((x) => x.sku === cells[iNo] && Math.sign(x.qty) === Math.sign(qty) && x.unitPrice === r2(unit));
      if (same) {
        same.qty += qty;
        same.lineTotal = r2(same.lineTotal + last);
        same.received = Math.max(0, same.qty);
      } else
        items.push({ title: name.slice(0, 160), qty, unitPrice: r2(unit), lineTotal: r2(last), guess: false, sku: cells[iNo], costcoItem: cells[iNo], received: Math.max(0, qty) });
      qtyNext = null;
    }
    const d = String(meta.date || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    const isReturn = total != null ? total < 0 : items.length > 0 && items.every((x) => x.qty < 0);
    return {
      site: "costco",
      store: "Costco",
      orderNumber: String(meta.barcode || ""),
      date: d ? `${d[3]}-${d[1].padStart(2, "0")}-${d[2].padStart(2, "0")}` : "",
      total,
      subtotal,
      tax,
      discounts: discounts || null,
      shipping: null,
      status: "Received",
      fulfillment: (isReturn ? "Return" : "In warehouse") + (meta.warehouse ? " · " + titleCase(meta.warehouse) : ""),
      inStore: true,
      isReturn,
      member,
      items,
      tracking: [],
      url: "https://www.costco.com/myaccount/#/app/4900eb1f-0c10-4bd9-99c3-c59e6c1ecebf/ordersandpurchases",
    };
  }
  const titleCase = (s) => String(s).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

  function parsePage({ siteId, url, text, items, links, lots }) {
    const site = SITES[siteId];
    if (!site) return { kind: "none", orders: [] };
    if (siteId === "lots888") {
      const r = lots888Order({ url, text, lots });
      if (r) return r;
    }
    if (siteId === "target" && (/\/orders\/stores\//.test(url) || (links || []).some((h) => /\/orders\/stores\//.test(h)) || /receipt number:?\s*\n?\s*\d{4}-\d{4}/i.test(text))) {
      const r = targetStorePurchases({ url, text, items, links });
      if (r) return r;
    }
    const head = text.slice(0, 3000);
    const confirmation =
      /thank you for (?:your )?(?:order|purchase|shopping)|your order (?:has been |was )?(?:placed|received|confirmed)|order (?:confirmation|placed|received|confirmed)|we(?:'|’)ve received your order|congratulations/i.test(head) ||
      /co-thankyou|confirmation|thank-?you/i.test(url);
    const hinted = site.urlHint.test(url);
    if (!confirmation && !hinted) return { kind: "none", orders: [] };
    const numbers = extractNumbers(text, siteId);
    // Order detail pages carry the number in the address: /orders/912004029328232
    const fromUrl = url.match(/\/orders?\/([A-Za-z0-9-]{6,24})(?:[/?#]|$)/i)?.[1];
    if (fromUrl && /\d/.test(fromUrl) && !numbers.includes(fromUrl)) numbers.unshift(fromUrl);
    if (!numbers.length) return { kind: "none", orders: [] };

    const base = (n, chunk, isConfirm) => ({
      site: siteId,
      store: site.store,
      orderNumber: n,
      date: findDate(chunk) || (isConfirm ? new Date().toISOString().slice(0, 10) : ""),
      total: findTotal(chunk),
      ...findBreakdown(chunk),
      status: isConfirm ? "Ordered" : mapStatus(chunk),
      fulfillment: findFulfillment(chunk),
      items: [],
      tracking: [],
      url,
    });

    if (numbers.length === 1) {
      const o = base(numbers[0], text, confirmation && !/\/orders?\//i.test(url));
      const byText = itemsFromText(text);
      // Line-by-line text is exact about unit price and quantity; use it when it finds at least as many items.
      o.items = byText.length >= (items || []).length ? attachSkus(byText, items) : items || [];
      o.tracking = findTracking(text, links, numbers);
      return { kind: confirmation ? "confirmation" : "detail", orders: [o] };
    }
    const orders = chunksByNumber(text, numbers).map((c) => base(c.n, c.text, false));
    return { kind: "list", orders };
  }

  const api = { SITES, STATUSES, STATUS_RANK, detectSite, extractNumbers, findDate, findTotal, findBreakdown, mapStatus, findFulfillment, itemFromText, itemsFromText, carrierOf, trackUrl, findTracking, skuFromHref, parsePage, costcoWarehouseReceipt };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrderTrailParser = api;
})(typeof self !== "undefined" ? self : this);
