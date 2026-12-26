// AisleRunner shopping list sync, shared by the extension and the phone app. One small file in the
// hidden app folder of your own Google Drive (only this app can see it). Every list item carries the
// time it was last changed (_mt); when both sides have an item, the newer change wins. A removed item
// is kept as a small "removed" marker for 60 days so the removal reaches the other device too.
(function (root) {
  const FILE = "aislerunner-list.json.gz";
  const API = "https://www.googleapis.com";
  const KEEP_REMOVED = 60 * 864e5;

  function merge(local, remote) {
    const out = {};
    let fromRemote = 0,
      fromLocal = 0;
    const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})]);
    for (const k of keys) {
      const a = local?.[k],
        b = remote?.[k];
      const ta = a?._mt || 0,
        tb = b?._mt || 0;
      const win = tb > ta ? b : a;
      if (tb > ta) fromRemote++;
      else if (ta > tb) fromLocal++;
      if (win?.del && Date.now() - win._mt > KEEP_REMOVED) continue;
      out[k] = win;
    }
    return { list: out, fromRemote, fromLocal };
  }
  async function gzip(text) {
    const cs = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(cs).arrayBuffer());
  }
  async function gunzip(buf) {
    const u = new Uint8Array(buf);
    if (u[0] !== 0x1f || u[1] !== 0x8b) return new TextDecoder().decode(u);
    return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  }
  async function drive(token, url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { Authorization: "Bearer " + token, ...(opt.headers || {}) } });
    if (r.status === 401) throw Object.assign(new Error("Google sign-in expired"), { auth: true });
    if (!r.ok) throw new Error(`Google Drive: ${r.status} ${(await r.text()).slice(0, 160)}`);
    return r;
  }
  // list: { key: item }. Returns { list (merged), fromRemote, fromLocal, uploaded }
  async function syncList(token, list) {
    const q = encodeURIComponent(`name='${FILE}' and trashed=false`);
    const f = (await (await drive(token, `${API}/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)&orderBy=modifiedTime desc`)).json()).files?.[0];
    let remote = {};
    if (f) {
      const doc = JSON.parse(await gunzip(await (await drive(token, `${API}/drive/v3/files/${f.id}?alt=media`)).arrayBuffer()));
      if (doc?.app === "AisleRunner") remote = doc.list || {};
    }
    const m = merge(list, remote);
    const changed = JSON.stringify(m.list) !== JSON.stringify(remote);
    if (changed) {
      const body = await gzip(JSON.stringify({ app: "AisleRunner", v: 1, savedAt: new Date().toISOString(), list: m.list }));
      if (f) await drive(token, `${API}/upload/drive/v3/files/${f.id}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/gzip" }, body });
      else {
        const fd = new FormData();
        fd.append("metadata", new Blob([JSON.stringify({ name: FILE, parents: ["appDataFolder"], mimeType: "application/gzip" })], { type: "application/json" }));
        fd.append("file", new Blob([body], { type: "application/gzip" }));
        await drive(token, `${API}/upload/drive/v3/files?uploadType=multipart`, { method: "POST", body: fd });
      }
    }
    return { ...m, uploaded: changed };
  }
  // Aisle order: numbered aisles first (1, 2, … 10), then lettered ones (FW, GC…), then unknown.
  function aisleKey(it) {
    const a = String(it?.aisle || "").trim();
    const b = String(it?.bay || "").trim();
    const n = parseInt(a, 10);
    const bayN = parseInt(b, 10);
    const pad = (x) => String(isNaN(x) ? 99999 : x).padStart(5, "0");
    if (!a) return "3|" + (it?.name || "").toLowerCase();
    return (isNaN(n) ? "2|" + a.toUpperCase() : "1|" + pad(n)) + "|" + pad(bayN) + "|" + b;
  }
  root.ARSync = { FILE, merge, syncList, aisleKey };
  if (typeof module !== "undefined") module.exports = root.ARSync;
})(typeof self !== "undefined" ? self : globalThis);
