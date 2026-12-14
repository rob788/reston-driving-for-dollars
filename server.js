// Driving for Dollars: tiny local server (no dependencies).
//   node server.js        -> http://localhost:8080
// Serves the app and keeps paid API keys OFF the phone.
// Keys go in .env (copy .env.example). With no keys, every paid
// feature reports "not connected" and nothing is sent or bought.
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "public");
// --- load .env ---
try { fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n").forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }); } catch {}
const E = process.env, PORT = +E.PORT || 8080;
const LOB = E.LOB_API_KEY || "", LOB_TEST = LOB.startsWith("test_"), MAIL_LIVE = E.MAIL_LIVE === "true";
const BATCH = E.BATCHDATA_API_KEY || "", BRIDGE = E.BRIDGE_ZESTIMATE_TOKEN || "";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".ttf": "font/ttf", ".webmanifest": "application/manifest+json" };

function send(res, code, obj) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); }
function body(req) { return new Promise(r => { let b = ""; req.on("data", c => b += c); req.on("end", () => { try { r(JSON.parse(b || "{}")); } catch { r({}); } }); }); }
function splitCityLine(s) { const m = (s || "").match(/^(.*?),?\s+([A-Z]{2})\s+(\d{5})(-\d{4})?$/i); return m ? { city: m[1].replace(/,$/, ""), state: m[2].toUpperCase(), zip: m[3] } : null; }
const escH = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

async function lobLetter(e, from) {
  const city = splitCityLine(e.to.addressLines[1]); const fcity = splitCityLine(from.cityStateZip);
  if (!city) return { status: "error", error: "could not parse recipient city/state/zip" };
  if (!fcity) return { status: "error", error: "set sender address in config.js" };
  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    description: `D4D letter ${e.letterNo} - ${e.property}`.slice(0, 255),
    to: { name: e.to.name, address_line1: e.to.addressLines[0], address_city: city.city, address_state: city.state, address_zip: city.zip },
    from: { name: from.name, company: from.company, address_line1: from.addressLine1, address_city: fcity.city, address_state: fcity.state, address_zip: fcity.zip },
    file: `<html><body style="font-family:Georgia;font-size:12pt;padding:1in 0.75in 0 0.75in;white-space:pre-wrap">${escH(e.html)}</body></html>`,
    color: false, use_type: "marketing", address_placement: "top_first_page",
    ...(e.sendDate > today ? { send_date: e.sendDate } : {})
  };
  const r = await fetch("https://api.lob.com/v1/letters", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + Buffer.from(LOB + ":").toString("base64") }, body: JSON.stringify(payload) });
  const d = await r.json();
  if (!r.ok) return { status: "error", error: (d.error && d.error.message) || r.status };
  return { status: LOB_TEST ? "test" : "scheduled", provider: "Lob", providerId: d.id, expectedDelivery: d.expected_delivery_date };
}

// ================= Reston drive tracking =================
const COV = require("./public/coverage.js");
const DATA = path.join(ROOT, "data"), STORE = path.join(__dirname, "data-store"), SDIR = path.join(STORE, "sessions");
fs.mkdirSync(SDIR, { recursive: true });
const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJ = (f, o) => { fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); };
const R_META = readJ(path.join(DATA, "reston-meta.json"), null), R_STREETS = readJ(path.join(DATA, "reston-streets.json"), []),
      R_HOMES = readJ(path.join(DATA, "reston-homes.json"), []), R_CONDOS = readJ(path.join(DATA, "reston-condos.json"), []);
const R_INDEX = COV.buildIndex(R_STREETS), SEG = new Map(R_STREETS.map(s => [s.id, s]));
const PARCEL = require("./parcel.js")({ STORE, homes: R_HOMES, condos: R_CONDOS });
const sessions = new Map(); // id -> {meta, points, tracker}
fs.readdirSync(SDIR).filter(f => f.endsWith(".json")).forEach(f => { const s = readJ(path.join(SDIR, f)); if (s && s.id) loadSession(s); });
function loadSession(s) { const tr = COV.Tracker(R_INDEX); (s.points || []).forEach(p => tr.add(p[0], p[1], p[2], p[3])); s.verified = tr.state.done; sessions.set(s.id, { s, tr }); return sessions.get(s.id); }
function saveSession(x) { x.s.verified = x.tr.state.done; writeJ(path.join(SDIR, x.s.id.replace(/[^\w-]/g, "") + ".json"), x.s); }
function summary(s) { const segs = Object.keys(s.verified || {}); const miles = segs.reduce((t, id) => t + (SEG.get(id) ? SEG.get(id).len : 0), 0) / 1609.34;
  let dist = 0; for (let i = 1; i < (s.points || []).length; i++) { const d = COV.haversine(s.points[i - 1], s.points[i]); if (d < 300) dist += d; }
  return { id: s.id, driver: s.driver, zone: s.zone, sim: !!s.sim, status: s.status, startedAt: s.startedAt, endedAt: s.endedAt, activeMs: s.activeMs || null,
    points: (s.points || []).length, distanceMi: +(dist / 1609.34).toFixed(2), segmentsVerified: segs.length, streetMilesVerified: +miles.toFixed(2), flags: (s.flags || []).length }; }
