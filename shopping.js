// Shopping tab: your AisleRunner list from the computer, grouped by store and in aisle order.
// Tick items as you pick them up; ticks and removals go back to the computer at the next sync.
(function () {
  let list = {},
    store = "",
    hideGot = false,
    loaded = false,
    busy = false;
  const fmt = (n) => (n == null || isNaN(n) ? "" : "$" + Number(n).toFixed(2));
  async function load() {
    if (loaded) return;
    list = (await DB.get("arList")) || {};
    store = prefs.get("shopStore", "");
    hideGot = prefs.get("shopHideGot", false);
    loaded = true;
  }
  async function save() {
    await DB.set("arList", list);
  }
  // runs with a Google token (after the main sync, or from the button here)
  async function sync(token) {
    if (busy || !token) return;
    busy = true;
    try {
      await load();
      const r = await ARSync.syncList(token, list);
      list = r.list;
      await save();
      prefs.set("shopSync", new Date().toISOString());
      return r;
    } finally {
      busy = false;
    }
  }
  function set(k, patch) {
    list[k] = patch === null ? { del: 1, _mt: Date.now() } : { ...list[k], ...patch, _mt: Date.now() };
    save();
    clearTimeout(set.t);
    set.t = setTimeout(() => getToken(false).then(sync).catch(() => {}), 2500); // signed in: send now; otherwise at the next sync
  }
  async function view(v) {
    await load();
    const items = Object.entries(list).filter(([, x]) => x && !x.del);
    const stores = new Map();
    for (const [, it] of items) stores.set(it.store, it.storeName || "Store");
    if (store && !stores.has(store)) store = "";
    const sel = el("select", { onchange: () => (prefs.set("shopStore", (store = sel.value)), render()) }, el("option", { value: "", textContent: `All stores (${items.length})` }), ...[...stores].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => el("option", { value: id, textContent: `${n} #${id} (${items.filter(([, x]) => x.store === id).length})`, selected: id === store })));
    const hg = el("label", { className: "muted small", style: "display:flex;gap:6px;align-items:center" }, el("input", { type: "checkbox", checked: hideGot, onchange: (e) => (prefs.set("shopHideGot", (hideGot = e.target.checked)), render()) }), "Hide picked up");
    const syncB = el("button", {
      textContent: "↻ Sync list",
      onclick: async () => {
        syncB.textContent = "Syncing…";
        try {
          const r = await sync(await getToken(true));
          toast(r?.fromRemote ? `${r.fromRemote} change${r.fromRemote === 1 ? "" : "s"} from the computer` : "List is up to date");
        } catch (e) {
          alert(e.message);
        }
        render();
      },
    });
    v.append(el("div", { className: "card" }, el("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, sel, hg, syncB), el("p", { className: "muted small", textContent: `Add items with 🛒 on SeekerPro (AisleRunner on the computer). Last list sync: ${prefs.get("shopSync") ? new Date(prefs.get("shopSync")).toLocaleString() : "never"}` })));
    const groups = new Map();
    for (const [k, it] of items) {
      if (store && it.store !== store) continue;
      if (hideGot && it.got) continue;
      if (!groups.has(it.store)) groups.set(it.store, []);
      groups.get(it.store).push([k, it]);
    }
    if (!groups.size) return v.append(el("div", { className: "card muted", textContent: items.length ? "Nothing left here 🎉" : "Your list is empty. Sync, or add items with 🛒 on SeekerPro." }));
    for (const [sid, rows] of groups) {
      rows.sort((a, b) => ARSync.aisleKey(a[1]).localeCompare(ARSync.aisleKey(b[1])));
      const left = rows.filter(([, x]) => !x.got);
      const card = el("div", { className: "card" }, el("h3", { textContent: `${rows[0][1].storeName || "Store"} #${sid}` }), el("p", { className: "muted small", textContent: `${left.length} to get · ${fmt(left.reduce((s, [, x]) => s + (x.spPrice ?? x.expected ?? 0), 0))}` }));
      for (const [k, it] of rows) {
        const box = el("input", { type: "checkbox", checked: !!it.got, style: "width:26px;height:26px;flex:none", onchange: (e) => (set(k, { got: e.target.checked }), render()) });
        const now = it.spPrice != null && it.expected != null && Math.abs(it.spPrice - it.expected) >= 0.01 ? ` → now ${fmt(it.spPrice)}` : "";
        card.append(
          el(
            "div",
            { className: "row", style: `display:flex;gap:10px;align-items:center;${it.got ? "opacity:.45" : ""}` },
            box,
            it.img ? el("img", { src: it.img, alt: "", style: "width:48px;height:48px;object-fit:contain;background:#fff;border-radius:6px;flex:none" }) : "",
            el(
              "div",
              { style: "flex:1;min-width:0" },
              el("div", { style: "font-weight:700;color:#f9a15c", textContent: it.aisle ? `Aisle ${it.aisle}${it.bay ? " · Bay " + it.bay : ""}` : "Aisle not known" }),
              el("div", { style: it.got ? "text-decoration:line-through" : "", textContent: it.name }),
              el("div", { className: "muted small", textContent: `${fmt(it.expected)} expected${now}${it.hdStock != null ? ` · ${it.hdStock > 0 ? it.hdStock + " in stock" : "out of stock"}` : ""}${it.sku ? " · SKU " + it.sku : ""}` }),
            ),
            el("button", { textContent: "✕", title: "Remove", style: "flex:none", onclick: () => confirm(`Remove "${it.name}" from the list?`) && (set(k, null), render()) }),
          ),
        );
      }
      v.append(card);
    }
  }
  self.ShopList = { view, sync };
})();
