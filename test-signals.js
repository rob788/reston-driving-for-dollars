// Unit tests for the distress-signals module: parsers (synthetic fixtures, no personal data), address matching, 30-day rule, status merge.
//   node test-signals.js
const assert = require("assert"), zlib = require("zlib"), fs = require("fs"), os = require("os"), path = require("path");
const init = require("./signals.js"), P = init.parsers; let n = 0; const t = (name, fn) => { try { fn(); n++; console.log("ok  ", name); } catch (e) { console.log("FAIL", name, "\n    ", e.message); process.exitCode = 1; } };
const tasks = []; const ta = (name, fn) => tasks.push([name, fn]);

// --- a tiny PDF in the same shape as Samuel I. White's report (Flate stream of "x y Td (text) Tj") ---
const cell = (x, y, s) => `BT /F4 7.0 Tf 0 0 0 rg 316.9 TL ${x} ${y} Td (${s.replace(/[()\\]/g, "\\$&")}) Tj T* ET\n`;
const row = (y, a) => [54.2, 203.2, 275.2, 338.2, 392, 430, 560].map((x, i) => cell(x, y, a[i])).join("");
const content = cell(9.2, 607, "VA") + cell(27.2, 589, "Fairfax") + row(575, ["1 Example Rd, Unit 2B", "Reston", "20190", "01/12/2027", "11:30:00", "Fairfax", "11111"]) + row(565, ["9 Elsewhere St", "Springfield", "22150", "01/12/2027", "11:30:00", "Fairfax", "22222"]) +
  cell(27.2, 540, "Loudoun") + row(530, ["5 Other Ln", "Leesburg", "20175", "02/01/2027", "11:30:00", "Loudoun", "33333"]);
const pdf = Buffer.concat([Buffer.from("%PDF-1.3\n1 0 obj\n<</Filter /FlateDecode>>\nstream\r\n"), zlib.deflateSync(Buffer.from(content, "latin1")), Buffer.from("\r\nendstream\nendobj\n")]);
t("SIW pdf: rows, jurisdiction headers, escaped text", () => { const r = P.parseSiwPdf(pdf); assert.equal(r.length, 3); assert.deepEqual(r.map(x => x.jurisdiction), ["Fairfax", "Fairfax", "Loudoun"]); assert.equal(r[0].address, "1 Example Rd, Unit 2B"); assert.equal(r[0].saleDate, "2027-01-12"); assert.equal(r[0].fileNo, "11111"); });
const rosHtml = `<table><tbody><tr><td>26-1</td><td>01-15-2027</td><td>11:00 AM</td><td>3 Sample Ct</td><td>Reston</td><td>Fairfax</td><td>VA</td><td>20191</td><td>$0</td><td></td><td>N</td><td>1</td></tr>
<tr><td>26-2</td><td>01-16-2027</td><td>11:00 AM</td><td>4 Sample Ct</td><td>Reston</td><td>Fairfax</td><td>VA</td><td>20191</td><td>$0</td><td></td><td>Y</td><td>2</td></tr></tbody></table>`;
t("Rosenberg html: dates + cancelled flag", () => { const r = P.parseRosenberg(rosHtml); assert.equal(r.length, 2); assert.equal(r[0].saleDate, "2027-01-15"); assert.equal(r[0].cancelled, false); assert.equal(r[1].cancelled, true); });
const fvaHtml = `<tbody><tr><td><a href="/listing/x/">3 Sample Ct, Unit 4</a></td><td>Reston</td><td><time datetime="2027-01-15">January 15, 2027</time></td><td>11:00 AM</td><td class="num">$10,000</td><td>Courthouse</td><td>Some Trustee LLP</td></tr></tbody>`;
t("ForecloseVA html", () => { const r = P.parseForecloseVa(fvaHtml); assert.equal(r.length, 1); assert.equal(r[0].trustee, "Some Trustee LLP"); assert.equal(r[0].saleDate, "2027-01-15"); });
const tacsHtml = `<p>On September 1, 2026, or as soon thereafter as may be effected, actions will be commenced</p><table><tr><td>Owner X</td><td>Tax Map No. 0172-36440022B<br>Account No. 4117<br>TACS No. 820075</td><td>Hunter Mill District; 1 Sample Sq, Apt. 22B, Reston; Unit 22B</td></tr></table>`;
t("TACS html: tax map -> normalized PIN, notice date, no owner stored", () => { const r = P.parseTacs(tacsHtml, "https://x/"); assert.equal(r.length, 1); assert.equal(r[0].pin, "017236440022B"); assert.equal(r[0].noticeDate, "2026-09-01"); assert.equal(r[0].amount, null); assert.ok(!JSON.stringify(r).includes("Owner X")); });
t("address normalization", () => { const a = P.parseAddr; assert.equal(a("2260 Coppersmith Square").key, a("2260 Coppersmith Sq").key); assert.equal(a("11606 Vantage Hill Rd, Unit 22B").unit, "22b"); assert.equal(a("4144 Fountainside Ln, 102").unit, "102"); assert.equal(a("11604 Ivystone Ct Cnd 6b1").key, "11604 ivystone ct"); assert.equal(a("9168 Broken Oak Place Unit: 66C").unit, "66c"); assert.equal(a("100 North Main Street").key, "100 n main st"); });
t("PIN normalization is exact on alphanumerics", () => { assert.equal(P.normPin("0172 36440022B"), P.normPin("0172-36440022B")); assert.notEqual(P.normPin("0262 06010052"), P.normPin("0262 06010053")); });

