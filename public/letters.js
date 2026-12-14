// ============================================================
// Letter templates + print-ready PDF (jsPDF). Edit the wording here.
// Merge fields: {owner} {property} {senderName} {company} {phone} {email}
// ============================================================
(function () {
  const TEMPLATES = [
    { id: 1, title: "Letter 1 — Your options",
      body:
`Dear Neighbor,

I was in your neighborhood recently and wanted to reach out about your property at {property}.

At CAZA, we believe every homeowner deserves options. No two situations are the same, which is why we don't believe in a one-size-fits-all approach to selling your home. We meet you where you are, so you can make the best decision for your goals, timeline, and financial outcome.

That's why we offer three customized ways to sell your home — your way.

1) As-Is Cash Offer
Best for speed and convenience. No repairs, no showings, no cleaning or staging, no waiting.

2) Polish the Penny
Smart, strategic improvements for maximum ROI — fresh paint, lighting, landscaping, and cosmetic upgrades. Invest a little to make a lot more at closing.

3) Max Reno for Max Price
For homeowners who want to maximize every dollar. Strategic renovations help position your home for the highest possible market value.

Let's sit down together, review your options, and determine which path works best for you.

Because at CAZA, it's simple:
Sell Your Home. Your Way.

Warmly,

{senderName}
{company}
{phone}  |  {email}` },
    { id: 2, title: "Letter 2 — Follow-up",
      body:
`Dear Neighbor,

I wrote to you a few weeks ago about {property}. I wanted to follow up in case my first letter got lost in the mail.

At CAZA, every homeowner deserves options. Whether an as-is cash offer fits because you want speed, a few smart updates through Polish the Penny, or a larger renovation for max price, we can compare them side by side and help you choose the path that fits your goals, timeline, and financial outcome.

Let's sit down together and review your options.

Sell Your Home. Your Way.

Warmly,

{senderName}
{company}
{phone}` },
    { id: 3, title: "Letter 3 — Final note",
      body:
`Dear Neighbor,

This is my last letter about {property}. I don't want to be a bother, so I'll keep it short.

If you ever want to look at your options — an as-is cash offer, Polish the Penny, or Max Reno for Max Price — I'm glad to walk through them with you. There is no obligation.

Because at CAZA, it's simple:
Sell Your Home. Your Way.

Warmly,

{senderName}
{company}
{phone}` }
  ];

  function recipient(p) {
    // Mail to owner's mailing address if known (absentee owners), else the property.
    const name = p.ownerName || "Current Owner";
    const addr = p.ownerMailing || p.standardized || p.address;
    return { name, addressLines: splitAddr(addr) };
  }
  function splitAddr(a) {
    const parts = (a || "").split(",").map(s => s.trim()).filter(Boolean);
    if (parts.length <= 1) return parts;
    return [parts[0], parts.slice(1).join(", ")];
  }
  function titleCase(s) { return s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, x) => n + x.toLowerCase()).replace(/\b(Ne|Nw|Se|Sw)\b/g, m => m.toUpperCase()); }
  function fill(tpl, p) {
    const c = window.D4D_CONFIG.sender;
    const map = { owner: p.ownerName ? p.ownerName : "Homeowner", property: titleCase((p.standardized || p.address).split(",")[0]), senderName: c.name, company: c.company, phone: c.phone, email: c.email };
    return tpl.body.replace(/\{(\w+)\}/g, (_, k) => map[k] != null ? map[k] : "");
  }


  // ---------- Designed 1-page CAZA "options" letter (matches letter-design/letters.html) ----------
  const DESIGN = {
    1: { intro: ["I was in your neighborhood recently and wanted to reach out about your property at {property}.",
                 "At CAZA, we believe every homeowner deserves options. No two situations are the same, which is why we don\u2019t believe in a one-size-fits-all approach to selling your home. We meet you where you are, so you can make the best decision for your goals, timeline, and financial outcome.",
                 "That\u2019s why we offer three customized ways to sell your home \u2014 your way."],
         opts: ["Best for speed and convenience. No repairs. No showings. No cleaning or staging. No waiting.",
                "Smart, strategic improvements for maximum ROI. Think fresh paint, lighting, and landscaping. Invest a little to make a lot more at closing.",
                "For a larger transformation, we position your home for the highest possible market value."],
         close: ["With over 500 five-star reviews, our team has helped hundreds of families sell with confidence, clarity, and exceptional service.",
                 "Let\u2019s sit down together, review your options, and determine which path works best for you."] },
    2: { intro: ["I wrote to you a few weeks ago about your property at {property}. I wanted to follow up in case that letter got lost in the mail.",
                 "At CAZA, every homeowner deserves options. We meet you where you are, and we help you choose the way to sell that fits your goals, your timeline, and what you want to walk away with."],
         opts: ["Best for speed and convenience. No repairs, no showings, no waiting.", "Smart, strategic improvements for maximum ROI.", "A larger transformation, positioned for the highest possible market value."],
         close: ["Let\u2019s sit down together, review your options, and determine which path works best for you."] },
    3: { intro: ["This is my last letter about your property at {property}. I don\u2019t want to be a bother, so I\u2019ll keep it short.",
                 "If you ever want to look at your options, I\u2019m glad to walk through them with you. There is no obligation."],
         opts: ["Speed and convenience. Sell as-is.", "A few smart updates for a better sale price.", "A fuller renovation when you want to maximize the price."],
         close: [] }
  };
  const OPT_TITLES = ["1) As-Is Cash Offer", "2) Polish the Penny", "3) Max Reno for Max Price"];
  const PROOF = [["proof-cal", "ON THE MARKET FOR 3 DAYS"], ["proof-tag", "MAX RENO FOR MAX PRICE"], ["proof-sold", "MULTIPLE OFFERS RECEIVED ABOVE THE LIST PRICE"]];
  const ASSETS = {}, IMG = ["header", "signature", "rob-white", "proof-cal", "proof-tag", "proof-sold", "icon-phone", "icon-web", "icon-pin"];
  let FONTS = null;
  function loadImg(name) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext("2d").drawImage(i, 0, 0); ASSETS[name] = { data: c.toDataURL("image/png"), w: i.naturalWidth, h: i.naturalHeight }; res(); }; i.onerror = rej; i.src = "letter-assets/" + name + ".png"; }); }
  async function loadFont(file) { const b = await (await fetch("fonts/" + file)).arrayBuffer(); let s = ""; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  const ready = (async () => {
    if (typeof document === "undefined") return;
    await Promise.all(IMG.map(loadImg));
    try { FONTS = { regular: await loadFont("Lato-Regular.ttf"), bold: await loadFont("Lato-Bold.ttf"), black: await loadFont("Lato-Black.ttf") }; } catch (e) { FONTS = null; }
  })().catch(e => console.warn("letter assets failed", e));
  function useFonts(doc) {
    if (!FONTS) return "helvetica";
    if (!doc.__lato) { doc.addFileToVFS("Lato-Regular.ttf", FONTS.regular); doc.addFont("Lato-Regular.ttf", "Lato", "normal"); doc.addFileToVFS("Lato-Bold.ttf", FONTS.bold); doc.addFont("Lato-Bold.ttf", "Lato", "bold"); doc.addFileToVFS("Lato-Black.ttf", FONTS.black); doc.addFont("Lato-Black.ttf", "LatoBlack", "normal"); doc.__lato = true; }
    return "Lato";
  }
  const IN = 72, RED = [238, 41, 42];
  function img(doc, name, x, y, w, h) { const a = ASSETS[name]; if (!a) return 0; const hh = h || w * a.h / a.w, ww = w || h * a.w / a.h; doc.addImage(a.data, "PNG", x, y, ww, hh, name, "FAST"); return hh; }

  function drawLetter(doc, p, tpl, dateStr) {
    const c = window.D4D_CONFIG.sender, F = useFonts(doc), D = DESIGN[tpl.id] || DESIGN[1];
    const prop = titleCase((p.standardized || p.address).split(",")[0]);
    const L = 0.68 * IN, W = 7.15 * IN; let y = 1.48 * IN;
    img(doc, "header", 0.62 * IN, 0.42 * IN, 7.25 * IN);
    doc.setTextColor(43, 43, 43);
    const para = (txt, size, style, gap) => { doc.setFont(F, style || "normal"); doc.setFontSize(size); const lines = doc.splitTextToSize(txt.replace("{property}", prop), W); doc.text(lines, L, y, { baseline: "top", lineHeightFactor: 1.32 }); y += lines.length * size * 1.32 + (gap == null ? 8 : gap); };
    para("Dear " + (p.ownerSalutation || "Neighbor") + ",", 11.5, "normal", 10);
    D.intro.forEach(t => para(t, 11));
    D.opts.forEach((t, i) => { y += 3; doc.setTextColor(29, 29, 29); para(OPT_TITLES[i], 11.5, "bold", 1); doc.setTextColor(43, 43, 43); para(t, 11, "normal", 4); });
    // JUST SOLD proof box
    y += 8; const bh = 0.92 * IN, lw = 1.55 * IN;
    doc.setDrawColor(...RED); doc.setLineWidth(1.1); doc.rect(L, y, W, bh); doc.setFillColor(...RED); doc.rect(L, y, lw, bh, "F");
    doc.setTextColor(255, 255, 255); doc.setFont(FONTS ? "LatoBlack" : "helvetica", FONTS ? "normal" : "bold"); doc.setFontSize(15.5);
    doc.text(["JUST", "SOLD"], L + lw / 2, y + bh / 2 - 4, { align: "center", baseline: "middle", lineHeightFactor: 1.05 });
    const colW = (W - lw - 12) / 3;
    PROOF.forEach(([ic, label], i) => { const x = L + lw + 8 + i * colW, isz = 0.38 * IN; img(doc, ic, x, y + bh / 2 - isz / 2, isz, isz);
      doc.setTextColor(34, 34, 34); doc.setFont(F, "bold"); doc.setFontSize(8.2); const ls = doc.splitTextToSize(label, colW - isz - 12); doc.text(ls, x + isz + 6, y + bh / 2 - (ls.length * 8.2 * 1.2) / 2, { baseline: "top", lineHeightFactor: 1.2 }); });
    y += bh + 11; doc.setTextColor(43, 43, 43);
    D.close.forEach(t => para(t, 11));
    y += 4; para("Because at CAZA, it\u2019s simple:", 11.5, "bold", 0); para("Sell Your Home. Your Way.", 11.5, "bold", 0);
    // photo, signature, rule, footer
    const pageH = 11 * IN, ruleY = pageH - 0.78 * IN;
    const pa = ASSETS["rob-white"]; if (pa) { const pw = 3.15 * IN, ph = pw * pa.h / pa.w; img(doc, "rob-white", 8.5 * IN - 0.48 * IN - pw, ruleY - ph, pw); }
    const sa = ASSETS.signature; if (sa) { const sw = 1.7 * IN, sh = sw * sa.h / sa.w; img(doc, "signature", L, pageH - 2.15 * IN - sh, sw); }
    doc.setDrawColor(...RED); doc.setLineWidth(1.2); doc.line(0.62 * IN, ruleY, 8.5 * IN - 0.62 * IN, ruleY);
    footer(doc, F, c, pageH - 0.47 * IN);
    if (dateStr) { doc.setFont(F, "normal"); doc.setFontSize(6.5); doc.setTextColor(150); doc.text(`${tpl.title} \u00b7 ${dateStr} \u00b7 Ref ${String(p.id || "").slice(-6)}`, 8.5 * IN - 0.62 * IN, pageH - 0.14 * IN, { align: "right" }); }
    doc.setTextColor(0);
  }
  function footer(doc, F, c, yMid) {
    const L = 0.7 * IN, R = 8.5 * IN - 0.7 * IN, ih = 13; doc.setFont(F, "normal"); doc.setFontSize(9.6); doc.setTextColor(40, 40, 40);
    const items = [["icon-phone", c.phone], ["icon-web", c.website || "www.thecazagroup.com"], ["icon-pin", c.footerAddress || [c.addressLine1, c.cityStateZip].join(", ")]];
    const widths = items.map(([ic, t]) => { const a = ASSETS[ic]; return (a ? ih * a.w / a.h + 4 : 0) + doc.getTextWidth(t); });
    const gap = (R - L - widths.reduce((s, w) => s + w, 0)) / 2; let x = L;
    items.forEach(([ic, t], i) => { const a = ASSETS[ic]; if (a) { const iw = ih * a.w / a.h; img(doc, ic, x, yMid - ih / 2, iw, ih); x += iw + 4; } doc.text(t, x, yMid, { baseline: "middle" }); x += doc.getTextWidth(t) + gap; });
  }

  function makePdf(props, tplIds, dates) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    let first = true;
    props.forEach(p => tplIds.forEach((tid, i) => {
      if (!first) doc.addPage(); first = false;
      drawLetter(doc, p, TEMPLATES.find(t => t.id === tid), dates[i]);
    }));
    return doc;
  }
  // One designed letter as base64 PDF, for the server to hand to Lob (the address block is added by Lob on an inserted blank page).
  async function pdfBase64(p, letterNo, dateStr) { await ready; const doc = makePdf([p], [letterNo], [dateStr]); return doc.output("datauristring").split(",")[1]; }
  function draw(doc, p, letterNo, dateStr) { drawLetter(doc, p, TEMPLATES.find(t => t.id === letterNo), dateStr); }
  window.D4D_LETTERS = { TEMPLATES, fill, recipient, makePdf, draw, ready, pdfBase64 };
})();
