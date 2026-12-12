// End-to-end smoke test at phone width. Run with the server up: node test-e2e.js
const puppeteer = require("puppeteer-core"); const path = require("path"); const fs = require("fs");
const OUT = path.join(__dirname, "screenshots-and-samples");
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  const pg = await b.newPage();
  await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await pg.target().createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: OUT });
  pg.on("dialog", d => { console.log("dialog:", d.message().split("\n")[0]); d.accept(); });
  pg.on("pageerror", e => console.log("PAGE ERROR", e.message));
  await pg.goto("http://localhost:8080", { waitUntil: "networkidle0" });
  await pg.evaluate(() => localStorage.clear()); await pg.reload({ waitUntil: "networkidle0" });

  async function add(addr, tags, note) {
    await pg.click("#addr", { clickCount: 3 }); await pg.type("#addr", addr);
    for (const t of tags) await pg.click(`.tag[data-id="${t}"]`);
    if (note) await pg.type("#noteIn", note);
    if (addr.startsWith("11589")) await pg.screenshot({ path: path.join(OUT, "1-drive-screen.png") });
    await pg.click("#saveBtn");
    await pg.waitForFunction(() => !JSON.parse(localStorage.getItem("d4d.props.v1")).some(p => p.lookupStatus === "pending"), { timeout: 30000 });
    console.log("saved:", await pg.$eval("#saveMsg", e => e.textContent));
    await sleep(1200); // be polite to Nominatim (1 req/sec)
  }
  await add("11589 Lake Newport Rd, Reston, VA 20194", ["overgrown", "mail"], "TEST ENTRY - not a real observation");
  await add("3203 Lorcom Ln, Arlington, VA 22207", ["paint", "vacant"], "TEST ENTRY - not a real observation");
  const props = await pg.evaluate(() => JSON.parse(localStorage.getItem("d4d.props.v1")));
  props.forEach(p => console.log(JSON.stringify({ addr: p.standardized, county: p.county, parcel: p.parcelId, lat: p.lat, lon: p.lon, assessed: p.assessedValue, yr: p.yearBuilt, sqft: p.sqft, cond: p.condition, sale: p.lastSaleDate, salePrice: p.lastSalePrice, ownerMailing: p.ownerMailing, owner: p.ownerName })));

  await pg.click('.bottomnav button[data-tab="list"]'); await sleep(400);
  await pg.screenshot({ path: path.join(OUT, "2-list-screen.png") });
  await pg.click("#csvBtn"); await sleep(800);

  await pg.click('.bottomnav button[data-tab="map"]'); await sleep(3500);
  await pg.screenshot({ path: path.join(OUT, "3-map-screen.png") });

  await pg.evaluate(id => window.D4D_APP.openDetail(id), props[1].id); await sleep(500);
  await pg.screenshot({ path: path.join(OUT, "4-detail-top.png") });
  await pg.evaluate(() => document.querySelector("#sheet").scrollTo(0, 99999)); await sleep(300);
  await pg.screenshot({ path: path.join(OUT, "5-detail-mail.png") });
  console.log("links:", await pg.$$eval(".linkbtn", as => as.map(a => a.textContent.trim() + " -> " + a.href)));
  await pg.click("#pdfBtn"); await sleep(800);
  await pg.click("#campBtn"); await sleep(500);
  await pg.click("#skipBtn"); await sleep(300);
  await pg.click("#sheetClose");
  await pg.click('.bottomnav button[data-tab="mail"]'); await sleep(400);
  await pg.screenshot({ path: path.join(OUT, "6-mail-queue.png") });
  await pg.click("#allPdf"); await sleep(800);
  await pg.click("#schedCsv"); await sleep(800);
  // reload persistence check
  await pg.reload({ waitUntil: "networkidle0" });
  console.log("after reload count badge:", await pg.$eval("#countBadge", e => e.textContent), "| mail rows:", await pg.evaluate(() => JSON.parse(localStorage.getItem("d4d.mail.v1")).length));
  await b.close();
  console.log("files:", fs.readdirSync(OUT));
})();
