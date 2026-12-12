// Simulated drive + admin dashboard screenshots. Server must be running.
const puppeteer = require("puppeteer-core"), path = require("path"), fs = require("fs");
const SHOTS = "/workspace/screenshots-and-samples", DL = path.join(__dirname, "screenshots-and-samples");
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  const pg = await b.newPage(); const errors = [];
  pg.on("pageerror", e => errors.push(e.message)); pg.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });
  pg.on("dialog", d => { console.log("dialog:", d.message().replace(/\n/g, " | ")); d.accept(); });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await pg.target().createCDPSession(); await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL });
  await pg.goto("http://localhost:8080", { waitUntil: "networkidle0" }); await pg.evaluate(() => localStorage.clear()); await pg.reload({ waitUntil: "networkidle0" });
  await pg.click('.bottomnav button[data-tab="reston"]'); await pg.evaluate(() => window.D4D_RESTON.ready); await sleep(1500);
  await pg.select("#rZone", "hunters-woods"); await sleep(500);
  // run the in-app Simulate button flow (faster tick for the test)
  await pg.evaluate(() => new Promise(res => { window.__simDone = false; window.D4D_RESTON.simulate({ segments: 60, speed: 6, interval: 40, onDone: () => { window.__simDone = true; } }); res(); }));
  await pg.waitForFunction(() => { const a = window.D4D_RESTON.state().active; return a && a.segments.length >= 25; }, { timeout: 120000 });
  await pg.evaluate(() => { document.querySelector("#rFollow").checked = false; });
  await pg.setViewport({ width: 390, height: 1240, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(400);
  await pg.evaluate(() => { const s = window.D4D_RESTON.state().active; window.__dmapFit && window.__dmapFit(s.points.map(p => [p[0], p[1]])); });
  await sleep(1800);
  await pg.screenshot({ path: path.join(SHOTS, "reston-driver-coverage-map.png") });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await pg.waitForFunction(() => window.__simDone, { timeout: 180000 }); await sleep(3000);
  const st = await pg.evaluate(() => { const s = window.D4D_RESTON.state(); return { sessions: s.sessions.length, outbox: s.outbox.length, last: { segs: new Set(s.sessions[0].segments).size, pts: s.sessions[0].points.length, flags: s.sessions[0].flags.length, mi: (s.sessions[0].distM / 1609.34).toFixed(2) } }; });
  console.log("sim result:", JSON.stringify(st));
  // zoomed-in driver view of the result with house pins
  await pg.evaluate(() => { const s = window.D4D_RESTON.state().sessions[0]; const p = s.points[Math.floor(s.points.length / 2)]; return p; }).then(async p => {
    await pg.evaluate(p => { document.querySelector("#rFollow").checked = false; }, p); });
  // Admin
  await pg.click('.bottomnav button[data-tab="admin"]'); await sleep(800);
  await pg.click("#aSim"); await sleep(2500);
  await pg.setViewport({ width: 390, height: 1500, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(800);
  await pg.screenshot({ path: path.join(SHOTS, "reston-admin-dashboard.png") });
  const full = await pg.evaluate(() => document.querySelector("main").scrollHeight);
  await pg.setViewport({ width: 390, height: Math.min(full + 80, 6000), deviceScaleFactor: 1.5, isMobile: true, hasTouch: true }); await sleep(1200);
  await pg.evaluate(() => { const r = document.querySelector("[data-replay]"); r && r.click(); }); await sleep(13000);
  await pg.screenshot({ path: path.join(SHOTS, "reston-admin-dashboard-full.png"), fullPage: true });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const adminTxt = await pg.evaluate(() => ({ overall: document.querySelector("#aOverall").innerText.replace(/\n+/g, " | "), sessions: document.querySelector("#aSessions").innerText.replace(/\n+/g, " | "), flags: document.querySelector("#aFlags").innerText.replace(/\n+/g, " | "), streets: document.querySelector("#aStreetCount").innerText }));
  console.log("admin:", JSON.stringify(adminTxt, null, 1));
  await pg.select("#aStreetF", "driven"); await sleep(400); console.log("driven streets list:", await pg.$eval("#aStreetCount", e => e.textContent), (await pg.$eval("#aStreets", e => e.innerText)).split("\n").slice(0, 6).join(" | "));
  await pg.click("#aExport"); await sleep(1000);
  // designed letter from the flagged property
  console.log("errors so far:", errors);
  const pid = await pg.evaluate(() => (window.D4D_APP.getProps()[0] || {}).id);
  await pg.evaluate(id => window.D4D_APP.openDetail(id), pid); await sleep(600);
  await pg.click("#pdf3Btn"); await sleep(3000);
  await b.close(); console.log("errors:", errors); console.log("downloads:", fs.readdirSync(DL).filter(f => /2026-12-1/.test(f)));
})();
