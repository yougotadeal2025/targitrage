// Sync between the Targitrage extension and the phone app through one file in Google Drive's hidden
// app folder (appDataFolder: only this app can see it, it doesn't show in your Drive).
//
// Every record (a receipt, a sales report line, a label, a setting) is merged on its own with a
// three-way compare: what this device has now, what both had at the last sync ("base"), and what's in
// Drive. A record changed on one side only takes that side's version (including a delete); a record
// changed on both sides keeps the newer edit (_mt, stamped when the change is first synced).
(function (root) {
  const FILE = "profit-sync.json.gz";
  const COLLS = ["orders", "sales", "salesLabels", "salesTracking", "salesFiles", "salesCfg", "live", "stock"];

  // ---------- state <-> storage ----------
  // storage keys are the extension's (without its "rr_" prefix); salesFiles is a list, kept by id
  function toState(raw) {
    const s = {};
    s.orders = { ...(raw.orders || {}) };
    s.live = { ...(raw.live || {}) }; // Veeqo orders read by the computer
    s.stock = { ...(raw.stock || {}) }; // Veeqo inventory read by the computer
    s.sales = Array.isArray(raw.sales) ? Object.fromEntries(raw.sales.map((l) => [l.key, l])) : { ...(raw.sales || {}) };
    s.salesLabels = { ...(raw.salesLabels || {}) };
    s.salesTracking = { ...(raw.salesTracking || {}) };
    s.salesFiles = Object.fromEntries((raw.salesFiles || []).map((f) => [f.id, f]));
    // settings: each entry of these maps is its own record, so links / typed costs added on two
    // devices both survive; other settings are one record each
    s.salesCfg = {};
    for (const [k, v] of Object.entries(raw.salesCfg || {})) {
      if (CFG_MAPS.includes(k) && v && typeof v === "object") for (const [kk, vv] of Object.entries(v)) s.salesCfg[k + SEP + kk] = vv;
      else s.salesCfg[k] = v;
    }
    return s;
  }
  const CFG_MAPS = ["skuLinks", "costOverride", "unsellable", "shipTyped", "mappings", "replaced"];
  const SEP = "\u0001";
  const noMt = (v) => (v && typeof v === "object" && !Array.isArray(v) && "_mt" in v ? (({ _mt, ...r }) => r)(v) : v);
  function fromState(s) {
    return {
      orders: s.orders,
      live: s.live,
      stock: s.stock,
      sales: s.sales,
      salesLabels: s.salesLabels,
      salesTracking: s.salesTracking,
      salesFiles: Object.values(s.salesFiles).sort((a, b) => String(a.at || "").localeCompare(String(b.at || ""))),
      salesCfg: (() => {
        const c = {};
        for (const m of CFG_MAPS) c[m] = {};
        for (const [k, v] of Object.entries(s.salesCfg)) {
          const i = k.indexOf(SEP);
          if (i > 0) c[k.slice(0, i)][k.slice(i + 1)] = noMt(v);
          else c[k] = noMt(v);
        }
        return c;
      })(),
    };
  }

  // ---------- hashing (same value -> same hash, whatever the key order; _mt ignored) ----------
  function stable(v) {
    if (v === null || typeof v !== "object") return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    return "{" + Object.keys(v).filter((k) => k !== "_mt" && v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  }
  function hash(v) {
    if (v === undefined) return "";
    const s = stable(v);
    let h1 = 0x811c9dc5, h2 = 0x12345;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ c, 0x5bd1e995) ^ (h2 >>> 15);
    }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
  }

  // ---------- three-way merge ----------
  // local/remote: state objects; base: { coll: { key: hash } } from the last sync (empty the first time)
  // returns { state, base, localChanged: [colls], remoteChanged, counts }
  function merge(local, base, remote, now = new Date().toISOString()) {
    const out = {}, nb = {}, counts = { fromRemote: 0, fromLocal: 0, conflicts: 0, deleted: 0 };
    const localChanged = new Set();
    let remoteChanged = !remote;
    for (const c of COLLS) {
      const L = local[c] || {}, R = (remote && remote[c]) || {}, B = (base && base[c]) || {};
      const o = (out[c] = {}), b = (nb[c] = {});
      const keys = new Set([...Object.keys(L), ...Object.keys(R), ...Object.keys(B)]);
      for (const k of keys) {
        const lv = L[k], rv = R[k];
        const lh = hash(lv), rh = hash(rv), bh = B[k] || "";
        let pick, side;
        if (lh === rh) ((pick = lv !== undefined ? lv : rv), (side = "same"));
        else if (lh === bh) ((pick = rv), (side = "remote")); // only Drive changed
        else if (rh === bh) ((pick = lv), (side = "local")); // only this device changed
        else {
          // both changed (or both added): the later edit wins; a delete loses to an edit
          counts.conflicts++;
          // Both sides edited since the last sync: this device's edit is the one arriving last, so it wins
          // (Drive's copy was already synced earlier, at its _mt). A delete loses to an edit.
          if (lv === undefined) ((pick = rv), (side = "remote"));
          else ((pick = lv), (side = "local"));
        }
        // stamp when a change first reaches Drive
        if (side === "local" && pick && typeof pick === "object" && !Array.isArray(pick)) pick = { ...pick, _mt: now };
        if (pick !== undefined) {
          o[k] = pick;
          b[k] = hash(pick);
        }
        if (side === "remote") {
          counts.fromRemote++;
          if (pick === undefined) counts.deleted++;
          localChanged.add(c);
        } else if (side === "local") {
          counts.fromLocal++;
          if (pick === undefined) counts.deleted++;
          remoteChanged = true;
        }
      }
    }
    return { state: out, base: nb, localChanged: [...localChanged], remoteChanged, counts };
  }

  // ---------- gzip ----------
  async function gzip(text) {
    if (typeof CompressionStream === "undefined") return new TextEncoder().encode(text);
    const cs = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(cs).arrayBuffer());
  }
  async function gunzip(bytes) {
    const u = new Uint8Array(bytes);
    if (u[0] !== 0x1f || u[1] !== 0x8b) return new TextDecoder().decode(u); // stored without gzip
    const ds = new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(ds).text();
  }

  // ---------- Google Drive (appDataFolder) ----------
  const API = "https://www.googleapis.com";
  async function drive(token, url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { Authorization: "Bearer " + token, ...(opt.headers || {}) } });
    if (r.status === 401) throw Object.assign(new Error("Google sign-in expired"), { auth: true });
    if (!r.ok) throw new Error(`Google Drive: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r;
  }
  async function findFile(token) {
    const q = encodeURIComponent(`name='${FILE}' and trashed=false`);
    const r = await drive(token, `${API}/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime,size)&orderBy=modifiedTime desc`);
    return (await r.json()).files?.[0] || null;
  }
  async function download(token, id) {
    const r = await drive(token, `${API}/drive/v3/files/${id}?alt=media`);
    const doc = JSON.parse(await gunzip(await r.arrayBuffer()));
    if (doc?.app !== "Targitrage-sync" || !doc.state) throw new Error("The sync file in Drive isn't a Targitrage sync file.");
    return doc;
  }
  async function upload(token, id, doc) {
    const body = await gzip(JSON.stringify(doc));
    if (id) {
      const r = await drive(token, `${API}/upload/drive/v3/files/${id}?uploadType=media&fields=id,modifiedTime`, { method: "PATCH", headers: { "Content-Type": "application/gzip" }, body });
      return await r.json();
    }
    const meta = { name: FILE, parents: ["appDataFolder"], mimeType: "application/gzip" };
    const fd = new FormData();
    fd.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    fd.append("file", new Blob([body], { type: "application/gzip" }));
    const r = await drive(token, `${API}/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime`, { method: "POST", body: fd });
    return await r.json();
  }

  // ---------- the user's own Apps Script (no Google sign-in; see apps-script.gs) ----------
  const isScriptUrl = (u) => /^https:\/\/script\.google\.com\/(a\/)?(macros\/)?[\w./-]*\/exec$/.test(u || "");
  async function callScript(link, body) {
    // a plain-text POST, so the browser sends it without a CORS preflight (Apps Script can't answer one)
    const r = await fetch(link.url, { method: "POST", body: JSON.stringify({ key: link.key, ...body }) });
    if (!r.ok) throw new Error("Sync script: " + r.status);
    let j;
    try {
      j = await r.json();
    } catch {
      throw new Error('The sync script didn\'t answer. Check it is deployed with access set to "Anyone".');
    }
    if (j.error) throw new Error("Sync script: " + j.error);
    return j;
  }
  const toB64 = (u) => {
    let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  function scriptRemote(link) {
    let rev = "";
    return {
      async load() {
        const j = await callScript(link, { op: "load" });
        rev = j.rev;
        if (!j.data) return null;
        const doc = JSON.parse(await gunzip(fromB64(j.data)));
        if (doc?.app !== "Targitrage-sync" || !doc.state) throw new Error("The sync sheet holds something else. Use a blank sheet.");
        return doc;
      },
      async save(doc) {
        const j = await callScript(link, { op: "save", rev, data: toB64(await gzip(JSON.stringify(doc))) });
        if (j.conflict) throw Object.assign(new Error("changed during sync"), { retry: true });
        rev = j.rev;
      },
    };
  }
  function driveRemote(token) {
    let file = null;
    return {
      async load() {
        file = await findFile(token);
        return file ? await download(token, file.id) : null;
      },
      save: (doc) => upload(token, file?.id, doc),
    };
  }

  // ---------- one sync ----------
  // io: { token(), getLocal() -> raw, setLocal(raw, colls), getBase() -> base, setBase(base), device }
  async function syncOnce(io) {
    const remote = io.link ? scriptRemote(io.link) : driveRemote(await io.token());
    const remoteDoc = await remote.load();
    const local = toState(await io.getLocal());
    const base = (await io.getBase()) || {};
    const m = merge(local, remoteDoc ? base : {}, remoteDoc ? remoteDoc.state : null);
    if (m.localChanged.length) await io.setLocal(fromState(m.state), m.localChanged);
    let savedAt = remoteDoc?.savedAt || null;
    if (m.remoteChanged) {
      savedAt = new Date().toISOString();
      await remote.save({ app: "Targitrage-sync", v: 1, savedAt, by: io.device || "", state: m.state });
    }
    await io.setBase(m.base);
    return { ...m.counts, uploaded: m.remoteChanged, downloaded: !!remoteDoc, savedAt, records: COLLS.reduce((n, c) => n + Object.keys(m.state[c]).length, 0) };
  }

  root.SyncCore = { isScriptUrl, FILE, COLLS, toState, fromState, hash, merge, gzip, gunzip, findFile, download, upload, syncOnce };
  if (typeof module !== "undefined") module.exports = root.SyncCore;
})(typeof self !== "undefined" ? self : globalThis);
