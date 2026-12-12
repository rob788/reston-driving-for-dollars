// Reston coverage smoke test (phone width). Server must be running: node test-reston.js
const puppeteer = require("puppeteer-core"), path = require("path"), fs = require("fs");
const SHOTS = "/workspace/screenshots-and-samples", DL = path.join(__dirname, "screenshots-and-samples");
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  const ctx = b.defaultBrowserContext(); await ctx.overridePermissions("http://localhost:8080", ["geolocation"]);
  const pg = await b.newPage(); const errors = [];
  pg.on("pageerror", e => errors.push(e.message)); pg.on("console", m => { if (m.type() === "error") errors.push(m.text()); }); pg.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });
  pg.on("dialog", d => { console.log("dialog:", d.message().replace(/\n/g, " | ")); d.accept(); });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await pg.target().createCDPSession(); await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL });
  await pg.goto("http://localhost:8080", { waitUntil: "networkidle0" }); await pg.evaluate(() => localStorage.clear()); await pg.reload({ waitUntil: "networkidle0" });

  // 1) real GPS path (watchPosition) on a real street, then remove it (test only)
  await pg.click('.bottomnav button[data-tab="reston"]'); await pg.evaluate(() => window.D4D_RESTON.ready); await sleep(1500);
  const seg = await pg.evaluate(async () => (await (await fetch("/data/reston-streets.json")).json()).find(s => s.n === "Steeplechase Dr" && s.len > 150));
  await pg.type("#rDriver", "GPS Test");
  await pg.setGeolocation({ latitude: seg.g[0][1], longitude: seg.g[0][0], accuracy: 8 });
  await pg.click("#rStart"); await sleep(800);
  const dense = []; for (let i = 1; i < seg.g.length; i++) { const a = seg.g[i - 1], c = seg.g[i]; const d = Math.hypot((c[0] - a[0]) * 86500, (c[1] - a[1]) * 110540), n = Math.max(1, Math.round(d / 10)); for (let k = 0; k < n; k++) dense.push([a[0] + (c[0] - a[0]) * k / n, a[1] + (c[1] - a[1]) * k / n]); } dense.push(seg.g[seg.g.length - 1]);
  for (const p of dense) { await pg.setGeolocation({ latitude: p[1], longitude: p[0], accuracy: 8 }); await sleep(800); }
  const gps = await pg.evaluate(() => { const s = window.D4D_RESTON.state().active; return { id: s.id, pts: s.points.length, segs: s.segments, wake: document.querySelector("#rWake").textContent }; });
  console.log("GPS test:", JSON.stringify(gps), "target", seg.id, seg.n);
  await pg.click("#rEnd"); await sleep(2500);
  // remove GPS test session (server file + local) so Rob's real coverage stays clean
  const sf = path.join(__dirname, "data-store", "sessions", gps.id + ".json"); console.log("server verified for GPS test:", fs.existsSync(sf) ? Object.keys(JSON.parse(fs.readFileSync(sf)).verified) : "not uploaded");
  if (fs.existsSync(sf)) fs.unlinkSync(sf);
  await pg.evaluate(() => localStorage.clear()); 
  // restart server state for sessions is in-memory too: handled by test runner restarting server after this step
  await b.close(); console.log("errors:", errors);
})();
