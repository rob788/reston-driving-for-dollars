// Phone-size UI test of the mail screens against a LOCAL MOCK of Lob (no Lob account).
//   node test-mail-ui.js [out.png]      Spawns mock Lob + the app in TEST mode, drives the real UI.
const puppeteer = require("puppeteer-core"), { spawn } = require("child_process"), path = require("path"), fs = require("fs"), os = require("os");
const mock = require("./test-support/mock-lob"), sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = process.argv[2] || path.join(__dirname, "screenshots-and-samples", "lob-mail-ui.png");
(async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const lob = await mock.start(0), dir = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-ui-")); fs.cpSync(__dirname, dir, { recursive: true, filter: s => !/node_modules|\.git|data-store|screenshots|reston-data|letter-design|reference/.test(s) });
  const srv = spawn("node", ["server.js"], { cwd: dir, env: { ...process.env, PORT: "18710", LOB_API_KEY: "test_uitestkey", ADMIN_PASSWORD: "pw", LOB_API_BASE: "http://127.0.0.1:" + lob.port, LOB_EST_COST_PER_LETTER: "1.10" }, stdio: "ignore" });
  const BASE = "http://127.0.0.1:18710"; for (let i = 0; i < 40; i++) { try { await fetch(BASE + "/api/mail/status"); break; } catch { await sleep(200); } }
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] }), pg = await b.newPage(), errs = [], dialogs = [];
  pg.on("pageerror", e => errs.push(e.message)); let accept = true; pg.on("dialog", d => { dialogs.push(d.type() + ": " + d.message().replace(/\n/g, " | ").slice(0, 160)); accept ? d.accept() : d.dismiss(); });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await pg.goto(BASE, { waitUntil: "networkidle0" }); await pg.evaluate(() => { localStorage.clear(); localStorage.setItem("d4d.adminpw", "pw"); }); await pg.reload({ waitUntil: "networkidle0" });
  await pg.click('.bottomnav button[data-tab="reston"]'); await pg.evaluate(() => window.D4D_RESTON.ready); await sleep(1500);
  // flag an absentee house through the real tax card so the property has owner + mailing
  await pg.evaluate(async () => { const h = (await (await fetch("/data/reston-homes.json")).json()).find(h => h.pin === "0114 02090053"); window.D4D_RESTON.openFlag(h); }); await sleep(6000);
  await pg.click("#fJump"); await pg.click("#fTags .tag"); await pg.click("#fSave"); await sleep(3000);
  const prop = await pg.evaluate(() => { const p = window.D4D_APP.getProps()[0]; return { id: p.id, owner: p.ownerName, mail: p.ownerMailing, sal: p.ownerSalutation }; }); console.log("flagged prop:", JSON.stringify(prop));
  await pg.evaluate(id => { window.D4D_APP.showTab("list"); window.D4D_APP.openDetail(id); }, prop.id); await sleep(1500);
  await pg.click("#lobSend"); await sleep(6000);
  await pg.evaluate(id => window.D4D_APP.openDetail(id), prop.id); await sleep(1200);
  await pg.evaluate(() => document.querySelector("#lobSec").scrollIntoView()); await sleep(500);
  await pg.screenshot({ path: OUT }); console.log("screenshot ->", OUT);
  const l = [...lob.letters.values()].pop(); console.log("Lob received:", JSON.stringify(l && { to: l.to, from: l.from.name, color: l.color, placement: l.address_placement, pdfBytes: l.pdfBytes }));
  console.log("property mailLog:", JSON.stringify(await pg.evaluate(() => window.D4D_APP.getProps()[0].mailLog)));
  await pg.evaluate(id => window.D4D_APP.openDetail(id), prop.id); await sleep(800);
  console.log("card text:", (await pg.evaluate(() => document.querySelector("#lobSec").innerText)).replace(/\n+/g, " | ").slice(0, 400));
  accept = false; await pg.click("#lobSend"); await sleep(1500); accept = true; console.log("2nd send attempt (user declines the 30-day duplicate warning) -> lob letters:", lob.letters.size, "(duplicate guard should keep this at 1)");
  // second flagged house (so "Mail all flagged" has something to send)
  await pg.evaluate(async () => { const h = (await (await fetch("/data/reston-homes.json")).json()).find(h => h.pin === "0261 11020007"); window.D4D_APP.showTab("reston"); window.D4D_RESTON.openFlag(h); }); await sleep(6000);
  await pg.click("#fJump"); await pg.click("#fTags .tag"); await pg.click("#fSave"); await sleep(2500);
  // Admin
  await pg.click("#sheetClose"); await sleep(300);
  await pg.evaluate(() => window.D4D_APP.showTab("admin")); await pg.click('.bottomnav button[data-tab="admin"]'); await sleep(2500);
  console.log("admin mail log:", (await pg.evaluate(() => document.querySelector("#mLog").innerText)).replace(/\n+/g, " | ").slice(0, 300));
  await pg.click("#mAll"); await sleep(4000); console.log("mail-all preview:", (await pg.evaluate(() => document.querySelector("#mailModal").innerText)).replace(/\n+/g, " | ").slice(0, 400));
  await pg.screenshot({ path: OUT.replace(".png", "-batch.png") });
  await pg.click("#mmGo"); await sleep(9000); console.log("batch result:", (await pg.evaluate(() => document.querySelector("#mmProg").innerText)), "| Lob letters now:", lob.letters.size);
  console.log("dialogs:", dialogs.join("\n   ")); console.log("errors:", JSON.stringify(errs));
  await b.close(); srv.kill(); lob.close(); fs.rmSync(dir, { recursive: true, force: true });
})();
