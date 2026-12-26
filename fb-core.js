// Firebase over plain HTTPS (no Firebase library): Google sign-in → Firebase sign-in that renews itself,
// and the Realtime Database's REST interface with its live stream. Shared by Targitrage (pages and
// background) and the phone app, so both read and write the same way.
//
// cfg: { db: "https://<project>-default-rtdb.firebaseio.com", apiKey: "<web API key>" }
// keep: { get: async () => saved sign-in or null, set: async (v) => save it (null = signed out) }
var FBCore = (() => {
  const authErr = (msg) => Object.assign(new Error(msg), { auth: true });

  // Realtime Database keys can't contain . $ # [ ] /
  const keyOf = (s) =>
    String(s ?? "")
      .replace(/[.$#\[\]\/%]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
      .slice(0, 700) || "_";

  // Keep a copy of a database branch up to date from stream events.
  function apply(tree, path, data, merge) {
    // a merge can name deeper places ("changes/a3": …): each one is set on its own
    if (merge && data && typeof data === "object") {
      const base = String(path || "/").replace(/\/+$/, "");
      for (const [k, v] of Object.entries(data)) tree = apply(tree, base + "/" + k, v, false);
      return tree;
    }
    const parts = String(path || "/").split("/").filter(Boolean);
    if (!parts.length) {
      if (merge && tree && typeof tree === "object" && data && typeof data === "object") {
        for (const [k, v] of Object.entries(data)) {
          if (v == null) delete tree[k];
          else tree[k] = v;
        }
        return tree;
      }
      return data ?? {};
    }
    if (!tree || typeof tree !== "object") tree = {};
    let o = tree;
    for (const p of parts.slice(0, -1)) o = o[p] && typeof o[p] === "object" ? o[p] : (o[p] = {});
    const last = parts[parts.length - 1];
    if (merge) o[last] = apply(o[last], "/", data, true);
    else if (data == null) delete o[last];
    else o[last] = data;
    return tree;
  }

  function make(cfg, keep) {
    let idTok = null,
      idExp = 0,
      renewing = null;
    const authBase = cfg.authBase || "https://identitytoolkit.googleapis.com";
    const tokBase = cfg.tokenBase || "https://securetoken.googleapis.com";
    const db = String(cfg.db || "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(db)) throw authErr("Add your Firebase database address first (see the setup guide).");
    if (!cfg.apiKey) throw authErr("Add your Firebase web API key first (see the setup guide).");

    // A Google sign-in (access token with the email scope) becomes a Firebase sign-in.
    async function signInWithGoogle(accessToken) {
      const r = await fetch(`${authBase}/v1/accounts:signInWithIdp?key=${encodeURIComponent(cfg.apiKey)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          postBody: `access_token=${encodeURIComponent(accessToken)}&providerId=google.com`,
          requestUri: "http://localhost",
          returnSecureToken: true,
          returnIdpCredential: true,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.refreshToken) throw authErr("Firebase sign-in: " + (j.error?.message || "HTTP " + r.status));
      idTok = j.idToken;
      idExp = Date.now() + (Number(j.expiresIn) || 3600) * 1000;
      const who = { refreshToken: j.refreshToken, uid: j.localId, email: j.email || "" };
      await keep.set(who);
      return who;
    }
    async function signedIn() {
      return !!(await keep.get())?.refreshToken;
    }
    async function signOut() {
      idTok = null;
      await keep.set(null);
    }
    // Firebase sign-ins last an hour and renew themselves from the saved renewal key.
    async function token(force) {
      if (!force && idTok && idExp > Date.now() + 60e3) return idTok;
      if (renewing) return renewing;
      renewing = (async () => {
        const s = await keep.get();
        if (!s?.refreshToken) throw authErr("Sign in to Google for live phone sync first.");
        const r = await fetch(`${tokBase}/v1/token?key=${encodeURIComponent(cfg.apiKey)}`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(s.refreshToken),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.id_token) {
          const msg = j.error?.message || "HTTP " + r.status;
          if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND/.test(msg)) await keep.set(null);
          throw authErr("Firebase sign-in expired (" + msg + "). Sign in again.");
        }
        idTok = j.id_token;
        idExp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
        if (j.refresh_token && j.refresh_token !== s.refreshToken) await keep.set({ ...s, refreshToken: j.refresh_token });
        return idTok;
      })().finally(() => (renewing = null));
      return renewing;
    }

    const url = (path, tok, q = "") => `${db}/${String(path).replace(/^\/+/, "")}.json?auth=${encodeURIComponent(tok)}${q}`;
    async function req(method, path, body, q) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await fetch(url(path, await token(attempt > 0), q), {
          method,
          headers: body === undefined ? {} : { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (r.status === 401 && attempt === 0) continue; // sign-in ran out: renew once
        const t = await r.text();
        let j = null;
        try {
          j = t ? JSON.parse(t) : null;
        } catch {}
        if (!r.ok) {
          const msg = j?.error || t.slice(0, 120) || "HTTP " + r.status;
          throw Object.assign(new Error("Firebase: " + msg), { status: r.status, denied: r.status === 401 || r.status === 403 });
        }
        return j;
      }
    }
    const get = (path, q) => req("GET", path, undefined, q);
    const put = (path, v) => req("PUT", path, v, "&print=silent");
    const patch = (path, v) => req("PATCH", path, v, "&print=silent");
    const del = (path) => req("DELETE", path, undefined, "&print=silent");
    const push = (path, v) => req("POST", path, v);

    // Live stream of a branch: onEvent(kind, path, data) with kind "put" (replace) or "patch" (merge).
    // Reconnects by itself (new sign-in when it runs out, short waits after errors). Returns stop().
    function stream(path, onEvent, onState) {
      let stopped = false,
        ctrl = null,
        wait = 1000;
      const say = (s, e) => {
        try {
          onState?.(s, e);
        } catch {}
      };
      (async function loop() {
        while (!stopped) {
          ctrl = new AbortController();
          let renew = false;
          try {
            const r = await fetch(url(path, await token()), { headers: { accept: "text/event-stream" }, signal: ctrl.signal });
            if (r.status === 401) {
              renew = true;
              throw new Error("signed out");
            }
            if (!r.ok || !r.body) throw Object.assign(new Error("HTTP " + r.status), { denied: r.status === 403 });
            say("live");
            wait = 1000;
            const rd = r.body.getReader(),
              dec = new TextDecoder();
            let buf = "";
            for (;;) {
              const { value, done } = await rd.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              let i;
              while ((i = buf.indexOf("\n\n")) >= 0) {
                const block = buf.slice(0, i);
                buf = buf.slice(i + 2);
                let ev = "",
                  data = "";
                for (const line of block.split("\n")) {
                  if (line.startsWith("event:")) ev = line.slice(6).trim();
                  else if (line.startsWith("data:")) data += line.slice(5).trim();
                }
                if (ev === "put" || ev === "patch") {
                  const d = JSON.parse(data || "null");
                  onEvent(ev, d?.path || "/", d?.data ?? null);
                } else if (ev === "auth_revoked" || ev === "cancel") {
                  renew = ev === "auth_revoked";
                  throw new Error(ev);
                }
              }
            }
            throw new Error("stream closed");
          } catch (e) {
            if (stopped) break;
            say("offline", e);
            if (renew) idTok = null;
            if (e.auth) {
              await new Promise((r) => setTimeout(r, 30000));
              continue;
            }
            await new Promise((r) => setTimeout(r, wait));
            wait = Math.min(wait * 2, 30000);
          }
        }
      })();
      return () => {
        stopped = true;
        try {
          ctrl?.abort();
        } catch {}
      };
    }

    return { signInWithGoogle, signedIn, signOut, token, get, put, patch, del, push, stream };
  }

  return { make, keyOf, apply };
})();
if (typeof module !== "undefined") module.exports = FBCore;
