// 📷 Costco price signs → watch list. A photo of the sign is read on the phone (nothing is uploaded):
// find the white sign, straighten it, read the item number and the price (each read more than once),
// and look for the star in the top right corner. You check it all before it's added.
(function (root) {
  // ---------- picture work (plain arrays, so it can be tested) ----------
  // white sign in a photo → its 4 corners [tl, tr, br, bl], or null
  function findSign(img) {
    const { data: d, width: W, height: H } = img;
    const step = Math.max(1, Math.round(Math.max(W, H) / 420)),
      w = Math.floor(W / step),
      h = Math.floor(H / step);
    const on = new Uint8Array(w * h);
    const lum = [];
    for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) lum.push(d[(y * step * W + x * step) * 4 + 1]);
    lum.sort((a, b) => a - b);
    const bright = Math.max(110, Math.min(175, lum[Math.floor(lum.length * 0.75)]));
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * step * W + x * step) * 4,
          r = d[i],
          g = d[i + 1],
          b = d[i + 2],
          mx = Math.max(r, g, b),
          mn = Math.min(r, g, b);
        if (mx >= bright && mx - mn < mx * 0.24) on[y * w + x] = 1;
      }
    let best = null;
    const seen = new Uint8Array(w * h),
      stack = [];
    for (let s = 0; s < w * h; s++) {
      if (!on[s] || seen[s]) continue;
      let n = 0;
      const c = [[1e9, 0, 0], [-1e9, 0, 0], [-1e9, 0, 0], [1e9, 0, 0]]; // min x+y, max x-y, max x+y, min x-y
      stack.push(s);
      seen[s] = 1;
      while (stack.length) {
        const p = stack.pop(),
          x = p % w,
          y = (p / w) | 0;
        n++;
        if (x + y < c[0][0]) c[0] = [x + y, x, y];
        if (x - y > c[1][0]) c[1] = [x - y, x, y];
        if (x + y > c[2][0]) c[2] = [x + y, x, y];
        if (x - y < c[3][0]) c[3] = [x - y, x, y];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const X = x + dx,
            Y = y + dy,
            q = Y * w + X;
          if (X >= 0 && Y >= 0 && X < w && Y < h && on[q] && !seen[q]) (seen[q] = 1), stack.push(q);
        }
      }
      const pts = c.map(([, x, y]) => [x * step, y * step]);
      const area = Math.abs(pts.reduce((a, [x, y], i) => a + x * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * y, 0)) / 2 / (step * step);
      if (n < w * h * 0.02 || area < 1) continue;
      const len = (a, b) => Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]);
      const wide = (len(0, 1) + len(3, 2)) / 2 / Math.max(1, (len(0, 3) + len(1, 2)) / 2);
      const full = n / area; // a sign fills its outline (its print leaves some holes)
      if (wide < 0.9 || wide > 2.6 || full < 0.55 || full > 1.25) continue;
      if (!best || n > best.n) best = { n, pts, wide };
    }
    return best;
  }
  // the 4 corners pulled into a straight W×H picture (gray)
  function straighten(img, pts, W, H) {
    const { data: d, width: iw, height: ih } = img;
    const [p0, p1, p2, p3] = pts;
    const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], sx = p0[0] - p1[0] + p2[0] - p3[0];
    const dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1], sy = p0[1] - p1[1] + p2[1] - p3[1];
    const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
    const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
    const a = p1[0] - p0[0] + g * p1[0], b = p3[0] - p0[0] + h * p3[0], c = p0[0];
    const e = p1[1] - p0[1] + g * p1[1], f = p3[1] - p0[1] + h * p3[1], k = p0[1];
    const out = new Uint8ClampedArray(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const u = x / W, v = y / H, z = g * u + h * v + 1;
        const X = Math.max(0, Math.min(iw - 1.01, (a * u + b * v + c) / z)), Y = Math.max(0, Math.min(ih - 1.01, (e * u + f * v + k) / z));
        const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0;
        const L = (xx, yy) => { const i = (yy * iw + xx) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
        out[y * W + x] = (L(x0, y0) * (1 - fx) + L(x0 + 1, y0) * fx) * (1 - fy) + (L(x0, y0 + 1) * (1 - fx) + L(x0 + 1, y0 + 1) * fx) * fy;
      }
    return { g: out, W, H };
  }
  // dark print on an unevenly lit sign → black on white
  function blackWhite({ g, W, H }) {
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) for (let x = 0, r = 0; x < W; x++) (r += g[y * W + x]), (S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + r);
    const R = Math.round(W / 9), out = new Uint8ClampedArray(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R), y0 = Math.max(0, y - R), y1 = Math.min(H, y + R);
        const m = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        out[y * W + x] = g[y * W + x] < m * 0.68 ? 0 : 255;
      }
    return { g: out, W, H };
  }
  // the star: one small dark mark on its own in the top right corner → its box, or null
  function findStar({ g, W, H }) {
    const X0 = Math.round(W * 0.7), X1 = Math.round(W * 0.985), Y0 = Math.round(H * 0.02), Y1 = Math.round(H * 0.4);
    const seen = new Uint8Array(W * H), hits = [];
    for (let y = Y0; y < Y1; y++)
      for (let x = X0; x < X1; x++) {
        const s = y * W + x;
        if (g[s] || seen[s]) continue;
        let n = 0, a = x, b = x, c = y, e = y, edge = false;
        const st = [s];
        seen[s] = 1;
        while (st.length) {
          const p = st.pop(), px = p % W, py = (p / W) | 0;
          n++;
          a = Math.min(a, px); b = Math.max(b, px); c = Math.min(c, py); e = Math.max(e, py);
          if (px <= X0 || px >= X1 - 1 || py <= Y0 || py >= Y1 - 1) edge = true;
          for (const q of [p + 1, p - 1, p + W, p - W]) if (q >= 0 && q < W * H && !g[q] && !seen[q] && Math.abs((q % W) - px) < 2) (seen[q] = 1), st.push(q);
        }
        const w = b - a + 1, h = e - c + 1, r = w / h, fill = n / (w * h);
        if (!edge && w >= W * 0.018 && w <= W * 0.12 && r > 0.6 && r < 1.65 && fill > 0.22 && fill < 0.85) hits.push({ x: a, y: c, w, h, fill });
      }
    return hits.length === 1 ? hits[0] : hits.sort((p, q) => q.w * q.h - p.w * p.h)[0] && hits.length <= 2 ? hits[0] : null;
  }

  // ---------- what the reader saw → item, price, name ----------
  const itemIn = (t) => (String(t).match(/(?<![\d.,$/])\d{5,7}(?![\d.,/]\d|\d)/g) || []).filter((x) => !/^0/.test(x));
  function priceIn(t) {
    const s = String(t).replace(/[Oo]/g, "0").replace(/[lI|]/g, "1");
    let m = s.match(/(?<!\d)(\d{1,4})\s*[.,·:]\s*(\d{2})(?!\d)/);
    if (m) return Number(m[1] + "." + m[2]);
    m = s.match(/(?<!\d)(\d{1,4})\s+(\d{2})(?!\d)/); // small raised cents, no dot seen
    if (m) return Number(m[1] + "." + m[2]);
    m = s.match(/(?<!\d)(\d{1,3})(97|99|00|88|49|79|90|89|69|59)(?!\d)/); // the dot was missed
    return m ? Number(m[1] + "." + m[2]) : null;
  }
  const vote = (list) => {
    const n = new Map();
    for (const x of list) if (x != null) n.set(x, (n.get(x) || 0) + 1);
    const top = [...n].sort((a, b) => b[1] - a[1]);
    return top.length ? { v: top[0][0], sure: top[0][1] >= 2 && !(top[1] && top[1][1] === top[0][1]) } : { v: null, sure: false };
  };
  function nameIn(text, item) {
    const lines = String(text).split("\n").map((l) => l.replace(/[^\w&'"./%+ -]/g, " ").replace(/\s+/g, " ").trim());
    const at = lines.findIndex((l) => item && l.replace(/\D/g, "").includes(item));
    const out = [];
    for (const l of lines.slice(at >= 0 ? at + 1 : 0, (at >= 0 ? at + 1 : 0) + 6)) {
      const words = l.split(" ").filter((x) => /^[A-Z0-9][A-Z0-9&'"./%+-]*$/.test(x) && (x.length > 1 || x === "&"));
      if (words.join("").replace(/[^A-Z]/g, "").length >= 4 && words.length >= l.split(" ").length * 0.6) out.push(words.join(" "));
      else if (out.length) break;
      if (out.length === 2) break;
    }
    return out.join(" ").slice(0, 80);
  }

  // ---------- one photo ----------
  // read(canvas, opts) → text; canvasOf({g,W,H}) → canvas
  async function readSign(img, read, canvasOf, known = {}) {
    const cut = (s, x, y, w, h, W) => {
      const X = Math.round(s.W * x), Y = Math.round(s.H * y), cw = Math.round(s.W * w), ch = Math.round(s.H * h), k = W / cw, H = Math.round(ch * k), g = new Uint8ClampedArray(W * H + 0);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) g[j * W + i] = s.g[(Y + Math.min(ch - 1, Math.floor(j / k))) * s.W + X + Math.min(cw - 1, Math.floor(i / k))];
      const p = 24, P = { W: W + 2 * p, H: H + 2 * p, g: new Uint8ClampedArray((W + 2 * p) * (H + 2 * p)).fill(255) };
      for (let j = 0; j < H; j++) P.g.set(g.subarray(j * W, (j + 1) * W), (j + p) * P.W + p);
      return P;
    };
    const sign = findSign(img);
    const pts = sign ? sign.pts : [[0, 0], [img.width - 1, 0], [img.width - 1, img.height - 1], [0, img.height - 1]];
    const W = 1400, H = Math.round(W / Math.max(1, Math.min(2.2, sign ? sign.wide : img.width / img.height)));
    const gray = straighten(img, pts, W, H), bw = blackWhite(gray);
    const texts = [];
    const add = async (pic, o) => { const t = await read(canvasOf(pic), o); texts.push(t); return t; };
    const whole = await add(gray, { psm: "6" });
    const whole2 = await add(bw, { psm: "11" });
    const topA = await add(cut(gray, 0, 0, 0.75, 0.34, 700), { psm: "6" });
    const topB = await add(cut(bw, 0, 0, 0.75, 0.34, 850), { psm: "6" });
    const prA = await add(cut(gray, 0.36, 0.6, 0.63, 0.39, 420), { psm: "7", digits: true });
    const prB = await add(cut(bw, 0.36, 0.6, 0.63, 0.39, 420), { psm: "7", digits: true });
    const prC = await add(cut(bw, 0.36, 0.6, 0.63, 0.39, 520), { psm: "6", digits: true });
    let item = vote([topA, topB, whole, whole2].map((t) => itemIn(t)[0]));
    // a number that's in your saved Costco scans is almost certainly the right one
    const all = [topA, topB, whole, whole2].flatMap(itemIn);
    const hit = all.find((x) => known[x]);
    if (hit) item = { v: hit, sure: true };
    const price = vote([priceIn(prA), priceIn(prB), priceIn(prC), ...[whole, whole2].map((t) => { const m = String(t).match(/(?<!\d)\d{1,4}\.\d{2}(?!\d)/); return m ? Number(m[0]) : null; })]);
    const star = sign ? findStar(bw) : null;
    return { found: !!sign, item: item.v || "", itemSure: item.sure, price: price.v, priceSure: price.sure, name: nameIn(topA, item.v) || nameIn(topB, item.v) || nameIn(whole, item.v), star: !!star, starBox: star, sign: gray, texts };
  }
  root.CostcoSign = { findSign, straighten, blackWhite, findStar, itemIn, priceIn, nameIn, vote, readSign };
})(typeof self !== "undefined" ? self : globalThis);

// ---------- the phone screen ----------
if (typeof document !== "undefined" && typeof openSheet === "function")
  (() => {
    const TESS = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    let worker = null;
    async function reader() {
      if (worker) return worker;
      if (!self.Tesseract)
        await new Promise((ok, bad) => document.head.append(el("script", { src: TESS, onload: ok, onerror: () => bad(new Error("Couldn't load the reader (are you online?)")) })));
      worker = await Tesseract.createWorker("eng");
      return worker;
    }
    const canvasOf = (p) => {
      const c = document.createElement("canvas");
      c.width = p.W;
      c.height = p.H;
      const d = new ImageData(p.W, p.H);
      for (let i = 0; i < p.g.length; i++) (d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = p.g[i]), (d.data[i * 4 + 3] = 255);
      c.getContext("2d").putImageData(d, 0, 0);
      return c;
    };
    async function pixels(file) {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0, c.width, c.height);
      return g.getImageData(0, 0, c.width, c.height);
    }
    const pick = (camera) => {
      const i = el("input", { type: "file", accept: "image/*", multiple: !camera });
      if (camera) i.setAttribute("capture", "environment");
      i.onchange = () => i.files.length && add([...i.files]);
      i.click();
    };
    // stores: the ones your computer knows, plus any number you type
    function storeBox(stores) {
      const last = prefs.get("csSignStore", "") || LiveView._tree().info?.csHome || Object.keys(stores)[0] || "";
      const ids = Object.keys(stores);
      const sel = el("select", {}, ...ids.map((id) => el("option", { value: id, textContent: `${stores[id]} #${id}`, selected: id === last })), el("option", { value: "?", textContent: "Another store #…", selected: !ids.includes(last) }));
      const num = el("input", { inputMode: "numeric", placeholder: "Costco store #", value: ids.includes(last) ? "" : last, hidden: ids.includes(last), style: "width:130px" });
      sel.onchange = () => (num.hidden = sel.value !== "?");
      return { box: el("div", { className: "chips" }, el("span", { className: "muted small", textContent: "Store" }), sel, num), get: () => (sel.value === "?" ? num.value.replace(/\D/g, "") : sel.value) };
    }
    async function add(files) {
      const msg = el("p", { className: "muted", textContent: "Getting the reader ready (first time downloads ~10 MB)…" });
      const store = storeBox(LiveView._tree().csStores || {});
      const list = el("div", {});
      const forms = [];
      const saveB = el("button", { className: "primary", textContent: "Add to watch list", disabled: true });
      openSheet(el("h3", { textContent: "📷 Costco price signs" }), store.box, msg, list, saveB);
      saveB.onclick = async () => {
        const wh = store.get();
        if (!wh) return toast("Pick the store first");
        const bad = forms.filter((f) => !f.gone && (!/^\d{4,7}$/.test(f.item.value.trim()) || !(Number(f.price.value) > 0)));
        if (bad.length) return bad[0].box.scrollIntoView({ block: "center" }), toast("Check the item number and price on the marked sign"), (bad[0].box.style.borderColor = "var(--red)");
        prefs.set("csSignStore", wh);
        saveB.disabled = true;
        try {
          for (const f of forms.filter((f) => !f.gone))
            await LiveView.putCostco({ item: f.item.value.trim(), price: Math.round(Number(f.price.value) * 100) / 100, title: f.name.value.trim().slice(0, 100), star: f.star.checked ? 1 : 0, wh });
          const n = forms.filter((f) => !f.gone).length;
          closeSheet();
          toast(`👁 Watching ${n} Costco item${n === 1 ? "" : "s"}`);
        } catch (e) {
          saveB.disabled = false;
          toast("Couldn't save: " + e.message, 7000);
        }
      };
      const form = (r, err) => {
        const f = {
          item: el("input", { inputMode: "numeric", value: r?.item || "", placeholder: "Item number", style: "flex:1;min-width:0" }),
          price: el("input", { inputMode: "decimal", value: r?.price != null ? r.price.toFixed(2) : "", placeholder: "Price", style: "width:100px" }),
          name: el("input", { value: r?.name || "", placeholder: "Name (your computer fills it in)", style: "width:100%;margin-top:6px" }),
          star: el("input", { type: "checkbox", checked: !!r?.star, style: "width:20px;height:20px" }),
        };
        const check = [];
        if (r && !(r.item && r.itemSure)) check.push("item number"), (f.item.style.borderColor = "var(--amber)");
        if (r && !(r.price != null && r.priceSure)) check.push("price"), (f.price.style.borderColor = "var(--amber)");
        const pic = r?.sign ? canvasOf(r.sign) : null;
        if (pic) pic.style.cssText = "width:100%;border-radius:8px;display:block;margin-bottom:8px";
        f.box = el(
          "div",
          { className: "card", style: "margin-bottom:10px" },
          pic,
          err ? el("p", { className: "small", style: "color:var(--red)", textContent: err }) : null,
          check.length ? el("p", { className: "small", style: "color:var(--amber)", textContent: `⚠ Not sure about the ${check.join(" and ")}: compare with the photo.` }) : null,
          el("div", { style: "display:flex;gap:6px" }, f.item, f.price),
          f.name,
          el("label", { style: "display:flex;gap:8px;align-items:center;margin-top:8px" }, f.star, "★ Star on the sign (won't be restocked, clearance likely)"),
          el("button", { className: "linkish small", textContent: "Remove", onclick: () => ((f.gone = true), f.box.remove()) }),
        );
        forms.push(f);
        list.append(f.box);
      };
      if (!files.length) {
        msg.textContent = "Type what's on the sign.";
        form(null);
        saveB.disabled = false;
        return;
      }
      try {
        const w = await reader();
        let n = 0;
        for (const file of files) {
          msg.textContent = `Reading sign ${++n} of ${files.length}…`;
          try {
            const r = await CostcoSign.readSign(await pixels(file), async (c, o) => {
              await w.setParameters({ tessedit_pageseg_mode: o.psm, tessedit_char_whitelist: o.digits ? "0123456789." : "" });
              return (await w.recognize(c)).data.text;
            }, canvasOf);
            form(r, r.found ? "" : "Couldn't find a white sign in this photo: type it in, or get closer.");
          } catch (e) {
            form(null, "Couldn't read this photo: " + e.message);
          }
        }
        msg.textContent = "Check each one, then add.";
      } catch (e) {
        msg.textContent = e.message + " You can type it in:";
        form(null);
      }
      saveB.disabled = false;
    }
    Object.assign(CostcoSign, { camera: () => pick(true), gallery: () => pick(false), byHand: () => add([]) });
  })();
