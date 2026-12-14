// Direct mail through Lob (lob.com print-and-mail API). SERVER-SIDE ONLY.
//   LOB_API_KEY      test_... = TEST mode (nothing printed or charged); live_... = real mail. Never sent to the browser.
//   ADMIN_PASSWORD   required for every mail endpoint except /api/mail/status. Unset = mail endpoints refuse.
//   LOB_EST_COST_PER_LETTER (optional)  shows an estimated total in the batch confirm step.
//   LOB_API_BASE     (tests only) point at a local mock instead of https://api.lob.com
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const DAY = 864e5, DUP_DAYS = 30, MAX_BODY = 8 * 1024 * 1024;
const RETURN_ADDR = { name: "The CAZA Group", address_line1: "11600 Sunrise Valley Dr", address_line2: "Suite 470", address_city: "Reston", address_state: "VA", address_zip: "20191" };
const OK_DELIVERABILITY = new Set(["deliverable", "deliverable_unnecessary_unit"]);
const TERMINAL = /delivered|returned to sender/i;

module.exports = function init({ STORE }) {
  const LOG = path.join(STORE, "mail-log.json"), SET = path.join(STORE, "mail-settings.json");
  const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJ = (f, o) => { fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); };
  const apiBase = () => (process.env.LOB_API_BASE || "https://api.lob.com").replace(/\/$/, "");
  const lobKey = () => (process.env.LOB_API_KEY || "").trim();
  const mode = () => { const k = lobKey(); return !k ? null : k.startsWith("test_") ? "test" : "live"; };
  const adminPw = () => process.env.ADMIN_PASSWORD || "";
  const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  const scrub = s => { let t = String(s == null ? "" : s); const k = lobKey(), p = adminPw(); if (k) t = t.split(k).join("[key]"); if (p) t = t.split(p).join("[pw]"); return t; };

  // ---------- admin gate ----------
  const fails = new Map(); // ip -> [timestamps]
  const ipOf = req => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const sha = s => crypto.createHash("sha256").update(String(s)).digest();
  function gate(req, res) {
    const pw = adminPw();
    if (!pw) { send(res, 503, { error: "Mail is locked: ADMIN_PASSWORD is not set on the server.", code: "admin-not-configured" }); return false; }
    const ip = ipOf(req), now = Date.now(), recent = (fails.get(ip) || []).filter(t => now - t < 10 * 60000);
    if (recent.length >= 8) { send(res, 429, { error: "Too many wrong passwords. Try again in 10 minutes.", code: "rate-limited" }); return false; }
    const got = req.headers["x-admin-password"] || "";
    if (!crypto.timingSafeEqual(sha(got), sha(pw))) { recent.push(now); fails.set(ip, recent); send(res, 401, { error: "Admin password required.", code: "bad-password" }); return false; }
    return true;
  }
  function readBody(req) { return new Promise((ok, no) => { let n = 0; const ch = []; req.on("data", c => { n += c.length; if (n > MAX_BODY) { no(new Error("body too large")); req.destroy(); } else ch.push(c); }); req.on("end", () => { try { ok(JSON.parse(Buffer.concat(ch).toString("utf8") || "{}")); } catch { ok({}); } }); req.on("error", no); }); }

  // ---------- settings + log ----------
  const settings = () => ({ color: false, ...readJ(SET, {}) });
  const logAll = () => readJ(LOG, []);
  const logSave = a => writeJ(LOG, a);
  const pubSettings = () => { const s = settings(); return { color: !!s.color, doubleSided: false, mailType: "usps_first_class", envelope: "standard #10 double-window", addressPlacement: "insert_blank_page", estCostPerLetter: +process.env.LOB_EST_COST_PER_LETTER || null }; };

  // ---------- Lob HTTP ----------
  async function lob(method, p, opt = {}) {
    const k = lobKey(); if (!k) throw Object.assign(new Error("Mail not connected yet (no LOB_API_KEY)."), { code: "not-connected" });
    const headers = { Authorization: "Basic " + Buffer.from(k + ":").toString("base64"), "User-Agent": "CAZA-D4D/1.0", ...(opt.headers || {}) };
    let body; if (opt.json) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opt.json); } else if (opt.form) body = opt.form;
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), opt.timeout || 45000);
    try {
      const r = await fetch(apiBase() + p, { method, headers, body, signal: ac.signal }); const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch {}
      if (!r.ok) throw Object.assign(new Error(scrub((d.error && d.error.message) || ("Lob HTTP " + r.status))), { status: r.status, lob: true });
      return d;
    } finally { clearTimeout(t); }
  }

  // ---------- addresses ----------
  const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); if (s.length <= n) return s; const c = s.slice(0, n + 1), i = c.lastIndexOf(" "); return (i > n * .5 ? c.slice(0, i) : s.slice(0, n)).trim(); };
  function cleanTo(it) {
    const m = it.mailing || {}, name = it.ownerWithheld || !it.ownerName ? "Current Owner" : clip(it.ownerName, 40);
    const street = String(m.street || "").replace(/\s+/g, " ").trim(), zip = String(m.zip || "").trim();
    if (!street || !m.city || !m.state || !/^\d{5}$/.test(zip)) return { error: "Mailing address is incomplete (needs street, city, state, 5-digit ZIP)." };
    return { name, street, city: String(m.city).trim(), state: String(m.state).trim().toUpperCase().slice(0, 2), zip };
  }
  async function verify(to) {
    const d = await lob("POST", "/v1/us_verifications?case=proper", { json: { recipient: to.name, primary_line: to.street, city: to.city, state: to.state, zip_code: to.zip }, timeout: 20000 });
    return d;
  }
  const mailKey = to => (to.name.toLowerCase() + "|" + to.street.toLowerCase().replace(/[^a-z0-9]/g, "") + "|" + to.zip).replace(/\s+/g, " ");
  function findDup(key, propId) {
    const cut = Date.now() - DUP_DAYS * DAY;
    return logAll().filter(e => e.status === "created" && new Date(e.at).getTime() > cut && (e.mailKey === key || (propId && e.propId === propId))).sort((a, b) => b.at.localeCompare(a.at))[0] || null;
  }

  // ---------- core send ----------
  async function sendOne(it, override) {
    if (!lobKey()) return { status: 503, body: { error: "Mail not connected yet (no LOB_API_KEY set on the server).", code: "not-connected" } };
    const pdf = String(it.pdf || ""); let buf; try { buf = Buffer.from(pdf, "base64"); } catch { buf = Buffer.alloc(0); }
    if (buf.length < 1000 || buf.slice(0, 4).toString() !== "%PDF") return { status: 400, body: { error: "Letter PDF missing or invalid." } };
    if (buf.length > 6 * 1024 * 1024) return { status: 400, body: { error: "Letter PDF is over 6 MB." } };
    const to = cleanTo(it); if (to.error) return { status: 422, body: { error: to.error, skipped: true, reason: "incomplete address" } };
    const key = mailKey(to), dup = findDup(key, it.propId);
    if (dup && !override) return { status: 409, body: { error: `A letter to this owner was already mailed on ${dup.at.slice(0, 10)}. Mailing again within ${DUP_DAYS} days needs an explicit override.`, code: "duplicate", duplicateOf: { at: dup.at, lobId: dup.lobId, letterNo: dup.letterNo } } };
    const base = { id: "m-" + crypto.randomBytes(6).toString("hex"), at: new Date().toISOString(), mode: mode(), propId: it.propId || null, parcelId: it.parcelId || null, property: it.property || "", letterNo: it.letterNo || 1, mailKey: key,
      to: { name: to.name, line1: to.street, city: to.city, state: to.state, zip: to.zip }, override: !!(dup && override) };
    // 1) USPS address verification (Lob). Skip undeliverable.
    let v = null, vToUse = to;
    try { v = await verify(to); } catch (e) { return fail(base, "Address verification failed: " + e.message, 502); }
    const dl = (v.deliverability || "").toLowerCase(); base.deliverability = dl || "unverified";
    if (dl && !OK_DELIVERABILITY.has(dl)) { const row = { ...base, status: "skipped", reason: "Address check: " + dl.replace(/_/g, " ") }; push(row); return { status: 422, body: { skipped: true, error: row.reason, entry: row } }; }
    if (dl) { const c = v.components || {}; vToUse = { name: to.name, street: [v.primary_line, v.secondary_line].filter(Boolean).join(", ") || to.street, city: c.city || to.city, state: c.state || to.state, zip: (c.zip_code || to.zip) + (c.zip_code_plus_4 ? "-" + c.zip_code_plus_4 : "") }; }
    else base.note = "Address verification returns no data in TEST mode; it runs on live keys.";
    // 2) create the letter
    const s = settings(), f = new FormData();
    f.set("description", clip(`D4D ${it.property || ""} letter ${base.letterNo}`, 250));
    f.set("to[name]", vToUse.name); f.set("to[address_line1]", clip(vToUse.street, 64)); f.set("to[address_city]", vToUse.city); f.set("to[address_state]", vToUse.state); f.set("to[address_zip]", vToUse.zip);
    Object.entries(RETURN_ADDR).forEach(([k, val]) => f.set("from[" + k + "]", val));
    f.set("color", s.color ? "true" : "false"); f.set("double_sided", "false"); f.set("address_placement", "insert_blank_page"); f.set("mail_type", "usps_first_class"); f.set("use_type", "marketing");
    f.set("metadata[source]", "d4d"); if (it.propId) f.set("metadata[propId]", String(it.propId).slice(0, 500)); if (it.parcelId) f.set("metadata[parcel]", String(it.parcelId).slice(0, 500)); f.set("metadata[letterNo]", String(base.letterNo));
    f.set("file", new Blob([buf], { type: "application/pdf" }), "letter.pdf");
    const idem = crypto.createHash("sha256").update([key, base.letterNo, override ? Date.now() : new Date().toISOString().slice(0, 10)].join("|")).digest("hex").slice(0, 48);
    let d; try { d = await lob("POST", "/v1/letters", { form: f, headers: { "Idempotency-Key": idem } }); } catch (e) { return fail(base, e.message, e.status && e.status < 500 ? 422 : 502); }
    const row = { ...base, status: "created", lobId: d.id, previewUrl: d.url || null, expectedDelivery: d.expected_delivery_date || null, sendDate: d.send_date || null, price: d.price != null ? d.price : null, color: !!s.color, tracking: "Created", trackingAt: base.at };
    push(row); return { status: 200, body: { entry: row } };
  }
  function push(row) { const a = logAll(); a.unshift(row); logSave(a.slice(0, 5000)); }
  function fail(base, msg, status) { const row = { ...base, status: "error", reason: scrub(msg) }; push(row); return { status, body: { error: row.reason, entry: row } }; }

  // ---------- tracking ----------
  async function refresh(ids, force) {
    const a = logAll(), now = Date.now(); let changed = 0;
    for (const e of a) {
      if (e.status !== "created" || !e.lobId || (ids && !ids.includes(e.lobId))) continue;
      if (TERMINAL.test(e.tracking || "")) continue; if (!force && e.trackingAt && now - new Date(e.trackingAt).getTime() < 10 * 60000 && e.polled) continue;
      try { const d = await lob("GET", "/v1/letters/" + encodeURIComponent(e.lobId), { timeout: 15000 });
        const ev = (d.tracking_events || []).slice(-1)[0]; e.tracking = ev ? ev.name : (e.mode === "test" ? "Created (test: nothing mailed)" : "Created / in production"); e.trackingAt = new Date().toISOString(); e.polled = true; e.previewUrl = d.url || e.previewUrl; e.expectedDelivery = d.expected_delivery_date || e.expectedDelivery; changed++;
      } catch (err) { e.trackingError = scrub(err.message); }
    }
    if (changed) logSave(a); return a;
  }

  // ---------- batch preview (count, duplicates, address check) ----------
  async function preview(items) {
    const out = []; const queue = items.slice(0, 500); let i = 0;
    async function worker() { while (i < queue.length) { const it = queue[i++], to = cleanTo(it), r = { key: it.key, propId: it.propId || null, property: it.property, name: to.name || null, ok: false };
      if (to.error) { r.reason = to.error; out.push(r); continue; }
      const dup = findDup(mailKey(to), it.propId); if (dup) { r.duplicate = true; r.reason = "Mailed " + dup.at.slice(0, 10) + " (within " + DUP_DAYS + " days)"; r.lastMailedAt = dup.at; }
      if (lobKey()) { try { const v = await verify(to), dl = (v.deliverability || "").toLowerCase(); r.deliverability = dl || "unverified"; if (dl && !OK_DELIVERABILITY.has(dl)) { r.reason = "Address check: " + dl.replace(/_/g, " "); out.push(r); continue; } } catch (e) { r.reason = "Address check failed: " + e.message; out.push(r); continue; } }
      r.ok = !r.duplicate; out.push(r); } }
    await Promise.all([worker(), worker(), worker(), worker()]);
    const est = pubSettings().estCostPerLetter, sendable = out.filter(x => x.ok).length;
    return { total: queue.length, sendable, duplicates: out.filter(x => x.duplicate).length, problems: out.filter(x => !x.ok && !x.duplicate).length, estCostPerLetter: est, estTotal: est ? +(est * sendable).toFixed(2) : null, mode: mode(), items: out };
  }

  // ---------- HTTP ----------
  async function handle(req, res, u) {
    const p = u.pathname;
    if (p === "/api/mail/status" && req.method === "GET") return send(res, 200, { connected: !!lobKey(), mode: mode(), testMode: mode() === "test", adminConfigured: !!adminPw(), returnAddress: RETURN_ADDR, settings: pubSettings() });
    if (!gate(req, res)) return;
    try {
      if (p === "/api/mail/auth") return send(res, 200, { ok: true });
      if (p === "/api/mail/settings") {
        if (req.method === "POST") { const b = await readBody(req), s = settings(); if (typeof b.color === "boolean") s.color = b.color; writeJ(SET, s); }
        return send(res, 200, pubSettings());
      }
      if (p === "/api/mail/log") return send(res, 200, { mode: mode(), log: req.method === "GET" && u.searchParams.get("refresh") === "1" ? await refresh(null, false) : logAll() });
      if (p === "/api/mail/refresh" && req.method === "POST") { const b = await readBody(req); const a = await refresh(Array.isArray(b.ids) ? b.ids : null, true); return send(res, 200, { log: Array.isArray(b.ids) ? a.filter(e => b.ids.includes(e.lobId)) : a }); }
      if (p === "/api/mail/preview" && req.method === "POST") { const b = await readBody(req); return send(res, 200, await preview(Array.isArray(b.items) ? b.items : [])); }
      if (p === "/api/mail/send" && req.method === "POST") { const b = await readBody(req); const r = await sendOne(b.item || {}, !!b.override); return send(res, r.status, r.body); }
      return send(res, 404, { error: "unknown mail endpoint" });
    } catch (e) { return send(res, 500, { error: scrub(e.message) }); }
  }
  return { handle, gate, _test: { cleanTo, mailKey } };
};
