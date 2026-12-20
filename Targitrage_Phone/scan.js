// Scanning on the phone: receipt photos and order screenshots are read on the phone itself (Tesseract,
// nothing is uploaded anywhere), barcodes are read from the camera (built-in BarcodeDetector on Android,
// ZXing on iPhone). Every result opens the receipt form to check before saving.
(function () {
  const TESS = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
  const ZXING = "https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js";
  const loadScript = (src) =>
    new Promise((ok, bad) => {
      if (document.querySelector(`script[src="${src}"]`)) return ok();
      document.head.append(el("script", { src, onload: ok, onerror: () => bad(new Error("Couldn't load the scanner (are you online?)")) }));
    });

  // ---------- what you've bought before, by barcode / store code / title ----------
  function knownItems() {
    const by = new Map();
    const list = Object.values(raw.orders).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    for (const o of list)
      for (const it of o.items || []) {
        const info = { title: it.title, sku: it.skuSet ? it.sku : it.sku || "", skuSet: !!it.skuSet, unitPrice: it.unitPrice, site: o.site };
        for (const k of [it.upc, it.code, it.sku && /^\d{6,14}$/.test(it.sku) ? it.sku : null]) if (k) by.set(String(k).replace(/^0+/, ""), info);
        if (it.title) by.set("t:" + String(it.title).trim().toLowerCase(), info);
      }
    return by;
  }
  const keyOf = (code) => String(code || "").replace(/^0+/, "");
  function fillFromKnown(item, known) {
    const k = known.get(keyOf(item.upc || item.code)) || known.get("t:" + String(item.title || "").trim().toLowerCase());
    if (!k) return item;
    if (!item.title || /^UPC /.test(item.title)) item.title = k.title;
    if (k.sku && !item.sku) ((item.sku = k.sku), k.skuSet && (item.skuSet = true));
    if (item.unitPrice == null && k.unitPrice != null) ((item.unitPrice = k.unitPrice), (item.lineTotal = r2(k.unitPrice * (item.qty || 1))));
    return item;
  }

  // ---------- photo / screenshot → text → receipt form ----------
  let photoKind = "photo";
  function photo(kind) {
    photoKind = kind;
    $(kind === "photo" ? "photoIn" : "shotIn").click();
  }
  async function onImage(file) {
    if (!file) return;
    const bar = el("div", { className: "progress" }, el("div"));
    const msg = el("p", { className: "muted", textContent: "Getting the reader ready (first time downloads ~10 MB)…" });
    openSheet(el("h3", { textContent: photoKind === "photo" ? "Reading the receipt…" : "Reading the screenshot…" }), msg, bar);
    try {
      await loadScript(TESS);
      const img = await prepare(file, photoKind === "photo");
      const worker = await Tesseract.createWorker("eng", 1, {
        logger: (m) => {
          if (m.status === "recognizing text") ((msg.textContent = "Reading text…"), (bar.firstChild.style.width = Math.round(m.progress * 100) + "%"));
        },
      });
      await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: photoKind === "photo" ? "4" : "3" });
      const { data } = await worker.recognize(img);
      await worker.terminate();
      openDraft(data.text || "");
    } catch (e) {
      openSheet(el("h3", { textContent: "Couldn't read that" }), el("p", { className: "muted", textContent: e.message }), el("button", { className: "primary", textContent: "Type it in instead", onclick: () => editReceipt(null, { site: "other", items: [{ title: "", qty: 1 }] }) }));
    }
  }
  // shrink big photos, gray + stronger contrast: reads much better than the raw camera photo
  async function prepare(file, boost) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const g = c.getContext("2d");
    g.drawImage(bmp, 0, 0, c.width, c.height);
    if (boost) {
      const d = g.getImageData(0, 0, c.width, c.height),
        p = d.data;
      for (let i = 0; i < p.length; i += 4) {
        const y = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
        const v = Math.max(0, Math.min(255, (y - 128) * 1.6 + 140));
        p[i] = p[i + 1] = p[i + 2] = v;
      }
      g.putImageData(d, 0, 0);
    }
    return c;
  }
  function openDraft(text) {
    const r = ReceiptRead.readReceiptText(text);
    const known = knownItems();
    const draft = {
      site: r.site === "other" ? "other" : r.site,
      store: r.store,
      orderNumber: r.orderNumber,
      date: r.date,
      tax: r.tax,
      total: r.total,
      status: r.kind === "online" ? "Ordered" : "Received",
      notes: photoKind === "photo" ? "Read from a receipt photo" : "Read from a screenshot",
      items: r.items.map((i) => fillFromKnown({ title: i.title, qty: i.qty, unitPrice: i.unitPrice, lineTotal: i.lineTotal, ...(i.code ? (/^\d{11,14}$/.test(i.code) ? { upc: i.code } : { code: i.code }) : {}) }, known)),
      _ocr: text,
    };
    if (!draft.items.length) draft.items.push({ title: "", qty: 1 });
    editReceipt(null, draft);
    toast(r.items.length ? `Read ${r.items.length} item${r.items.length === 1 ? "" : "s"}: check them before saving` : "Couldn't find the items: type them in, or retake the photo closer and flatter", 5000);
  }
  $("photoIn").onchange = (e) => (onImage(e.target.files[0]), (e.target.value = ""));
  $("shotIn").onchange = (e) => (onImage(e.target.files[0]), (e.target.value = ""));

  // ---------- camera barcode scanning ----------
  let stream = null,
    zx = null,
    loop = 0,
    overlay = null;
  function stopCamera() {
    cancelAnimationFrame(loop);
    loop = 0;
    try {
      zx?.stop?.();
    } catch {}
    zx = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    overlay?.remove();
    overlay = null;
  }
  // onCode(code) returns true to keep scanning
  async function camera(title, onCode, footer) {
    stopCamera();
    const video = el("video", { playsInline: true, muted: true, autoplay: true });
    const status = el("p", { className: "muted small", textContent: "Point the camera at a barcode" });
    overlay = el(
      "div",
      { id: "camOverlay", style: "position:fixed;inset:0;z-index:40;background:var(--bg);padding:calc(12px + env(safe-area-inset-top)) 12px 12px;overflow:auto" },
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px" }, el("h3", { textContent: title, style: "margin:0" }), el("button", { textContent: "Done", className: "primary", onclick: () => (stopCamera(), footer?.done?.()) })),
      el("div", { className: "scanBox" }, video, el("div", { className: "aim" })),
      status,
      footer?.box || null,
      el("details", { style: "margin-top:10px" }, el("summary", { className: "muted small", textContent: "Type a barcode instead" }), (() => {
        const i = el("input", { inputMode: "numeric", placeholder: "UPC / EAN" });
        return el("div", { className: "search" }, i, el("button", { textContent: "Add", onclick: () => i.value.trim() && (onCode(i.value.trim()), (i.value = "")) }));
      })()),
    );
    document.body.append(overlay);
    let last = "",
      lastAt = 0;
    const hit = (code) => {
      if (!code) return true;
      if (code === last && Date.now() - lastAt < 2500) return true; // same barcode still in view
      last = code;
      lastAt = Date.now();
      navigator.vibrate?.(60);
      status.textContent = "Read " + code;
      return onCode(code);
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      video.srcObject = stream;
      await video.play();
    } catch (e) {
      status.textContent = "Camera not available (" + e.message + "). Type the barcode below.";
      return;
    }
    if ("BarcodeDetector" in self) {
      const det = new BarcodeDetector({ formats: ["ean_13", "upc_a", "upc_e", "ean_8", "code_128", "code_39", "itf"] });
      const tick = async () => {
        if (!stream) return;
        try {
          const codes = await det.detect(video);
          if (codes[0] && !hit(codes[0].rawValue)) return stopCamera();
        } catch {}
        loop = requestAnimationFrame(() => setTimeout(tick, 120));
      };
      tick();
    } else {
      try {
        await loadScript(ZXING);
        const reader = new ZXingBrowser.BrowserMultiFormatReader();
        zx = await reader.decodeFromVideoElement(video, (res) => res && !hit(res.getText()) && stopCamera());
      } catch (e) {
        status.textContent = "Barcode reader couldn't start (" + e.message + "). Type the barcode below.";
      }
    }
  }
  // scan into a receipt: each barcode adds an item (or one more of it)
  function barcodeInto(order, repaint) {
    const known = knownItems();
    const list = el("div", { className: "list", style: "margin-top:8px" });
    const paintList = () => list.replaceChildren(...order.items.filter((i) => i.upc).map((i) => el("div", { className: "row" }, el("div", { className: "t", textContent: i.title || "UPC " + i.upc }), el("div", { className: "v", textContent: "×" + (i.qty || 1) }), el("div", { className: "s", textContent: (i.sku || "no SKU yet") + (i.unitPrice != null ? " · " + money(i.unitPrice) : "") }))));
    camera(
      "Scan items",
      (code) => {
        const same = order.items.find((i) => keyOf(i.upc) === keyOf(code));
        if (same) {
          same.qty = (same.qty || 1) + 1;
          if (same.unitPrice != null) same.lineTotal = r2(same.unitPrice * same.qty);
        } else order.items.push(fillFromKnown({ title: "", upc: code, qty: 1, unitPrice: null, lineTotal: null }, known));
        // drop an empty starter row
        order.items = order.items.filter((i) => i.upc || String(i.title || "").trim());
        paintList();
        return true;
      },
      { box: list, done: () => (repaint ? repaint() : editReceipt(null, order)) },
    );
    paintList();
  }
  function barcodeNew() {
    barcodeInto({ site: "other", status: "Received", items: [], notes: "Scanned barcodes" }, null);
  }
  // look up an item you've bought by its barcode
  function lookup() {
    camera("Find an item", (code) => {
      const k = knownItems().get(keyOf(code));
      stopCamera();
      if (!k) {
        openSheet(el("h3", { textContent: "Not in your receipts yet" }), el("p", { className: "muted", textContent: `Barcode ${code} isn't on any receipt. Receipts saved by scanning barcodes remember them.` }), el("button", { className: "primary", textContent: "Start a receipt with it", onclick: () => editReceipt(null, { site: "other", status: "Received", items: [{ title: "", upc: code, qty: 1 }] }) }));
        return false;
      }
      const sku = k.sku || "NOSKU: " + String(k.title || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);
      openItem(sku);
      return false;
    });
  }
  self.Scan = { photo, barcodeInto, barcodeNew, lookup, stopCamera, knownItems, fillFromKnown, openDraft };
})();
