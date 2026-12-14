// Phone-size test of the tax record card on a running app.
//   BASE=http://localhost:8099 node test-taxcard.js [out.png] [homeId ...]
// Taps the REAL map pin for each home id (default: three samples), checks the card, saves a screenshot of the first.
const puppeteer = require("puppeteer-core"), fs = require("fs"), path = require("path");
const BASE = process.env.BASE || "http://localhost:8080", sleep = ms => new Promise(r => setTimeout(r, ms));
const out = process.argv[2] || path.join(__dirname, "screenshots-and-samples", "tax-card.png"), ids = process.argv.slice(3);
(async () => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  const pg = await b.newPage(), errors = [];
  pg.on("pageerror", e => errors.push(e.message)); pg.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  pg.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await pg.goto(BASE, { waitUntil: "networkidle0" }); await pg.evaluate(() => localStorage.clear());
  await pg.click('.bottomnav button[data-tab="reston"]'); await pg.evaluate(() => window.D4D_RESTON.ready); await sleep(2500);
  const homes = await pg.evaluate(async () => (await (await fetch("/data/reston-homes.json")).json()));
  const pick = ids.length ? ids.map(i => homes.find(h => h.id === i)) : [homes.find(h => h.a === "11589 Lake Newport Rd") || homes[0], homes.find(h => h.t === "T"), homes[500]];
  let first = true;
  for (const h of pick) {
    await pg.evaluate((h) => { const m = window.D4D_RESTON.getMap(); m.setView([h.lat, h.lon], 19, { animate: false }); }, h); await sleep(900);
    const xy = await pg.evaluate((h) => { const m = window.D4D_RESTON.getMap(), p = m.latLngToContainerPoint([h.lat, h.lon]), r = m.getContainer().getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; }, h);
    await pg.mouse.click(xy.x, xy.y); await sleep(5500);
    const info = await pg.evaluate(() => ({ open: !document.querySelector("#flagSheet").hidden, addr: document.querySelector("#fAddr").textContent, badges: document.querySelector("#fBadges").innerText, card: document.querySelector("#taxCard").innerText.replace(/\n+/g, " | ").slice(0, 900) }));
    console.log(h.id, h.a, JSON.stringify(info));
    if (first) { await pg.screenshot({ path: out }); console.log("screenshot ->", out); first = false; }
    await pg.click("#fX"); await sleep(300);
  }
  // recently sold toggle + condo card
  await pg.click("#rSold"); await sleep(800); console.log("sold highlighted markers:", await pg.evaluate(() => document.querySelectorAll(".hp-sold").length));
  await pg.click("#rCondos"); await pg.evaluate(() => { const m = window.D4D_RESTON.getMap(); m.setView([38.948374, -77.35029], 17, { animate: false }); }); await sleep(900);
  const cxy = await pg.evaluate(() => { const e = document.querySelector(".condo-pin"); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await pg.mouse.click(cxy.x, cxy.y); await sleep(4000);
  console.log("condo:", await pg.evaluate(() => ({ addr: document.querySelector("#fAddr").textContent, flagBoxHidden: document.querySelector("#fFlagBox").hidden, card: document.querySelector("#taxCard").innerText.replace(/\n+/g, " | ").slice(0, 500) })));
  console.log("errors:", JSON.stringify(errors)); await b.close();
})();
