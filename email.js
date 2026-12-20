// Receipts from emails. Pure functions (no DOM), so they run in the service worker and in Node tests.
//   parseMime(raw)            -> { headers, html, text }
//   htmlToText(html)          -> plain text with one block per line
//   parseEmailReceipt(raw)    -> null (not a purchase receipt) or an order like the page parser makes,
//                                plus { kind, supplies, fromEmail: { id, subject, from, date } }
(function (root) {
  const P = root.OrderTrailParser || (typeof require !== "undefined" ? require("./parser.js") : null);

  // ---------- MIME ----------
  function splitHead(s) {
    const i = s.search(/\r?\n\r?\n/);
    const head = i < 0 ? s : s.slice(0, i);
    const body = i < 0 ? "" : s.slice(i).replace(/^\r?\n\r?\n/, "");
    const headers = {};
    for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
      const m = line.match(/^([\w-]+):\s*(.*)$/);
      if (m) headers[m[1].toLowerCase()] = m[2];
    }
    return { headers, body };
  }
  function decodeWords(s) {
    // =?UTF-8?Q?...?= and =?UTF-8?B?...?= in subjects and names
    return String(s || "").replace(/=\?([\w-]+)\?([QB])\?([^?]*)\?=/gi, (_, cs, enc, txt) => {
      try {
        const bytes = enc.toUpperCase() === "B" ? b64bytes(txt) : qpBytes(txt.replace(/_/g, " "));
        return utf8(bytes);
      } catch {
        return txt;
      }
    });
  }
  function b64bytes(s) {
    const bin = typeof atob === "function" ? atob(s.replace(/[^A-Za-z0-9+/=]/g, "")) : Buffer.from(s, "base64").toString("binary");
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  function qpBytes(s) {
    const out = [];
    s = s.replace(/=\r?\n/g, "");
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "=" && /^[0-9A-F]{2}$/i.test(s.substr(i + 1, 2))) {
        out.push(parseInt(s.substr(i + 1, 2), 16));
        i += 2;
      } else out.push(s.charCodeAt(i) & 0xff);
    }
    return Uint8Array.from(out);
  }
  // bytes -> text without spreading huge arrays into a call (that overflowed the stack on big emails)
  function latin1(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return s;
  }
  function utf8(bytes) {
    try {
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      return latin1(bytes);
    }
  }
  function decodeBody(body, headers) {
    const enc = String(headers["content-transfer-encoding"] || "").toLowerCase();
    const latin = /charset="?(iso-8859-1|windows-1252|us-ascii)/i.test(headers["content-type"] || "");
    const toStr = (bytes) => (latin ? latin1(bytes) : utf8(bytes));
    if (enc.includes("base64")) return toStr(b64bytes(body));
    if (enc.includes("quoted-printable")) return toStr(qpBytes(body));
    return body;
  }
  function parseMime(raw) {
    const { headers, body } = splitHead(String(raw || ""));
    const out = { headers, html: "", text: "" };
    const walk = (h, b, depth) => {
      const ct = String(h["content-type"] || "text/plain");
      const bm = ct.match(/boundary="?([^";]+)"?/i);
      if (/multipart\//i.test(ct) && bm && depth < 6) {
        const parts = b.split(new RegExp("\\r?\\n?--" + bm[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:--)?\\s*\\r?\\n?"));
        for (const part of parts) {
          if (!part.trim()) continue;
          const sp = splitHead(part);
          if (Object.keys(sp.headers).length) walk(sp.headers, sp.body, depth + 1);
        }
        return;
      }
      if (/attachment/i.test(h["content-disposition"] || "")) return;
      if (/text\/html/i.test(ct) && !out.html) out.html = decodeBody(b, h);
      else if (/text\/plain/i.test(ct) && !out.text) out.text = decodeBody(b, h);
    };
    walk(headers, body, 0);
    return out;
  }

  // ---------- HTML -> text ----------
  const ENT = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—", reg: "®", trade: "™", copy: "©", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", times: "×", middot: "·", bull: "•" };
  function entities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENT[e.toLowerCase()] ?? m;
    });
  }
  function htmlToText(html) {
    let s = String(html || "")
      .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?(p|div|tr|li|h[1-6]|table|tbody|thead|section|article|header|footer|ul|ol|center|blockquote)\b[^>]*>/gi, "\n")
      .replace(/<\/t[dh]>/gi, " \t ")
      .replace(/<img\b[^>]*alt="([^"]{3,120})"[^>]*>/gi, " $1 ")
      .replace(/<[^>]+>/g, " ");
    s = entities(s);
    return s
      .split(/\n/)
      .map((l) => l.replace(/[ \t ​‌‍﻿]+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
  }

  // ---------- stores ----------
  const STORES = [
    { site: "target", store: "Target", from: /target\.com/i },
    { site: "homedepot", store: "Home Depot", from: /homedepot\.com/i },
    { site: "lots888", store: "888lots", from: /888lots/i },
    { site: "costco", store: "Costco", from: /costco\.com/i },
    { site: "walmart", store: "Walmart", from: /walmart\.com/i },
    { site: "amazon", store: "Amazon", from: /amazon\.com/i },
    { site: "ebay", store: "eBay", from: /ebay\.com/i },
    { site: "kohls", store: "Kohl's", from: /kohls\.com/i },
    { site: "supplies", store: "Uline", from: /uline\.com/i, supplies: true },
    { site: "supplies", store: "Staples", from: /staples\.com/i, supplies: true },
    { site: "supplies", store: "Pirate Ship", from: /pirateship\.com/i, supplies: true },
  ];
  // Emails you get as a SELLER (or about shipping/marketing), not purchase receipts.
  const NOT_RECEIPT =
    /you made the sale|sold,? ship now|item sold|you sold|new order[: ]+(?:#|\d)|offer (?:received|accepted)|payout|your (?:listing|item) (?:has|is)|ad performance|deals? for you|% off|sale ends|recommended for you|review (?:your|this)|rate your|survey|password|sign[- ]in|verify|security alert|wish ?list|price drop|back in stock|newsletter|return (?:label|request)|refund (?:issued|processed)/i;
  const RECEIPT =
    /order (?:confirm|#|number|received|placed|is confirmed)|your (?:\w+\s){0,3}order|thanks? (?:you )?for (?:your )?(?:order|purchase|shopping)|receipt|invoice|purchase|ordered:|order of/i;
  const SHIPPED = /shipped|on (?:its|the) way|out for delivery|has been delivered|was delivered|delivered:|ready for pick ?up|picked up/i;
  const CANCELLED = /cancel(?:l)?ed|cancellation|\bcancel\b/i;
  const ITEM_CANCEL = /cancel(?:l)?(?:ed)?\s+(?:an?\s+|your\s+|some\s+|the\s+)?items?\b|items?\s+(?:in|from)\s+your\s+order/i;

  const ORDER_NO = {
    target: [/order\s*#?\s*:?\s*(\d{12,16})/i],
    // Home Depot online orders: WN79718324, WK46611644, WH54024867 (older ones W123456789); in-store H0123-456789
    homedepot: [/order\s*(?:number|#)?\s*:?\s*#?\s*([WC][A-Z]?\d{8,11}|H\d{4}-\d{6,8}|H\d{8,12})\b/i, /\b([WC][A-Z]\d{8})\b/, /\b([WC]\d{9,11})\b/],
    lots888: [/(?:order|invoice)\s*(?:number|no\.?|#)?\s*:?\s*#?\s*(\d{6,12})/i],
    costco: [/order\s*(?:number|#)?\s*:?\s*#?\s*(\d{9,12})/i],
    walmart: [/order\s*(?:number|#)?\s*:?\s*#?\s*(\d{7}-\d{8}|\d{13,16})/i],
    amazon: [/order\s*#?\s*:?\s*(\d{3}-\d{7}-\d{7})/i, /\b(\d{3}-\d{7}-\d{7})\b/],
    ebay: [/order\s*(?:number|#)?\s*:?\s*#?\s*(\d{2}-\d{5}-\d{5})/i, /\b(\d{2}-\d{5}-\d{5})\b/],
    kohls: [/order\s*(?:number|#)?\s*:?\s*#?\s*(\d{8,12})/i],
    supplies: [/(?:order|invoice|confirmation)\s*(?:number|no\.?|#)?\s*:?\s*#?\s*([A-Z0-9-]{5,20}\d)/i],
  };

  // Packing and shipping supplies: an order that is mostly these counts as a business expense.
  const SUPPLY_WORDS =
    /\b(box(?:es)?|cartons?|mailers?|poly ?(?:mailers?|bags?)|bubble ?(?:wrap|mailers?)|packing (?:tape|paper|peanuts|list)|shipping (?:tape|labels?|boxes|supplies)|tape gun|tape dispenser|thermal labels?|label (?:printer|rolls?)|4\s?x\s?6 labels?|stretch (?:wrap|film)|void fill|air pillows?|kraft paper|fragile stickers?|corrugated|packaging|envelope|padded)\b/i;

  const num = (s) => Number(String(s).replace(/[,$\s]/g, ""));
  const r2 = (n) => Math.round(n * 100) / 100;

  // Items in receipt emails: a product line, then (nearby) its quantity and price.
  function itemsFromEmail(text) {
    const lines = text.split("\n");
    const out = [];
    const bad = /^(qty|quantity|price|item ?(?:#|price|number)|sku|model|subtotal|total|tax|shipping|order|estimated|arrives?|delivery|sold by|ship(?:s|ped)? (?:from|to)|seller|condition|return|track|view|buy again|\$|-\$|each|ea\b|color|size|style|store|pickup|payment|card|visa|mastercard|amex|discount|savings|you saved|free|est\.?\s*arrival|arriv|internet\s*#|unit price|item total|product image|get it|deliver)/i;
    const isTitle = (l) => l && l.length >= 8 && /[a-z]{3}/i.test(l) && !/\$\s*\d/.test(l) && !bad.test(l) && !/^\d+$/.test(l);
    for (let i = 0; i < lines.length; i++) {
      const q = lines[i].match(/(?:^|\b)(?:qty|quantity)\s*:?\s*(\d{1,3})\b/i) || lines[i].match(/^\s*(\d{1,3})\s*x\s/i);
      if (!q) continue;
      const qty = Number(q[1]) || 1;
      // title: the nearest product-looking line above (or on the same line before "Qty")
      let title = "",
        tIdx = i;
      const before = lines[i].slice(0, q.index).trim();
      if (isTitle(before)) title = before;
      for (let k = i - 1; !title && k >= Math.max(0, i - 5); k--) if (isTitle(lines[k])) ((title = lines[k]), (tIdx = k));
      if (!title) continue;
      // an image caption repeated next to the same name: "LEGO City Fire Truck LEGO City Fire Truck"
      const wds = title.split(/\s+/);
      if (wds.length % 2 === 0 && wds.slice(0, wds.length / 2).join(" ") === wds.slice(wds.length / 2).join(" ")) title = wds.slice(0, wds.length / 2).join(" ");
      // prices for THIS item: between its name and its quantity, on the quantity line, and the next
      // couple of lines, stopping at the next product name or a totals line
      const totalsLine = /\b(sub-?total|order total|grand total|total|tax|shipping|delivery|savings|discount|you saved|payment|paid)\b/i;
      const win = [];
      for (let k = tIdx + 1; k < i; k++) if (!totalsLine.test(lines[k])) win.push(lines[k]);
      win.push(lines[i].slice(q.index));
      for (let k = i + 1; k <= Math.min(lines.length - 1, i + 2); k++) {
        if (isTitle(lines[k]) || (totalsLine.test(lines[k]) && !/^\s*(?:item|line)\s+total\b/i.test(lines[k])) || /(?:qty|quantity)\s*:?\s*\d/i.test(lines[k])) break;
        win.push(lines[k]);
      }
      const w = win.join(" \n ");
      const ea = w.match(/\$\s*([\d,]+\.\d{2})\s*(?:\/\s*|per\s+)?(?:ea\.?|each|unit)\b/i) || w.match(/unit\s+price\s*:?\s*\$\s*([\d,]+\.\d{2})/i);
      const prices = [...w.matchAll(/(?<![-\d])\$\s*([\d,]+\.\d{2})/g)].map((m) => num(m[1]));
      let unitPrice = null,
        lineTotal = null,
        guess = false;
      const pair = qty > 1 ? prices.find((p) => prices.some((t) => t !== p && Math.abs(p * qty - t) < 0.02 * qty + 0.02)) : undefined;
      if (ea) ((unitPrice = num(ea[1])), (lineTotal = r2(unitPrice * qty)));
      else if (pair != null) ((unitPrice = pair), (lineTotal = r2(pair * qty)));
      else if (prices.length) {
        // one price: per unit when quantity is 1; for more, most receipt emails show the line total
        const p = prices[prices.length - 1];
        if (qty > 1) ((lineTotal = p), (unitPrice = r2(p / qty)), (guess = true));
        else ((unitPrice = p), (lineTotal = p));
      }
      if (unitPrice == null) continue;
      const sku = (lines.slice(tIdx, i + 3).join(" \n ")).match(/(?:sku|item\s*#|model\s*#?|dpci|tcin|internet\s*#|asin)\s*#?\s*:?\s*([A-Z0-9][A-Z0-9-]{3,24})/i)?.[1] || "";
      // Home Depot emails put the brand on its own line above the name ("Product Image" / "Winix" / name)
      if (tIdx >= 2 && /^product image$/i.test(lines[tIdx - 2].trim()) && lines[tIdx - 1].trim().length <= 30 && !/\$/.test(lines[tIdx - 1]) && !title.toLowerCase().startsWith(lines[tIdx - 1].trim().toLowerCase()))
        title = lines[tIdx - 1].trim() + " " + title;
      const t = title.replace(/\s+/g, " ").slice(0, 160);
      const same = out.find((x) => x.title === t && x.unitPrice === unitPrice);
      if (same) ((same.qty += qty), (same.lineTotal = r2(same.unitPrice * same.qty)));
      else out.push({ title: t, qty, unitPrice, lineTotal, guess, sku, received: 0 });
    }
    return out;
  }

  // "Canceled item(s)" section of a partial cancellation: name (often twice) then "Qty: N"
  function cancelledItemsFromEmail(text) {
    const lines = text.split("\n").map((l) => l.replace(/&shy;|\u00ad|[\u034f\u200b-\u200d]/g, "").trim()).filter(Boolean);
    const start = lines.findIndex((l) => /^cancel(?:l)?ed items?$/i.test(l));
    if (start < 0) return [];
    const out = [];
    for (let i = start + 1; i < lines.length; i++) {
      const l = lines[i];
      if (/^(shop your|would these|you might|help$|returns$|similar items|recommended)/i.test(l)) break;
      const q = l.match(/^(?:qty|quantity)\s*:?\s*(\d{1,4})$/i);
      if (!q) continue;
      let k = i - 1;
      while (k > start && (/^(down arrow|product image)$/i.test(lines[k]) || /^\$/.test(lines[k]))) k--;
      const title = lines[k];
      if (!title || k <= start || /^(qty|quantity)/i.test(title)) continue;
      out.push({ title: title.slice(0, 160), qty: Number(q[1]) || 1 });
    }
    return out;
  }
  function parseEmailReceipt(raw, id) {
    const m = parseMime(raw);
    const h = m.headers;
    const from = decodeWords(h.from || "");
    const subject = decodeWords(h.subject || "");
    const st = STORES.find((s) => s.from.test(from));
    if (!st) return null;
    const text = m.html ? htmlToText(m.html) : String(m.text || "");
    const head = subject + "\n" + text.slice(0, 1500);
    if (NOT_RECEIPT.test(subject) || !(RECEIPT.test(head) || SHIPPED.test(subject) || CANCELLED.test(subject))) return null;
    let orderNumber = "";
    for (const re of ORDER_NO[st.site] || []) {
      const x = (subject + "\n" + text).match(re);
      if (x) {
        orderNumber = x[1];
        break;
      }
    }
    if (!orderNumber) return null;
    const sent = h.date ? new Date(h.date) : null;
    const sentDay = sent && !isNaN(sent) ? `${sent.getFullYear()}-${String(sent.getMonth() + 1).padStart(2, "0")}-${String(sent.getDate()).padStart(2, "0")}` : "";
    // "canceled an item / items / your item" only cancels part of the order: the rest still went through.
    // It doesn't cancel the order; it lists the cancelled items so they come off the receipt.
    if (CANCELLED.test(subject) && ITEM_CANCEL.test(subject)) {
      const cancelItems = cancelledItemsFromEmail(text);
      if (!cancelItems.length) return null;
      const sent = h.date ? new Date(h.date) : null;
      return {
        site: st.site, store: st.store, orderNumber, kind: "itemcancel", cancelItems,
        date: "", total: null, status: null, items: [], tracking: [], url: "", supplies: false,
        fromEmail: { id: id || "", subject: subject.slice(0, 200), from: from.slice(0, 120), date: sent && !isNaN(sent) ? sent.toISOString().slice(0, 10) : "" },
      };
    }
    const kind = CANCELLED.test(subject) ? "cancelled" : SHIPPED.test(subject) ? "shipped" : "confirmation";
    const items = kind === "confirmation" || kind === "shipped" ? itemsFromEmail(text) : [];
    const brk = P ? P.findBreakdown?.(text) || {} : {};
    const total = P?.findTotal ? P.findTotal(text) : null;
    const shipping = text.match(/(?:^|\n)\s*(?:shipping(?: & handling| and handling)?|delivery)\s*(?:fee|cost)?\s*:?\s*\$\s*([\d,]+\.\d{2})/i);
    const supplyItems = items.filter((i) => SUPPLY_WORDS.test(i.title));
    const supplies = !!st.supplies || (items.length > 0 && supplyItems.length >= Math.ceil(items.length / 2));
    return {
      site: st.site,
      store: st.store,
      orderNumber,
      date: (P?.findDate && P.findDate(text.slice(0, 2500))) || sentDay,
      total,
      subtotal: brk.subtotal ?? null,
      tax: brk.tax ?? null,
      discounts: brk.discounts ?? null,
      shipping: shipping ? num(shipping[1]) : null,
      status: kind === "cancelled" ? "Cancelled" : kind === "shipped" ? (/delivered/i.test(subject) ? "Delivered" : "Shipped") : "Ordered",
      items,
      tracking: [],
      url: "",
      kind,
      supplies,
      category: supplies ? "supplies" : "",
      fromEmail: { id: id || "", subject: subject.slice(0, 200), from: from.slice(0, 120), date: sentDay },
    };
  }

  // Gmail search for the stores above (plus supply stores), newer than a date.
  function gmailQuery(after) {
    const froms = ["target.com", "homedepot.com", "888lots.com", "costco.com", "walmart.com", "amazon.com", "ebay.com", "kohls.com", "uline.com", "staples.com"];
    return `from:(${froms.join(" OR ")}) subject:(order OR receipt OR purchase OR confirmation OR confirmed OR shipped OR delivered OR cancelled OR invoice)` + (after ? ` after:${after.replace(/-/g, "/")}` : "");
  }

  const api = { parseMime, htmlToText, itemsFromEmail, cancelledItemsFromEmail, parseEmailReceipt, gmailQuery, SUPPLY_WORDS, STORES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EmailReceipts = api;
})(typeof self !== "undefined" ? self : this);
