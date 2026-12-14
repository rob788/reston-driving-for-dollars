// Distress signals for Reston parcels, built ONLY from free public notices, fetched at runtime on the server.
//   Pre-foreclosure (refreshed daily; one fetch per source per refresh):
//     Samuel I. White, P.C. sales report (PDF)     https://www.siwpc.net/AutoUpload/Sales.pdf
//     Rosenberg & Associates sales table (HTML)    https://rosenberg-assoc.com/foreclosure-sales/
//     ForecloseVA Fairfax County list (cross-check) https://forecloseva.com/counties/fairfax-county/
//   Delinquent real-estate tax (refreshed weekly): TACS notice page for Fairfax County (Tax Map No. = parcel PIN, exact match)
// NOT used: publicnoticevirginia.com (its terms ban scraping).
// Scraped data lives in data-store/signals.json (gitignored; refilled on startup after a free-plan restart). Never committed.
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const DAY = 864e5, WEEK = 7 * DAY, KEEP_AFTER_SALE_DAYS = 30;
const SRC = {
  siw: { name: "Samuel I. White, P.C.", url: "https://www.siwpc.net/AutoUpload/Sales.pdf" },
  ros: { name: "Rosenberg & Associates", url: "https://rosenberg-assoc.com/foreclosure-sales/" },
  fva: { name: "ForecloseVA", url: "https://forecloseva.com/counties/fairfax-county/" },
  tacs: { name: "TACS (Fairfax County delinquent real estate tax notice)", url: "https://taxva.com/rs-tax-sales/fairfax-county-" }
};
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const HONEST_UA = "CAZA-DrivingForDollars/1.0 (public-notice reader; one fetch per source per refresh)";
const RESTON_ZIPS = new Set(["20190", "20191", "20194"]);

