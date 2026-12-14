// Unit/integration test for lob.js + the admin-password gate, against a LOCAL MOCK of Lob. No network, no Lob account.
//   node test-mail.js
const { spawn } = require("child_process"), path = require("path"), assert = require("assert"), fs = require("fs"), os = require("os");
const mock = require("./test-support/mock-lob");
const sleep = ms => new Promise(r => setTimeout(r, ms)); let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log("  ✓", m); };
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(3000, 32), Buffer.from("\n%%EOF")]).toString("base64");
const item = (o = {}) => ({ propId: "p1", parcelId: "0114 043A0022", property: "11589 Lake Newport Rd", ownerName: "Christopher James Michie", mailing: { street: "12275 Sweet Willow Ln", city: "Fairfax", state: "VA", zip: "22030" }, letterNo: 1, pdf: PDF, ...o });
async function boot(env, port) {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-")); // isolated data-store copy
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d4d-app-")); fs.cpSync(__dirname, dir, { recursive: true, filter: s => !/node_modules|\.git|data-store|screenshots|reston-data|letter-design|reference/.test(s) });
  const p = spawn("node", ["server.js"], { cwd: dir, env: { ...process.env, PORT: port, LOB_API_KEY: "", ADMIN_PASSWORD: "", LOB_API_BASE: "", ...env }, stdio: "ignore" });
  const base = "http://127.0.0.1:" + port; for (let i = 0; i < 50; i++) { try { await fetch(base + "/api/mail/status"); break; } catch { await sleep(150); } }
  const call = async (m, u, body, pw) => { const r = await fetch(base + u, { method: m, headers: { "Content-Type": "application/json", ...(pw ? { "X-Admin-Password": pw } : {}) }, body: body && m !== "GET" ? JSON.stringify(body) : undefined }); let j = {}; try { j = await r.json(); } catch {} return { s: r.status, j }; };
  return { call, kill: () => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }); }, base };
}
(async () => {
  const lob = await mock.start(0), LB = "http://127.0.0.1:" + lob.port;
  console.log("A. nothing configured (like Render today)");
  let a = await boot({}, 18701);
  let r = await a.call("GET", "/api/mail/status"); ok(r.s === 200 && r.j.connected === false && r.j.adminConfigured === false, "status is public and says not connected");
  for (const [m, u] of [["POST", "/api/mail/send"], ["POST", "/api/mail/preview"], ["GET", "/api/mail/log"], ["GET", "/api/mail/settings"], ["POST", "/api/mail/settings"], ["POST", "/api/mail/refresh"], ["POST", "/api/mail/auth"]]) { r = await a.call(m, u, {}, "anything"); ok(r.s === 503, `${m} ${u} refuses when ADMIN_PASSWORD unset (503)`); }
  a.kill();

  console.log("B. ADMIN_PASSWORD set, no Lob key");
  let b = await boot({ ADMIN_PASSWORD: "s3cret-pw" }, 18702);
  r = await b.call("POST", "/api/mail/send", { item: item() }); ok(r.s === 401, "send without password -> 401");
  r = await b.call("POST", "/api/mail/send", { item: item() }, "wrong"); ok(r.s === 401, "send with wrong password -> 401");
  r = await b.call("GET", "/api/mail/log", null, "wrong"); ok(r.s === 401, "log with wrong password -> 401");
  r = await b.call("POST", "/api/mail/settings", { color: true }); ok(r.s === 401, "settings change without password -> 401");
  r = await b.call("POST", "/api/mail/auth", {}, "s3cret-pw"); ok(r.s === 200 && r.j.ok, "correct password accepted");
  r = await b.call("POST", "/api/mail/send", { item: item() }, "s3cret-pw"); ok(r.s === 503 && /not connected/i.test(r.j.error), "correct password but no LOB_API_KEY -> 'Mail not connected yet'");
  for (let i = 0; i < 9; i++) await b.call("POST", "/api/mail/auth", {}, "bad" + i);
  r = await b.call("POST", "/api/mail/auth", {}, "s3cret-pw"); ok(r.s === 429, "brute force is rate-limited (429) even for the right password");
  b.kill();

  console.log("C. TEST key (mock Lob)");
  let c = await boot({ ADMIN_PASSWORD: "pw", LOB_API_KEY: "test_abc123SECRETKEY", LOB_API_BASE: LB, LOB_EST_COST_PER_LETTER: "1.10" }, 18703);
  r = await c.call("GET", "/api/mail/status"); ok(r.j.connected && r.j.testMode && r.j.mode === "test" && !JSON.stringify(r.j).includes("SECRETKEY"), "status says TEST MODE and never contains the key");
  r = await c.call("GET", "/api/mail/settings", null, "pw"); ok(r.j.color === false && r.j.doubleSided === false && r.j.mailType === "usps_first_class", "defaults: B&W, single-sided, First Class");
  r = await c.call("POST", "/api/mail/send", { item: item({ pdf: "bm90LWEtcGRm" }) }, "pw"); ok(r.s === 400, "non-PDF payload rejected");
  r = await c.call("POST", "/api/mail/send", { item: item({ mailing: { street: "1 Main", city: "X", state: "VA", zip: "12" } }) }, "pw"); ok(r.s === 422, "incomplete address rejected");
  r = await c.call("POST", "/api/mail/send", { item: item() }, "pw"); ok(r.s === 200 && r.j.entry.status === "created" && r.j.entry.lobId.startsWith("ltr_") && r.j.entry.previewUrl, "letter created with Lob id + PDF preview link");
  const l1 = [...lob.letters.values()].pop();
  ok(l1.to.name === "Christopher James Michie" && l1.to.address_line1 === "12275 Sweet Willow Ln" && l1.to.address_zip === "22030", "sent to owner's MAILING address with owner name");
  ok(l1.from.name === "The CAZA Group" && l1.from.address_line1 === "11600 Sunrise Valley Dr" && l1.from.address_line2 === "Suite 470" && l1.from.address_zip === "20191", "return address is CAZA, Suite 470");
  ok(l1.color === false && l1.double_sided === false && l1.mail_type === "usps_first_class" && l1.address_placement === "insert_blank_page" && l1.pdfBytes > 1000, "Lob got B&W, single-sided, First Class, PDF file");
  ok(r.j.entry.note && /TEST mode/i.test(r.j.entry.note), "test-mode verification gap is noted on the log entry");
  r = await c.call("POST", "/api/mail/send", { item: item() }, "pw"); ok(r.s === 409 && r.j.code === "duplicate", "same owner within 30 days -> 409 duplicate");
  r = await c.call("POST", "/api/mail/send", { item: item({ propId: "other", ownerName: "Christopher James Michie" }) }, "pw"); ok(r.s === 409, "duplicate is detected by owner+address even for a different property id");
  r = await c.call("POST", "/api/mail/send", { item: item(), override: true }, "pw"); ok(r.s === 200 && r.j.entry.override === true, "explicit override mails again and is logged as override");
  r = await c.call("POST", "/api/mail/send", { item: item({ propId: "p2", ownerName: "", ownerWithheld: true, mailing: { street: "1805 Horseback Tr", city: "Vienna", state: "VA", zip: "22182" } }) }, "pw");
  ok(r.s === 200 && [...lob.letters.values()].pop().to.name === "Current Owner", "withheld owner is addressed to 'Current Owner'");
  r = await c.call("POST", "/api/mail/send", { item: item({ propId: "p3", ownerName: "Reston Valley Condominiums Association of Unit Owners Incorporated", mailing: { street: "5 Elm St", city: "Reston", state: "VA", zip: "20190" } }) }, "pw");
  ok(r.s === 200 && [...lob.letters.values()].pop().to.name.length <= 40, "names over 40 chars are shortened to Lob's limit");
  r = await c.call("POST", "/api/mail/preview", { items: [{ key: "a", ...item({ propId: "p1" }) }, { key: "b", ...item({ propId: "p9", ownerName: "Jane Doe", mailing: { street: "9 Oak Ct", city: "Reston", state: "VA", zip: "20191" } }) }, { key: "c", ...item({ propId: "p8", mailing: { street: "", city: "", state: "", zip: "" } }) }] }, "pw");
  ok(r.j.total === 3 && r.j.sendable === 1 && r.j.duplicates === 1 && r.j.problems === 1 && r.j.estTotal === 1.1 && r.j.mode === "test", "batch preview: count, duplicates, problems, estimated cost (from LOB_EST_COST_PER_LETTER)");
  r = await c.call("POST", "/api/mail/refresh", { ids: [l1.id] }, "pw"); ok(r.j.log[0].tracking && /test/i.test(r.j.log[0].tracking), "tracking refresh works (test letters report 'nothing mailed')");
  l1.tracking_events = [{ name: "In Transit", time: "2026-12-16T10:00:00Z" }, { name: "Delivered", time: "2026-12-19T10:00:00Z" }];
  r = await c.call("POST", "/api/mail/refresh", { ids: [l1.id] }, "pw"); ok(r.j.log[0].tracking === "Delivered", "tracking pulls latest USPS event from Lob (Delivered)");
  r = await c.call("GET", "/api/mail/log", null, "pw"); ok(r.j.log.length >= 4 && r.j.log.every(e => e.at && e.lobId && e.to && e.status), "mail log has date, Lob id, address, status for every send");
  ok(!JSON.stringify(r.j).includes("SECRETKEY"), "mail log never contains the API key");
  r = await c.call("POST", "/api/mail/settings", { color: true }, "pw"); ok(r.j.color === true, "color is a setting");
  await c.call("POST", "/api/mail/send", { item: item({ propId: "p5", ownerName: "Pat Q Public", mailing: { street: "7 Pine Ct", city: "Reston", state: "VA", zip: "20191" } }) }, "pw"); ok([...lob.letters.values()].pop().color === true, "color setting is passed to Lob");
  const pub = await fetch(c.base + "/config.js").then(x => x.text()) + await fetch(c.base + "/reston.js").then(x => x.text()) + await fetch(c.base + "/index.html").then(x => x.text()); ok(!pub.includes("SECRETKEY") && !pub.includes("ADMIN_PASSWORD=") , "key and password never appear in files served to the browser");
  c.kill();

  console.log("D. LIVE-style key: address verification gates sending");
  let d = await boot({ ADMIN_PASSWORD: "pw", LOB_API_KEY: "live_zzz", LOB_API_BASE: LB }, 18704);
  r = await d.call("GET", "/api/mail/status"); ok(r.j.mode === "live" && r.j.testMode === false, "live key reported as live");
  r = await d.call("POST", "/api/mail/send", { item: item({ mailing: { street: "99 UNDELIVERABLE Rd", city: "Reston", state: "VA", zip: "20191" } }) }, "pw"); ok(r.s === 422 && r.j.skipped && r.j.entry.status === "skipped", "undeliverable address is skipped + logged, not mailed");
  const n0 = lob.letters.size; r = await d.call("POST", "/api/mail/send", { item: item({ propId: "pz", mailing: { street: "5 MISSINGUNIT Ave", city: "Reston", state: "VA", zip: "20191" } }) }, "pw"); ok(r.s === 422 && lob.letters.size === n0, "missing-unit address is flagged and not mailed");
  r = await d.call("POST", "/api/mail/send", { item: item({ propId: "pg" , ownerName: "Good Owner", mailing: { street: "11 Good St", city: "Reston", state: "VA", zip: "20191" } }) }, "pw"); ok(r.s === 200 && r.j.entry.deliverability === "deliverable" && r.j.entry.price === "0.87", "deliverable address is mailed; Lob price recorded");
  ok([...lob.letters.values()].pop().to.address_line1 === "11 GOOD ST", "Lob-verified (standardized) address is what gets mailed"); 
  r = await d.call("POST", "/api/mail/preview", { items: [{ key: "u", ...item({ propId: "u1", ownerName: "X", mailing: { street: "1 UNDELIVERABLE", city: "Reston", state: "VA", zip: "20191" } }) }] }, "pw"); ok(r.j.problems === 1 && /undeliverable/.test(r.j.items[0].reason), "batch preview flags undeliverable addresses before confirm");
  d.kill();
  console.log("\nALL PASSED:", pass, "checks"); lob.close(); process.exit(0);
})().catch(e => { console.error("FAILED:", e.message); process.exit(1); });
