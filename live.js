// ⚡ Live: what Targitrage on your computer is doing right now, through your own Firebase database.
// Scan status with controls, 🔔 price changes, deals (results) and 🎯 Costco buy-price hits, updated the
// moment the computer saves them. Alerts arrive by web push even when the app is closed.
(() => {
  const LS = "ttLiveAuth";
  const keep = {
    get: async () => {
      try {
        return JSON.parse(localStorage.getItem(LS) || "null");
      } catch {
        return null;
      }
    },
    set: async (v) => (v ? localStorage.setItem(LS, JSON.stringify(v)) : localStorage.removeItem(LS)),
  };
  let fb = null,
    tree = {},
    state = "off", // off | live | offline
    stateErr = "",
    stop = null,
    sub = prefs.get("liveSub", "changes"),
    q = "",
    cat = "",
    inStock = prefs.get("liveInStock", false),
    sort = "roi",
    saveT = null,
    paintT = null,
    host = null;
  const cfg = () => ({ db: prefs.get("liveDb", ""), apiKey: prefs.get("liveKey", ""), authBase: prefs.get("liveAuthBase") || undefined, tokenBase: prefs.get("liveTokenBase") || undefined });
  const configured = () => /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(cfg().db) && !!cfg().apiKey;

  DB.get("live").then((t) => {
    if (t && !Object.keys(tree).length) tree = t;
    paintSoon();
  });

  function connect() {
    stop?.();
    stop = null;
    if (!configured()) return (state = "off");
    try {
      fb = FBCore.make(cfg(), keep);
    } catch (e) {
      stateErr = e.message;
      return (state = "off");
    }
    keep.get().then((a) => {
      if (!a?.refreshToken) return ((state = "off"), paintSoon());
      stop = fb.stream(
        "tt",
        (kind, path, data) => {
          tree = FBCore.apply(tree, path, data, kind === "patch") || {};
          paintSoon();
          clearTimeout(saveT);
          saveT = setTimeout(() => DB.set("live", tree), 2000);
        },
        (s, e) => {
          state = s;
          stateErr = e ? e.message : "";
          paintSoon();
        },
      );
    });
  }

  // Google sign-in (with your email, so Firebase knows it's you) → Firebase sign-in that renews itself.
  async function signIn() {
    const clientId = prefs.get("clientId");
    if (!clientId) throw new Error("Add your Google client ID first (paste the setup code from the computer).");
    await loadGis();
    const access = await new Promise((ok, bad) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: "openid email https://www.googleapis.com/auth/drive.appdata",
        callback: (r) => (r.error ? bad(new Error("Google sign-in: " + r.error)) : ok(r.access_token)),
        error_callback: (e) => bad(new Error("Google sign-in closed" + (e?.type ? ` (${e.type})` : ""))),
      });
      tc.requestAccessToken({ prompt: "consent" });
    });
    fb = FBCore.make(cfg(), keep);
    const who = await fb.signInWithGoogle(access);
    toast("Live: signed in as " + (who.email || "you"));
    connect();
  }

  function useCode(text) {
    const m = String(text || "").trim().match(/^TTLIVE:([A-Za-z0-9+/=]+)$/);
    if (!m) throw new Error("That isn't a Targitrage setup code (it starts with TTLIVE:).");
    const c = JSON.parse(atob(m[1]));
    if (c.db) prefs.set("liveDb", c.db);
    if (c.apiKey) prefs.set("liveKey", c.apiKey);
    if (c.clientId) prefs.set("clientId", c.clientId);
  }

  // ---- commands ----
  async function cmd(what, arg) {
    if (!fb) return toast("Not connected");
    try {
      await fb.push("tt/cmd", { do: what, arg: arg ?? null, at: Date.now() });
      toast(
        { hdPause: "Pausing Home Depot…", hdResume: "Resuming Home Depot…", hdStop: "Stopping Home Depot…", hdSearch: "Starting the brand check on the computer…", hdCheck: "Checking on the computer…", scan: "Starting a scan of your saved links…", refresh: "Refreshing Target prices…", prices: "Rescanning Amazon & Walmart prices…", pause: "Pausing…", resume: "Resuming…", stop: "Stopping…", clearShown: "Clearing…", clearChange: "Cleared", watch: "Updating watch…", cart: "Adding to your Target cart (on the computer)…" }[what] || "Sent",
      );
    } catch (e) {
      toast("Couldn't send: " + e.message);
    }
  }

  // ---- phone alerts ----
  const unb64u = (s) => {
    s = String(s).replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.from(atob(s + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
  };
  async function alertsOn() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error(/iPhone|iPad/.test(navigator.userAgent) ? "On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), open it from there, then turn alerts on." : "This browser can't receive alerts.");
    const vapid = tree.push?.vapid;
    if (!vapid) throw new Error("Your computer hasn't set up alerts yet: open Targitrage there (📱 Live) and try again in a minute.");
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this app in your phone's settings.");
    const reg = await navigator.serviceWorker.ready;
    let s = await reg.pushManager.getSubscription();
    const want = unb64u(vapid);
    if (s && s.options?.applicationServerKey && new Uint8Array(s.options.applicationServerKey).join() !== want.join()) {
      await s.unsubscribe();
      s = null;
    }
    if (!s) s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    const j = s.toJSON();
    const id = FBCore.keyOf(j.endpoint.slice(-40));
    await fb.put("tt/push/subs/" + id, { endpoint: j.endpoint, keys: j.keys, ua: navigator.userAgent.slice(0, 120), at: Date.now() });
    prefs.set("livePushId", id);
    toast("🔔 Alerts on for this phone");
  }
  async function alertsOff() {
    const reg = await navigator.serviceWorker.ready;
    const s = await reg.pushManager.getSubscription();
    if (s) await s.unsubscribe();
    const id = prefs.get("livePushId");
    if (id && fb) await fb.del("tt/push/subs/" + id).catch(() => {});
    prefs.set("livePushId", "");
    toast("Alerts off for this phone");
  }

  // ---- drawing ----
  const ago = (t) => {
    if (!t) return "";
    const s = Math.round((Date.now() - (typeof t === "number" ? t : new Date(t).getTime())) / 1000);
    return s < 60 ? "now" : s < 3600 ? Math.round(s / 60) + "m" : s < 86400 ? Math.round(s / 3600) + "h" : Math.round(s / 86400) + "d";
  };
  const amt = (n) => (n == null ? "—" : money(n));
  const link = (href, text) => (href ? el("a", { href, target: "_blank", rel: "noopener", textContent: text }) : null);
  function paintSoon() {
    clearTimeout(paintT);
    paintT = setTimeout(() => host?.isConnected && view(host), 120);
    const n = Object.values(tree.changes || {}).filter((c) => !c.up).length + Object.keys(tree.costco || {}).length;
    const b = document.querySelector('#tabs button[data-v="live"] span');
    if (b) b.dataset.n = n ? (n > 99 ? "99+" : n) : "";
  }

  function setupCard() {
    const code = el("textarea", { rows: 2, placeholder: "Paste the setup code from the computer (Targitrage → 📱 Phone → Copy phone setup code)" });
    const db = el("input", { value: prefs.get("liveDb", ""), placeholder: "https://your-project-default-rtdb.firebaseio.com" });
    const key = el("input", { value: prefs.get("liveKey", ""), placeholder: "Firebase web API key (AIza…)" });
    return el(
      "div",
      { className: "card" },
      el("h3", { textContent: "⚡ Live from your computer" }),
      el("p", { className: "muted small", textContent: "See scans, price changes and deals the moment Targitrage finds them, get alerts, and start or stop scans from here. Set it up on the computer first (SETUP-LIVE.md), then paste the setup code." }),
      el("div", { className: "form" }, code, el("details", {}, el("summary", { textContent: "or type the settings" }), db, key)),
      stateErr ? el("p", { className: "bad small", textContent: stateErr }) : null,
      el("button", {
        className: "primary",
        textContent: "Save & sign in with Google",
        onclick: async () => {
          try {
            if (code.value.trim()) useCode(code.value);
            else {
              prefs.set("liveDb", db.value.trim().replace(/\/+$/, ""));
              prefs.set("liveKey", key.value.trim());
            }
            if (!configured()) throw new Error("Paste the setup code (or fill in both settings).");
            await signIn();
          } catch (e) {
            stateErr = e.message;
            toast(e.message, 6000);
            view(host);
          }
        },
      }),
    );
  }

  function statusCard() {
    const st = tree.status || {};
    const seenAgo = st.seen ? Date.now() - st.seen : Infinity;
    const online = seenAgo < 150e3;
    const pageOpen = st.page && Date.now() - (st.at || 0) < 120e3;
    const busy = online && pageOpen && st.busy;
    const line = !online ? `💤 Computer offline${st.seen ? " · last seen " + ago(st.seen) + " ago" : ""}` : busy ? (st.paused ? "⏸ Paused" : "🔄 Running") : "✅ Computer on · idle";
    const b = (label, what, on = true, cls = "") => el("button", { className: "chip " + cls, textContent: label, disabled: !on, onclick: () => cmd(what) });
    return el(
      "div",
      { className: "card liveStatus" },
      el("div", { className: "lrow between" }, el("b", { textContent: line }), el("span", { className: "muted small", textContent: state === "live" ? "● live" : state === "offline" ? "○ reconnecting…" : "" })),
      busy || st.text ? el("p", { className: "small", textContent: st.text || "" }) : null,
      st.queue ? el("p", { className: "muted small", textContent: `${st.queue} saved link${st.queue === 1 ? "" : "s"} waiting` }) : null,
      el(
        "div",
        { className: "chips" },
        b("▶ Scan saved links", "scan", !busy),
        busy && !st.paused ? b("⏸ Pause", "pause") : null,
        busy && st.paused ? b("▶ Resume", "resume") : null,
        busy ? b("■ Stop", "stop", true, "danger") : null,
        b("↻ Target prices", "refresh", !busy),
        b("$ Amazon/Walmart", "prices", !busy),
      ),
      !online ? el("p", { className: "muted small", textContent: "Commands wait until the computer is back on (Chrome open)." }) : null,
    );
  }

  function changesList() {
    const list = Object.values(tree.changes || {}).sort((a, b) => (b.shown || 0) - (a.shown || 0) || (a.up || 0) - (b.up || 0) || b.pct - a.pct);
    const info = tree.info || {};
    const out = el("div", {});
    const waiting = Math.max(0, (info.changes || 0) - (info.changesShown || 0));
    out.append(
      el(
        "div",
        { className: "lrow between" },
        el("span", { className: "muted small", textContent: `${info.changesShown || list.length} shown${waiting ? ` · ${waiting} waiting` : ""}` }),
        list.length ? el("button", { className: "chip", textContent: "Clear these, show next", onclick: () => cmd("clearShown") }) : null,
      ),
    );
    if (!list.length) out.append(el("p", { className: "muted", textContent: "No price changes yet. They show up here while scans run." }));
    for (const c of list)
      out.append(
        el(
          "div",
          { className: "item" + (c.up ? " up" : " down") },
          el("div", { className: "t" }, el("b", { textContent: `${c.hit ? "🎯 " : ""}${c.up ? "▲" : "▼"} ${c.pct ? c.pct.toFixed(0) + "% " : ""}` }), c.url ? link(c.url, c.t) : c.t),
          el("div", { className: "s", textContent: `Target ${amt(c.was)} → ${amt(c.now)}${c.ap ? " · Amazon " + amt(c.ap) : ""}${c.wp ? " · Walmart " + amt(c.wp) : ""}${c.list ? " · " + c.list : ""} · ${ago(c.at)}` }),
          el("button", { className: "chip small", textContent: "Clear", onclick: () => cmd("clearChange", c.id) }),
        ),
      );
    return out;
  }

  function dealsList() {
    const all = Object.entries(tree.deals || {}).map(([k, d]) => ({ k, ...d }));
    const cats = Object.entries(tree.info?.categories || {})
      .map(([k, n]) => [decodeURIComponent(k.replace(/%(?![0-9A-F]{2})/g, "%25")), n])
      .sort((a, b) => b[1] - a[1]);
    const ws = words(q);
    let list = all.filter((d) => (!cat || d.cat === cat) && (!inStock || d.ins) && (!ws.length || hayMatch(norm([d.t, d.u, d.tc, d.a, d.br, d.cat].join(" ")), ws)));
    const roi = (d) => Math.max(d.ra ?? -1e9, d.rw ?? -1e9),
      prof = (d) => Math.max(d.pa ?? -1e9, d.pw ?? -1e9);
    list.sort((a, b) => (b.h || 0) - (a.h || 0) || (sort === "profit" ? prof(b) - prof(a) : sort === "new" ? (b.nw || 0) - (a.nw || 0) || roi(b) - roi(a) : roi(b) - roi(a)));
    const search = el("input", { type: "search", value: q, placeholder: "Search title, UPC, TCIN, ASIN, brand" });
    search.oninput = () => {
      q = search.value;
      clearTimeout(search._t);
      search._t = setTimeout(() => {
        view(host);
        host.querySelector("input[type=search]")?.focus();
      }, 300);
    };
    const pick = el("select", {}, el("option", { value: "", textContent: `All categories (${all.length})` }), ...cats.map(([c, n]) => el("option", { value: c, textContent: `${c} (${n})`, selected: c === cat })));
    pick.onchange = () => ((cat = pick.value), view(host));
    const so = el("select", {}, ...[["roi", "Best ROI"], ["profit", "Most profit"], ["new", "New first"]].map(([v, t]) => el("option", { value: v, textContent: t, selected: v === sort })));
    so.onchange = () => ((sort = so.value), view(host));
    const box = el("input", { type: "checkbox", checked: inStock });
    box.onchange = () => ((inStock = box.checked), prefs.set("liveInStock", inStock), view(host));
    const nIn = all.filter((d) => d.ins).length;
    const out = el(
      "div",
      {},
      el("div", { className: "form liveFilters" }, search, el("div", { className: "lrow" }, cats.length ? pick : null, so), el("label", { className: "lrow small" }, box, `In stock at my store (${nIn})`)),
    );
    out.append(el("p", { className: "muted small", textContent: `${list.length.toLocaleString()} shown${tree.info?.deals > all.length ? ` · best ${all.length} of ${tree.info.deals.toLocaleString()} results` : ""}` }));
    for (const d of list.slice(0, 200)) {
      const mk = (name, p, pr, r) => (p ? `${name} ${amt(p)}${pr != null ? ` · ${pr >= 0 ? "+" : ""}${money(pr)}` : ""}${r != null ? ` (${r.toFixed(0)}%)` : ""}` : null);
      out.append(
        el(
          "div",
          { className: "item" + (d.h ? " hit" : "") },
          el("div", { className: "t" }, el("span", { textContent: (d.h ? "🎯 " : "") + (d.nw ? "🆕 " : "") }), d.url ? link(d.url, d.t) : d.t),
          el("div", { className: "s", textContent: [`Cost ${amt(d.c)}`, mk("Amazon", d.ap, d.pa, d.ra), mk("Walmart", d.wp, d.pw, d.rw)].filter(Boolean).join(" · ") }),
          el("div", { className: "s muted", textContent: [d.cat, d.st, d.sal ? "sales " + d.sal : "", d.seen ? "✓ " + ago(d.seen) + " ago" : ""].filter(Boolean).join(" · ") }),
          el(
            "div",
            { className: "chips" },
            el("button", { className: "chip small" + (d.wa ? " on" : ""), textContent: d.wa ? "👁 Watching" : "👁 Watch", onclick: () => cmd("watch", d.k) }),
            el("button", {
              className: "chip small" + (d.cart ? " on" : ""),
              textContent: d.cart ? "🛒 In cart" : "🛒 Add to cart",
              onclick: () => {
                const q = Number(prompt("How many to add to your Target cart? (pickup at your store if in stock, otherwise shipping)", "1"));
                if (q > 0) cmd("cart", { k: d.k, qty: Math.min(99, Math.round(q)) });
              },
            }),
            d.a ? link("https://www.amazon.com/dp/" + d.a, "Amazon") : null,
            d.u ? link("https://www.walmart.com/search?q=" + d.u, "Walmart") : null,
          ),
        ),
      );
    }
    if (list.length > 200) out.append(el("p", { className: "muted small", textContent: "Showing the first 200: search or pick a category to narrow it down." }));
    return out;
  }

  // 👁 Costco watch list: from the computer (tt/csWatch) plus signs added here it hasn't picked up yet (tt/csPhone)
  const csKey = (x) => `${x.item}_${x.wh || 0}`;
  async function putCostco(x) {
    if (!fb) throw new Error("sign in to Live first");
    const rec = { ...x, at: Date.now() };
    await fb.put("tt/csPhone/" + csKey(x), rec);
    (tree.csPhone = tree.csPhone || {})[csKey(x)] = rec;
    paintSoon();
  }
  function costcoList() {
    const out = el("div", {});
    if (self.CostcoSign?.camera)
      out.append(
        el(
          "div",
          { className: "card" },
          el("b", { textContent: "📷 Watch an item from its price sign" }),
          el("div", { className: "chips" }, el("button", { className: "chip on", textContent: "📷 Take a photo", onclick: () => CostcoSign.camera() }), el("button", { className: "chip", textContent: "🖼 Pick photos", onclick: () => CostcoSign.gallery() }), el("button", { className: "chip", textContent: "⌨ Type it", onclick: () => CostcoSign.byHand() })),
        ),
      );
    const list = Object.values(tree.costco || {}).sort((a, b) => a.price / a.want - b.price / b.want);
    if (list.length) out.append(el("h3", { textContent: "🎯 At your price" }), ...list.map((c) => el("div", { className: "item hit" }, el("div", { className: "t" }, "🎯 ", c.url ? link(c.url, c.t) : c.t), el("div", { className: "s", textContent: `${amt(c.price)} · your price ${amt(c.want)} · ${c.src}` }))));
    const seen = tree.csWatch || {},
      names = tree.csStores || {};
    const all = { ...seen };
    for (const [k, x] of Object.entries(tree.csPhone || {})) {
      if (x?.del) (all[k]?.aa || 0) < x.at && delete all[k]; // (added again on the computer since: it stays)
      else if (x && !(all[k]?.ph >= x.at)) all[k] = { ...(all[k] || {}), item: x.item, wh: x.wh, t: all[k]?.t || x.title || "Item " + x.item, p: x.price, was: all[k]?.p ?? null, star: x.star, at: x.at, wait: !all[k] };
    }
    const w = Object.entries(all).filter(([, x]) => x);
    const clear = (p) => /\.(97|00)$/.test(Number(p || 0).toFixed(2));
    const drop = (x) => (x.add > 0 && x.p > 0 ? x.add - x.p : 0);
    w.sort(([, a], [, b]) => (drop(b) > 0) - (drop(a) > 0) || clear(b.p) - clear(a.p) || (b.star || 0) - (a.star || 0) || (b.at || 0) - (a.at || 0));
    out.append(el("h3", { textContent: `👁 Watching (${w.length})` }));
    if (!w.length) out.append(el("p", { className: "muted", textContent: "Nothing yet. Take a photo of a Costco price sign, or press 👁 on an item on Costco.com." }));
    for (const [k, x] of w)
      out.append(
        el(
          "div",
          { className: "item" + (drop(x) > 0.004 || clear(x.p) ? " hit" : "") },
          el("div", { className: "t" }, x.u ? link(x.u, x.t) : x.t, " ", x.star ? el("span", { className: "tag bad", textContent: "★ clearance likely" }) : null, clear(x.p) ? el("span", { className: "tag", textContent: "🏷 clearance price" }) : null),
          el("div", { className: "s", textContent: `${amt(x.p)}` + (Math.abs(drop(x)) > 0.004 ? ` · ${drop(x) > 0 ? "▼" : "▲"} ${money(Math.abs(drop(x)))} since you added it (${amt(x.add)})` : "") + (x.on ? ` · ${amt(x.on)} online` : "") + (x.oos ? " · out of stock" : "") }),
          el("div", { className: "s muted", textContent: `#${x.item} · ${names[x.wh] || (x.wh ? "store #" + x.wh : "any store")} · ${x.wait ? "waiting for your computer" : x.src === "sign" ? "price from the sign, " + ago(x.at) : "checked " + ago(x.at)}` }),
          el("div", { className: "chips" }, el("a", { href: "https://www.amazon.com/s?k=" + encodeURIComponent(x.t), target: "_blank", rel: "noopener", textContent: "Amazon" }), el("a", { href: "https://www.ebay.com/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=" + encodeURIComponent(x.t), target: "_blank", rel: "noopener", textContent: "eBay sold" }), el("button", { className: "chip small", textContent: "✕ Stop watching", onclick: () => fb && fb.put("tt/csPhone/" + k, { item: x.item, wh: x.wh || "", del: 1, at: Date.now() }).then(() => (((tree.csPhone = tree.csPhone || {})[k] = { item: x.item, del: 1, at: Date.now() }), paintSoon()), (e) => toast(e.message)) })),
        ),
      );
    return out;
  }

  function ordersList() {
    const list = Object.values(tree.orders || {}).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const oi = tree.info?.orders || {};
    const out = el("div", {});
    const today = list.filter((o) => new Date(o.at).toDateString() === new Date().toDateString());
    const sum = (arr, f) => arr.reduce((s, o) => s + (Number(f(o)) || 0), 0);
    out.append(
      el(
        "div",
        { className: "lrow between" },
        el("span", { className: "muted small", textContent: `Today: ${today.length} order${today.length === 1 ? "" : "s"} · ${money(sum(today, (o) => o.total))}` + (today.some((o) => o.profit != null) ? ` · est. profit ${money(sum(today, (o) => o.profit))}` : "") }),
        el("span", { className: "muted small", textContent: oi.at ? "checked " + ago(oi.at) + " ago" : "" }),
      ),
    );
    if (oi.error) out.append(el("p", { className: "bad small", textContent: "⚠ " + oi.error }));
    if (!list.length) out.append(el("p", { className: "muted", textContent: oi.at ? "No orders in the last day." : "Turn on 🛒 New orders on the computer (📱 Phone → New orders) and stay signed in to Veeqo there." }));
    for (const o of list) {
      const items = o.it || [];
      const first = items[0] || {};
      const by = o.by && !o.fba ? " · ship by " + new Date(o.by).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
      out.append(
        el(
          "div",
          { className: "item" },
          el("div", { className: "t" }, el("b", { textContent: `${o.mk}${o.fba ? " FBA" : ""} ` }), first.t || o.n),
          el("div", { className: "s", textContent: items.map((it) => `${it.q}× ${amt(it.p)} ${it.sku}`).join(" · ") + by }),
          el("div", {
            className: "s " + (o.profit == null ? "muted" : o.profit >= 0 ? "pos" : "bad"),
            textContent:
              o.profit == null
                ? "No receipt cost for this SKU yet"
                : `Est. profit ${money(o.profit)} · cost ${amt(o.cost)} · fees ${amt(o.fees)}${o.label ? " · label ~" + amt(o.label) : ""}`,
          }),
          el("div", { className: "s muted", textContent: `${o.n} · ${ago(o.at)} ago` }),
        ),
      );
    }
    return out;
  }


  // ---- 🏠 Home Depot (from Targitrage on the computer) ----
  let hdBrand = prefs.get("liveHdBrand", ""),
    hdSub = prefs.get("liveHdSub", "finds");
  const hdLink = (id, u, st) => `https://www.homedepot.com${u && u.startsWith("/") ? u : "/p/" + id}${st ? "?store=" + st : ""}`;
  const isBogo = (p) => /buy\s*\d+[^,]*get|\bbogo\b|b\dg\d|buy\s+more|save\s+more|when you buy|free\s+(tool|battery|item)/i.test(p || "");
  const promoTag = (p) => (p ? el("span", { className: "tag " + (isBogo(p) ? "bad" : ""), textContent: "🏷 " + p }) : null);
  function hdList() {
    const info = tree.hdInfo || {};
    let st = info.status || {};
    const out = el("div", {});
    if (!info.brands && !Object.keys(tree.hdItems || {}).length) {
      out.append(el("p", { className: "muted", textContent: "Nothing from Home Depot prices yet. Open HD prices on the computer (🧰 Tools → HD prices), add items or a brand, and it shows up here." }));
      return out;
    }
    // stores split between computers: the card adds up every computer that's on, not just the main one
    const team = Object.values(tree.hdDev || {}).filter((d) => d && /^part /.test(d.part || "") && Date.now() - (d.at || 0) < 5 * 60e3);
    if (team.length) {
      const going = team.filter((d) => /running|paused|waiting/.test(d.state || ""));
      const sum = (k) => going.reduce((n, d) => n + (Number(d[k]) || 0), 0);
      st = going.length
        ? { ...st, state: going.every((d) => d.state === "paused") ? "paused" : "running", done: sum("done"), total: sum("total"), eta: Math.max(0, ...going.map((d) => d.eta || 0)), msg: going.map((d) => `${d.name}: ${d.msg || ""}`).join("\n") }
        : { ...st, state: "done", msg: team.map((d) => `${d.name}: ${d.msg || "idle"}`).join("\n"), done: 0, total: 0, eta: 0 };
    }
    const run = /running|paused/.test(st.state || "");
    const eta = st.eta ? (st.eta > 3600 ? (st.eta / 3600).toFixed(1) + " h left" : Math.max(1, Math.round(st.eta / 60)) + " min left") : "";
    const pct = st.total ? Math.round((100 * st.done) / st.total) : 0;
    out.append(
      el(
        "div",
        { className: "card" },
        el("b", { textContent: run ? (st.state === "paused" ? "⏸ Paused" : "🔄 Checking") : st.state === "partial" ? "⚠ Partly done" : st.state ? "✅ " + (st.state === "stopped" ? "Stopped" : "Done") : "Idle" }),
        st.msg ? el("p", { className: "small", style: "white-space:pre-line", textContent: st.msg }) : null,
        run && st.total ? el("p", { className: "muted small", textContent: `${st.done.toLocaleString()} of ${st.total.toLocaleString()} stores (${pct}%)${eta ? " · " + eta : ""}` }) : null,
        el(
          "div",
          { className: "chips" },
          run && st.state !== "paused" ? el("button", { className: "chip", textContent: "⏸ Pause", onclick: () => cmd("hdPause") }) : null,
          run && st.state === "paused" ? el("button", { className: "chip", textContent: "▶ Resume", onclick: () => cmd("hdResume") }) : null,
          run ? el("button", { className: "chip danger", textContent: "■ Stop", onclick: () => cmd("hdStop") }) : null,
          !run && info.nItems ? el("button", { className: "chip", textContent: `▶ Check my ${info.nItems} items`, onclick: () => cmd("hdCheck", { ids: "all" }) }) : null,
        ),
      ),
    );
    const seg = el(
      "div",
      { className: "seg" },
      ...[["finds", "🏷 Brand finds"], ["items", `📦 My items ${Object.keys(tree.hdItems || {}).length || ""}`], ["repeat", "🏆 Repeat deals"], ["all", "🌐 All computers"]].map(([id, t]) =>
        el("button", { className: hdSub === id ? "on" : "", textContent: t, onclick: () => ((hdSub = id), prefs.set("liveHdSub", id), view(host)) }),
      ),
    );
      // check one item at every store: Internet # (9 digits), store SKU, or a homedepot.com link
      const box = el("input", { type: "search", placeholder: "Item #, SKU or Home Depot link", inputMode: "search", style: "flex:1;min-width:0" });
      const note = el("div", { className: "s muted" });
      const go = () => {
        const v = box.value.trim();
        const id = (v.match(/homedepot\.com\/p\/(?:[^/]+\/)?(\d{9})/i) || v.match(/^(\d{9})$/) || [])[1];
        const sku = !id && (v.replace(/\D/g, "").match(/^\d{6,10}$/) || [])[0];
        if (!id && !sku) return (note.textContent = "Type a 9-digit Internet #, a store SKU (6–10 digits) or paste the product link.");
        cmd("hdCheck", id ? { add: { id, t: "" } } : { sku });
        note.textContent = `Sent to the computer: checking ${id ? "item " + id : "SKU " + sku} at every store. It shows up below and prices fill in as stores are checked (if the computer is busy with a brand check, right after that).`;
        box.value = "";
      };
      box.onkeydown = (e) => e.key === "Enter" && go();
      out.append(el("div", { className: "card" }, el("b", { textContent: "🔎 Check one item at every store" }), el("div", { className: "chips", style: "display:flex;gap:6px" }, box, el("button", { className: "chip", textContent: "Check", onclick: go })), note));
    out.append(seg);
    if (hdSub === "items") {
      const list = Object.values(tree.hdItems || {}).sort((a, b) => (b.mid && b.lo ? (b.mid - b.lo) / b.mid : 0) - (a.mid && a.lo ? (a.mid - a.lo) / a.mid : 0));
      if (!list.length) out.append(el("p", { className: "muted", textContent: "No items yet." }));
      for (const it of list)
        out.append(
          el(
            "div",
            { className: "item" },
            el("div", { className: "t" }, it.rep ? "🏆 " : "", link(hdLink(it.id, it.u, it.st), it.t), " ", promoTag(it.promo)),
            el("div", { className: "s", textContent: it.n ? `Lowest ${amt(it.lo)} · typical ${amt(it.mid)} · highest ${amt(it.hi)} · ${it.n} stores` : "Not checked yet" }),
            it.at ? el("div", { className: "s muted", textContent: "Cheapest at " + it.at }) : null,
          ),
        );
      return out;
    }
    if (hdSub === "all") {
      // every computer's 45%+ finds and promotions (each computer checks its own part of the stores)
      const devs = tree.hdDev || {},
        now = Date.now();
      for (const [k, d] of Object.entries(devs).sort((a, b) => a[0].localeCompare(b[0]))) {
        if (now - (d.at || 0) > 3 * 864e5) continue;
        const on = now - (d.at || 0) < 5 * 60e3,
          run = /running|paused|waiting/.test(d.state || "");
        out.append(el("div", { className: "s" + (on ? "" : " muted"), textContent: `${on ? "🟢" : "⚪"} ${d.name || k}${d.part ? " · " + d.part : ""} · ${run ? (d.state === "paused" ? "paused" : "checking") + (d.total ? ` ${Math.round((100 * (d.done || 0)) / d.total)}%` : "") : on ? "idle" : "off"}${d.clash ? " · ⚠ same part as " + d.clash : ""}` }));
      }
      const by = new Map();
      for (const [dk, rows] of Object.entries(tree.hdShare || {}))
        for (const x of Object.values(rows || {})) {
          if (!x?.id || now - (devs[dk]?.at || 0) > 3 * 864e5) continue;
          const who = devs[dk]?.name || dk,
            cur = by.get(x.id);
          if (!cur) by.set(x.id, { ...x, who: [who] });
          else {
            if (!cur.who.includes(who)) cur.who.push(who);
            if (x.lo < cur.lo) Object.assign(cur, { ...x, who: cur.who });
            if (!cur.promo && x.promo) (cur.promo = x.promo), (cur.pn = x.pn);
            cur.pct = Math.max(cur.pct || 0, x.pct || 0);
          }
        }
      const list = [...by.values()].sort((a, b) => (isBogo(b.promo) ? 1 : 0) - (isBogo(a.promo) ? 1 : 0) || (b.pct || 0) - (a.pct || 0));
      if (!list.length) out.append(el("p", { className: "muted", textContent: "Nothing shared yet. Each computer with ⚡ Live on sends its 45%+ finds and promotions here." }));
      for (const r of list.slice(0, 150))
        out.append(
          el(
            "div",
            { className: "item" + (r.pct >= 45 ? " hit" : "") },
            el("div", { className: "t" }, link(hdLink(r.id, r.u, r.st), r.t), " ", promoTag(r.promo)),
            el("div", { className: "s", textContent: `${amt(r.lo)}${r.mid ? " · typical " + amt(r.mid) : ""}${r.pct ? ` · ${r.pct.toFixed(0)}% below` : ""} · ${r.b || ""}` }),
            el("div", { className: "s muted", textContent: (r.at ? "Cheapest at " + r.at + " · " : "") + "found by " + r.who.join(", ") }),
          ),
        );
      return out;
    }
    if (hdSub === "repeat") {
      const list = Object.values(tree.hdRepeat || {}).sort((a, b) => b.n - a.n);
      if (!list.length) out.append(el("p", { className: "muted", textContent: "No deal history on the computer yet." }));
      for (const r of list)
        out.append(
          el(
            "div",
            { className: "item" },
            el("div", { className: "t" }, link(hdLink(r.id), r.t)),
            el("div", { className: "s", textContent: `On deal ${r.n} days at ${r.ns} stores · best ${r.best}% off${r.low != null ? " ($" + r.low + ")" : ""}` }),
            el("div", { className: "s muted", textContent: "Usually at " + r.at }),
            el("div", { className: "chips" }, el("button", { className: "chip small", textContent: r.mine ? "↻ Check now" : "＋ Add & check", onclick: () => cmd("hdCheck", { add: { id: r.id, t: r.t } }) })),
          ),
        );
      return out;
    }
    // brand finds
    const brands = info.brands || [];
    if (!brands.length) {
      out.append(el("p", { className: "muted", textContent: "No brands yet: add one on the computer (HD prices → Whole brands & searches)." }));
      return out;
    }
    if (!brands.some((b) => b.id === hdBrand)) hdBrand = brands[0].id;
    const b = brands.find((x) => x.id === hdBrand);
    const pick = el("select", {}, ...brands.map((x) => el("option", { value: x.id, textContent: x.name + (x.min || x.max ? ` ($${x.min || 0}–${x.max ? "$" + x.max : "any"})` : ""), selected: x.id === hdBrand })));
    pick.onchange = () => ((hdBrand = pick.value), prefs.set("liveHdBrand", hdBrand), view(host));
    const stSel = el("select", {}, el("option", { value: "", textContent: "Stores setting" }), ...(info.states || []).map(([s2, n]) => el("option", { value: s2, textContent: `${s2} (${n})`, selected: s2 === b.lastState })));
    out.append(
      el(
        "div",
        { className: "form liveFilters" },
        el("div", { className: "lrow" }, pick, stSel, el("button", { className: "chip", textContent: "▶ Check", disabled: run, onclick: () => cmd("hdSearch", { id: hdBrand, state: stSel.value }) })),
        el("p", { className: "muted small", textContent: b.lastAt ? "Last full check " + new Date(b.lastAt).toLocaleDateString() : "Not fully checked yet" }),
      ),
    );
    const rows = Object.values(tree.hdTop || {}).filter((r) => r.b === hdBrand);
    const promos = rows.filter((r) => r.promo).sort((x, y) => (isBogo(y.promo) ? 1 : 0) - (isBogo(x.promo) ? 1 : 0) || y.pn - x.pn);
    const best = rows.filter((r) => r.pct > 0).sort((x, y) => y.pct - x.pct);
    const row = (r) =>
      el(
        "div",
        { className: "item" + (r.pct >= 20 ? " hit" : "") },
        el("div", { className: "t" }, link(hdLink(r.id, r.u, r.st), r.t), " ", promoTag(r.promo)),
        el("div", { className: "s", textContent: `${amt(r.lo)} · typical ${amt(r.mid)}${r.pct ? ` · ${r.pct.toFixed(1)}% below` : ""} · ${r.n} stores` }),
        el("div", { className: "s muted", textContent: "Cheapest at " + r.at + (r.promo ? ` · promo at ${r.pn} stores` : "") }),
      );
    if (promos.length) out.append(el("h4", { textContent: `🏷 Promotions (${promos.length})` }), ...promos.slice(0, 30).map(row));
    out.append(el("h4", { textContent: `💲 Biggest drops (${best.length})` }), ...(best.length ? best.slice(0, 60).map(row) : [el("p", { className: "muted", textContent: "No price differences found yet." })]));
    return out;
  }
  function view(v) {
    host = v;
    v.replaceChildren();
    if (!configured() || !localStorage.getItem(LS)) {
      v.append(setupCard());
      if (Object.keys(tree).length) v.append(el("p", { className: "muted small", textContent: "Showing what this phone saw last time." }));
      else return;
    } else if (!stop) connect();
    v.append(statusCard());
    const nCh = Object.keys(tree.changes || {}).length,
      nDe = Object.keys(tree.deals || {}).length,
      nCo = Object.keys(tree.costco || {}).length || (Object.keys(tree.csWatch || {}).length ? "👁" : 0),
      nOr = Object.values(tree.orders || {}).filter((o) => new Date(o.at).toDateString() === new Date().toDateString()).length;
    const seg = el(
      "div",
      { className: "seg" },
      ...[["changes", `🔔 Changes ${nCh || ""}`], ["deals", `💲 Deals ${nDe || ""}`], ["costco", `🎯 Costco ${nCo || ""}`], ["orders", `🛒 Orders ${nOr || ""}`], ["hd", "🏠 HD"]].map(([id, t]) =>
        el("button", { className: sub === id ? "on" : "", textContent: t, onclick: () => ((sub = id), prefs.set("liveSub", id), view(v)) }),
      ),
    );
    v.append(seg, sub === "deals" ? dealsList() : sub === "costco" ? costcoList() : sub === "orders" ? ordersList() : sub === "hd" ? hdList() : changesList());
    const pushOn = !!prefs.get("livePushId");
    v.append(
      el(
        "div",
        { className: "card" },
        el("div", { className: "lrow between" }, el("b", { textContent: pushOn ? "🔔 Alerts on for this phone" : "🔕 Alerts off" }), el("button", { className: "chip", textContent: pushOn ? "Turn off" : "Turn on alerts", onclick: () => (pushOn ? alertsOff() : alertsOn()).then(() => view(v), (e) => toast(e.message, 7000)) })),
        el("p", { className: "muted small", textContent: "Price drops, 🎯 Ready to buy, 🎯 Costco hits and 🛒 new orders, even with the app closed. Choose which on the computer (📱 Phone)." }),
        el("button", {
          className: "linkish small",
          textContent: "Live settings / sign out",
          onclick: () => {
            if (!confirm("Sign out of live on this phone? (Your settings stay, sign in again any time.)")) return;
            stop?.();
            stop = null;
            keep.set(null);
            state = "off";
            view(v);
          },
        }),
      ),
    );
  }

  // open on the right screen when an alert is tapped
  const qs = new URLSearchParams(location.search);
  if (qs.get("s") && ["changes", "deals", "costco", "orders", "hd"].includes(qs.get("s"))) (sub = qs.get("s")), prefs.set("liveSub", sub);
  if (qs.get("v") === "live") setTimeout(() => document.querySelector('#tabs button[data-v="live"]')?.click(), 0);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && configured() && state !== "live" && connect());
  if (configured()) connect();
  self.LiveView = { putCostco, view, connect, useCode, _tree: () => tree };
})();