// ---------- address normalization ----------
const SUF = { street: "st", st: "st", avenue: "ave", ave: "ave", av: "ave", road: "rd", rd: "rd", drive: "dr", dr: "dr", court: "ct", ct: "ct", lane: "ln", ln: "ln", place: "pl", pl: "pl", square: "sq", sq: "sq", circle: "cir", cir: "cir", terrace: "ter", ter: "ter", boulevard: "blvd", blvd: "blvd", trail: "trl", trl: "trl", parkway: "pkwy", pkwy: "pkwy", highway: "hwy", hwy: "hwy", way: "way", loop: "loop", walk: "walk", path: "path", pike: "pike", run: "run", ridge: "rdg", rdg: "rdg", crescent: "cres", cres: "cres", row: "row", alley: "aly", aly: "aly" };
const DIR = { north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw" };
const UNIT_RE = /\b(?:unit|apt|apartment|ste|suite|cnd|condo|bldg|building)\b\s*:?\s*([a-z0-9-]+)\s*$/;
function parseAddr(raw) {
  let s = String(raw || "").toLowerCase().replace(/[.#]/g, " ").replace(/\s+/g, " ").trim(), unit = "";
  const parts = s.split(","); s = parts[0].trim(); const rest = parts.slice(1).join(" ").trim();
  let m = s.match(UNIT_RE); if (m) { unit = m[1]; s = s.slice(0, m.index).trim(); }
  if (!unit && rest) { m = rest.match(/(?:\b(?:unit|apt|apartment|ste|suite|cnd|condo)\b\s*:?\s*)?([a-z0-9-]+)\s*$/); if (m) unit = m[1]; }
  const toks = s.replace(/[^a-z0-9 -]/g, " ").split(" ").filter(Boolean).map(t => SUF[t] || DIR[t] || t);
  return { key: toks.join(" "), unit: unit.replace(/[^a-z0-9]/g, ""), num: toks[0] || "", streetToks: toks.slice(1) };
}
const normPin = p => String(p || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
const todayET = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const addDays = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);
const mdy = s => { const m = String(s).match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
const unesc = s => s.replace(/\\([nrtbf()\\])/g, (m, c) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[c] || c)).replace(/\\([0-7]{1,3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
const htmlText = s => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

// ---------- parsers (exported for tests) ----------
// SIW's report is a plain PDF (Flate streams, one "(text) Tj" per cell). Extract cells with their positions and rebuild rows.
function parseSiwPdf(buf) {
  const rowsOut = []; let jur = "", from = 0; const items = [];
  for (;;) {
    const a = buf.indexOf("stream", from); if (a < 0) break; let st = a + 6; if (buf[st] === 13) st++; if (buf[st] === 10) st++;
    const e = buf.indexOf("endstream", st); if (e < 0) break; from = e + 9; let txt;
    try { txt = zlib.inflateSync(buf.slice(st, e)).toString("latin1"); } catch { continue; }
    const re = /([-\d.]+)\s+([-\d.]+)\s+Td\s*\(((?:\\.|[^\\)])*)\)\s*Tj/g; let m; const page = [];
    while ((m = re.exec(txt))) page.push({ x: +m[1], y: +m[2], t: unesc(m[3]).trim() });
    if (page.length) items.push(page);
  }
  items.forEach(page => {
    const byY = new Map(); page.forEach(i => { const k = Math.round(i.y / 2); (byY.get(k) || byY.set(k, []).get(k)).push(i); });
    [...byY.entries()].sort((a, b) => b[0] - a[0]).forEach(([, cells]) => {
      cells.sort((a, b) => a.x - b.x);
      if (cells.length === 1 && cells[0].x < 40 && cells[0].t && cells[0].t !== "VA") { jur = cells[0].t; return; }
      if (cells.length >= 7 && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(cells[3].t)) rowsOut.push({ jurisdiction: jur, address: cells[0].t, city: cells[1].t, zip: cells[2].t, saleDate: mdy(cells[3].t), saleTime: cells[4].t, location: cells[5].t, fileNo: cells[6].t });
    });
  });
  return rowsOut;
}
function parseRosenberg(html) {
  const b = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>")), out = [];
  (b.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).forEach(r => {
    const c = (r.match(/<td[^>]*>[\s\S]*?<\/td>/g) || []).map(htmlText); if (c.length < 11 || !/^\d{2}-\d{2}-\d{4}$/.test(c[1])) return;
    out.push({ caseNo: c[0], saleDate: mdy(c[1]), saleTime: c[2], address: c[3], city: c[4], jurisdiction: c[5], state: c[6], zip: c[7], sold: !!c[9], cancelled: /^y/i.test(c[10]) });
  });
  return out;
}
function parseForecloseVa(html) {
  const out = []; (html.match(/<tr><td><a href="[^"]+">[\s\S]*?<\/tr>/g) || []).forEach(r => {
    const m = r.match(/<a href="([^"]+)">([^<]*)<\/a><\/td><td>([^<]*)<\/td><td><time datetime="(\d{4}-\d{2}-\d{2})">[^<]*<\/time><\/td><td>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td>/);
    if (m) out.push({ href: m[1], address: htmlText(m[2]), city: htmlText(m[3]), saleDate: m[4], saleTime: htmlText(m[5]), amount: htmlText(m[6]), trustee: htmlText(m[8]) });
  }); return out;
}
function parseTacs(html, finalUrl) {
  const txt = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ""), out = [];
  const nd = txt.match(/On\s+([A-Z][a-z]+ \d{1,2}, \d{4}),? or as soon thereafter/); const noticeDate = nd ? new Date(nd[1] + " 12:00 UTC").toISOString().slice(0, 10) : null;
  (txt.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).forEach(r => { const t = htmlText(r.replace(/<br\s*\/?>/g, " | ")); const m = t.match(/Tax Map No\.\s*([0-9A-Za-z-]+)/); if (!m) return;
    const acct = (t.match(/Account No\.\s*(\d+)/) || [])[1] || null, desc = (t.match(/TACS No\.\s*\d+\s*\|?\s*(.*)$/) || [])[1] || t;
    const dist = (desc.match(/^([A-Za-z ]+ District);\s*(.*)$/) || []);
    const amt = (t.match(/\$\s?[\d,]+(?:\.\d\d)?/) || [])[0] || null;
    out.push({ taxMap: m[1], pin: normPin(m[1]), account: acct, address: (dist[2] || desc).split(";")[0].trim(), district: dist[1] || null, noticeDate, amount: amt, link: finalUrl }); });
  return out;
}

module.exports = function init({ STORE, homes, condos, ags }) {
  const FILE = path.join(STORE, "signals.json");
  const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJ = (f, o) => { fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); };
  const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  let DB = readJ(FILE, null) || { pre: null, tax: null, mar: {}, sources: {} }; let busy = null;

  // ---------- indexes over the app's parcels ----------
  const homeByKey = new Map(), homeByPin = new Map(), condoByKey = new Map(), condoByPin = new Map();
  homes.forEach(h => { const k = parseAddr(h.a); (homeByKey.get(k.key) || homeByKey.set(k.key, []).get(k.key)).push({ h, unit: parseAddr(h.a.replace(/^(.*?)\s+cnd\s+/i, "$1, unit ")).unit }); homeByPin.set(normPin(h.pin), h); });
  condos.forEach(c => { const k = parseAddr(c.a); (condoByKey.get(k.key) || condoByKey.set(k.key, []).get(k.key)).push(c); (c.pins || []).forEach(p => condoByPin.set(normPin(p), c)); });
  const isRestonish = e => /reston/i.test(e.city || "") || RESTON_ZIPS.has(String(e.zip || ""));

  async function getText(url, opt = {}) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
    try { const r = await fetch(url, { signal: ac.signal, redirect: opt.redirect || "follow", headers: { "User-Agent": opt.ua || HONEST_UA, Accept: opt.accept || "*/*", "Accept-Language": "en-US,en;q=0.9" } });
      if (opt.binary) { if (!r.ok) throw new Error("HTTP " + r.status); return { buf: Buffer.from(await r.arrayBuffer()), url: r.url }; }
      return { status: r.status, text: await r.text(), url: r.url, location: r.headers.get("location") }; } finally { clearTimeout(t); }
  }

  // ---------- refresh ----------
  async function refreshPre() {
    const status = {}, got = {};
    const tryOne = async (k, fn) => { try { got[k] = await fn(); status[k] = { ok: true, at: new Date().toISOString(), count: got[k].length }; } catch (e) { status[k] = { ok: false, at: new Date().toISOString(), error: String(e.message || e).slice(0, 200), count: 0 }; } };
    await Promise.all([
      tryOne("siw", async () => { const r = await getText(SRC.siw.url, { binary: true }); return parseSiwPdf(r.buf).filter(x => /fairfax/i.test(x.jurisdiction) || RESTON_ZIPS.has(x.zip)); }),
      tryOne("ros", async () => { const r = await getText(SRC.ros.url, { ua: BROWSER_UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }); if (r.status !== 200) throw new Error("HTTP " + r.status); const rows = parseRosenberg(r.text); if (!rows.length) throw new Error("no rows parsed (page layout changed?)"); return rows.filter(x => /^fairfax$/i.test(x.jurisdiction) || RESTON_ZIPS.has(x.zip)); }),
      tryOne("fva", async () => { const r = await getText(SRC.fva.url); if (r.status !== 200) throw new Error("HTTP " + r.status); const rows = parseForecloseVa(r.text); if (!rows.length) throw new Error("no rows parsed (page layout changed?)"); return rows; })
    ]);
    const old = (DB.pre && DB.pre.raw) || {}; const raw = {}; ["siw", "ros", "fva"].forEach(k => { raw[k] = status[k].ok ? got[k] : (old[k] || []); if (!status[k].ok && old[k]) status[k].usingPrevious = true; });
    DB.pre = { at: new Date().toISOString(), raw }; DB.sources = { ...DB.sources, ...status };
  }
  async function refreshTax() {
    try {
      let r = await getText(SRC.tacs.url, { redirect: "manual" });
      if (r.status >= 300 && r.status < 400 && r.location) { await new Promise(ok => setTimeout(ok, 10500)); r = await getText(new URL(r.location, SRC.tacs.url).href); } // robots crawl-delay: 10s
      if (r.status !== 200) throw new Error("HTTP " + r.status);
      const rows = parseTacs(r.text, r.url); if (!rows.length) throw new Error("no parcels parsed (page layout changed?)");
      DB.tax = { at: new Date().toISOString(), rows, url: r.url }; DB.sources.tacs = { ok: true, at: DB.tax.at, count: rows.length, url: r.url };
    } catch (e) { DB.sources.tacs = { ok: false, at: new Date().toISOString(), error: String(e.message || e).slice(0, 200), count: 0, usingPrevious: !!DB.tax }; }
  }
  function refresh(which) {
    if (busy) return busy;
    busy = (async () => {
      if (which !== "tax") await refreshPre(); if (which !== "pre") await refreshTax();
      await resolveMisses(); DB.matchedAt = new Date().toISOString(); writeJ(FILE, DB);
    })().catch(e => console.error("signals refresh failed:", e.message)).finally(() => { busy = null; });
    return busy;
  }
  const stale = () => ({ pre: !DB.pre || Date.now() - Date.parse(DB.pre.at) > DAY, tax: !DB.tax || Date.now() - Date.parse(DB.tax.at) > WEEK });
  function tick() { const s = stale(); if (s.pre || s.tax) refresh(s.pre && s.tax ? undefined : s.pre ? "pre" : "tax"); }
  setTimeout(tick, 4000).unref(); setInterval(tick, 6 * 3600e3).unref();

  // ---------- matching ----------
  async function marLookup(addr) { // county Master Address Repository: address -> parcel PIN (only for Reston-area notices the local index missed)
    const p = parseAddr(addr.address), key = p.key; if (DB.mar[key + "|" + p.unit] !== undefined && Date.now() - DB.mar[key + "|" + p.unit].at < WEEK) return DB.mar[key + "|" + p.unit].pins;
    const name = p.streetToks.filter((t, i) => !(i === p.streetToks.length - 1 && Object.values(SUF).includes(t))).join(" ").toUpperCase().replace(/'/g, "''");
    let pins = []; if (p.num && name) { try { const rs = await ags("Master_Address_Repository", { where: `STREET_NUM='${p.num.toUpperCase()}' AND STREET_NAME LIKE '${name}%' AND ADDRESS_STATUS='Current'`, outFields: "PARCEL_PIN,UNIT_NUMBER,ZIP" });
      const exact = p.unit ? rs.filter(r => String(r.UNIT_NUMBER || "").toLowerCase().replace(/[^a-z0-9]/g, "") === p.unit) : []; pins = [...new Set((exact.length ? exact : rs).map(r => r.PARCEL_PIN).filter(Boolean))]; } catch { return null; } }
    DB.mar[key + "|" + p.unit] = { at: Date.now(), pins }; return pins;
  }
  function locate(e) { // -> { home } | { condo, unit } | null, using only the local index
    const p = parseAddr(e.address); let c = homeByKey.get(p.key);
    if (c && e.zip) c = c.filter(x => x.h.z === String(e.zip)); 
    if (c && c.length) { if (c.length === 1) return { home: c[0].h, how: "address" }; const u = c.filter(x => x.unit && x.unit === p.unit); if (u.length === 1) return { home: u[0].h, how: "address+unit" }; }
    const cc = condoByKey.get(p.key); if (cc && cc.length === 1) return { condo: cc[0], unit: p.unit ? p.unit.toUpperCase() : null, how: "condo building address" };
    return null;
  }
  async function resolveMisses() { // fill DB.mar for Reston-area pre-foreclosure notices the local index could not place
    const all = rawPre(); for (const e of all) { if (!isRestonish(e) || locate(e)) continue; await marLookup(e); }
  }
  function rawPre() { // merge the three sources into one entry per (address, sale date)
    const raw = (DB.pre && DB.pre.raw) || {}, map = new Map();
    const add = (src, e, extra) => { const p = parseAddr(e.address), k = p.key + "|" + p.unit + "|" + e.saleDate, cur = map.get(k) || { address: e.address, city: e.city, zip: e.zip || "", saleDate: e.saleDate, saleTime: e.saleTime || "", firms: [], sources: [], cancelled: false, sold: false, fileNo: null };
      if (!cur.zip && e.zip) cur.zip = e.zip; if (!cur.saleTime && e.saleTime) cur.saleTime = e.saleTime; if (extra.firm && !cur.firms.includes(extra.firm)) cur.firms.push(extra.firm);
      if (!cur.sources.some(s => s.url === extra.url)) cur.sources.push({ name: SRC[src].name, url: extra.url }); if (extra.cancelled) cur.cancelled = true; if (extra.sold) cur.sold = true; if (extra.fileNo) cur.fileNo = extra.fileNo; map.set(k, cur); };
    (raw.siw || []).forEach(e => add("siw", e, { firm: SRC.siw.name, url: SRC.siw.url, fileNo: e.fileNo }));
    (raw.ros || []).forEach(e => add("ros", e, { firm: SRC.ros.name, url: SRC.ros.url, cancelled: e.cancelled, sold: e.sold, fileNo: e.caseNo }));
    (raw.fva || []).forEach(e => add("fva", e, { firm: e.trustee, url: new URL(e.href, "https://forecloseva.com").href }));
    return [...map.values()];
  }
  function compute() {
    const today = todayET(), matched = [], unmatched = [], byPin = {}, byCondo = {};
    const put = (m) => { matched.push(m); if (m.pin) (byPin[m.pin] = byPin[m.pin] || []).push(m); if (m.condoId) (byCondo[m.condoId] = byCondo[m.condoId] || []).push(m); };
    rawPre().forEach(e => {
      const cutoff = addDays(today, -KEEP_AFTER_SALE_DAYS); if (!e.saleDate || e.saleDate < cutoff) return; // drop 30 days after the sale date
      const state = e.cancelled ? "cancelled" : e.sold ? "sold" : e.saleDate < today ? "sale passed" : "scheduled";
      const base = { type: "preforeclosure", address: e.address, city: e.city, zip: e.zip, saleDate: e.saleDate, saleTime: e.saleTime, state, firm: e.firms.join(" / ") || null, firms: e.firms, sources: e.sources, fileNo: e.fileNo, multiSource: e.sources.length };
      let loc = locate(e), how = loc && loc.how;
      if (!loc && isRestonish(e)) { const pins = (DB.mar[parseAddr(e.address).key + "|" + parseAddr(e.address).unit] || {}).pins || []; for (const pn of pins) { const n = normPin(pn); if (homeByPin.has(n)) { loc = { home: homeByPin.get(n) }; how = "county address record"; break; } if (condoByPin.has(n)) { loc = { condo: condoByPin.get(n), unit: parseAddr(e.address).unit.toUpperCase() || null }; how = "county address record"; break; } } }
      if (loc && loc.home) put({ ...base, pin: loc.home.pin, homeId: loc.home.id, homeAddress: loc.home.a, matchedBy: how });
      else if (loc && loc.condo) put({ ...base, condoId: loc.condo.id, condoName: loc.condo.name, unit: loc.unit, matchedBy: how });
      else if (isRestonish(e)) unmatched.push({ ...base, reason: "no Reston SFH/townhome or condo parcel matched this address" });
    });
    ((DB.tax && DB.tax.rows) || []).forEach(t => {
      const h = homeByPin.get(t.pin), c = !h && condoByPin.get(t.pin);
      const base = { type: "delinquent", address: t.address, noticeDate: t.noticeDate, amount: t.amount, state: "noticed", taxMap: t.taxMap, sources: [{ name: SRC.tacs.name, url: t.link || SRC.tacs.url }] };
      if (h) put({ ...base, pin: h.pin, homeId: h.id, homeAddress: h.a, matchedBy: "tax map no. = parcel PIN" });
      else if (c) put({ ...base, condoId: c.id, condoName: c.name, unit: (t.address.match(/(?:Apt\.?|Unit|Suite)\s*([\w-]+)/i) || [])[1] || null, matchedBy: "tax map no. = parcel PIN" });
      else if (/reston/i.test(t.address)) unmatched.push({ ...base, reason: "Reston address, but this Tax Map No. is not an SFH/townhome/condo parcel in the app" });
    });
    const cnt = ty => ({ matched: matched.filter(m => m.type === ty).length, unmatchedReston: unmatched.filter(m => m.type === ty).length });
    const raw = (DB.pre && DB.pre.raw) || {};
    return { asOf: DB.matchedAt || null, preAt: DB.pre && DB.pre.at, taxAt: DB.tax && DB.tax.at, today, sources: DB.sources, links: SRC,
      counts: { preforeclosure: { ...cnt("preforeclosure"), countyNotices: rawPre().length }, delinquent: { ...cnt("delinquent"), countyNotices: ((DB.tax && DB.tax.rows) || []).length } },
      homes: byPin, condos: byCondo, matched, unmatched, rawCounts: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.length])) };
  }
  async function handle(req, res, u, gate) {
    if (u.pathname === "/api/signals" && req.method === "GET") { const s = stale(); if ((s.pre || s.tax) && !busy && !DB.pre) await refresh(); return send(res, 200, compute()); }
    if (u.pathname === "/api/signals/refresh" && req.method === "POST") { if (!gate(req, res)) return; await refresh(); return send(res, 200, compute()); }
    return send(res, 404, { error: "unknown signals endpoint" });
  }
  return { handle, compute, refresh, resolveForTest: resolveMisses, _test: { parseAddr, parseSiwPdf, parseRosenberg, parseForecloseVa, parseTacs, normPin, locate, _db: () => DB, _setDb: d => { DB = d; } } };
};
module.exports.parsers = { parseAddr, parseSiwPdf, parseRosenberg, parseForecloseVa, parseTacs, normPin };
