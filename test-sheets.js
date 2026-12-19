// Google Sheet sync: payload shape, upsert/dedupe, startup restore, failures.
// Uses a local mock of the Apps Script webhook. No Google account and no network.
//   node test-sheets.js
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert"), { spawn } = require("child_process");
const sheets = require("./sheets.js");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log("  ✓", m); };
const gs = fs.readFileSync(path.join(__dirname, "scripts/google-sheet-sync.gs"), "utf8");
function grab(name) {
  const m = gs.match(new RegExp("var " + name + " = \\[([\\s\\S]*?)\\];"));
  assert.ok(m, name + " missing from Apps Script");
  return [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]);
}
function jsonRes(obj, status = 200) { return { ok: status < 400, status, text: async () => JSON.stringify(obj) }; }
const savedEnv = { URL: process.env.GOOGLE_SHEET_WEBHOOK_URL, SECRET: process.env.GOOGLE_SHEET_WEBHOOK_SECRET };
function setEnv(url, secret) {
  if (url == null) delete process.env.GOOGLE_SHEET_WEBHOOK_URL; else process.env.GOOGLE_SHEET_WEBHOOK_URL = url;
  if (secret == null) delete process.env.GOOGLE_SHEET_WEBHOOK_SECRET; else process.env.GOOGLE_SHEET_WEBHOOK_SECRET = secret;
}
const flag = (o = {}) => ({
  id: "f-1", address: "11589 LAKE NEWPORT RD, RESTON, VA 20194", parcelId: "0114 043A0022",
  tags: ["overgrown", "paint"], note: "Yard is knee high", driver: "Sam", homeType: "Single-family", zone: "lake-anne",
  at: "2026-12-19T15:00:00.000Z", updatedAt: "2026-12-19T16:00:00.000Z",
  ownerName: "Christopher James Michie",
  ownerMailing: "12275 Sweet Willow Ln, Fairfax, VA 22030",
  ownerMailingParts: { street: "12275 Sweet Willow Ln", city: "Fairfax", state: "VA", zip: "22030" },
  assessedValue: 850000, assessedYear: 2026, yearBuilt: 1978, sqft: 2100,
  lastSaleDate: "2014-06-01", lastSalePrice: 500000, absentee: true,
  lat: 38.96, lon: -77.34, county: "Fairfax", recordUrl: "https://icare.example/pin", homeId: "h1",
  ...o
});

// In-memory sheet with the same upsert rules as scripts/google-sheet-sync.gs.
function memorySheet() {
  const rows = [];
  function upsert(incoming) {
    let inserted = 0, updated = 0;
    for (const row of incoming || []) {
      const key = String(row["Dedupe Key"] || ""); if (!key) continue;
      const i = rows.findIndex(r => String(r["Dedupe Key"]) === key);
      if (i >= 0) { rows[i] = sheets.mergeSheetRow(rows[i], row); updated++; }
      else { rows.push(sheets.mergeSheetRow(null, row)); inserted++; }
    }
    return { inserted, updated, total: rows.length };
  }
  return { rows, upsert };
}
function startMock(sheet, opt = {}) {
  const server = http.createServer(async (req, res) => {
    if (opt.hang) return;
    const chunks = []; for await (const c of req) chunks.push(c);
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
    opt.seen.push(body);
    const write = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (opt.secret && body.secret !== opt.secret) return write(200, { ok: false, error: "unauthorized" });
    if (opt.fail) return write(500, { ok: false, error: "boom" });
    if (body.action === "list") return write(200, { ok: true, rows: sheet.rows });
    if (body.action === "upsert") return write(200, { ok: true, ...sheet.upsert(body.rows || []) });
    return write(200, { ok: true, service: "caza-d4d-sheet" });
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
    url: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise(r => server.close(r))
  })));
}
function boot(env) {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-sheet-"));
  if (env.prime) env.prime(store);
  const p = spawn(process.execPath, ["server.js"], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(env.port), DATA_STORE: store, GOOGLE_SHEET_WEBHOOK_URL: env.url, GOOGLE_SHEET_WEBHOOK_SECRET: env.secret || "", ADMIN_PASSWORD: "", LOB_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = ""; p.stdout.on("data", d => { log += d; }); p.stderr.on("data", d => { log += d; });
  const base = "http://127.0.0.1:" + env.port;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body && method !== "GET" ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch { j = {}; }
    return { s: r.status, j };
  };
  const ready = (async () => {
    for (let i = 0; i < 80; i++) { try { await fetch(base + "/api/sheets/status"); return; } catch { await sleep(150); } }
    throw new Error("server did not start\n" + log.slice(-800));
  })();
  return { ready, call, base, store, log: () => log, kill: () => { p.kill("SIGKILL"); fs.rmSync(store, { recursive: true, force: true }); } };
}
async function until(fn, ms = 5000) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { last = await fn(); if (last) return last; await sleep(40); }
  throw new Error("timed out: " + JSON.stringify(last));
}