function flagsAll() { return readJ(path.join(STORE, "flags.json"), []); }
async function reston(req, res, u) {
  const p = u.pathname, includeSim = u.searchParams.get("sim") === "1";
  if (p === "/api/reston/meta") return send(res, 200, R_META);
  if (p === "/api/reston/streets") { const z = u.searchParams.get("zone"); return send(res, 200, z ? R_STREETS.filter(s => s.zone === z) : R_STREETS); }
  if (p === "/api/reston/homes") { const z = u.searchParams.get("zone"), t = u.searchParams.get("type"); return send(res, 200, R_HOMES.filter(h => (!z || h.zone === z) && (!t || h.t === t.toUpperCase()[0]))); }
  if (p === "/api/reston/condos") return send(res, 200, R_CONDOS);
  if (p === "/api/reston/recent-sales") { const r = await PARCEL.recent(); return send(res, r.status, r.body); }
  if (p === "/api/sessions" && req.method === "POST") {
    const b = await body(req); if (!b.id) return send(res, 400, { error: "id required" });
    const x = sessions.get(b.id) || loadSession({ id: b.id, points: [], flags: [] });
    ["driver", "zone", "sim", "status", "startedAt", "endedAt", "activeMs", "device"].forEach(k => { if (b[k] !== undefined) x.s[k] = b[k]; });
    saveSession(x); return send(res, 200, summary(x.s));
  }
  let m = p.match(/^\/api\/sessions\/([\w-]+)\/points$/);
  if (m && req.method === "POST") {
    const b = await body(req); const x = sessions.get(m[1]) || loadSession({ id: m[1], points: [], flags: [] });
    const newly = []; const have = new Set(x.s.points.map(q => q[2]));
    (b.points || []).filter(q => Array.isArray(q) && q.length >= 3 && !have.has(q[2])).sort((a, c) => a[2] - c[2]).forEach(q => { x.s.points.push(q); newly.push(...x.tr.add(q[0], q[1], q[2], q[3])); });
    saveSession(x); return send(res, 200, { accepted: (b.points || []).length, verifiedNow: newly, verifiedTotal: Object.keys(x.tr.state.done).length });
  }
  m = p.match(/^\/api\/sessions\/([\w-]+)$/);
  if (m && req.method === "GET") { const x = sessions.get(m[1]); return x ? send(res, 200, { ...summary(x.s), track: x.s.points, verified: x.s.verified, flagsList: x.s.flags }) : send(res, 404, { error: "not found" }); }
  if (p === "/api/sessions") return send(res, 200, [...sessions.values()].map(x => summary(x.s)).filter(s => includeSim || !s.sim).sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || "")));
  if (p === "/api/coverage") {
    const out = {}; [...sessions.values()].filter(x => includeSim || !x.s.sim).forEach(x => Object.entries(x.s.verified || {}).forEach(([id, t]) => { if (!out[id] || out[id].t > t) out[id] = { t, driver: x.s.driver, session: x.s.id, sim: !!x.s.sim }; }));
    const miles = Object.keys(out).reduce((t, id) => t + (SEG.get(id) ? SEG.get(id).len : 0), 0) / 1609.34;
    return send(res, 200, { segments: out, driven: Object.keys(out).length, total: R_STREETS.length, drivenMiles: +miles.toFixed(2), totalMiles: R_META && R_META.counts.residentialMiles, method: "server-verified from raw GPS breadcrumbs (coverage.js)" });
  }
  if (p === "/api/flags" && req.method === "POST") { const b = await body(req); const all = flagsAll().filter(f => f.id !== b.id); all.push({ ...b, receivedAt: new Date().toISOString() }); writeJ(path.join(STORE, "flags.json"), all);
    if (b.sessionId && sessions.get(b.sessionId)) { const x = sessions.get(b.sessionId); x.s.flags = [...new Set([...(x.s.flags || []), b.id])]; saveSession(x); } return send(res, 200, { ok: true, total: all.length }); }
  if (p === "/api/flags") return send(res, 200, flagsAll().filter(f => includeSim || !f.sim));
  if (p === "/api/assignments" && req.method === "POST") { const b = await body(req); const a = readJ(path.join(STORE, "assignments.json"), {}); a[b.zone] = b.driver || ""; writeJ(path.join(STORE, "assignments.json"), a); return send(res, 200, a); }
  if (p === "/api/assignments") return send(res, 200, readJ(path.join(STORE, "assignments.json"), {}));
  if (p === "/api/sim" && req.method === "DELETE") { let n = 0; [...sessions.values()].filter(x => x.s.sim).forEach(x => { sessions.delete(x.s.id); try { fs.unlinkSync(path.join(SDIR, x.s.id + ".json")); } catch {} n++; });
    writeJ(path.join(STORE, "flags.json"), flagsAll().filter(f => !f.sim)); return send(res, 200, { removedSessions: n }); }
  return send(res, 404, { error: "unknown endpoint" });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname === "/api/status") return send(res, 200, { mail: LOB ? "Lob" : null, mailLive: !!(LOB && !LOB_TEST && MAIL_LIVE), skiptrace: BATCH ? "BatchData" : null, value: BRIDGE ? "Zillow Zestimate (via Bridge)" : null });

    if (u.pathname === "/api/mail" && req.method === "POST") {
      const { entries = [], from = {} } = await body(req);
      if (!LOB) return send(res, 200, { results: entries.map(() => ({ status: "queued-local" })) });
      if (!LOB_TEST && !MAIL_LIVE) return send(res, 200, { results: entries.map(() => ({ status: "queued-local", note: "live Lob key present but MAIL_LIVE is not true" })) });
      const results = []; for (const e of entries) results.push(await lobLetter(e, from).catch(err => ({ status: "error", error: String(err) })));
      return send(res, 200, { results });
    }

    if (u.pathname === "/api/skiptrace" && req.method === "POST") {
      if (!BATCH) return send(res, 501, { error: "No skip-trace key configured (BATCHDATA_API_KEY)." });
      const { address } = await body(req);
      const [street, ...rest] = String(address).split(","); const c = splitCityLine(rest.join(",").trim()) || {};
      // NOTE: BatchData request/response shape — verify against your account's API docs before relying on it.
      const r = await fetch("https://api.batchdata.com/api/v1/property/skip-trace", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + BATCH },
        body: JSON.stringify({ requests: [{ propertyAddress: { street: street.trim(), city: c.city, state: c.state, zip: c.zip } }] }) });
      const d = await r.json(); if (!r.ok) return send(res, r.status, { error: JSON.stringify(d).slice(0, 300) });
      const persons = (((d.results || {}).persons) || []);
      return send(res, 200, { people: persons.map(p => ({ name: [p.name && p.name.first, p.name && p.name.last].filter(Boolean).join(" ") || "Unknown", phones: (p.phoneNumbers || []).map(x => x.number + (x.type ? " (" + x.type + ")" : "") + (x.dnc ? " DNC" : "")) })) });
    }

    if (u.pathname === "/api/value") {
      if (!BRIDGE) return send(res, 501, { error: "No AVM key configured (BRIDGE_ZESTIMATE_TOKEN)." });
      const r = await fetch(`https://api.bridgedataoutput.com/api/v2/zestimates_v2/zestimates?access_token=${encodeURIComponent(BRIDGE)}&address=${encodeURIComponent('"' + u.searchParams.get("address") + '"')}`);
      const d = await r.json(); const z = (d.bundle || [])[0];
      return send(res, r.ok ? 200 : r.status, z ? { value: z.zestimate, source: "Zillow Zestimate via Bridge (display only)" } : { error: "no Zestimate found" });
    }

    // ---------- county tax record (live per-parcel lookup, 24h server cache) ----------
    let pm = u.pathname.match(/^\/api\/parcel\/(.+)$/); if (pm) { const r = await PARCEL.parcel(pm[1]); return send(res, r.status, r.body); }
    pm = u.pathname.match(/^\/api\/condo\/([\w-]+)$/); if (pm) { const r = await PARCEL.condo(pm[1]); return send(res, r.status, r.body); }

    // ---------- Reston coverage API ----------
    if (u.pathname.startsWith("/api/reston/") || u.pathname.startsWith("/api/sessions") || u.pathname.startsWith("/api/coverage") || u.pathname.startsWith("/api/flags") || u.pathname.startsWith("/api/assignments") || u.pathname === "/api/sim") return reston(req, res, u);

    // static files
    let p = path.normalize(path.join(ROOT, u.pathname === "/" ? "index.html" : decodeURIComponent(u.pathname)));
    if (!p.startsWith(ROOT)) return send(res, 403, { error: "forbidden" });
    fs.readFile(p, (err, data) => { if (err) { res.writeHead(404); return res.end("not found"); } res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" }); res.end(data); });
  } catch (err) { send(res, 500, { error: String(err) }); }
});
server.listen(PORT, "0.0.0.0", () => { console.log(`Reston data: ${R_META ? JSON.stringify(R_META.counts) : "MISSING (run node scripts/build-reston-data.js)"} | sessions on file: ${sessions.size}`); console.log(`Driving for Dollars running: http://localhost:${PORT}  | mail: ${LOB ? (LOB_TEST ? "Lob TEST" : MAIL_LIVE ? "Lob LIVE" : "Lob key present, MAIL_LIVE off") : "not connected"} | skip trace: ${BATCH ? "BatchData" : "not connected"} | AVM: ${BRIDGE ? "Bridge" : "not connected"}`); });
