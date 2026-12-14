// Tax-record lookups for the Reston app. SERVER-SIDE ONLY, fetched at runtime, never committed.
// Sources (all free + public, no MLS):
//   1. Fairfax County open data (ArcGIS FeatureServer, "Tax Administration Real Estate *"): assessed values,
//      dwelling facts, land, bulk sales. County publishes these weekly.
//   2. Fairfax County iCARE public record page (icare.fairfaxcounty.gov): owner, co-owners, mailing address,
//      sale history with buyer/seller. County refreshes it daily; Va. Code 58.1-3122.2 authorizes public display.
// Per-parcel results are cached ~24h in data-store/parcel-cache/ (gitignored).
const fs = require("fs"), path = require("path");
const AGS = "https://services1.arcgis.com/ioennV6PpG5Xodq0/ArcGIS/rest/services/";
const ICARE = "https://icare.fairfaxcounty.gov/ffxcare/datalets/datalet.aspx?UseSearch=no&mode=";
const UA = "CAZA-DrivingForDollars/1.0 (+rob@thecazagroup.com; on-demand single-parcel lookups, cached 24h)";
const DAY = 864e5, WEEK = 7 * DAY;

module.exports = function init({ STORE, homes, condos }) {
  const CACHE = path.join(STORE, "parcel-cache"); fs.mkdirSync(CACHE, { recursive: true });
  const homeByPin = new Map(homes.map(h => [h.pin, h])), homeById = new Map(homes.map(h => [h.id, h]));
  const condoById = new Map(condos.map(c => [c.id, c])), condoPins = new Set(condos.flatMap(c => c.pins || []));
  const memo = new Map(), inflight = new Map();
  const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJ = (f, o) => { try { fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); } catch {} };
  const fkey = k => k.replace(/[^\w-]/g, "_");
  async function cached(key, ttl, fn) {
    const f = path.join(CACHE, fkey(key) + ".json"); let c = memo.get(key) || readJ(f, null);
    if (c && Date.now() - c.at < (c.v && c.v.partial ? 5 * 6e4 : ttl)) { memo.set(key, c); return { ...c.v, cached: true, cachedAt: new Date(c.at).toISOString() }; }
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => { try { const v = await fn(); c = { at: Date.now(), v }; if (v.ok !== false) { memo.set(key, c); writeJ(f, c); } return { ...v, cached: false, cachedAt: new Date(c.at).toISOString() }; } finally { inflight.delete(key); } })();
    inflight.set(key, p); return p;
  }
  async function getT(url, opt = {}, ms = 15000) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { return await fetch(url, { ...opt, signal: ac.signal, headers: { "User-Agent": UA, ...(opt.headers || {}) } }); } finally { clearTimeout(t); } }
  async function ags(service, params, n = 0) { try { return await ags1(service, params); } catch (e) { if (n < 2) { await new Promise(r => setTimeout(r, 400 * (n + 1))); return ags(service, params, n + 1); } throw e; } }
  async function ags1(service, params) {
    const r = await getT(AGS + service + "/FeatureServer/0/query", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ f: "json", returnGeometry: "false", ...params }) });
    const d = await r.json(); if (d.error) throw new Error(service + ": " + (d.error.message || "error")); return d.features.map(f => f.attributes);
  }
  const q = p => "'" + p.replace(/'/g, "''") + "'";

  // ---- iCARE (single concurrent-limited fetch w/ tiny queue) ----
  let running = 0; const waiters = [];
  async function slot() { if (running >= 3) await new Promise(r => waiters.push(r)); running++; }
  function release() { running--; const w = waiters.shift(); if (w) w(); }
  async function icare(mode, pin) {
    await slot(); try {
      const r = await getT(ICARE + mode + "&pin=" + encodeURIComponent(pin));
      if (!r.ok) throw new Error("iCARE HTTP " + r.status);
      return await r.text();
    } finally { release(); }
  }
  const dec = (s, keep) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(keep ? /[\r\n\t]+/g : /\s+/g, " ").trim();
  function rows(html, keep) { const out = []; html.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (m, inner) => { if (/<tr/i.test(inner)) return m; const cells = []; inner.replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi, (mm, c) => { cells.push(dec(c, keep)); return mm; }); if (cells.length) out.push(cells); return m; }); return out; }
  const val = (rs, label) => { const r = rs.find(x => x[0] === label); return r ? (r[1] || "").trim() : ""; };
  const normAddr = s => (s || "").toUpperCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
  const UP = new Set(["PO", "NE", "NW", "SE", "SW", "LLC", "LP", "II", "III", "IV", "USA", "VA", "DC", "MD", "NY", "NJ", "PA", "NC", "CA", "TX", "FL"]);
  const tc = s => (s || "").toLowerCase().replace(/[^\s]+/g, w => { const u = w.toUpperCase(); if (UP.has(u)) return u; if (/\d/.test(w) && /^\d+(st|nd|rd|th)$/.test(w)) return w; if (/\d/.test(w) && w.length <= 5) return u; return w.replace(/(^|[-'])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/^mc([a-z])/, (m, c) => "Mc" + c.toUpperCase()); });
  const ENTITY = /\b(LLC|L L C|INC|CORP|CO|LP|LLP|LTD|TRUST|TRUSTEES?|BANK|ASSOCIATION|ASSOC|ASSOCIATES|HOLDINGS|PROPERTIES|INVESTMENTS?|ESTATE|COUNTY|CITY|CHURCH|PARTNERS|PARTNERSHIP|FUND|HOMES|REALTY|VENTURES?|GROUP|FOUNDATION|CONDOMINIUM|HOA|COMPANY|DEVELOPMENT)\b/;
  // County records list people as "LAST FIRST MIDDLE"; turn that into "First Middle Last" for letters.
  function naturalName(raw) {
    raw = (raw || "").replace(/,\s*$/, "").replace(/\s+/g, " ").trim(); if (!raw) return "";
    if (ENTITY.test(raw.toUpperCase())) return tc(raw);
    let trustee = false, r = raw.replace(/\s+(TR|TRS|TRUSTEE|TRUSTEES)\s*$/i, () => { trustee = true; return ""; });
    const parts = r.split(/\s*&\s*|\s+AND\s+/i).map(x => x.trim().split(" ").filter(Boolean)).filter(a => a.length);
    if (!parts.length) return tc(raw);
    const last = parts[0][0], nm = parts.map((a, i) => i === 0 ? a.slice(1).concat([last]) : (a.length === 1 ? [a[0], last] : a.slice(1).concat([a[0]]))).map(a => tc(a.join(" ")));
    return nm.join(" & ") + (trustee ? ", Trustee" : "");
  }
  // "Dear Christopher & Kathryn," style greeting for people; null for companies/trusts/withheld (letter falls back to "Neighbor").
  function salutationOf(rawNames) {
    if (!rawNames.length || rawNames.some(n => ENTITY.test(n.toUpperCase()))) return null;
    const firsts = [];
    rawNames.forEach(n => naturalName(n).replace(/,\s*Trustee$/, "").split(" & ").forEach(x => { const t = x.split(" ").filter(Boolean), f = t.find(w => w.replace(/\./g, "").length > 1); if (f && !firsts.includes(f)) firsts.push(f); }));
    return firsts.length ? firsts.slice(0, 2).join(" & ") : null;
  }
  function addrParts(raw) { // iCARE separates street and city with a run of spaces
    raw = (raw || "").replace(/[\r\n\t]+/g, " ").trim(); if (!raw) return null;
    const m = raw.split(/\s{2,}/); let street = "", rest = raw;
    if (m.length >= 2) { street = m[0].trim(); rest = m.slice(1).join(" ").trim(); }
    const t = rest.match(/^(.*?)\s+([A-Z]{2})\s+(\d{5})(?:\s+(\d{4}))?$/);
    let guess = false;
    if (!street && t) { const w = t[1].split(" "), n = w.length > 2 && /^(LITTLE|NEW|SAN|LOS|LAS|FORT|FT|ST|SAINT|MOUNT|MT|PORT|EL|LA|WEST|EAST|NORTH|SOUTH|SALT|LAKE|PALM|VIRGINIA|CHEVY|SILVER|COLORADO|KANSAS|OKLAHOMA|OVERLAND|FALLS|GREAT|HIGH|BOCA|DES|CORAL|PEACHTREE|WINSTON|STATEN|LONG|BATON|GRAND|SPRING|SIOUX|WILKES|WALNUT|OAK|PANAMA|COSTA|HUNTING|HUNTINGTON|SIMI|ALTAMONTE)$/.test(w[w.length - 2]) ? 2 : 1; street = w.slice(0, -n).join(" "); t[1] = w.slice(-n).join(" "); guess = true; }
    if (!t) return { street: tc(street || raw), city: "", state: "", zip: "", zip4: "", line: tc(raw), key: key(street || raw) };
    const o = { street: tc(street), city: tc(t[1]), state: t[2], zip: t[3], zip4: t[4] || "", guessedSplit: guess };
    o.line = [o.street, o.city, o.state + " " + o.zip].filter(Boolean).join(", "); o.key = key(street); return o;
  }
  const key = s => (s || "").toUpperCase().replace(/[.,#]/g, " ").replace(/\b(UNIT|APT|STE|SUITE)\b\s*\S+/g, " ").split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
  function parseProfile(html) {
    if (!/Property Location/.test(html)) return null;
    const rs = rows(html), rk = rows(html, true); const owner = val(rs, "Name").replace(/,\s*$/, ""), mail = addrParts(val(rk, "Mailing Address")), loc = addrParts(val(rk, "Property Location"));
    const co = []; const cm = html.match(/<table id='Co-Owners'[\s\S]*?<\/table>/);
    if (cm) rows(cm[0]).forEach(r => { if (r[0]) co.push(r[0].replace(/,\s*$/, "")); });
    const refreshed = (dec(html).match(/Data last refreshed:\s*([A-Za-z]+ \d+, \d{4})/) || [])[1] || null;
    return { owner, coOwners: co, mail, loc, landUse: val(rs, "Land Use Code"), zoning: val(rs, "Zoning Description"),
      lotSqft: +val(rs, "Land Area (SQFT)").replace(/,/g, "") || null, lotAcres: +val(rs, "Land Area (acreage)") || null, taxDistrict: val(rs, "District Name"), refreshed };
  }
  function parseSales(html) {
    const out = []; rows(html).forEach(r => { if (/^\d\d\/\d\d\/\d{4}$/.test(r[0]) && r.length >= 4 && /^\$/.test(r[1] || "")) out.push({ date: r[0], price: +r[1].replace(/[$,]/g, ""), seller: r[2] || "", buyer: r[3] || "" }); });
    return out.map(s => ({ ...s, iso: s.date.slice(6) + "-" + s.date.slice(0, 2) + "-" + s.date.slice(3, 5) })).sort((a, b) => b.iso.localeCompare(a.iso));
  }
  // Absentee = the owner's mailing street is not the property's own street address (or it is in another city/state).
  function isAbsentee(mail, loc) {
    if (!mail || !loc) return null;
    if (mail.key !== loc.key) return true;
    if (mail.state && loc.state && mail.state !== loc.state) return true;
    if (mail.zip && loc.zip && mail.zip !== loc.zip) return true;
    return false;
  }

  // ---- county open data ----
  async function openData(pin) {
    const w = { where: "PARID=" + q(pin), outFields: "*" };
    const [av, sales, dw, land] = await Promise.all([ags("Tax_Administration_Real_Estate_Assessed_Values", w), ags("Tax_Administration_Real_Estate_Sales_Data", w), ags("Tax_Administration_Real_Estate_Dwelling_Data", w), ags("Tax_Administration_Real_Estate_Land_Data", w)]);
    const a = av.sort((x, y) => y.TAXYR - x.TAXYR)[0], d = dw.sort((x, y) => (y.SFLA || 0) - (x.SFLA || 0))[0];
    return {
      assessed: a ? { taxYear: a.TAXYR, land: a.APRLAND, building: a.APRBLDG, total: a.APRTOT, priorLand: a.PRILAND, priorBuilding: a.PRIBLDG, priorTotal: a.PRITOT, exemption: a.FLAG4_DESC } : null,
      dwelling: d ? { yearBuilt: d.YRBLT, sqft: d.SFLA, beds: d.RMBED, fullBaths: d.FIXBATH, halfBaths: d.FIXHALF, style: d.STYLE_DESC, grade: d.GRADE_DESC, condition: d.CDU_DESC, basement: d.BSMT_DESC, extWall: d.EXTWALL_DESC, fireplaces: d.WBFP_PF, remodeled: d.YRREMOD } : null,
      land: land.length ? { sqft: land.reduce((t, l) => t + (l.SF || 0), 0) || null, acres: +land.reduce((t, l) => t + (l.ACRES || 0), 0).toFixed(4) || null } : null,
      sales: sales.map(s => ({ iso: new Date(s.SALEDT).toISOString().slice(0, 10), price: s.PRICE, validity: s.SALEVAL_DESC || "", book: s.BOOK, page: s.PAGE })).sort((x, y) => y.iso.localeCompare(x.iso))
    };
  }
  let metaMemo = null;
  async function openDataFreshness() {
    if (metaMemo && Date.now() - metaMemo.at < 6 * 36e5) return metaMemo.v;
    try { const r = await getT(AGS + "Tax_Administration_Real_Estate_Assessed_Values/FeatureServer/0?f=json", {}, 8000); const d = await r.json(); const t = d.editingInfo && d.editingInfo.dataLastEditDate; metaMemo = { at: Date.now(), v: t ? new Date(t).toISOString().slice(0, 10) : null }; return metaMemo.v; } catch { return metaMemo ? metaMemo.v : null; }
  }

  const pinOk = pin => homeByPin.has(pin) || condoPins.has(pin);
  function resolvePin(id) { id = decodeURIComponent(id || ""); if (homeById.has(id)) return homeById.get(id).pin; return id.toUpperCase(); } // PINs contain runs of spaces: keep them exactly

  async function parcel(idOrPin) {
    const pin = resolvePin(idOrPin);
    if (!pinOk(pin)) return { status: 404, body: { error: "Not a Reston parcel in this app's list." } };
    const body = await cached("v3-p-" + pin, DAY, async () => {
      const [od, prof, sal] = await Promise.allSettled([openData(pin), icare("profileall", pin).then(parseProfile), icare("sales", pin).then(parseSales)]);
      const out = { pin, ok: true, sources: [], issues: [] };
      if (od.status === "fulfilled") { Object.assign(out, od.value); out.sources.push("Fairfax County open data (tax administration layers)"); } else out.issues.push("County open-data service unavailable: " + od.reason.message);
      const p = prof.status === "fulfilled" ? prof.value : null;
      if (p) {
        out.sources.push("Fairfax County iCARE public record");
        const withheld = /WITHHELD BY REQUEST/i.test(p.owner); if (withheld) p.owner = "";
        p.coOwners = p.coOwners.filter(x => !/WITHHELD BY REQUEST/i.test(x));
        const all = [p.owner].concat(p.coOwners).filter(Boolean);
        out.owner = { nameWithheld: withheld, salutation: withheld ? null : salutationOf(all), isEntity: !!(p.owner && ENTITY.test(p.owner.toUpperCase())), name: p.owner ? naturalName(p.owner) : null, recordedAs: all.join("; ") || null, coOwners: p.coOwners.map(naturalName), mailing: p.mail ? p.mail.line : null, mailingParts: p.mail ? { street: p.mail.street, city: p.mail.city, state: p.mail.state, zip: p.mail.zip, zip4: p.mail.zip4 } : null,
          absentee: isAbsentee(p.mail, p.loc), propertyAddress: p.loc ? p.loc.line : null };
        if (!p.owner) out.issues.push(withheld ? "Owner name withheld from the web at the owner's request (county record). Mailing address is still public." : "County record shows no owner name.");
        out.parcel = { landUse: p.landUse, zoning: p.zoning, district: p.taxDistrict, lotSqft: p.lotSqft, lotAcres: p.lotAcres };
        out.icareRefreshed = p.refreshed;
      } else out.issues.push("Owner/mailing lookup unavailable right now (" + (prof.reason ? prof.reason.message : "county record page did not parse") + ")");
      if (sal.status === "fulfilled" && sal.value.length) out.salesHistory = sal.value.slice(0, 6).map(x => ({ ...x, seller: tc(x.seller), buyer: tc(x.buyer) }));
      out.lastSale = lastSale(out);
      out.links = { icare: "https://icare.fairfaxcounty.gov/ffxcare/datalets/datalet.aspx?mode=profileall&UseSearch=no&pin=" + encodeURIComponent(pin) };
      if (!out.assessed && !out.owner) out.ok = false;
      if (out.issues.some(i => /unavailable/.test(i))) out.partial = true;
      return out;
    });
    body.openDataUpdated = await openDataFreshness();
    return { status: body.ok === false ? 502 : 200, body };
  }
  function lastSale(o) {
    let list = o.salesHistory ? o.salesHistory.map(s => ({ iso: s.iso, price: s.price, seller: s.seller, buyer: s.buyer })) : (o.sales || []).map(s => ({ iso: s.iso, price: s.price, note: s.validity }));
    const latest = list[0]; if (!latest) return null;
    const priced = list.find(s => s.price > 0);
    return { latest, lastPriced: priced || null };
  }

  // ---- condo property rollup ----
  async function condo(id) {
    const c = condoById.get(id); if (!c) return { status: 404, body: { error: "unknown condo" } };
    const body = await cached("v3-c-" + id, DAY, async () => {
      const pins = c.pins || []; let total = 0, n = 0, yr = null;
      for (let i = 0; i < pins.length; i += 200) {
        const rs = await ags("Tax_Administration_Real_Estate_Assessed_Values", { where: "PARID IN (" + pins.slice(i, i + 200).map(q).join(",") + ")", outFields: "PARID,TAXYR,APRTOT" });
        rs.forEach(r => { if (r.APRTOT) { total += r.APRTOT; n++; yr = Math.max(yr || 0, r.TAXYR); } });
      }
      return { ok: true, id, name: c.name, taxYear: yr, unitsAssessed: n, totalAssessed: total, avgAssessed: n ? Math.round(total / n) : null, pins: pins.length, sources: ["Fairfax County open data (tax administration layers)"] };
    });
    const rs = recentSales && recentSales.byPin ? (c.pins || []).filter(p => recentSales.byPin[p]) : null;
    if (rs) { body.unitsSold12mo = rs.length; body.medianRecentPrice = median(rs.map(p => recentSales.byPin[p][1]).filter(x => x > 0)); }
    body.openDataUpdated = await openDataFreshness();
    return { status: 200, body };
  }
  const median = a => { if (!a.length) return null; a = a.slice().sort((x, y) => x - y); return a[a.length >> 1]; };

  // ---- bulk "recently sold" (last 12 months) from the county Sales layer, refreshed weekly ----
  const RS_FILE = path.join(STORE, "recent-sales.json"); let recentSales = readJ(RS_FILE, null), rsBusy = null;
  async function refreshRecent() {
    if (rsBusy) return rsBusy;
    rsBusy = (async () => {
      const since = new Date(Date.now() - 366 * DAY).toISOString().slice(0, 10), byPin = {}; let off = 0, total = 0;
      for (;;) {
        const rs = await ags("Tax_Administration_Real_Estate_Sales_Data", { where: `SALEDT >= timestamp '${since} 00:00:00' AND PRICE > 0`, outFields: "PARID,SALEDT,PRICE,SALEVAL_DESC", orderByFields: "OBJECTID", resultOffset: String(off), resultRecordCount: "2000" });
        total += rs.length;
        rs.forEach(r => { if (!pinOk(r.PARID)) return; const iso = new Date(r.SALEDT).toISOString().slice(0, 10), cur = byPin[r.PARID]; if (!cur || cur[0] < iso) byPin[r.PARID] = [iso, r.PRICE, r.SALEVAL_DESC || ""]; });
        if (rs.length < 2000) break; off += 2000; if (off > 100000) break;
      }
      recentSales = { at: Date.now(), since, countyRows: total, byPin }; writeJ(RS_FILE, recentSales);
    })().catch(e => { console.error("recent-sales refresh failed:", e.message); }).finally(() => { rsBusy = null; });
    return rsBusy;
  }
  async function recent() {
    const stale = !recentSales || Date.now() - recentSales.at > WEEK;
    if (!recentSales) await refreshRecent(); else if (stale) refreshRecent();
    if (!recentSales) return { status: 503, body: { error: "recent sales not available yet" } };
    const cut = new Date(Date.now() - 366 * DAY).toISOString().slice(0, 10), sales = {}; let n = 0;
    Object.entries(recentSales.byPin).forEach(([p, v]) => { if (v[0] >= cut) { sales[p] = v.slice(0, 2); n++; } });
    return { status: 200, body: { asOf: new Date(recentSales.at).toISOString(), refreshedWeekly: true, since: cut, parcels: n, sales, source: "Fairfax County open data: Tax Administration Real Estate Sales (priced sales, last 12 months)" } };
  }
  // refresh on startup if missing/older than 7 days (non-blocking) and re-check daily
  const tick = () => { if (!recentSales || Date.now() - recentSales.at > WEEK) refreshRecent(); };
  setTimeout(tick, 2000).unref(); setInterval(tick, DAY / 4).unref();
  return { parcel, condo, recent, refreshRecent, ags };
};
