(function () {
  const CFG = window.D4D_CONFIG, L_ = window.D4D_LOOKUP, LET = window.D4D_LETTERS;
  const $ = s => document.querySelector(s);
  const KEY = "d4d.props.v1", MKEY = "d4d.mail.v1";
  let props = load(KEY), mail = load(MKEY), selectedTags = new Set(), photoData = null;
  let server = { online: false, mail: null, skiptrace: null, value: null };

  function load(k) { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } }
  function save() { localStorage.setItem(KEY, JSON.stringify(props)); localStorage.setItem(MKEY, JSON.stringify(mail)); renderAll(); }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const money = n => n == null || n === "" ? null : "$" + Math.round(+n).toLocaleString();
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const tagLabel = id => (CFG.distressTags.find(t => t.id === id) || { label: id }).label;
  const fmtDate = d => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  // ---------- server capabilities ----------
  fetch("/api/status").then(r => r.ok ? r.json() : null).then(s => { if (s) server = { online: true, ...s }; renderMail(); }).catch(() => {});

  // ---------- tabs ----------
  document.querySelectorAll(".bottomnav button").forEach(b => b.onclick = () => showTab(b.dataset.tab));
  function showTab(t) {
    document.querySelectorAll(".bottomnav button").forEach(b => b.classList.toggle("active", b.dataset.tab === t));
    document.querySelectorAll(".tab").forEach(s => s.classList.toggle("active", s.id === "tab-" + t));
    if (window.D4D_RESTON) window.D4D_RESTON.onShow(t);
    if (t === "map") { initMap(); setTimeout(() => { map.invalidateSize(); fitMap(); }, 50); }
  }

  // ---------- drive screen ----------
  const grid = $("#tagGrid");
  CFG.distressTags.forEach(t => {
    const b = document.createElement("button");
    b.className = "tag"; b.type = "button"; b.dataset.id = t.id;
    b.innerHTML = `${t.emoji}<br>${esc(t.label)}`;
    b.onclick = () => { selectedTags.has(t.id) ? selectedTags.delete(t.id) : selectedTags.add(t.id); b.classList.toggle("on"); };
    grid.appendChild(b);
  });

  // Voice (Web Speech API: Chrome on Android, Safari on iOS 14.5+)
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $("#micBtn"), micStatus = $("#micStatus");
  if (!SR) { micBtn.disabled = true; micBtn.textContent = "🎤 (not supported)"; micStatus.textContent = "Voice not available in this browser. Type the address or tap 📍."; }
  else {
    micBtn.onclick = () => {
      const rec = new SR(); rec.lang = "en-US"; rec.interimResults = true; rec.maxAlternatives = 1;
      micBtn.classList.add("listening"); micBtn.textContent = "🎤 Listening…"; micStatus.textContent = 'Say the house number and street, e.g. "twelve oh eighty Glade Drive Reston"';
      rec.onresult = e => { const t = Array.from(e.results).map(r => r[0].transcript).join(" "); $("#addr").value = normalizeSpoken(t); };
      rec.onerror = e => { micStatus.textContent = "Didn't catch that (" + e.error + "). Try again or type it."; };
      rec.onend = () => { micBtn.classList.remove("listening"); micBtn.textContent = "🎤 Say it"; if ($("#addr").value) micStatus.textContent = "Got it. Check the address, then tap what you see."; };
      rec.start();
    };
  }
  function normalizeSpoken(t) {
    return t.replace(/\b(\d+)\s+(\d+)\b/g, "$1$2") // "120 80" -> "12080"
            .replace(/\bstreet\b/gi, "St").replace(/\bdrive\b/gi, "Dr").replace(/\broad\b/gi, "Rd")
            .replace(/\blane\b/gi, "Ln").replace(/\bcourt\b/gi, "Ct").replace(/\bavenue\b/gi, "Ave").trim();
  }

  // GPS: "I'm here" -> reverse geocode
  $("#gpsBtn").onclick = () => {
    if (!navigator.geolocation) { micStatus.textContent = "GPS not available."; return; }
    micStatus.textContent = "Finding the closest address…";
    navigator.geolocation.getCurrentPosition(async pos => {
      try {
        const r = await L_.nominatimReverse(pos.coords.latitude, pos.coords.longitude);
        $("#addr").value = r.text; $("#addr").dataset.lat = pos.coords.latitude; $("#addr").dataset.lon = pos.coords.longitude;
        micStatus.textContent = r.hasNumber ? "Closest address filled in. Double-check the house number!" : "Street found, but no house number. Add the number you see on the house.";
      } catch (e) { micStatus.textContent = "Couldn't look up that spot. Type the address."; }
    }, err => { micStatus.textContent = "GPS blocked (" + err.message + "). Type the address."; }, { enableHighAccuracy: true, timeout: 10000 });
  };

  // Photo (downscaled so it fits in local storage)
  $("#photoIn").onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const img = new Image(), url = URL.createObjectURL(f);
    img.onload = () => {
      const s = Math.min(1, 640 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = img.width * s; c.height = img.height * s; c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      photoData = c.toDataURL("image/jpeg", 0.6); $("#photoPreview").src = photoData; $("#photoPreview").hidden = false; URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  $("#saveBtn").onclick = () => {
    const address = $("#addr").value.trim(), msg = $("#saveMsg");
    if (!address) { msg.textContent = "⚠️ Add an address first (say it, tap 📍, or type)."; msg.style.color = "#fbbf24"; return; }
    if (!selectedTags.size) { msg.textContent = "⚠️ Tap at least one thing you see."; msg.style.color = "#fbbf24"; return; }
    const p = { id: uid(), createdAt: new Date().toISOString(), address, tags: [...selectedTags], note: $("#noteIn").value.trim(), photo: photoData,
      lat: +$("#addr").dataset.lat || null, lon: +$("#addr").dataset.lon || null, lookupStatus: "pending", occupants: [] };
    props.unshift(p); save();
    msg.textContent = "✅ Saved! Looking up the property…"; msg.style.color = "#86efac";
    resetForm(); enrich(p.id);
  };
  function resetForm() {
    $("#addr").value = ""; delete $("#addr").dataset.lat; delete $("#addr").dataset.lon; $("#noteIn").value = "";
    selectedTags.clear(); document.querySelectorAll(".tag").forEach(b => b.classList.remove("on"));
    photoData = null; $("#photoPreview").hidden = true; $("#photoIn").value = ""; $("#micStatus").textContent = "";
  }

  async function enrich(id) {
    const p = props.find(x => x.id === id); if (!p) return;
    try {
      const r = await L_.lookup(p.address);
      const gpsLat = p.lat, gpsLon = p.lon;
      const keepOwn = { ownerName: p.ownerName, ownerMailing: p.ownerMailing };
      Object.assign(p, r, { lookupStatus: r.source ? "done" : "partial", lookedUpAt: new Date().toISOString() });
      if (!p.lat && gpsLat) { p.lat = gpsLat; p.lon = gpsLon; }
      if (keepOwn.ownerName && !r.ownerName) p.ownerName = keepOwn.ownerName; if (keepOwn.ownerMailing && !r.ownerMailing) p.ownerMailing = keepOwn.ownerMailing; // keep county owner info
      $("#saveMsg").textContent = r.source ? `✅ Saved & found in ${r.county} County records.` : "✅ Saved. County record not found automatically (see details).";
    } catch (e) { p.lookupStatus = "failed"; p.lookupErrors = [String(e)]; }
    save();
    pushSheetFlag(props.find(x => x.id === id));
  }

  // ---------- map ----------
  let map, layer;
  function initMap() {
    if (map) return;
    map = L.map("map").setView(CFG.mapCenter, CFG.mapZoom);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    layer = L.layerGroup().addTo(map); renderMap();
  }
  function renderMap() {
    if (!map) return; layer.clearLayers();
    props.filter(p => p.lat && p.lon).forEach(p => {
      const m = L.circleMarker([p.lat, p.lon], { radius: 11, color: "#fff", weight: 2, fillColor: p.test ? "#7c3aed" : "#dc2626", fillOpacity: .95 }).addTo(layer);
      m.bindPopup(`<b>${esc(p.standardized || p.address)}</b><br>${p.tags.map(tagLabel).join(", ")}<br><a href="#" data-open="${p.id}">Open details ›</a>`);
    });
  }
  function fitMap() { const pts = props.filter(p => p.lat).map(p => [p.lat, p.lon]); if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 }); }
  document.addEventListener("click", e => { const a = e.target.closest("[data-open]"); if (a) { e.preventDefault(); openDetail(a.dataset.open); } });

  // ---------- list ----------
  function renderList() {
    const w = $("#listWrap");
    if (!props.length) { w.innerHTML = `<div class="card hint">No houses yet. Go to 🚗 Drive and save one.</div>`; return; }
    w.innerHTML = props.map(p => {
      const sent = mail.filter(m => m.propId === p.id).length;
      return `<div class="prop" data-open="${p.id}">
        <h3>${esc(p.standardized || p.address)}</h3>
        <div class="meta">${new Date(p.createdAt).toLocaleDateString()} · ${esc(p.county || "")}${p.assessedValue ? " · Assessed " + money(p.assessedValue) : ""}</div>
        <div class="chips">${p.test ? '<span class="chip test">TEST ROW</span>' : ""}${p.tags.map(t => `<span class="chip">${esc(tagLabel(t))}</span>`).join("")}
        ${p.lookupStatus === "pending" ? '<span class="chip warn">looking up…</span>' : ""}${sent ? `<span class="chip ok">${sent} letter(s) queued</span>` : ""}</div></div>`;
    }).join("");
  }

  // ---------- detail ----------
  function kv(k, v, needText) { return `<div class="kv"><span class="k">${k}</span><span class="v">${v != null && v !== "" ? esc(v) : `<span class="need">${needText || "needs data source"}</span>`}</span></div>`; }
  function openDetail(id) {
    const p = props.find(x => x.id === id); if (!p) return;
    const pm = mail.filter(m => m.propId === id);
    const occ = (p.occupants || []).length ? p.occupants.map(o => `<div class="kv"><span class="k">${esc(o.name)}</span><span class="v">${(o.phones || []).map(esc).join("<br>") || "no phone"}</span></div>`).join("")
      : "";
    $("#sheetBody").innerHTML = `
      <h2 style="margin:4px 50px 4px 0">${esc(p.standardized || p.address)}</h2>
      <div class="chips">${p.test ? '<span class="chip test">TEST ROW, not a real observation</span>' : ""}${p.tags.map(t => `<span class="chip">${esc(tagLabel(t))}</span>`).join("")}</div>
      ${p.photo ? `<img src="${p.photo}" class="photo-preview" alt="">` : ""}
      <div class="sec linkrow" style="margin-top:10px">
        <a class="linkbtn" target="_blank" rel="noopener" href="${L_.streetViewUrl(p)}">👀 Street View</a>
        <a class="linkbtn" target="_blank" rel="noopener" href="${L_.zillowUrl(p)}">🏠 Zillow page</a>
        ${p.recordUrl ? `<a class="linkbtn" target="_blank" rel="noopener" href="${p.recordUrl}">📜 County record</a>` : ""}
        <a class="linkbtn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat && p.lon ? p.lat + "," + p.lon : encodeURIComponent(p.address)}">🧭 Directions</a>
      </div>
      <div class="sec"><h4>Owner (tax records)</h4>
        <label class="k">Owner name</label>
        <input class="field-input" id="ownName" value="${esc(p.ownerName || "")}" placeholder="${p.county === "Fairfax" ? "Tap 📜 County record, copy name" : p.county === "Arlington" ? "Tap 📜 County record, copy name" : "Type from county record"}">
        <label class="k" style="display:block;margin-top:8px">Owner mailing address</label>
        <input class="field-input" id="ownMail" value="${esc(p.ownerMailing || "")}" placeholder="Blank = mail to the house">
        ${p.ownerMailing && !/ VA /.test(p.ownerMailing + " ") ? '<div class="chips"><span class="chip ok">Out-of-state owner (absentee)</span></div>' : ""}
        <div class="src">Source: ${esc(p.source || "no county match yet")}${p.parcelId ? " · Parcel " + esc(p.parcelId) : ""}</div>
      </div>
      <div class="sec"><h4>People living there</h4>${occ}
        <button class="btn btn-pdf" id="skipBtn">📤 Export for BatchLeads (names & phones)</button>
        <div class="src">Check DNC lists before calling or texting. See README.</div></div>
      <div class="sec"><h4>Value</h4>
        ${kv("County assessed value" + (p.assessedYear ? " (" + p.assessedYear + ")" : ""), money(p.assessedValue), p.county ? "not found" : "needs county match")}
        <div class="kv"><span class="k">Market value (Zestimate)</span><span class="v"><a target="_blank" rel="noopener" href="${L_.zillowUrl(p)}">Open on Zillow</a></span></div>
        ${kv("Last sale", p.lastSaleDate ? p.lastSaleDate + (p.lastSalePrice ? " · " + money(p.lastSalePrice) : "") : null, "n/a")}
        ${kv("Year built", p.yearBuilt, "n/a")}${kv("Living sq ft", p.sqft ? (+p.sqft).toLocaleString() : null, "n/a")}
        ${p.beds != null ? kv("Beds / baths", p.beds + " / " + p.baths) : ""}${p.condition ? kv("County condition rating", p.condition) : ""}
        ${server.value ? '<button class="btn btn-pdf" id="avmBtn">💲 Get market estimate</button>' : ""}
      </div>
      <div class="sec"><h4>Notes</h4><textarea id="noteEd" rows="3">${esc(p.note || "")}</textarea>
        <button class="btn btn-pdf" id="saveEd">💾 Save owner & notes</button></div>
      <div class="sec" id="lobSec"><h4>Direct mail (Lob)</h4></div>
      <div class="sec"><h4>Mail queue (local)</h4>
        <div class="letter-preview">${esc(LET.fill(LET.TEMPLATES[0], p))}</div>
        <div class="src">Goes to: ${esc(LET.recipient(p).name)}, ${esc(LET.recipient(p).addressLines.join(", "))}</div>
        <button class="btn btn-mail" id="oneBtn">📋 Queue 1 letter (local list)</button>
        <button class="btn btn-mail" id="campBtn">🔁 Queue campaign: ${esc(CFG.campaign.name)} (local list)</button>
        <button class="btn btn-pdf" id="pdfBtn">🖨️ Download print-ready letter PDF</button>
        <button class="btn btn-pdf" id="pdf3Btn">🖨️ Download all 3 designed letters (PDF)</button>
        ${pm.length ? `<div class="src" style="margin-top:8px">${pm.map(m => `Letter ${m.letterNo}: ${m.sendDate} · ${esc(statusText(m))}`).join("<br>")}</div>` : ""}
      </div>
      <button class="btn btn-ghost danger" id="delBtn">Delete this house</button>`;
    $("#sheet").hidden = false; $("#sheet").scrollTop = 0;
    if (window.D4D_MAIL) window.D4D_MAIL.renderCard($("#lobSec"), p);
    $("#saveEd").onclick = () => { p.ownerName = $("#ownName").value.trim() || null; p.ownerMailing = $("#ownMail").value.trim() || null; p.note = $("#noteEd").value; p.updatedAt = new Date().toISOString(); save(); pushSheetFlag(p); openDetail(id); };
    $("#pdfBtn").onclick = () => downloadPdf([p], [1], [fmtDate(new Date())], "letter");
    if ($("#pdf3Btn")) $("#pdf3Btn").onclick = () => downloadPdf([p], [1, 2, 3], [1, 2, 3].map(() => fmtDate(new Date())), "options-letters");
    $("#oneBtn").onclick = () => queue([p], [0]);
    $("#campBtn").onclick = () => queue([p], CFG.campaign.offsetsDays);
    $("#skipBtn").onclick = () => skipTrace(p);
    if ($("#avmBtn")) $("#avmBtn").onclick = () => avm(p);
    $("#delBtn").onclick = () => { if (confirm("Delete this house?")) { props = props.filter(x => x.id !== id); mail = mail.filter(m => m.propId !== id); save(); closeSheet(); } };
  }
  function closeSheet() { $("#sheet").hidden = true; }
  $("#sheetClose").onclick = closeSheet;

  async function skipTrace(p) {
    exportBatchLeads([p]);
  }
  async function avm(p) {
    const r = await fetch("/api/value?address=" + encodeURIComponent(p.standardized || p.address)); const d = await r.json();
    if (!r.ok) { alert("Estimate failed: " + (d.error || r.status)); return; }
    p._avm = d.value; openDetail(p.id); // display only, not saved (Zillow/Bridge terms forbid storing)
  }

  // ---------- mail ----------
  function statusText(m) { return { "queued-local": "queued locally (not sent)" }[m.status] || m.status; }
  async function queue(list, offsets) {
    const start = new Date(), entries = [];
    list.forEach(p => offsets.forEach((off, i) => {
      const d = new Date(start); d.setDate(d.getDate() + off);
      entries.push({ id: uid(), propId: p.id, letterNo: Math.min(i + 1, LET.TEMPLATES.length), sendDate: d.toISOString().slice(0, 10), status: "queued-local", createdAt: start.toISOString(),
        to: LET.recipient(p), property: p.standardized || p.address, html: LET.fill(LET.TEMPLATES[Math.min(i, LET.TEMPLATES.length - 1)], p) });
    }));
    mail.push(...entries); save();
    const local = entries.every(e => e.status === "queued-local");
    alert(`${entries.length} letter(s) added to the local Mail queue (a to-do list, nothing is sent).\n\nTo mail a letter for real, use "Mail letter" on the house card.`);
    if (!$("#sheet").hidden && list.length === 1) openDetail(list[0].id);
  }
  async function downloadPdf(list, tplIds, dates, name) {
    await LET.ready;
    const doc = LET.makePdf(list, tplIds, dates);
    doc.save(`d4d-${name}-${new Date().toISOString().slice(0, 10)}.pdf`);
  }
  function renderMail() {
    $("#mailMode").innerHTML = (window.D4D_MAIL ? window.D4D_MAIL.banner() : "") + `<div class="hint" style="margin-top:6px">This is your local to-do list of letters. Real mailing happens from a house card (<b>Mail letter</b>) or Admin (<b>Mail all flagged</b>), through Lob. Or print a PDF and mail it yourself.</div>`;
    const w = $("#mailWrap");
    if (!mail.length) { w.innerHTML = `<div class="card hint">Nothing queued. Open a house and tap ✉️.</div>`; return; }
    const sorted = [...mail].sort((a, b) => a.sendDate.localeCompare(b.sendDate));
    w.innerHTML = `<button class="btn btn-pdf" id="duePdf">🖨️ Print PDF of letters due today or earlier</button>
      <button class="btn btn-pdf" id="allPdf">🖨️ Print PDF of the whole queue</button>
      <button class="btn btn-pdf" id="schedCsv">⬇️ Campaign schedule (CSV)</button><div style="height:10px"></div>` +
      sorted.map(m => `<div class="mailrow"><b>${m.sendDate}</b> · Letter ${m.letterNo} → ${esc(m.to.name)}<div class="meta">${esc(m.property)} · ${esc(statusText(m))}</div></div>`).join("");
    const pdfFor = async arr => { await LET.ready; const { jsPDF } = window.jspdf; if (!arr.length) { alert("Nothing due yet."); return; }
      const doc = new jsPDF({ unit: "pt", format: "letter" }); let first = true;
      arr.forEach(m => { const p = props.find(x => x.id === m.propId); if (!p) return;
        if (!first) doc.addPage(); first = false; LET.draw(doc, p, m.letterNo, fmtDate(new Date(m.sendDate + "T12:00"))); });
      doc.save(`d4d-mail-queue-${new Date().toISOString().slice(0, 10)}.pdf`); };
    $("#duePdf").onclick = () => pdfFor(sorted.filter(m => m.sendDate <= new Date().toISOString().slice(0, 10)));
    $("#allPdf").onclick = () => pdfFor(sorted);
    $("#schedCsv").onclick = () => downloadCsv([["send_date", "letter_no", "recipient", "mail_to", "property", "status"], ...sorted.map(m => [m.sendDate, m.letterNo, m.to.name, m.to.addressLines.join(", "), m.property, statusText(m)])], "campaign-schedule");
  }
  // ---------- BatchLeads export ----------
  // BatchLeads has no public API. Its import wants street, city, state and zip in separate columns.
  function splitAddress(p) {
    const raw = (p.standardized || p.address || "").trim();
    const parts = raw.split(",").map(s => s.trim()).filter(Boolean);
    let street = parts[0] || raw, city = "", state = "", zip = "";
    const tail = parts.slice(1).join(", ");
    const m = tail.match(/^(.*?)(?:,\s*)?\b([A-Z]{2})\b\s*(\d{5}(?:-\d{4})?)?\s*$/i);
    if (m) {
      city = (m[1] || "").replace(/,\s*$/, "").trim();
      state = (m[2] || "").toUpperCase();
      zip = m[3] || "";
    } else if (parts.length >= 2) {
      city = parts[1];
    }
    if (!state && /\bVA\b/i.test(raw)) state = "VA";
    return { street, city, state, zip };
  }
  function exportBatchLeads(list) {
    const rows = list && list.length ? list : props;
    if (!rows.length) { alert("No houses saved yet."); return; }
    downloadCsv([
      ["Property Street", "Property City", "Property State", "Property Zip", "Distress", "Note", "Property Type", "Parcel ID", "Driver", "Date Flagged", "Zillow URL"],
      ...rows.map(p => {
        const a = splitAddress(p);
        return [a.street, a.city, a.state, a.zip, (p.tags || []).map(tagLabel).join("; "), p.note || "", p.homeType || "", p.parcelId || "", p.driver || "", (p.createdAt || "").slice(0, 10), L_.zillowUrl(p)];
      })
    ], "batchleads-import");
  }

  // ---------- CSV ----------
  function downloadCsv(rows, name) {
    const csv = rows.map(r => r.map(v => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `d4d-${name}-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  }
  $("#batchBtn").onclick = () => exportBatchLeads(props);
  $("#csvBtn").onclick = () => downloadCsv([
    ["date_found", "address_entered", "address_standardized", "county", "parcel_id", "lat", "lon", "distress_tags", "note", "owner_name", "owner_mailing_address", "occupants_phones", "assessed_value", "assessed_year", "year_built", "sqft", "last_sale_date", "last_sale_price", "letters_queued", "street_view_url", "zillow_url", "county_record_url", "test_row"],
    ...props.map(p => [p.createdAt.slice(0, 10), p.address, p.standardized, p.county, p.parcelId, p.lat, p.lon, p.tags.map(tagLabel).join("; "), p.note, p.ownerName, p.ownerMailing,
      (p.occupants || []).map(o => o.name + " " + (o.phones || []).join("/")).join("; "), p.assessedValue, p.assessedYear, p.yearBuilt, p.sqft, p.lastSaleDate, p.lastSalePrice,
      mail.filter(m => m.propId === p.id).length, L_.streetViewUrl(p), L_.zillowUrl(p), p.recordUrl, p.test ? "TEST" : ""])], "list");
  $("#campAllBtn").onclick = () => { const todo = props.filter(p => !mail.some(m => m.propId === p.id) && !p.test); if (!todo.length) { alert("Every house already has letters queued (test rows are skipped)."); return; }
    if (confirm(`Queue "${CFG.campaign.name}" for ${todo.length} house(s)?`)) queue(todo, CFG.campaign.offsetsDays); };
  $("#clearBtn").onclick = () => { if (confirm("Delete ALL houses and the mail queue on this device?")) { props = []; mail = []; save(); } };
  $("#sampleBtn").onclick = () => {
    [["11589 Lake Newport Rd, Reston, VA 20194", ["overgrown", "mail"]], ["3203 Lorcom Ln, Arlington, VA 22207", ["paint", "vacant"]]].forEach(([a, t]) => {
      const p = { id: uid(), createdAt: new Date().toISOString(), address: a, tags: t, note: "TEST ROW: demo of live county lookup. Not an actual distress observation.", test: true, lookupStatus: "pending", occupants: [] };
      props.unshift(p); enrich(p.id);
    }); save();
  };

  function renderAll() { $("#countBadge").textContent = props.length + (props.length === 1 ? " home" : " homes"); renderList(); renderMap(); renderMail(); }
  props.filter(p => p.lookupStatus === "pending").forEach(p => enrich(p.id));
  renderAll();
  function addProperty(p) {
    p = Object.assign({ id: uid(), createdAt: new Date().toISOString(), occupants: [], lookupStatus: "pending" }, p);
    props.unshift(p); save(); enrich(p.id); return p;
  }
  // Push a flagged home to the server (and from there to the Google Sheet). Never blocks the UI.
  function flagPayload(p) {
    return {
      id: p.flagId || ("p-" + p.id), homeId: p.restonHomeId || p.homeId || null,
      address: p.standardized || p.address, lat: p.lat, lon: p.lon,
      zip: p.zip || (String(p.standardized || p.address || "").match(/\b(\d{5})\b/) || [])[1] || null,
      homeType: p.homeType || null, parcelId: p.parcelId || null, zone: p.zone || null,
      tags: p.tags || [], note: p.note || "", driver: p.driver || "", sessionId: p.sessionId || null,
      sim: !!p.test, test: !!p.test, at: p.createdAt, updatedAt: p.updatedAt || new Date().toISOString(),
      ownerName: p.ownerName || null, ownerMailing: p.ownerMailing || null, ownerMailingParts: p.ownerMailingParts || null,
      ownerWithheld: !!p.ownerWithheld, absentee: p.absentee === true ? true : p.absentee === false ? false : null,
      assessedValue: p.assessedValue == null ? null : p.assessedValue, assessedYear: p.assessedYear || null,
      yearBuilt: p.yearBuilt || null, sqft: p.sqft || null, lastSaleDate: p.lastSaleDate || null, lastSalePrice: p.lastSalePrice == null ? null : p.lastSalePrice,
      recordUrl: p.recordUrl || null, county: p.county || null
    };
  }
  function pushSheetFlag(p, attempt) {
    if (!p || p.test) return;
    const n = attempt || 0;
    fetch("/api/flags", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(flagPayload(p)) })
      .then(r => { if (!r.ok && n < 2) setTimeout(() => pushSheetFlag(p, n + 1), 4000); })
      .catch(() => { if (n < 2) setTimeout(() => pushSheetFlag(p, n + 1), 4000); });
  }
  window.D4D_APP = { save, fmtDate, renderAll, openDetail, showTab, addProperty, exportBatchLeads, getProps: () => props, tagLabel, zillowUrl: p => L_.zillowUrl(p), downloadCsv, flagPayload, pushSheetFlag };
})();