(async () => {
  console.log("A. payload formatting");
  const headers = grab("HEADERS"), preserve = grab("PRESERVE_IF_BLANK");
  ok(JSON.stringify(headers) === JSON.stringify(sheets.COLUMNS), "Apps Script HEADERS match sheets.js COLUMNS, same order");
  ok(JSON.stringify(preserve) === JSON.stringify(sheets.PRESERVE_IF_BLANK), "Apps Script blank-preserve list matches sheets.js");
  ok(gs.includes('incoming === "Current Owner"') && gs.includes("keepOwnerMail") && gs.includes(sheets.MAIL_TO_HOUSE), "Apps Script keeps a real owner name and mailing address when a later update does not have them");
  const row = sheets.formatRow(flag(), { now: "2026-12-19T17:00:00.000Z", signals: [{ type: "preforeclosure", state: "scheduled", saleDate: "2027-01-12" }, { type: "delinquent", noticeDate: "2026-11-01" }] });
  ok(headers.every(h => Object.prototype.hasOwnProperty.call(row, h)), "formatted row has every CRM column");
  ok(row["Dedupe Key"] === "pin:0114043A0022", "dedupe key prefers the parcel id, spaces stripped");
  ok(row["Property Street"] === "11589 LAKE NEWPORT RD" && row["Property City"] === "RESTON" && row["Property State"] === "VA" && row["Property Zip"] === "20194", "property street/city/state/zip match the mail-house split");
  ok(row["Mailing Street"] === "12275 Sweet Willow Ln" && row["Mailing City"] === "Fairfax" && row["Mailing State"] === "VA" && row["Mailing Zip"] === "22030", "owner mailing street/city/state/zip match the mail-house split");
  ok(row["Owner Name"] === "Christopher James Michie" && row["Mail To"] === sheets.MAIL_TO_OWNER && row["Owner Mailing Address"] === "12275 Sweet Willow Ln, Fairfax, VA 22030", "owner name and full mailing line");
  ok(row["Distress Tags"] === "Overgrown yard; Peeling paint / siding" && row["Tag Ids"] === "overgrown;paint", "distress tags are labels plus ids");
  ok(row["Distress Signals"] === "Pre-foreclosure (scheduled) sale 2027-01-12; Delinquent tax notice 2026-11-01", "distress signals are included");
  ok(row["Driver Notes"] === "Yard is knee high" && row["Driver Name"] === "Sam" && row["Lead Status"] === "New" && row["Sync Status"] === "synced", "notes, driver, lead status, sync status");
  ok(row["Assessed Value"] === 850000 && row["Year Built"] === 1978 && row["Absentee Owner"] === "Yes" && row["Parcel ID"] === "0114 043A0022" && row["Timestamp"] === "2026-12-19T15:00:00.000Z", "tax, parcel, and timestamp columns");
  const bare = sheets.formatRow({ id: "p-9", address: "10 Bare St, Reston, VA 20191", tags: ["vacant"], note: "no owner", at: "2026-12-01T00:00:00.000Z" });
  ok(bare["Mail To"] === sheets.MAIL_TO_HOUSE && bare["Mailing Street"] === "10 Bare St" && bare["Owner Name"] === "Current Owner" && bare["Owner Mailing Address"] === "", "missing owner mailing falls back to the property address and says so");
  ok(sheets.dedupeKey({ parcelId: "0114 043A0022" }) === sheets.dedupeKey({ parcelId: "0114043a0022" }), "parcel ids with different spacing dedupe together");
  ok(sheets.dedupeKey({ id: "f-9", address: "1 Main" }) === "id:f-9", "without a parcel, the property id is the key");
  ok(sheets.dedupeKey({ address: "1 Main St, Reston, VA 20191" }) === sheets.dedupeKey({ address: "1 MAIN ST RESTON VA 20191" }), "without parcel or id, the normalized address is the key");
  const photoRow = sheets.formatRow(flag({ photo: "data:image/jpeg;base64,SECRETPHOTO" }));
  ok(!JSON.stringify(photoRow).includes("SECRETPHOTO"), "photos are not sent to the sheet");
  const [merged] = sheets.dedupeFlags([
    flag({ id: "newer", at: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", note: "second look", ownerName: null, ownerMailing: null, ownerMailingParts: null, tags: ["roof"] }),
    flag({ id: "older", at: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", note: "first look", tags: ["paint"] })
  ]);
  ok(merged.note === "second look" && merged.ownerName === "Christopher James Michie" && merged.tags[0] === "roof", "same parcel collapses to one row: newer note wins, blank owner does not erase the name");
  const kept = sheets.mergeSheetRow({ ...row, "Lead Status": "Working" }, sheets.formatRow(flag({ id: "f-b", note: "second pass", ownerName: "", ownerMailing: "", ownerMailingParts: null })));
  ok(kept["Driver Notes"] === "second pass" && kept["Owner Name"] === "Christopher James Michie" && kept["Mailing Zip"] === "22030" && kept["Mail To"] === sheets.MAIL_TO_OWNER && kept["Lead Status"] === "Working", "a later update without owner info does not blank the mailing address or reset Lead Status");
  ok(sheets.dedupeFlags([flag({ sim: true, id: "sim" }), flag({ test: true, id: "t" }), flag({ id: "real", parcelId: "55" })]).length === 1, "simulated and test flags are left out of the sheet");
  const round = sheets.rowToFlag(row);
  ok(round.parcelId === "0114 043A0022" && round.note === "Yard is knee high" && round.driver === "Sam" && round.tags.join() === "overgrown,paint" && round.ownerName === "Christopher James Michie" && round.ownerMailingParts.street === "12275 Sweet Willow Ln" && round.homeId === "h1", "a sheet row hydrates back into a flagged property");
  const houseOnly = sheets.rowToFlag(bare);
  ok(houseOnly.ownerMailing == null && houseOnly.ownerName == null, "a property-address fallback is not stored as the owner's mailing address");

  console.log("B. webhook behavior (no Google)");
  setEnv("https://sheet.example/exec", "super-secret-value");
  let calls = 0;
  let off = sheets({ fetchImpl: async () => { calls++; return jsonRes({ ok: true }); } });
  setEnv(" ", "");
  let r = await off.syncOne(flag());
  ok(r.configured === false && r.skipped === true && calls === 0 && off.publicStatus().configured === false, "blank URL does not call Google and does not fail the flag");
  setEnv("https://sheet.example/exec", "super-secret-value");
  const bodies = [];
  const api = sheets({ fetchImpl: async (_u, opt) => { bodies.push(JSON.parse(opt.body)); return jsonRes({ ok: true, inserted: bodies.length === 1 ? 1 : 0, updated: bodies.length === 1 ? 0 : 1 }); } });
  r = await api.syncAll([
    flag({ id: "a", at: "2026-01-01T00:00:00.000Z", note: "first" }),
    flag({ id: "b", parcelId: "0114043A0022", at: "2026-02-01T00:00:00.000Z", note: "second", ownerName: "", ownerMailing: "", ownerMailingParts: null }),
    flag({ id: "sim", sim: true, parcelId: "999" })
  ]);
  ok(r.ok && r.synced === 1 && r.skipped === 1 && bodies.length === 1 && bodies[0].action === "upsert" && bodies[0].rows.length === 1, "sync all sends one upsert for one parcel and skips the simulated flag");
  ok(bodies[0].secret === "super-secret-value" && bodies[0].rows[0]["Driver Notes"] === "second" && bodies[0].rows[0]["Owner Name"] === "Christopher James Michie", "upsert body carries the secret and the merged row");
  ok(!JSON.stringify(bodies[0].rows).includes("super-secret-value") && !JSON.stringify(api.publicStatus()).includes("super-secret-value") && !JSON.stringify(api.publicStatus()).includes("sheet.example"), "status and sheet rows never include the secret or the webhook URL");
  const boom = sheets({ fetchImpl: async () => jsonRes({ ok: false, error: "unauthorized" }, 200) });
  r = await boom.syncOne(flag({ id: "z", parcelId: "77" }));
  ok(r.ok === false && /unauthorized/.test(r.error) && boom.publicStatus().lastError && boom.publicStatus().configured, "unauthorized webhook is recorded and does not throw");
  const down = sheets({ fetchImpl: async () => { throw new Error("connect ECONNREFUSED super-secret-value"); } });
  r = await down.syncOne(flag({ id: "z2", parcelId: "78" }));
  ok(r.ok === false && /ECONNREFUSED/.test(r.error) && !r.error.includes("super-secret-value") && !down.publicStatus().lastError.includes("super-secret-value"), "a dead webhook fails soft and scrubs the secret");
  const html = sheets({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => "<html>accounts.google.com serviceLogin</html>" }) });
  r = await html.syncOne(flag({ id: "z3", parcelId: "79" }));
  ok(/Anyone/.test(r.error), "an HTML login page tells you to deploy the web app as Anyone");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-hyd-"));
  const file = path.join(dir, "flags.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; } };
  const write = rows => fs.writeFileSync(file, JSON.stringify(rows));
  const remoteRow = sheets.formatRow(flag({ id: "sheet-1", parcelId: "99", address: "9 Oak St, Reston, VA 20191", tags: ["vacant"], note: "from sheet", driver: "Ali", ownerName: "Pat Lee", ownerMailing: "1 Mail St, Fairfax, VA 22030", ownerMailingParts: { street: "1 Mail St", city: "Fairfax", state: "VA", zip: "22030" } }));
  let gate; const opened = new Promise(res => { gate = res; });
  const hyd = sheets({ fetchImpl: async () => { await opened; return jsonRes({ ok: true, rows: [remoteRow] }); } });
  const hydP = hyd.hydrate(read, write);
  await hyd.locked(() => write([{ id: "local-1", parcelId: "55", address: "5 Local Rd, Reston, VA 20191", note: "from phone", at: "2026-12-02T00:00:00.000Z", tags: ["paint"], driver: "Sam" }]));
  gate();
  const hydR = await hydP;
  const both = read();
  ok(hydR.ok && hydR.hydrated === 1 && both.some(f => f.parcelId === "55" && f.note === "from phone") && both.some(f => f.parcelId === "99" && f.note === "from sheet" && f.ownerName === "Pat Lee"), "startup restore adds sheet rows and keeps a flag saved while the read was in flight");
  write([{ id: "keep", parcelId: "55", address: "5 Local Rd, Reston, VA 20191", note: "keep me", tags: ["paint"], driver: "Sam", at: "2026-12-02T00:00:00.000Z" }]);
  const failHyd = sheets({ fetchImpl: async () => { throw new Error("timeout"); } });
  const failR = await failHyd.hydrate(read, write);
  ok(failR.ok === false && /timeout/.test(failHyd.publicStatus().lastError) && read().length === 1 && read()[0].note === "keep me", "a failed startup read leaves the local flagged list alone");
  write([]);
  const emptyHyd = sheets({ fetchImpl: async () => jsonRes({ ok: true, rows: [remoteRow] }) });
  const emptyR = await emptyHyd.hydrate(read, write);
  ok(emptyR.hydrated === 1 && read().length === 1 && read()[0].driver === "Ali", "an empty local list is filled from the sheet");

  console.log("C. redirect follow (Apps Script answers POST with 302)");
  const final = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, inserted: 1, updated: 0, rows: [] })); });
  await new Promise(res => final.listen(0, "127.0.0.1", res));
  const finalUrl = "http://127.0.0.1:" + final.address().port + "/echo";
  const redir = http.createServer((req, res) => { res.writeHead(302, { Location: finalUrl }); res.end(); });
  await new Promise(res => redir.listen(0, "127.0.0.1", res));
  setEnv("http://127.0.0.1:" + redir.address().port + "/exec", "");
  const redirApi = sheets();
  r = await redirApi.syncOne(flag({ id: "redir", parcelId: "123" }));
  ok(r.ok === true && r.inserted === 1, "a 302 from the web app is followed and the JSON body is read");
  final.close(); redir.close();

  console.log("D. server: flagging stays up when the sheet fails");
  const badSheet = memorySheet(); const badSeen = [];
  const bad = await startMock(badSheet, { fail: true, seen: badSeen, secret: "sek" });
  let srv = boot({ port: 18931, url: bad.url, secret: "sek" });
  await srv.ready;
  let t0 = Date.now();
  r = await srv.call("POST", "/api/flags", flag({ id: "f-dead", parcelId: "0114 0001", note: "saved anyway" }));
  ok(r.s === 200 && r.j.ok && r.j.sheet === "queued" && Date.now() - t0 < 1500, "POST /api/flags returns immediately when the webhook returns 500");
  const st = await until(async () => { const s = await srv.call("GET", "/api/sheets/status"); return s.j.lastError ? s.j : null; });
  ok(/boom|HTTP 500/.test(st.lastError) && !JSON.stringify(st).includes(bad.url), "status shows the sheet error and not the webhook URL");
  r = await srv.call("GET", "/api/flags");
  ok(r.j.some(f => f.id === "f-dead" && f.note === "saved anyway" && !f.photo), "the flag is stored even though the sheet rejected it");
  r = await srv.call("POST", "/api/flags", flag({ id: "f-photo", parcelId: "0114 0002", photo: "data:image/jpeg;base64,AAAA", note: "pic" }));
  ok(r.s === 200, "a flag with a photo is accepted");
  r = await srv.call("GET", "/api/flags");
  ok(r.j.some(f => f.id === "f-photo" && f.photo == null), "photo bytes are not kept in the server flag store");
  srv.kill(); await bad.close();

  console.log("E. server: upsert, dedupe, and restore after an empty restart");
  const sheet = memorySheet(); const seen = [];
  const mock = await startMock(sheet, { seen, secret: "sek" });
  srv = boot({ port: 18932, url: mock.url, secret: "sek" });
  await srv.ready;
  r = await srv.call("GET", "/api/sheets/status");
  ok(r.s === 200 && r.j.configured === true && !JSON.stringify(r.j).includes("sek"), "status is public, says connected, and has no secret");
  r = await srv.call("POST", "/api/flags", flag({ id: "f-a", note: "first pass" }));
  ok(r.s === 200, "flag accepted");
  await until(() => sheet.rows.length === 1);
  ok(sheet.rows[0]["Dedupe Key"] === "pin:0114043A0022" && sheet.rows[0]["Driver Notes"] === "first pass" && sheet.rows[0]["Lead Status"] === "New" && sheet.rows[0]["Mailing Zip"] === "22030", "first sync inserts one CRM row");
  sheet.rows[0]["Lead Status"] = "Working";
  r = await srv.call("POST", "/api/flags", flag({ id: "f-b", parcelId: "0114043A0022", note: "second pass", ownerName: "", ownerMailing: "", ownerMailingParts: null, at: "2026-12-20T15:00:00.000Z" }));
  ok(r.s === 200, "second flag for the same parcel accepted");
  await until(() => sheet.rows.length === 1 && sheet.rows[0]["Driver Notes"] === "second pass");
  ok(sheet.rows.length === 1 && sheet.rows[0]["Owner Name"] === "Christopher James Michie" && sheet.rows[0]["Lead Status"] === "Working", "update upserts the same row, keeps the owner, and does not reset Lead Status");
  const before = sheet.rows.length;
  r = await srv.call("POST", "/api/flags", flag({ id: "f-sim", sim: true, parcelId: "0000 1111", note: "not real", driver: "Simulation (test)" }));
  ok(r.s === 200, "simulated flag is still saved for the admin list");
  await sleep(300);
  ok(sheet.rows.length === before, "simulated flag is not written to the sheet");
  r = await srv.call("POST", "/api/flags", { ...flag({ id: "f-skip", parcelId: "0114 0099", address: "99 Skip St, Reston, VA 20191", note: "backfill", ownerName: "Skip Owner" }), skipSheet: true });
  ok(r.s === 200 && r.j.sheet === "queued", "skipSheet flag is stored without its own webhook call");
  await sleep(200);
  ok(!sheet.rows.some(row => row["Parcel ID"] === "0114 0099"), "skipSheet did not push a row yet");
  r = await srv.call("POST", "/api/sheets/sync");
  ok(r.s === 200 && r.j.ok && r.j.synced >= 1, "manual sync all returns ok");
  await until(() => sheet.rows.some(row => String(row["Parcel ID"]).replace(/\s/g, "") === "01140099"));
  const ids = new Set(sheet.rows.map(row => row["Dedupe Key"]));
  ok(ids.size === sheet.rows.length, "manual sync does not create duplicate dedupe keys");
  srv.kill();

  console.log("F. server: empty data-store is refilled from the sheet");
  const again = boot({ port: 18933, url: mock.url, secret: "sek" });
  await again.ready;
  const restored = await until(async () => { const g = await again.call("GET", "/api/flags"); return g.j.length >= 2 ? g.j : null; });
  ok(restored.some(f => String(f.parcelId).replace(/\s/g, "") === "0114043A0022" && f.note === "second pass") && restored.some(f => String(f.parcelId).replace(/\s/g, "") === "01140099"), "a fresh server with an empty store restores flagged homes from the sheet");
  const st2 = await again.call("GET", "/api/sheets/status");
  ok(st2.j.hydratedCount >= 2 && st2.j.lastError == null, "status reports how many rows were restored and no error");
  again.kill();

  console.log("G. server: sheet not configured, and a hung webhook");
  srv = boot({ port: 18934, url: " ", secret: "" });
  await srv.ready;
  r = await srv.call("GET", "/api/sheets/status");
  ok(r.j.configured === false, "missing URL reports not configured");
  r = await srv.call("POST", "/api/flags", flag({ id: "f-off", parcelId: "0114 0088", note: "offline sheet" }));
  ok(r.s === 200 && r.j.sheet === "not-configured", "flagging works with no webhook configured");
  r = await srv.call("POST", "/api/sheets/sync");
  ok(r.s === 200 && r.j.configured === false && r.j.ok === false, "manual sync reports not connected instead of throwing");
  r = await srv.call("GET", "/api/flags");
  ok(r.j.some(f => f.id === "f-off"), "the flag is on the server");
  srv.kill();

  const hungSheet = memorySheet();
  const hung = await startMock(hungSheet, { hang: true, seen: [] });
  srv = boot({ port: 18935, url: hung.url, secret: "" });
  await srv.ready;
  t0 = Date.now();
  r = await srv.call("POST", "/api/flags", flag({ id: "f-hang", parcelId: "0114 0077", note: "do not wait" }));
  ok(r.s === 200 && Date.now() - t0 < 1500, "a webhook that never answers does not block flagging");
  r = await srv.call("GET", "/api/flags");
  ok(r.j.some(f => f.id === "f-hang" && f.note === "do not wait"), "the flag is saved while the webhook hangs");
  srv.kill(); await hung.close(); await mock.close();

  console.log("H. local rows survive a startup read that also has new rows");
  const mix = memorySheet();
  mix.rows.push(sheets.formatRow(flag({ id: "remote-only", parcelId: "0114 0066", address: "66 Remote Rd, Reston, VA 20191", note: "from sheet", ownerName: "Remy Owner" })));
  const mixMock = await startMock(mix, { seen: [], secret: "sek" });
  srv = boot({
    port: 18936, url: mixMock.url, secret: "sek",
    prime: store => fs.writeFileSync(path.join(store, "flags.json"), JSON.stringify([{ id: "local-only", parcelId: "0114 0055", address: "55 Local Rd, Reston, VA 20191", note: "typed on the phone", tags: ["paint"], driver: "Sam", at: "2026-12-18T00:00:00.000Z" }]))
  });
  await srv.ready;
  const mixed = await until(async () => { const g = await srv.call("GET", "/api/flags"); return g.j.some(f => f.id === "remote-only") ? g.j : null; });
  ok(mixed.some(f => f.id === "local-only" && f.note === "typed on the phone") && mixed.some(f => f.id === "remote-only" && f.note === "from sheet"), "startup merge keeps local flags and adds flags that exist only on the sheet");
  srv.kill(); await mixMock.close();

  setEnv(savedEnv.URL, savedEnv.SECRET);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("\n" + pass + " checks passed");
})().catch(e => { console.error("FAIL", e); setEnv(savedEnv.URL, savedEnv.SECRET); process.exit(1); });
