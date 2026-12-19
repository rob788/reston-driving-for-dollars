// Google Sheet sync for flagged properties. SERVER-SIDE ONLY.
//
//   GOOGLE_SHEET_WEBHOOK_URL     Apps Script web app (/exec). Unset = sync is off.
//   GOOGLE_SHEET_WEBHOOK_SECRET  Optional shared secret. Must match SECRET in
//                                scripts/google-sheet-sync.gs when that is set.
//
// The phone never sees the URL or the secret. Flagging is saved locally first;
// a failed or unconfigured webhook is recorded and never thrown back to the driver.
// On startup, if data-store/flags.json is empty (Render free plan just wiped it),
// the sheet is read back and the flagged list is restored.
//
// Apps Script web apps answer a POST with a 302 to script.googleusercontent.com.
// Node's fetch follows that redirect and reads the JSON body. Do not disable redirects.
const COLUMNS = [
  "Timestamp", "Updated At", "Lead Status", "Sync Status", "Synced At",
  "Property ID", "Parcel ID", "Dedupe Key",
  "Property Address", "Property Street", "Property City", "Property State", "Property Zip",
  "Owner Name", "Owner Mailing Address", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip", "Mail To",
  "Distress Tags", "Tag Ids", "Distress Signals",
  "Driver Notes", "Driver Name", "Home Type", "Zone",
  "Assessed Value", "Assessed Year", "Year Built", "Sq Ft", "Last Sale Date", "Last Sale Price",
  "Absentee Owner", "Latitude", "Longitude", "County", "County Record URL", "Home ID"
];
// On update, a blank incoming value must not erase a mailing address or tax fact
// the sheet already has (a later edit often arrives before the county lookup).
const PRESERVE_IF_BLANK = [
  "Owner Name", "Owner Mailing Address", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip",
  "Assessed Value", "Assessed Year", "Year Built", "Sq Ft", "Last Sale Date", "Last Sale Price",
  "County Record URL", "Driver Name", "Home Type", "Zone", "Latitude", "Longitude", "County", "Home ID", "Parcel ID"
];
const TAGS = {
  overgrown: "Overgrown yard", boarded: "Boarded windows", roof: "Roof damage / tarp", trash: "Trash / debris",
  vacant: "Looks vacant", paint: "Peeling paint / siding", mail: "Mail piling up", notice: "Code / city notice"
};
const tagLabel = id => TAGS[id] || id;
const MAIL_TO_OWNER = "Owner mailing address";
const MAIL_TO_HOUSE = "Property address (owner mailing not on file)";

