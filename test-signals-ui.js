// Phone-size UI test for distress signals. Seeds the server's cache (no network for the notices), then drives the real UI.
//   node test-signals-ui.js [out.png]      ( add BASE=https://host to run against a live deploy instead )
const puppeteer = require("puppeteer-core"), { spawn } = require("child_process"), path = require("path"), fs = require("fs"), os = require("os"), assert = require("assert");
const sleep = ms => new Promise(r => setTimeout(r, ms)); const OUT = process.argv[2] || path.join(__dirname, "screenshots-and-samples", "signals-ui.png");
const iso = d => new Date(Date.now() + d * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
let srv, dir; process.on("exit", () => { try { srv && srv.kill(); } catch {} });
(async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); let BASE = process.env.BASE;
  if (!BASE) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-sig-")); fs.cpSync(__dirname, dir, { recursive: true, filter: s => !/node_modules|\.git|data-store|screenshots|reston-data|letter-design|parcel-cache/.test(s) }); fs.mkdirSync(path.join(dir, "data-store"), { recursive: true });
    const e = (address, saleDate, trustee, href) => ({ address, city: "Reston", zip: "", saleDate, saleTime: "11:00 AM", href, trustee });
    const db = { sources: { siw: { ok: true, count: 0 }, ros: { ok: true, count: 0 }, fva: { ok: true, count: 3 }, tacs: { ok: true, count: 2 } }, matchedAt: new Date().toISOString(),
      mar: { "11606 vantage hill rd|22b": { at: Date.now(), pins: ["0172 38060022B"] } },
      pre: { at: new Date().toISOString(), raw: { siw: [], ros: [], fva: [e("2260 Coppersmith Square", iso(60), "Test Trustee LLP", "/listing/a/"), e("11606 Vantage Hill Rd, Unit 22B", iso(15), "Other Trustee LLC", "/listing/b/"), e("1 Nowhere Pl", iso(9), "T", "/listing/c/")] } },
      tax: { at: new Date().toISOString(), url: "https://taxva.com/rs-tax-sales/fairfax-county-initial-advertisement-3/", rows: [{ taxMap: "0262-06010052", pin: "026206010052", address: "2260 Coppersmith Square, Reston", noticeDate: "2026-09-01", amount: null, link: "https://taxva.com/rs-tax-sales/fairfax-county-initial-advertisement-3/" }, { taxMap: "0172-36440022B", pin: "017236440022B", address: "1544 Northgate Square, Apt. 22B, Reston", noticeDate: "2026-09-01", amount: null, link: "https://taxva.com/x/" }] } };
    fs.writeFileSync(path.join(dir, "data-store", "signals.json"), JSON.stringify(db));
    srv = spawn("node", ["server.js"], { cwd: dir, env: { ...process.env, PORT: "18720", ADMIN_PASSWORD: "pw" }, stdio: "ignore" }); BASE = "http://127.0.0.1:18720";
  }
  for (let i = 0; i < 40; i++) { try { await fetch(BASE + "/api/status"); break; } catch { await sleep(200); } }
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] }), pg = await b.newPage(), errs = []; pg.on("pageerror", e => errs.push(e.message));
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await pg.goto(BASE, { waitUntil: "networkidle0" }); await pg.evaluate(() => localStorage.clear()); await pg.reload({ waitUntil: "networkidle0" });
  await pg.click('.bottomnav button[data-tab="reston"]'); await pg.evaluate(() => window.D4D_RESTON.ready); await sleep(2500);
  const rings = await pg.evaluate(() => ({ pf: document.querySelectorAll(".hp-pf").length, tx: document.querySelectorAll(".hp-tx").length }));
  // zoom onto the Coppersmith townhome so the ring is on screen
  await pg.evaluate(async () => { const h = (await (await fetch("/data/reston-homes.json")).json()).find(h => h.pin === "0262 06010052"); window.D4D_RESTON.getMap().setView([h.lat, h.lon], 18); }); await sleep(1500);
  const vis = await pg.evaluate(() => ({ pf: document.querySelectorAll(".hp-pf .sgb.pf").length, tx: document.querySelectorAll(".hp-tx .sgb.tx").length, both: document.querySelectorAll(".hp-pf.hp-tx").length }));
  console.log("rings on map (visible markers):", JSON.stringify({ ...rings, ...vis })); assert(vis.pf >= 1 && vis.tx >= 1 && vis.both >= 1, "badges render");
  await pg.screenshot({ path: OUT.replace(".png", "-map.png") });
  // Signals-only toggle
  await pg.click("#rSig"); await sleep(1200); const only = await pg.evaluate(() => document.querySelectorAll(".leaflet-marker-icon.hp").length); const st = await pg.evaluate(() => document.querySelector("#rStatus").innerText);
  console.log("signals-only visible dots:", only, "|", st); assert(only >= 1 && only <= 5); await pg.screenshot({ path: OUT.replace(".png", "-only.png") });
  // Tax card
  await pg.evaluate(async () => { const h = (await (await fetch("/data/reston-homes.json")).json()).find(h => h.pin === "0262 06010052"); window.D4D_RESTON.openFlag(h); }); await sleep(7000);
  const card = await pg.evaluate(() => document.querySelector("#taxCard").innerText), badges = await pg.evaluate(() => document.querySelector("#fBadges").innerText);
  console.log("badges:", badges.replace(/\n/g, " | ")); console.log("card signals:", (card.match(/SIGNALS[\s\S]*?(?=\n[A-Z ]{5,}\n|$)/) || [card.slice(0, 400)])[0].replace(/\n/g, " | ").slice(0, 500));
  assert(/Pre-foreclosure/.test(card) && /Delinquent taxes/.test(card) && /Test Trustee LLP/.test(card)); await pg.evaluate(() => document.querySelector("#taxCard").scrollIntoView()); await pg.screenshot({ path: OUT });
  // Condo building summary
  await pg.click("#fX"); await pg.evaluate(() => { document.querySelector("#rCondos").click(); }); await sleep(500);
  await pg.evaluate(async () => { const c = (await (await fetch("/data/reston-condos.json")).json()).find(c => /Vantage Hill/.test(c.name)); window.D4D_RESTON.openCondo(c); }); await sleep(3500);
  const cc = await pg.evaluate(() => document.querySelector("#taxCard").innerText); console.log("condo card:", cc.replace(/\n/g, " | ").slice(0, 300)); assert(/Pre-foreclosure \(unit 22B\)/i.test(cc.replace(/\s+/g, " ")));
  // Admin
  await pg.click("#fX"); await pg.evaluate(() => window.D4D_APP.showTab("admin")); await pg.click('.bottomnav button[data-tab="admin"]'); await sleep(3500);
  const adm = await pg.evaluate(() => document.querySelector("#aSignals").innerText); console.log("admin:", adm.replace(/\n/g, " | ").slice(0, 900)); assert(/1 Nowhere Pl/.test(adm) && /Reston matches/.test(adm));
  await pg.evaluate(() => document.querySelector("#aSignals").scrollIntoView()); await pg.screenshot({ path: OUT.replace(".png", "-admin.png") });
  console.log("errors:", JSON.stringify(errs)); assert(!errs.length);
  const g = await fetch(BASE + "/api/skiptrace", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); console.log("skiptrace without password ->", g.status); assert([401, 503].includes(g.status));
  await b.close(); srv && srv.kill(); dir && fs.rmSync(dir, { recursive: true, force: true }); console.log("UI test passed");
})().catch(e => { console.error("FAILED:", e.message); process.exit(1); });