// --- matching + lifecycle with an isolated store and fake parcels ---
const store = fs.mkdtempSync(path.join(os.tmpdir(), "sig-")), iso = d => new Date(Date.now() + d * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const homes = [{ id: "h1", a: "10 Test Sq", z: "20191", t: "T", pin: "0001 01  0001" }, { id: "h2", a: "20 Test Ct", z: "20190", t: "S", pin: "0001 01  0002" }, { id: "h3", a: "30 Ivy Ct Cnd 6b1", z: "20190", t: "T", pin: "0001 01  0003" }, { id: "h4", a: "30 Ivy Ct Cnd 6b2", z: "20190", t: "T", pin: "0001 01  0004" }];
const condos = [{ id: "c1", name: "Test Condo", a: "40 Condo Way", z: "20190", pins: ["0002 02  0001", "0002 02  0002"] }];
const calls = []; const S = init({ STORE: store, homes, condos, ags: async (svc, q) => { calls.push(q.where); return /STREET_NUM='50'/.test(q.where) ? [{ PARCEL_PIN: "0002 02  0002", UNIT_NUMBER: "2" }] : []; } });
const T = S._test, e = (address, saleDate, extra = {}) => ({ address, city: "Reston", zip: "20190", saleDate, saleTime: "11:00 AM", ...extra });
T._setDb({ mar: { }, sources: { siw: { ok: true, count: 1 } }, matchedAt: new Date().toISOString(), pre: { at: new Date().toISOString(), raw: {
  siw: [{ ...e("10 Test Square", iso(10), { zip: "20191" }), fileNo: "1" }, e("30 Ivy Ct, Unit 6B2", iso(10)), e("999 Nowhere Dr", iso(10))],
  ros: [{ ...e("20 Test Court", iso(-5), { zip: "20190" }), caseNo: "r1", cancelled: false, sold: false }, { ...e("10 Test Sq", iso(10), { zip: "20191" }), caseNo: "r2", cancelled: false, sold: false }],
  fva: [{ ...e("20 Test Court", iso(-5)), href: "/l/1/", trustee: "Trustee A" }, { ...e("10 Test Sq", iso(10)), href: "/l/2/", trustee: "Trustee B" }, e("30 Old Ct", iso(-31), { href: "/l/3/", trustee: "T" }), { ...e("20 Test Court", iso(40)), href: "/l/4/", trustee: "T" }] } },
  tax: { at: new Date().toISOString(), rows: [{ taxMap: "0001-01-0002", pin: "00010100002", address: "20 Test Court, Reston", noticeDate: "2026-09-01", amount: null, link: "https://tacs/" }, { taxMap: "0002-02-0001", pin: "000202" + "0001", address: "40 Condo Way, Apt 1, Reston", noticeDate: "2026-09-01", link: "https://tacs/" }, { taxMap: "9999-99-9999", pin: "9999999999", address: "1 Far Rd, Reston", noticeDate: "2026-09-01", link: "x" }] } });
// the tax row pins above are normalized the way the parser would (alphanumerics only)
T._db().tax.rows[0].pin = P.normPin("0001 01  0002"); T._db().tax.rows[1].pin = P.normPin("0002 02  0001");
const c = S.compute();
t("pre-foreclosure: three sources for one sale merge into one entry with all sources + firms", () => { const m = c.homes["0001 01  0001"]; assert.equal(m.length, 1); assert.equal(m[0].sources.length, 3); assert.ok(/Trustee B/.test(m[0].firm) && /Samuel/.test(m[0].firm) && /Rosenberg/.test(m[0].firm)); assert.equal(m[0].state, "scheduled"); });
t("sale date passed: kept as 'sale passed' for 30 days, dropped after", () => { const l = c.homes["0001 01  0002"].filter(x => x.type === "preforeclosure"); assert.ok(l.some(x => x.state === "sale passed")); assert.ok(!c.matched.some(x => x.address === "30 Old Ct")); assert.ok(!c.unmatched.some(x => x.address === "30 Old Ct")); });
t("townhome-in-condo address matches the right unit via Cnd suffix", () => { assert.ok(c.homes["0001 01  0004"]); assert.ok(!c.homes["0001 01  0003"]); });
t("a notice for a Reston address with no parcel is listed as unmatched (not dropped)", () => { assert.ok(c.unmatched.some(x => x.address === "999 Nowhere Dr")); assert.ok(c.unmatched.some(x => x.type === "delinquent" && /Far Rd/.test(x.address))); });
t("delinquent tax: exact PIN match for homes and condo units", () => { assert.ok(c.homes["0001 01  0002"].some(x => x.type === "delinquent")); assert.ok(c.condos.c1.some(x => x.type === "delinquent")); });
t("counts", () => { assert.equal(c.counts.delinquent.matched, 2); assert.equal(c.counts.preforeclosure.unmatchedReston, 1); });
ta("county address lookup places a condo unit (and caches it)", async () => { const d = T._db(); d.pre.raw.fva.push({ ...e("50 Lookup Rd, Unit 2", iso(5)), href: "/l/5/", trustee: "T" }); T._setDb(d); await S.resolveForTest(); const c2 = S.compute(); assert.ok((c2.condos.c1 || []).some(x => x.type === "preforeclosure" && x.matchedBy === "county address record")); const k = calls.length; await S.resolveForTest(); assert.equal(calls.length, k, "second resolve must use the cache"); });
(async () => { for (const [name, fn] of tasks) { try { await fn(); n++; console.log("ok  ", name); } catch (er) { console.log("FAIL", name, "\n    ", er.stack); process.exitCode = 1; } } console.log(n + " checks passed" + (process.exitCode ? " (WITH FAILURES)" : "")); fs.rmSync(store, { recursive: true, force: true }); process.exit(process.exitCode || 0); })();