const normPin = p => String(p || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
const normAddr = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function isBlank(v) {
  if (v == null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return !v.street && !Object.keys(v).length;
  return false;
}
function parseUsAddress(str) {
  const raw = String(str || "").trim();
  if (!raw) return null;
  let m = raw.match(/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?$/);
  if (!m) m = raw.match(/^(.*?),\s*([^,]+?)\s+([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?$/);
  return m ? { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] } : null;
}
function propertyParts(f) {
  const raw = f.standardized || f.address || f["Property Address"] || "";
  const p = parseUsAddress(raw);
  if (p) return p;
  const zip = String(f.zip || f["Property Zip"] || (String(raw).match(/\b(\d{5})\b/) || [])[1] || "");
  return { street: String(raw).split(",")[0].trim(), city: f.city || f["Property City"] || (raw ? "Reston" : ""), state: (f.state || f["Property State"] || (raw ? "VA" : "")).toString().toUpperCase(), zip };
}
function mailingFromOwner(f) {
  const parts = f.ownerMailingParts;
  if (parts && parts.street) return { street: String(parts.street).trim(), city: String(parts.city || "").trim(), state: String(parts.state || "").trim().toUpperCase(), zip: String(parts.zip || "").match(/\d{5}/)?.[0] || "" };
  const parsed = parseUsAddress(f.ownerMailing);
  return parsed;
}
function ownerName(f) {
  if (f.ownerWithheld || isBlank(f.ownerName)) return "Current Owner";
  return String(f.ownerName).trim();
}
function line(m) { return m && m.street ? [m.street, m.city, m.state, m.zip].filter(Boolean).join(", ").replace(/, ([A-Z]{2}), /, ", $1 ") : ""; }

function dedupeKey(f) {
  if (!f) return "";
  const pin = normPin(f.parcelId || f["Parcel ID"]);
  if (pin) return "pin:" + pin;
  const id = String(f.id || f["Property ID"] || "").trim();
  if (id) return "id:" + id;
  const addr = normAddr(f.standardized || f.address || f["Property Address"]);
  return addr ? "addr:" + addr : "";
}
function shouldSync(f) {
  if (!f || typeof f !== "object") return false;
  if (f.sim || f.test) return false;
  if (String(f.driver || "") === "Simulation (test)") return false;
  if (/^SIMULATED DRIVE/.test(String(f.note || ""))) return false;
  return true;
}
// `over` wins, except blank owner/tax fields keep the value already on file.
function mergeOne(base, over) {
  base = base || {}; over = over || {};
  const out = { ...base, ...over };
  const keep = ["ownerName", "ownerMailing", "ownerMailingParts", "assessedValue", "assessedYear", "yearBuilt", "sqft", "lastSaleDate", "lastSalePrice", "recordUrl", "driver", "homeType", "zone", "lat", "lon", "parcelId", "county", "homeId"];
  keep.forEach(k => { if (isBlank(over[k]) && !isBlank(base[k])) out[k] = base[k]; });
  if (isBlank(over.tags) && !isBlank(base.tags)) out.tags = base.tags;
  if (over.note == null && base.note != null) out.note = base.note;
  if (!over.id && base.id) out.id = base.id;
  if (!over.at && base.at) out.at = base.at;
  return out;
}
function dedupeFlags(flags) {
  const sorted = [...(flags || [])].filter(shouldSync).sort((a, b) => String(a.updatedAt || a.receivedAt || a.at || "").localeCompare(String(b.updatedAt || b.receivedAt || b.at || "")));
  const map = new Map();
  for (const f of sorted) {
    const k = dedupeKey(f);
    if (!k) continue;
    map.set(k, map.has(k) ? mergeOne(map.get(k), f) : { ...f });
  }
  return [...map.values()];
}
function mergeFlags(local, remote) {
  const map = new Map();
  for (const f of remote || []) { const k = dedupeKey(f); if (k) map.set(k, f); }
  for (const f of local || []) {
    const k = dedupeKey(f) || (f.id ? "id:" + f.id : "");
    if (!k) continue;
    map.set(k, map.has(k) ? mergeOne(map.get(k), f) : f);
  }
  return [...map.values()];
}

function signalText(list) {
  return (list || []).map(m => {
    if (!m) return "";
    if (m.type === "preforeclosure") return "Pre-foreclosure" + (m.state ? " (" + m.state + ")" : "") + (m.saleDate ? " sale " + m.saleDate : "");
    if (m.type === "delinquent") return "Delinquent tax" + (m.noticeDate ? " notice " + m.noticeDate : "");
    return m.label || m.type || "";
  }).filter(Boolean).join("; ");
}
function signalsForFlag(flag, opt) {
  if (opt.signals) return opt.signals;
  const map = opt.signalMap;
  if (!map) return [];
  return map[normPin(flag.parcelId)] || [];
}
function formatRow(flag, opt = {}) {
  const prop = propertyParts(flag || {});
  const ownerMail = mailingFromOwner(flag || {});
  const toHouse = !ownerMail;
  const m = ownerMail || prop;
  const tags = Array.isArray(flag.tags) ? flag.tags : String(flag.tags || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  const fullAddr = flag.address || flag.standardized || [prop.street, prop.city, prop.state, prop.zip].filter(Boolean).join(", ");
  const row = {
    "Timestamp": flag.at || flag.createdAt || "",
    "Updated At": flag.updatedAt || flag.receivedAt || flag.at || flag.createdAt || "",
    "Lead Status": flag.leadStatus || "New",
    "Sync Status": "synced",
    "Synced At": opt.now || new Date().toISOString(),
    "Property ID": flag.id || "",
    "Parcel ID": flag.parcelId || "",
    "Dedupe Key": dedupeKey(flag),
    "Property Address": fullAddr,
    "Property Street": prop.street || "",
    "Property City": prop.city || "",
    "Property State": prop.state || "",
    "Property Zip": prop.zip || "",
    "Owner Name": ownerName(flag),
    "Owner Mailing Address": ownerMail ? (flag.ownerMailing || line(ownerMail)) : "",
    "Mailing Street": m.street || "",
    "Mailing City": m.city || "",
    "Mailing State": m.state || "",
    "Mailing Zip": m.zip || "",
    "Mail To": toHouse ? MAIL_TO_HOUSE : MAIL_TO_OWNER,
    "Distress Tags": tags.map(tagLabel).join("; "),
    "Tag Ids": tags.join(";"),
    "Distress Signals": signalText(signalsForFlag(flag, opt)),
    "Driver Notes": flag.note || "",
    "Driver Name": flag.driver || "",
    "Home Type": flag.homeType || "",
    "Zone": flag.zone || "",
    "Assessed Value": flag.assessedValue == null ? "" : flag.assessedValue,
    "Assessed Year": flag.assessedYear == null ? "" : flag.assessedYear,
    "Year Built": flag.yearBuilt == null ? "" : flag.yearBuilt,
    "Sq Ft": flag.sqft == null ? "" : flag.sqft,
    "Last Sale Date": flag.lastSaleDate || "",
    "Last Sale Price": flag.lastSalePrice == null ? "" : flag.lastSalePrice,
    "Absentee Owner": flag.absentee === true ? "Yes" : flag.absentee === false ? "No" : "",
    "Latitude": flag.lat == null ? "" : flag.lat,
    "Longitude": flag.lon == null ? "" : flag.lon,
    "County": flag.county || "",
    "County Record URL": flag.recordUrl || "",
    "Home ID": flag.homeId || flag.restonHomeId || ""
  };
  return row;
}
function zip5(v) { const m = String(v == null ? "" : v).match(/\d{5}/); return m ? m[0] : ""; }
// Cell-level update used by scripts/google-sheet-sync.gs. A later sync that does not
// know the owner yet must not replace a real name or mailing address with the
// property-address fallback.
function mergeSheetRow(current, incoming) {
  if (!current) {
    const row = { ...incoming };
    if (row["Lead Status"] == null || row["Lead Status"] === "") row["Lead Status"] = "New";
    return row;
  }
  const next = { ...current };
  const keepOwnerMail = incoming["Mail To"] === MAIL_TO_HOUSE && current["Mail To"] === MAIL_TO_OWNER;
  const mailCols = new Set(["Owner Mailing Address", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip", "Mail To"]);
  for (const [h, v] of Object.entries(incoming)) {
    if (h === "Lead Status" && current[h] != null && current[h] !== "") continue;
    if (keepOwnerMail && mailCols.has(h)) continue;
    if (h === "Owner Name" && (v == null || v === "" || v === "Current Owner") && current[h] && current[h] !== "Current Owner") continue;
    if (PRESERVE_IF_BLANK.includes(h) && (v == null || v === "") && current[h] != null && current[h] !== "") continue;
    next[h] = v == null ? "" : v;
  }
  return next;
}

function rowToFlag(row) {
  if (!row || typeof row !== "object") return null;
  const address = row["Property Address"] || [row["Property Street"], row["Property City"], row["Property State"], row["Property Zip"]].filter(Boolean).join(", ");
  const parcelId = row["Parcel ID"] ? String(row["Parcel ID"]) : "";
  const id = String(row["Property ID"] || "").trim();
  if (!id && !address && !parcelId) return null;
  const tagIds = String(row["Tag Ids"] || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  const ownerLine = String(row["Owner Mailing Address"] || "").trim();
  const mailTo = String(row["Mail To"] || "");
  const hasOwnerMail = mailTo === MAIL_TO_OWNER || (!!ownerLine && mailTo !== MAIL_TO_HOUSE);
  const name = String(row["Owner Name"] || "").trim();
  const flag = {
    id: id || ("sheet-" + (dedupeKey(row) || "row").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80)),
    address, parcelId: parcelId || null,
    tags: tagIds.length ? tagIds : String(row["Distress Tags"] || "").split(";").map(s => s.trim()).filter(Boolean),
    note: row["Driver Notes"] || "",
    driver: row["Driver Name"] || "",
    homeType: row["Home Type"] || "",
    zone: row["Zone"] || "",
    at: row["Timestamp"] || null,
    updatedAt: row["Updated At"] || null,
    ownerName: !name || name === "Current Owner" ? null : name,
    ownerWithheld: name === "Current Owner",
    ownerMailing: hasOwnerMail ? (ownerLine || null) : null,
    assessedValue: row["Assessed Value"] === "" || row["Assessed Value"] == null ? null : row["Assessed Value"],
    assessedYear: row["Assessed Year"] === "" || row["Assessed Year"] == null ? null : row["Assessed Year"],
    yearBuilt: row["Year Built"] === "" || row["Year Built"] == null ? null : row["Year Built"],
    sqft: row["Sq Ft"] === "" || row["Sq Ft"] == null ? null : row["Sq Ft"],
    lastSaleDate: row["Last Sale Date"] || null,
    lastSalePrice: row["Last Sale Price"] === "" || row["Last Sale Price"] == null ? null : row["Last Sale Price"],
    absentee: row["Absentee Owner"] === "Yes" ? true : row["Absentee Owner"] === "No" ? false : null,
    lat: row["Latitude"] === "" || row["Latitude"] == null ? null : +row["Latitude"],
    lon: row["Longitude"] === "" || row["Longitude"] == null ? null : +row["Longitude"],
    county: row["County"] || null,
    recordUrl: row["County Record URL"] || null,
    homeId: row["Home ID"] || null,
    leadStatus: row["Lead Status"] || "New",
    sim: false,
    source: "google-sheet"
  };
  if (hasOwnerMail) {
    const parts = parseUsAddress(ownerLine) || (row["Mailing Street"] ? { street: String(row["Mailing Street"]), city: String(row["Mailing City"] || ""), state: String(row["Mailing State"] || ""), zip: zip5(row["Mailing Zip"]) } : null);
    if (parts && parts.street) flag.ownerMailingParts = { street: parts.street, city: parts.city || "", state: (parts.state || "").toUpperCase(), zip: zip5(parts.zip) };
    if (!flag.ownerMailing && flag.ownerMailingParts) flag.ownerMailing = line(flag.ownerMailingParts);
  }
  return flag;
}

function signalMapFrom(computed) {
  const map = {};
  if (!computed) return map;
  const add = (pin, m) => { const k = normPin(pin); if (!k) return; (map[k] = map[k] || []).push(m); };
  Object.entries(computed.homes || {}).forEach(([pin, arr]) => (arr || []).forEach(m => add(pin, m)));
  if (!Object.keys(map).length) (computed.matched || []).forEach(m => add(m.pin, m));
  return map;
}

function init(opts = {}) {
  const doFetch = opts.fetchImpl || globalThis.fetch;
  const getSignals = opts.getSignals || (() => null);
  const state = { lastOkAt: null, lastError: null, lastErrorAt: null, lastAction: null, synced: 0, hydratedCount: 0, hydratedAt: null, pending: 0, skippedSim: 0, hydrating: false };
  let chain = Promise.resolve();
  function locked(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }
  const webhookUrl = () => String(process.env.GOOGLE_SHEET_WEBHOOK_URL || "").trim();
  const secret = () => String(process.env.GOOGLE_SHEET_WEBHOOK_SECRET || "").trim();
  const clip = s => String(s || "").replace(secret(), "[secret]").slice(0, 300);
  function publicStatus() {
    return {
      configured: !!webhookUrl(), hydrating: state.hydrating,
      lastOkAt: state.lastOkAt, lastError: state.lastError, lastErrorAt: state.lastErrorAt, lastAction: state.lastAction,
      synced: state.synced, hydratedCount: state.hydratedCount, hydratedAt: state.hydratedAt,
      pending: state.pending, skippedSim: state.skippedSim
    };
  }
  async function post(action, extra, timeout) {
    const url = webhookUrl();
    if (!url) return { ok: false, configured: false, error: "Google Sheet is not connected. Set GOOGLE_SHEET_WEBHOOK_URL on the server." };
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout || 20000);
    try {
      const r = await doFetch(url, {
        method: "POST", redirect: "follow",
        headers: { "Content-Type": "application/json", "User-Agent": "CAZA-D4D/1.0" },
        body: JSON.stringify({ secret: secret(), action, ...extra }),
        signal: ac.signal
      });
      const text = await r.text();
      let d = null;
      try { d = JSON.parse(text); } catch { d = null; }
      if (!d || typeof d !== "object") {
        const html = /<html|accounts\.google|serviceLogin/i.test(text);
        const error = html
          ? "Sheet webhook returned a web page instead of JSON. Redeploy the Apps Script as a Web App with access set to Anyone."
          : "Sheet webhook returned non-JSON (HTTP " + r.status + ")";
        return { ok: false, configured: true, error };
      }
      if (!r.ok || d.ok === false) return { ok: false, configured: true, error: clip(d.error || ("Sheet webhook HTTP " + r.status)) };
      return { ok: true, configured: true, inserted: d.inserted || 0, updated: d.updated || 0, total: d.total, rows: d.rows || null };
    } catch (e) {
      const error = e && e.name === "AbortError" ? "Sheet webhook timed out" : clip(e && e.message || e);
      return { ok: false, configured: true, error };
    } finally { clearTimeout(t); }
  }
  function currentSignalMap() { try { return signalMapFrom(getSignals()); } catch { return {}; } }
  function noteFailure(error, action) { state.lastError = error || "Sheet sync failed"; state.lastErrorAt = new Date().toISOString(); state.lastAction = action; }
  function noteSuccess(action, n) { state.lastOkAt = new Date().toISOString(); state.lastError = null; state.lastAction = action; if (n) state.synced += n; }

  function syncOne(flag) {
    return Promise.resolve().then(async () => {
      if (!shouldSync(flag)) { state.skippedSim++; return { ok: true, configured: !!webhookUrl(), skipped: true }; }
      if (!webhookUrl()) return { ok: true, configured: false, skipped: true };
      state.pending++;
      try {
        const row = formatRow(flag, { signalMap: currentSignalMap() });
        const res = await post("upsert", { rows: [row] });
        if (res.ok) noteSuccess("upsert", 1); else noteFailure(res.error, "upsert");
        return res;
      } finally { state.pending--; }
    }).catch(e => {
      const error = clip(e && e.message || e);
      noteFailure(error, "upsert");
      return { ok: false, configured: !!webhookUrl(), error };
    });
  }
  async function syncAll(flags) {
    const all = Array.isArray(flags) ? flags : [];
    const skipped = all.filter(f => !shouldSync(f)).length;
    if (!webhookUrl()) return { ok: false, configured: false, synced: 0, skipped, error: "Google Sheet is not connected. Set GOOGLE_SHEET_WEBHOOK_URL on the server." };
    const rows = dedupeFlags(all).map(f => formatRow(f, { signalMap: currentSignalMap() }));
    if (!rows.length) return { ok: true, configured: true, synced: 0, skipped, inserted: 0, updated: 0 };
    state.pending++;
    let inserted = 0, updated = 0;
    try {
      for (let i = 0; i < rows.length; i += 100) {
        const res = await post("upsert", { rows: rows.slice(i, i + 100) });
        if (!res.ok) { noteFailure(res.error, "sync"); return { ok: false, configured: true, synced: i, skipped, error: res.error, inserted, updated }; }
        inserted += res.inserted || 0; updated += res.updated || 0;
      }
      noteSuccess("sync", rows.length);
      return { ok: true, configured: true, synced: rows.length, skipped, inserted, updated };
    } catch (e) {
      const error = clip(e && e.message || e);
      noteFailure(error, "sync");
      return { ok: false, configured: true, synced: 0, skipped, error };
    } finally { state.pending--; }
  }

  let ready = Promise.resolve();
  function applyRemote(readFlags, writeFlags, remoteFlags) {
    if (!remoteFlags.length) return 0;
    const local = readFlags() || [];
    const merged = mergeFlags(local, remoteFlags);
    const localKeys = new Set(local.map(dedupeKey));
    const added = merged.filter(f => { const k = dedupeKey(f); return k && !localKeys.has(k); }).length;
    if (!added && local.length) return 0;
    if (!merged.length) return 0;
    const fresh = readFlags() || [];
    const finalRows = mergeFlags(fresh, remoteFlags);
    const freshKeys = new Set(fresh.map(dedupeKey));
    const still = finalRows.filter(f => { const k = dedupeKey(f); return k && !freshKeys.has(k); }).length;
    if (!fresh.length && finalRows.length) { writeFlags(finalRows); return finalRows.length; }
    if (still) { writeFlags(finalRows); return still; }
    return 0;
  }
  function hydrate(readFlags, writeFlags) {
    ready = (async () => {
      if (!webhookUrl()) return { ok: true, configured: false, hydrated: 0 };
      state.hydrating = true;
      try {
        const res = await post("list", {}, 20000);
        if (!res.ok) { noteFailure(res.error, "hydrate"); return { ok: false, configured: true, error: res.error, hydrated: 0 }; }
        const remote = (res.rows || []).map(rowToFlag).filter(Boolean);
        const n = await locked(() => applyRemote(readFlags, writeFlags, remote));
        state.hydratedCount = n;
        if (n) state.hydratedAt = new Date().toISOString();
        noteSuccess("hydrate", 0);
        return { ok: true, configured: true, hydrated: n, remote: remote.length };
      } catch (e) {
        const error = clip(e && e.message || e);
        noteFailure(error, "hydrate");
        return { ok: false, configured: true, error, hydrated: 0 };
      } finally { state.hydrating = false; }
    })();
    return ready;
  }
  function whenReady() { return ready; }

  return { publicStatus, syncOne, syncAll, hydrate, whenReady, locked, post, mergeOne };
}

module.exports = init;
module.exports.COLUMNS = COLUMNS;
module.exports.PRESERVE_IF_BLANK = PRESERVE_IF_BLANK;
module.exports.MAIL_TO_OWNER = MAIL_TO_OWNER;
module.exports.MAIL_TO_HOUSE = MAIL_TO_HOUSE;
module.exports.formatRow = formatRow;
module.exports.dedupeKey = dedupeKey;
module.exports.dedupeFlags = dedupeFlags;
module.exports.mergeOne = mergeOne;
module.exports.mergeFlags = mergeFlags;
module.exports.rowToFlag = rowToFlag;
module.exports.shouldSync = shouldSync;
module.exports.mergeSheetRow = mergeSheetRow;
module.exports.parseUsAddress = parseUsAddress;
module.exports.tagLabel = tagLabel;
