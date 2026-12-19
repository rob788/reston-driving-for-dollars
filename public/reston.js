// ============================================================
// Reston street-coverage: Driver Mode + Admin dashboard.
// Data: public/data/reston-*.json, built from Fairfax County GIS by scripts/build-reston-data.js
// ============================================================
(function () {
  const CFG = window.D4D_CONFIG, COV = window.D4D_COVERAGE, APP = () => window.D4D_APP;
  const $ = s => document.querySelector(s), esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const K = { sessions: "d4d.r.sessions.v1", tracker: "d4d.r.tracker.v1", outbox: "d4d.r.outbox.v1", driver: "d4d.r.driver", flags: "d4d.r.flags.v1" };
  const ld = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, sv = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const fmtDur = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + " min" : Math.floor(m / 60) + "h " + (m % 60) + "m"; };
  let META, STREETS, HOMES, CONDOS, BOUNDARY, INDEX, SEG, ZONES = [];
  let tracker, sessions = ld(K.sessions, []), outbox = ld(K.outbox, []), localFlags = ld(K.flags, []);
  let serverCov = {}, serverOnline = false, active = null, watchId = null, wakeLock = null, sim = null;
  let dmap, amap, segLayersD = new Map(), segLayersA = new Map(), homeCluster, condoLayer, posMarker, trail, flagLayer, replayLayer;

  // ---------- data ----------
  const ready = (async () => {
    const get = f => fetch("data/" + f).then(r => r.json());
    [META, STREETS, HOMES, CONDOS, BOUNDARY] = await Promise.all(["reston-meta.json", "reston-streets.json", "reston-homes.json", "reston-condos.json", "reston-boundary.json"].map(get));
    ZONES = META.zones; INDEX = COV.buildIndex(STREETS); SEG = new Map(STREETS.map(s => [s.id, s]));
    tracker = COV.Tracker(INDEX, ld(K.tracker, null));
    fillZoneSelects(); await refreshServer(); renderDriverStats();
    setInterval(flush, 8000); window.addEventListener("online", flush);
  })().catch(e => { console.error(e); $("#rStatus").textContent = "Couldn't load Reston data: " + e.message; });

  async function refreshServer() {
    try { const inc = $("#aSim") && $("#aSim").checked ? "?sim=1" : "";
      const r = await fetch("/api/coverage" + inc); if (!r.ok) throw 0; const d = await r.json(); serverCov = d.segments || {}; serverOnline = true;
    } catch { serverOnline = false; }
  }
  const isDriven = id => !!(tracker && tracker.state.done[id]) || !!serverCov[id];

  // ---------- outbox (works on spotty signal) ----------
  function enqueue(item) { outbox.push(item); sv(K.outbox, outbox); updOutbox(); if (item.type === "flag") flush(); }
  async function flush() {
    if (!outbox.length || flush.busy) return; flush.busy = true; let ok = false;
    try {
      // merge consecutive point batches per session
      while (outbox.length) {
        const it = outbox[0]; let r;
        if (it.type === "points") { const pts = []; let n = 0; while (n < outbox.length && outbox[n].type === "points" && outbox[n].sessionId === it.sessionId && pts.length < 2000) { pts.push(...outbox[n].points); n++; }
          r = await fetch(`/api/sessions/${it.sessionId}/points`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ points: pts }) }); if (!r.ok) throw 0; outbox.splice(0, n); }
        else { r = await fetch(it.type === "flag" ? "/api/flags" : "/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(it.data) }); if (!r.ok) throw 0; outbox.shift(); }
        sv(K.outbox, outbox);
      }
      serverOnline = true; ok = true;
    } catch { serverOnline = false; } finally { flush.busy = false; updOutbox(); if (ok && outbox.some(i => i.type === "flag")) flush(); }
  }
  function updOutbox() { const n = outbox.reduce((t, i) => t + (i.points ? i.points.length : 1), 0); if ($("#rSync")) $("#rSync").textContent = n ? `☁️ ${n} waiting to upload` : (serverOnline ? "☁️ synced" : "☁️ offline (saved on phone)"); }

  // ---------- zones ----------
  function fillZoneSelects() {
    const opts = `<option value="">All of Reston</option>` + ZONES.map(z => `<option value="${z.id}">${esc(z.name)}</option>`).join("");
    ["#rZone", "#aStreetZone"].forEach(s => { if ($(s)) $(s).innerHTML = opts; });
    $("#rDriver").value = localStorage.getItem(K.driver) || "";
  }
  const zoneName = id => (ZONES.find(z => z.id === id) || { name: "All of Reston" }).name;
  function zoneStats(zoneId) {
    const segs = STREETS.filter(s => !zoneId || s.zone === zoneId); let dl = 0, tl = 0, dn = 0;
    segs.forEach(s => { tl += s.len; if (isDriven(s.id)) { dl += s.len; dn++; } });
    return { segs: segs.length, driven: dn, pct: segs.length ? dn / segs.length * 100 : 0, miles: tl / 1609.34, drivenMiles: dl / 1609.34, milesPct: tl ? dl / tl * 100 : 0 };
  }

  // ---------- maps ----------
  function baseMap(el) {
    const m = L.map(el, { preferCanvas: true, zoomControl: true }).setView([38.955, -77.35], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap · streets & parcels: Fairfax County GIS" }).addTo(m);
    L.geoJSON(BOUNDARY, { style: { color: "#2563eb", weight: 2, fill: false, dashArray: "6 6" }, interactive: false }).addTo(m);
    return m;
  }
  const segStyle = (id, highlight) => isDriven(id) ? { color: "#16a34a", weight: highlight ? 6 : 4.5, opacity: .95 } : { color: "#6b7280", weight: highlight ? 5 : 3.5, opacity: .85 };
  function drawSegments(m, store, zoneFilter) {
    const r = L.canvas({ padding: .5, tolerance: 8 });
    STREETS.forEach(s => { const pl = L.polyline(s.g.map(p => [p[1], p[0]]), { ...segStyle(s.id, s.zone === zoneFilter), renderer: r }).addTo(m);
      pl.bindTooltip(`${esc(s.n)} · ${zoneName(s.zone)} · ${Math.round(s.len)} m`, { sticky: true }); store.set(s.id, pl); });
  }
  function recolor(ids) { ids.forEach(id => { const z = $("#rZone") && $("#rZone").value; const a = segLayersD.get(id), b = segLayersA.get(id); if (a) a.setStyle(segStyle(id, SEG.get(id).zone === z)); if (b) b.setStyle(segStyle(id)); }); }
  function recolorAll() { STREETS.forEach(s => recolor([s.id])); }

  function initDriverMap() {
    if (dmap) return; dmap = baseMap("rmap"); drawSegments(dmap, segLayersD);
    const icon = t => L.divIcon({ className: "hp hp-" + t, iconSize: [16, 16] });
    homeCluster = L.markerClusterGroup({ chunkedLoading: true, disableClusteringAtZoom: 17, maxClusterRadius: 60, showCoverageOnHover: false });
    homeMarkers = HOMES.map(h => { const mk = L.marker([h.lat, h.lon], { icon: icon(h.t) }); mk.on("click", () => openFlag(h)); mk._home = h; return mk; });
    homeCluster.addLayers(homeMarkers); loadRecent();
    dmap.addLayer(homeCluster);
    condoMarkers = CONDOS.map(c => { const mk = L.marker([c.lat, c.lon], { icon: condoIcon(c) }).on("click", () => openCondo(c)); mk._condo = c; return mk; });
    condoLayer = L.layerGroup(condoMarkers); loadSignals();
    flagLayer = L.layerGroup().addTo(dmap); drawFlags();
    trail = L.polyline([], { color: "#2563eb", weight: 3, opacity: .8 }).addTo(dmap);
    posMarker = L.circleMarker([0, 0], { radius: 9, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 });
    if (active) trail.setLatLngs(active.points.map(p => [p[0], p[1]]));
  }
  function drawFlags() { if (!flagLayer) return; if (homeMarkers.length) paintSold(); flagLayer.clearLayers(); allFlags().forEach(f => L.circleMarker([f.lat, f.lon], { radius: 8, color: "#fff", weight: 2, fillColor: "#dc2626", fillOpacity: 1 }).bindPopup(`<b>${esc(f.address)}</b><br>${(f.tags || []).map(t => esc(APP().tagLabel(t))).join(", ")}${f.sim ? "<br><i>SIMULATED</i>" : ""}`).addTo(flagLayer)); }
  function allFlags() { const m = new Map(); (adminFlags || []).forEach(f => m.set(f.id, f)); localFlags.forEach(f => m.set(f.id, f)); return [...m.values()]; }
  let adminFlags = [];

  // ---------- driver session ----------
  function setBtns() {
    const st = active ? active.status : "none";
    $("#rStart").hidden = st !== "none"; $("#rPause").hidden = st !== "active"; $("#rResume").hidden = st !== "paused"; $("#rEnd").hidden = st === "none"; $("#rSim").disabled = st !== "none" && !(active && active.sim);
    $("#rDriver").disabled = $("#rZone").disabled = st !== "none";
    $("#rLive").textContent = st === "active" ? (active.sim ? "● SIMULATING" : "● TRACKING") : st === "paused" ? "❚❚ PAUSED" : "";
  }
  function startSession(opts) {
    const driver = opts.driver || $("#rDriver").value.trim(); if (!driver) { alert("Type the driver's name first."); return null; }
    localStorage.setItem(K.driver, opts.sim ? (localStorage.getItem(K.driver) || "") : driver);
    active = { id: "s-" + uid(), driver, zone: $("#rZone").value, sim: !!opts.sim, status: "active", startedAt: new Date().toISOString(), activeMs: 0, lastResume: Date.now(), points: [], segments: [], flags: [], distM: 0 };
    sessions.unshift(active); persist(); enqueue({ type: "session", data: meta(active) }); setBtns(); trail && trail.setLatLngs([]);
    return active;
  }
  const meta = s => ({ id: s.id, driver: s.driver, zone: s.zone, sim: s.sim, status: s.status, startedAt: s.startedAt, endedAt: s.endedAt, activeMs: s.activeMs, device: navigator.userAgent.slice(0, 120) });
  function persist() { sv(K.sessions, sessions.slice(0, 50)); sv(K.tracker, tracker.serialize()); }
  async function startGps() {
    if (!navigator.geolocation) { alert("This phone/browser has no GPS access."); return; }
    watchId = navigator.geolocation.watchPosition(pos => onFix(pos.coords.latitude, pos.coords.longitude, pos.timestamp || Date.now(), pos.coords.accuracy),
      err => { $("#rStatus").textContent = "GPS: " + err.message + (location.protocol !== "https:" && location.hostname !== "localhost" ? " (GPS needs HTTPS)" : ""); },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    await keepAwake();
  }
  function stopGps() { if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null; releaseWake(); }
  async function keepAwake() { try { if ("wakeLock" in navigator) { wakeLock = await navigator.wakeLock.request("screen"); $("#rWake").textContent = "🔆 screen stays on"; wakeLock.addEventListener("release", () => { $("#rWake").textContent = "🔅 screen may sleep"; }); } else $("#rWake").textContent = "🔅 keep screen on manually (no Wake Lock)"; } catch (e) { $("#rWake").textContent = "🔅 " + e.message; } }
  function releaseWake() { try { wakeLock && wakeLock.release(); } catch {} wakeLock = null; }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && active && active.status === "active" && !active.sim) keepAwake(); });

  let pending = [], lastStored = null;
  function onFix(lat, lon, t, acc) {
    if (!active || active.status !== "active") return;
    const newly = tracker.add(lat, lon, t, acc);
    if (lastStored) { const d = COV.haversine(lastStored, [lat, lon]); if (d < 300 && (acc == null || acc <= 50)) active.distM += d; }
    if (!lastStored || COV.haversine(lastStored, [lat, lon]) >= 4 || t - lastStored[2] >= 5000) {
      const pt = [+lat.toFixed(6), +lon.toFixed(6), t, acc == null ? null : Math.round(acc)]; active.points.push(pt); pending.push(pt); lastStored = [lat, lon, t];
      if (trail) trail.addLatLng([lat, lon]);
    }
    if (newly.length) { active.segments.push(...newly); recolor(newly); }
    if (posMarker && dmap) { posMarker.setLatLng([lat, lon]); if (!dmap.hasLayer(posMarker)) posMarker.addTo(dmap); if ($("#rFollow").checked) dmap.panTo([lat, lon], { animate: false }); }
    if (pending.length >= (active.sim ? 40 : 10)) { enqueue({ type: "points", sessionId: active.id, points: pending }); pending = []; persist(); }
    renderDriverStats();
  }
  function pause() { if (!active) return; active.status = "paused"; active.activeMs += Date.now() - active.lastResume; flushPending(); stopGps(); if (sim) sim.paused = true; enqueue({ type: "session", data: meta(active) }); setBtns(); }
  function resume() { if (!active) return; active.status = "active"; active.lastResume = Date.now(); if (active.sim) { sim && (sim.paused = false); } else startGps(); setBtns(); }
  function end() {
    if (!active) return; if (active.status === "active") active.activeMs += Date.now() - active.lastResume;
    if (active.sim && active.points.length > 1) active.activeMs = active.points[active.points.length - 1][2] - active.points[0][2]; // simulated clock
    active.status = "ended"; active.endedAt = new Date().toISOString(); flushPending(); stopGps(); if (sim) { clearInterval(sim.timer); sim = null; }
    enqueue({ type: "session", data: meta(active) }); persist(); flush();
    const s = active; active = null; tracker.state.last = null; if (s.sim) $("#rDriver").value = localStorage.getItem(K.driver) || ""; lastStored = null; setBtns(); renderDriverStats();
    alert(`Drive ended.\n${s.driver}: ${fmtDur(s.activeMs)}, ${(s.distM / 1609.34).toFixed(1)} mi, ${new Set(s.segments).size} street segments covered, ${s.flags.length} homes flagged.`);
  }
  function flushPending() { if (pending.length && active) { enqueue({ type: "points", sessionId: active.id, points: pending }); pending = []; } persist(); }
  window.addEventListener("pagehide", () => { flushPending(); });

  function renderDriverStats() {
    if (!STREETS) return; const z = $("#rZone").value, zs = zoneStats(z), s = active;
    const dur = !s ? 0 : s.sim ? (s.points.length > 1 ? s.points[s.points.length - 1][2] - s.points[0][2] : 0) : s.activeMs + (s.status === "active" ? Date.now() - s.lastResume : 0);
    $("#rStats").innerHTML = `
      <div><b>${s ? fmtDur(dur) : "–"}</b><span>time</span></div>
      <div><b>${s ? (s.distM / 1609.34).toFixed(1) : "–"}</b><span>miles</span></div>
      <div><b>${s ? new Set(s.segments).size : "–"}</b><span>streets done</span></div>
      <div><b>${s ? s.flags.length : "–"}</b><span>flagged</span></div>`;
    $("#rZoneBar").innerHTML = `<div class="zl">${esc(zoneName(z))}: <b>${zs.pct.toFixed(1)}%</b> of ${zs.segs} street segments driven (${zs.drivenMiles.toFixed(1)} of ${zs.miles.toFixed(1)} mi)</div><div class="bar"><i style="width:${zs.pct}%"></i></div>`;
    updOutbox();
  }
  setInterval(() => { if (active && active.status === "active") renderDriverStats(); }, 5000);

  // ---------- flag a house ----------
  let flagHome = null, flagTags = new Set(), flagPhoto = null, flagRec = null, cardSeq = 0;
  const money = n => n == null ? "—" : "$" + Math.round(n).toLocaleString("en-US");
  const dstr = iso => { if (!iso) return "—"; const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
  const kv = rows => `<div class="kv">${rows.filter(r => r[1] != null && r[1] !== "").map(r => `<span>${esc(r[0])}</span><span>${esc(r[1])}</span>`).join("")}</div>`;
  const cardSkeleton = () => `<div class="tc-skel"></div><div class="tc-skel" style="height:80px"></div><div class="tc-skel"></div>`;
  let RECENT = {}, onlySold = false, homeMarkers = [], condoMarkers = [];
  // ---- distress signals (public notices): ring + badge on the dot. Coexists with blue (sold) and red (flagged) fills. ----
  let SIG = { homes: {}, condos: {}, matched: [], unmatched: [], sources: {}, counts: {} }, onlySig = false, sigTries = 0;
  const sigLive = x => x.state !== "cancelled"; // cancelled sales get no ring (still listed on the card)
  const sigFlags = list => { const l = (list || []).filter(sigLive); return { pf: l.some(x => x.type === "preforeclosure"), tx: l.some(x => x.type === "delinquent") }; };
  const sigFor = h => sigFlags(SIG.homes[h.pin]);
  const sigKey = f => (f.pf ? "pf" : "") + (f.tx ? "tx" : "");
  const sigHtml = f => (f.pf ? '<b class="sgb pf">\u26A0\uFE0F</b>' : "") + (f.tx ? '<b class="sgb tx">$</b>' : "");
  const hIcon = (t, sold, flagged, sg) => L.divIcon({ className: "hp hp-" + t + (sold ? " hp-sold" : "") + (flagged ? " hp-flagged" : "") + (sg && sg.pf ? " hp-pf" : "") + (sg && sg.tx ? " hp-tx" : ""), iconSize: [16, 16], html: sg ? sigHtml(sg) : "" });
  const sdate = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
  const srcLinks = l => (l.sources || []).map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener" style="color:#93c5fd">${esc(x.name.replace(/ \(.*$/, ""))}</a>`).join(", ");
  function sigLine(x) {
    const u = x.unit ? ` (unit ${esc(x.unit)})` : "";
    if (x.type === "preforeclosure") {
      const st = x.state === "cancelled" ? `<b>sale cancelled</b> (was ${esc(sdate(x.saleDate))})` : x.state === "sold" ? `trustee sale held ${esc(sdate(x.saleDate))}, <b>sold</b>` : x.state === "sale passed" ? `<b>sale passed</b> ${esc(sdate(x.saleDate))} (outcome not confirmed)` : `trustee sale <b>${esc(sdate(x.saleDate))}</b>${x.saleTime ? " " + esc(x.saleTime.replace(/:00$/, "")) : ""}`;
      return `<div class="sgrow pf">\u26A0\uFE0F <b>Pre-foreclosure${u}:</b> ${st}${x.firm ? ` (${esc(x.firm)})` : ""} [${srcLinks(x)}]</div>`;
    }
    return `<div class="sgrow tx">$ <b>Delinquent taxes${u}:</b> TACS notice ${x.noticeDate ? esc(sdate(x.noticeDate)) : ""}${x.amount ? ", " + esc(x.amount) : ""} [${srcLinks(x)}]${x.amount ? "" : ' <span class="tc-sm">(amount not shown on the notice)</span>'}</div>`;
  }
  function sigSection(list) {
    if (!list || !list.length) return "";
    return `<div class="tc sgcard"><div class="tc-h">Signals</div>${list.map(sigLine).join("")}<div class="tc-src" style="margin-top:6px">Public notices (trustee sale advertisements; delinquent-tax notice). Verify with the source before acting.</div></div>`;
  }
  const sigBadgeHtml = list => { const f = sigFlags(list); return (f.pf ? '<span class="badge pf">\u26A0\uFE0F Pre-foreclosure</span>' : "") + (f.tx ? '<span class="badge tx">$ Delinquent taxes</span>' : ""); }
  async function loadSignals() {
    try { const r = await fetch("/api/signals"); if (!r.ok) throw 0; const d = await r.json(); SIG = d; paintSold(); paintCondoSig(); if ($("#aSignals")) renderSignalsAdmin();
      if (!d.asOf && ++sigTries <= 12) setTimeout(loadSignals, 15000); } // cold start: server is still fetching the public notices
    catch { if (++sigTries <= 12) setTimeout(loadSignals, 15000); }
  }
  const condoIcon = c => { const f = sigFlags(SIG.condos[c.id]); return L.divIcon({ className: "condo-pin" + (f.pf ? " cp-pf" : f.tx ? " cp-tx" : ""), html: "🏢" + sigHtml(f), iconSize: [22, 22] }); };
  function paintCondoSig() { (condoMarkers || []).forEach(mk => { const k = sigKey(sigFlags(SIG.condos[mk._condo.id])); if (mk._sig !== k) { mk._sig = k; mk.setIcon(condoIcon(mk._condo)); } }); }
  const flaggedIds = () => new Set(allFlags().map(f => f.homeId).filter(Boolean));

  function renderCard(d, h) {
    const o = d.owner, a = d.assessed, w = d.dwelling, ls = d.lastSale, rs = RECENT[h.pin], badges = [];
    if (o && o.absentee === true) badges.push('<span class="badge abs">📬 Absentee owner</span>');
    else if (o && o.absentee === false) badges.push('<span class="badge occ">🏡 Owner-occupied address</span>');
    if (rs) badges.push(`<span class="badge sold">💰 Sold ${esc(dstr(rs[0]))} · ${money(rs[1])}</span>`);
    if (o && o.nameWithheld) badges.push('<span class="badge info">Name withheld by owner</span>');
    $("#fBadges").innerHTML = badges.join("") + sigBadgeHtml(SIG.homes[h.pin]);
    const out = []; const sgl = SIG.homes[h.pin]; if (sgl && sgl.length) out.push(sigSection(sgl));
    if (o) {
      const co = (o.coOwners || []).length ? `<div class="tc-sm">& ${esc(o.coOwners.join(" & "))}</div>` : "";
      out.push(`<div class="tc"><div class="tc-h">Owner</div><div class="tc-name">${o.name ? esc(o.name) : '<span class="tc-sm">Name withheld at owner\u2019s request</span>'}</div>${co}
        <div style="margin-top:7px"><span class="tc-sm">Mailing address</span><br><b>${o.mailing ? esc(o.mailing) : "—"}</b></div>
        ${o.absentee === true ? `<div class="tc-sm" style="margin-top:4px;color:#fbbf24">Mailing address differs from the property address. Letters go to the owner\u2019s mailing address.</div>` : ""}
        ${o.recordedAs ? `<div class="tc-sm" style="margin-top:6px">County lists: ${esc(o.recordedAs)}</div>` : ""}</div>`);
    } else out.push(`<div class="tc"><div class="tc-h">Owner</div><div class="tc-sm">${esc((d.issues || []).find(i => /Owner/.test(i)) || "Owner info unavailable.")} Tap \u201cCounty record\u201d above.</div></div>`);
    if (a) {
      const ch = a.priorTotal ? (a.total - a.priorTotal) / a.priorTotal * 100 : null;
      out.push(`<div class="tc"><div class="tc-h">Assessed value · ${esc(a.taxYear)}</div><div class="tc-big">${money(a.total)}${ch != null ? ` <span class="tc-sm ${ch > 0 ? "down" : "up"}" style="font-weight:700">${ch > 0 ? "▲" : "▼"} ${Math.abs(ch).toFixed(1)}% vs ${a.taxYear - 1}</span>` : ""}</div>
        <div style="margin-top:6px">${kv([["Land", money(a.land)], ["Building", money(a.building)], [`${a.taxYear - 1} total`, money(a.priorTotal)]])}</div></div>`);
    }
    if (ls && ls.latest) {
      const L1 = ls.latest, P = ls.lastPriced, zero = !(L1.price > 0);
      out.push(`<div class="tc"><div class="tc-h">Last sale / transfer</div>
        <div class="tc-big">${zero ? "$0 transfer" : money(L1.price)}</div><div class="tc-sm">${esc(dstr(L1.iso))}${L1.buyer ? " · to " + esc(L1.buyer) : ""}${L1.seller ? " · from " + esc(L1.seller) : ""}${zero && L1.note ? " · " + esc(L1.note) : ""}</div>
        ${zero && P ? `<div style="margin-top:6px"><span class="tc-sm">Last priced sale</span> <b>${money(P.price)}</b> <span class="tc-sm">${esc(dstr(P.iso))}</span></div>` : ""}</div>`);
    } else out.push(`<div class="tc"><div class="tc-h">Last sale</div><div class="tc-sm">No sale on record.</div></div>`);
    const lot = d.parcel && d.parcel.lotSqft || d.land && d.land.sqft, ac = d.land && d.land.acres || d.parcel && d.parcel.lotAcres;
    const baths = w ? (w.fullBaths || 0) + (w.halfBaths ? " + " + w.halfBaths + " half" : "") : null;
    if (w || lot) out.push(`<div class="tc"><div class="tc-h">The house</div>${kv([["Year built", w && w.yearBuilt], ["Living area", w && w.sqft ? w.sqft.toLocaleString() + " sq ft" : null], ["Bedrooms", w && w.beds], ["Baths", baths], ["Lot", lot ? lot.toLocaleString() + " sq ft" + (ac ? " (" + ac + " ac)" : "") : null], ["Style", w && w.style], ["Condition", w && w.condition], ["Basement", w && w.basement]])}</div>`);
    const warn = (d.issues || []).filter(i => /unavailable/.test(i));
    if (warn.length) out.push(`<div class="tc-err">⚠️ ${warn.map(esc).join("<br>")} <a href="#" id="tcRetry" style="color:#fff">Retry</a></div>`);
    out.push(`<div class="tc-src">Source: ${(d.sources || []).map(esc).join(" + ")}. County open data refreshed ${esc(d.openDataUpdated || "weekly")}${d.icareRefreshed ? "; county record page refreshed " + esc(d.icareRefreshed) : ""}. Looked up ${d.cached ? "earlier today (cached \u226424h)" : "just now"}. Public record; verify before relying on it.</div>`);
    $("#taxCard").innerHTML = out.join("");
    const r = $("#tcRetry"); if (r) r.onclick = e => { e.preventDefault(); loadCard(h, true); };
  }
  async function loadCard(h, retry) {
    const my = ++cardSeq; $("#taxCard").innerHTML = cardSkeleton();
    try {
      const r = await fetch("/api/parcel/" + encodeURIComponent(h.pin)); const d = await r.json();
      if (my !== cardSeq) return; if (!r.ok) throw new Error(d.error || ("HTTP " + r.status));
      flagRec = d; renderCard(d, h);
    } catch (e) { if (my !== cardSeq) return; $("#taxCard").innerHTML = `<div class="tc-err">Couldn\u2019t load the county record right now (${esc(e.message)}). You can still flag the house. <a href="#" id="tcRetry" style="color:#fff">Retry</a></div>`; $("#tcRetry").onclick = ev => { ev.preventDefault(); loadCard(h, true); }; }
  }
  function openFlag(h) {
    flagHome = h; flagTags = new Set(); flagPhoto = null; flagRec = null; $("#fFlagBox").hidden = false; $("#fJump").hidden = false;
    $("#fAddr").textContent = h.a + ", Reston, VA " + h.z;
    $("#fMeta").textContent = (h.t === "S" ? "Single-family home" : "Townhome") + " · " + zoneName(h.zone) + " · Parcel " + h.pin;
    $("#fTags").innerHTML = CFG.distressTags.map(t => `<button type="button" class="tag" data-t="${t.id}">${t.emoji}<br>${esc(t.label)}</button>`).join("");
    $("#fTags").querySelectorAll(".tag").forEach(b => b.onclick = () => { b.classList.toggle("on"); b.classList.contains("on") ? flagTags.add(b.dataset.t) : flagTags.delete(b.dataset.t); });
    $("#fNote").value = ""; $("#fPhotoPrev").hidden = true; $("#fPhoto").value = "";
    $("#fZillow").href = APP().zillowUrl({ address: h.a + ", Reston, VA " + h.z }); $("#fZillow").hidden = false;
    $("#fStreet").href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${h.lat}%2C${h.lon}`;
    $("#fCounty").href = "https://icare.fairfaxcounty.gov/ffxcare/datalets/datalet.aspx?mode=profileall&UseSearch=no&pin=" + encodeURIComponent(h.pin);
    $("#fBadges").innerHTML = (RECENT[h.pin] ? `<span class="badge sold">💰 Sold ${esc(dstr(RECENT[h.pin][0]))} · ${money(RECENT[h.pin][1])}</span>` : "") + sigBadgeHtml(SIG.homes[h.pin]);
    $("#flagSheet").hidden = false; $("#flagSheet .card-sheet").scrollTop = 0;
    loadCard(h);
  }
  async function openCondo(c) {
    flagHome = null; flagRec = null; const my = ++cardSeq; $("#fFlagBox").hidden = true; $("#fJump").hidden = true;
    $("#fAddr").textContent = c.name; $("#fMeta").textContent = `Condo property · ${c.a}, Reston, VA ${c.z} · ${c.units} units · ${c.buildings} building addresses`;
    $("#fBadges").innerHTML = '<span class="badge info">Condo: units are separate owners, not a target</span>' + sigBadgeHtml(SIG.condos[c.id]);
    $("#fZillow").href = APP().zillowUrl({ address: c.a + ", Reston, VA " + c.z });
    $("#fStreet").href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${c.lat}%2C${c.lon}`;
    $("#fCounty").href = "https://icare.fairfaxcounty.gov/ffxcare/search/commonsearch.aspx?mode=address";
    $("#taxCard").innerHTML = cardSkeleton(); $("#flagSheet").hidden = false; $("#flagSheet .card-sheet").scrollTop = 0;
    try {
      const r = await fetch("/api/condo/" + c.id), d = await r.json(); if (my !== cardSeq) return; if (!r.ok) throw new Error(d.error || r.status);
      $("#taxCard").innerHTML = sigSection(SIG.condos[c.id]) + `<div class="tc"><div class="tc-h">All ${d.unitsAssessed} units · assessed ${esc(d.taxYear)}</div><div class="tc-big">${money(d.totalAssessed)}</div>
        <div style="margin-top:6px">${kv([["Average per unit", money(d.avgAssessed)], ["Units sold, last 12 months", d.unitsSold12mo != null ? d.unitsSold12mo : null], ["Median recent sale price", d.medianRecentPrice ? money(d.medianRecentPrice) : null]])}</div></div>
        <div class="tc"><div class="tc-sm">Each condo unit is its own tax record and owner. Use the county search (address mode) to look up an individual unit.</div></div>
        <div class="tc-src">Source: ${(d.sources || []).map(esc).join(" + ")}, refreshed ${esc(d.openDataUpdated || "weekly")}. Public record.</div>`;
    } catch (e) { if (my === cardSeq) $("#taxCard").innerHTML = `<div class="tc-err">Couldn\u2019t load condo totals (${esc(e.message)}).</div>`; }
  }
  const closeSheet = () => { $("#flagSheet").hidden = true; cardSeq++; };
  $("#fX").onclick = closeSheet;
  $("#fJump").onclick = () => { $("#fFlagBox").scrollIntoView({ behavior: "smooth", block: "start" }); $("#fJump").hidden = true; };
  $("#flagSheet").addEventListener("click", e => { if (e.target.id === "flagSheet") closeSheet(); });
  let recentTries = 0;
  async function loadRecent() {
    try { const r = await fetch("/api/reston/recent-sales"); if (!r.ok) throw 0; const d = await r.json();
      RECENT = d.sales || {}; $("#rSold").title = `${d.parcels} Reston parcels sold since ${d.since} (county data, as of ${d.asOf.slice(0, 10)})`; paintSold(); }
    catch { if (++recentTries <= 12) setTimeout(loadRecent, 10000); } // cold start: server may still be fetching the county sales list
  }
  // Recently sold (last 12 months) = blue dot by default. A flagged home keeps red (flagged styling wins over blue).
  function paintSold() {
    if (!homeCluster) return; const fl = flaggedIds(), show = [], hide = [];
    homeMarkers.forEach(mk => { const h = mk._home, sold = !!RECENT[h.pin], flagged = fl.has(h.id), sg = sigFor(h), sk = sigKey(sg);
      if (mk._sold !== sold || mk._flagged !== flagged || mk._sig !== sk) { mk._sold = sold; mk._flagged = flagged; mk._sig = sk; mk.setIcon(hIcon(h.t, sold, flagged, sk ? sg : null)); }
      ((onlySold && !sold) || (onlySig && !sk) ? hide : show).push(mk); });
    const has = new Set(homeCluster.getLayers());
    homeCluster.removeLayers(hide.filter(m => has.has(m))); homeCluster.addLayers(show.filter(m => !has.has(m)));
  }
  $("#fPhoto") && ($("#fPhoto").onchange = e => { const f = e.target.files[0]; if (!f) return; const img = new Image(), url = URL.createObjectURL(f);
    img.onload = () => { const s = Math.min(1, 640 / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = img.width * s; c.height = img.height * s; c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); flagPhoto = c.toDataURL("image/jpeg", .6); $("#fPhotoPrev").src = flagPhoto; $("#fPhotoPrev").hidden = false; URL.revokeObjectURL(url); }; img.src = url; });
  $("#fCancel") && ($("#fCancel").onclick = closeSheet);
  $("#fSave") && ($("#fSave").onclick = () => { if (!flagTags.size) { alert("Tap at least one problem you see."); return; } saveFlag(flagHome, [...flagTags], $("#fNote").value.trim(), flagPhoto, false); closeSheet(); });
  // Pre-fill the saved property from the county tax card so letters go to the owner's mailing address.
  function countyFields(h) {
    const d = flagRec; if (!d || d.pin !== h.pin) return {}; const o = d.owner || {}, a = d.assessed || {}, w = d.dwelling || {}, s = d.lastSale && d.lastSale.lastPriced;
    return { ownerName: o.name || null, ownerMailing: o.mailing || null, ownerMailingParts: o.mailingParts || null, ownerWithheld: !!o.nameWithheld, ownerSalutation: o.salutation || null, absentee: o.absentee === true, assessedValue: a.total || null, assessedYear: a.taxYear || null, yearBuilt: w.yearBuilt || null, sqft: w.sqft || null,
      lastSaleDate: s ? s.iso : null, lastSalePrice: s ? s.price : null, recordUrl: d.links && d.links.icare, countySource: "Fairfax County iCARE + open data, " + new Date().toISOString().slice(0, 10) };
  }
  function saveFlag(h, tags, note, photo, simulated) {
    const address = `${h.a}, Reston, VA ${h.z}`, s = active, county = countyFields(h);
    const f = { id: "f-" + uid(), homeId: h.id, address, lat: h.lat, lon: h.lon, zip: h.z, homeType: h.t === "S" ? "Single-family" : "Townhome", parcelId: h.pin, zone: h.zone, tags, note,
      driver: s ? s.driver : (localStorage.getItem(K.driver) || ""), sessionId: s ? s.id : null, sim: !!simulated || !!(s && s.sim), at: new Date().toISOString(), county: "Fairfax", ...county };
    localFlags.push(f); sv(K.flags, localFlags); enqueue({ type: "flag", data: f }); if (s) s.flags.push(f.id);
    APP().addProperty({ address, standardized: address.toUpperCase(), lat: h.lat, lon: h.lon, county: "Fairfax", parcelId: h.pin, tags, note: (f.sim ? "SIMULATED DRIVE – test flag, not a real observation. " : "") + note, photo,
      homeType: f.homeType, restonHomeId: h.id, driver: f.driver, sessionId: f.sessionId, test: f.sim, flagId: f.id, zone: h.zone, zip: h.z, ...county });
    drawFlags(); renderDriverStats(); persist();
    $("#rStatus").textContent = `🚩 Flagged ${h.a}`;
    return f;
  }

  // ---------- simulate a drive on real Reston streets ----------
  let NETWORK = null;
  // Route a realistic test drive: walk real Reston roads, preferring undriven residential streets in the
  // chosen zone, using connector roads (shortest path) to reach the next undriven street.
  function buildRoute(zoneId, maxSegs) {
    const nk = p => Math.round(p[0] * 20000) + ":" + Math.round(p[1] * 20000); // ~5 m node snapping
    const edges = NETWORK.map((e, i) => ({ i, s: e.s, g: e.g, a: nk(e.g[0]), b: nk(e.g[e.g.length - 1]), len: COV.haversine([e.g[0][1], e.g[0][0]], [e.g[e.g.length - 1][1], e.g[e.g.length - 1][0]]) + 1 }));
    const adj = new Map(); edges.forEach(e => { [e.a, e.b].forEach(k => { if (!adj.has(k)) adj.set(k, []); adj.get(k).push(e); }); });
    const want = e => e.s && SEG.get(e.s) && (!zoneId || SEG.get(e.s).zone === zoneId) && !isDriven(e.s);
    const z = ZONES.find(x => x.id === zoneId) || ZONES[4];
    const startE = edges.filter(want).sort((p, q) => COV.haversine([p.g[0][1], p.g[0][0]], z.center) - COV.haversine([q.g[0][1], q.g[0][0]], z.center))[0];
    if (!startE) return [];
    const route = [], usedT = new Set(); let node = startE.a, count = 0;
    const walk = (e, from) => { const geo = e.a === from ? e.g : e.g.slice().reverse(); route.push(...geo.map(p => [p[1], p[0]])); if (e.s) usedT.add(e.s); return e.a === from ? e.b : e.a; };
    node = walk(startE, startE.a); count++;
    while (count < maxSegs) {
      let next = (adj.get(node) || []).find(e => want(e) && !usedT.has(e.s));
      if (next) { node = walk(next, node); count++; continue; }
      // Dijkstra to the nearest node touching an unused wanted street (max ~1.5 km)
      const dist = new Map([[node, 0]]), prev = new Map(), pq = [[0, node]]; let goal = null;
      while (pq.length) { pq.sort((x, y) => x[0] - y[0]); const [d, u] = pq.shift(); if (d > dist.get(u)) continue; if (d > 1500) break;
        if (u !== node && (adj.get(u) || []).some(e => want(e) && !usedT.has(e.s))) { goal = u; break; }
        (adj.get(u) || []).forEach(e => { const v = e.a === u ? e.b : e.a, nd = d + e.len; if (nd < (dist.has(v) ? dist.get(v) : Infinity)) { dist.set(v, nd); prev.set(v, [u, e]); pq.push([nd, v]); } }); }
      if (!goal) break;
      const path = []; for (let v = goal; v !== node; v = prev.get(v)[0]) path.unshift(prev.get(v));
      path.forEach(([u, e]) => { node = walk(e, u); });
    }
    const out = []; for (let i = 1; i < route.length; i++) { const d = COV.haversine(route[i - 1], route[i]), n = Math.max(1, Math.round(d / 9)); for (let k = 0; k < n; k++) out.push([route[i - 1][0] + (route[i][0] - route[i - 1][0]) * k / n, route[i - 1][1] + (route[i][1] - route[i - 1][1]) * k / n]); }
    if (route.length) out.push(route[route.length - 1]);
    return out;
  }
  async function simulate(opts) {
    opts = opts || {};
    if (!NETWORK) NETWORK = await fetch("data/reston-network.json").then(r => r.json());
    if (!$("#rZone").value) $("#rZone").value = "hunters-woods";
    const s = startSession({ driver: "Simulation (test)", sim: true }); if (!s) return; $("#rDriver").value = "Simulation (test)";
    const pts = buildRoute(s.zone, opts.segments || 45); if (!pts.length) { alert("Every street in this zone is already driven."); end(); return; } let i = 0, t = Date.now(); const flagAt = Math.floor(pts.length * 0.45);
    initDriverMap(); dmap.setView(pts[0], 17); $("#rFollow").checked = true;
    sim = { paused: false, timer: setInterval(() => {
      if (sim.paused) return;
      for (let k = 0; k < (opts.speed || 3) && i < pts.length; k++, i++) { t += 1100; onFix(pts[i][0], pts[i][1], t, 6); }
      if (i >= flagAt && !sim.flagged) { const near = nearestHome(pts[i - 1]); if (near) { sim.flagged = true; saveFlag(near, ["overgrown", "paint"], "Simulated flag", null, true); } }
      if (i >= pts.length) { clearInterval(sim.timer); end(); opts.onDone && opts.onDone(); }
    }, opts.interval || 120) };
    setBtns();
  }
  function nearestHome(p) { let b = null, bd = 90; HOMES.forEach(h => { if (Math.abs(h.lat - p[0]) > .001 || Math.abs(h.lon - p[1]) > .0013) return; const d = COV.haversine(p, [h.lat, h.lon]); if (d < bd) { bd = d; b = h; } }); return b; }

  // ---------- admin ----------
  let aData = { sessions: [], flags: [] };
  async function loadAdmin() {
    loadSignals(); await refreshServer(); const inc = $("#aSim").checked ? "?sim=1" : "";
    try { const [ss, fl, asg] = await Promise.all(["/api/sessions" + inc, "/api/flags" + inc, "/api/assignments"].map(u => fetch(u).then(r => { if (!r.ok) throw 0; return r.json(); })));
      aData = { sessions: ss, flags: fl, assign: asg, src: "server" }; adminFlags = fl;
    } catch { // static hosting / offline: this phone's data only
      aData = { sessions: sessions.filter(s => $("#aSim").checked || !s.sim).map(s => ({ id: s.id, driver: s.driver, zone: s.zone, sim: s.sim, status: s.status, startedAt: s.startedAt, endedAt: s.endedAt, activeMs: s.activeMs, distanceMi: +(s.distM / 1609.34).toFixed(2), segmentsVerified: new Set(s.segments).size, flags: s.flags.length, local: true })),
        flags: localFlags.filter(f => $("#aSim").checked || !f.sim), assign: ld("d4d.r.assign", {}), src: "this phone" }; }
    renderAdmin(); loadSheetStatus();
  }
  async function loadSheetStatus() {
    const el = $("#aSheetStatus"); if (!el) return;
    try {
      const r = await fetch("/api/sheets/status", { cache: "no-store" }); if (!r.ok) throw 0; const s = await r.json();
      if (!s.configured) { el.innerHTML = `<span class="chip warn">Not connected</span><div class="hint">Flagging still works. Set GOOGLE_SHEET_WEBHOOK_URL on Render to send flagged homes to the Google Sheet for Brivity. Nothing is sent until then.</div>`; return; }
      const bits = [];
      if (s.hydrating) bits.push("Reading the sheet…");
      if (s.pending) bits.push(s.pending + " update" + (s.pending === 1 ? "" : "s") + " sending");
      if (s.lastOkAt) bits.push("Last contact " + new Date(s.lastOkAt).toLocaleString());
      if (s.hydratedCount) bits.push("Restored " + s.hydratedCount + " from the sheet after startup");
      if (s.lastError) bits.push("Last error: " + s.lastError);
      el.innerHTML = `<span class="chip ${s.lastError ? "warn" : "ok"}">${s.lastError ? "Connected, last sync failed" : "Connected"}</span><div class="hint">${bits.join(" · ") || "Waiting for the first flagged home."} Test and simulated flags are not sent.</div>`;
    } catch { el.textContent = "Sheet status unavailable. Flagging on this phone still works."; }
  }
  function renderAdmin() {
    const all = zoneStats(""), homesOnDriven = HOMES.filter(h => h.seg && isDriven(h.seg)).length;
    $("#aOverall").innerHTML = `
      <div class="big-pct">${all.pct.toFixed(1)}%</div><div class="hint">of Reston's ${all.segs.toLocaleString()} residential street segments driven · ${all.drivenMiles.toFixed(1)} of ${all.miles.toFixed(1)} miles (${all.milesPct.toFixed(1)}%)</div>
      <div class="bar big"><i style="width:${all.pct}%"></i></div>
      <div class="kpis"><div><b>${homesOnDriven.toLocaleString()}</b><span>of ${HOMES.length.toLocaleString()} homes on driven streets</span></div><div><b>${aData.flags.length}</b><span>homes flagged</span></div><div><b>${aData.sessions.length}</b><span>drive sessions</span></div></div>
      <div class="src">Coverage source: ${aData.src === "server" ? "server-verified from raw GPS breadcrumbs" : "this phone only (server not reachable)"}${$("#aSim").checked ? " · including simulations" : " · simulations hidden"}</div>`;
    $("#aZones").innerHTML = ZONES.map(z => { const s = zoneStats(z.id); return `<div class="zrow"><div class="zhead"><b>${esc(z.name)}</b><span>${s.pct.toFixed(1)}% · ${s.driven}/${s.segs} segs · ${s.drivenMiles.toFixed(1)}/${s.miles.toFixed(1)} mi · ${z.sfh} SFH, ${z.townhomes} TH</span></div>
      <div class="bar"><i style="width:${s.pct}%"></i></div><div class="assign">Assigned to <input data-zone="${z.id}" value="${esc((aData.assign || {})[z.id] || "")}" placeholder="driver name"></div></div>`; }).join("");
    $("#aZones").querySelectorAll("input[data-zone]").forEach(inp => inp.onchange = () => { const a = ld("d4d.r.assign", {}); a[inp.dataset.zone] = inp.value; sv("d4d.r.assign", a); fetch("/api/assignments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zone: inp.dataset.zone, driver: inp.value }) }).catch(() => {}); });
    renderStreetList(); renderSessions(); renderFlags(); renderSignalsAdmin();
    if (amap) recolorAll();
  }
  function renderSignalsAdmin() {
    const el = $("#aSignals"); if (!el) return; const c = SIG.counts || {}, pf = c.preforeclosure || {}, dl = c.delinquent || {};
    const srcs = Object.entries(SIG.sources || {}).map(([k, v]) => `<span class="badge ${v.ok ? "ok" : "warn"}" title="${esc(v.error || "")}">${v.ok ? "\u2713" : "\u2717"} ${esc(({ siw: "Samuel I. White", ros: "Rosenberg", fva: "ForecloseVA", tacs: "TACS tax notices" })[k] || k)}${v.ok ? " (" + v.count + ")" : v.usingPrevious ? " failed, showing earlier data" : " failed"}</span>`).join("");
    const row = m => `<div class="sgadm"><div><b>${esc(m.homeAddress || m.address)}</b>${m.unit ? " · unit " + esc(m.unit) : ""}${m.condoName ? " · " + esc(m.condoName) : ""}</div><div class="tc-sm">${m.type === "preforeclosure" ? "\u26A0\uFE0F Pre-foreclosure \u00b7 " + esc(m.state) + " " + esc(sdate(m.saleDate)) + (m.firm ? " \u00b7 " + esc(m.firm) : "") : "$ Delinquent tax \u00b7 notice " + esc(sdate(m.noticeDate))} \u00b7 ${srcLinks(m)}</div></div>`;
    const m = (SIG.matched || []).slice().sort((a, b) => (a.saleDate || a.noticeDate || "").localeCompare(b.saleDate || b.noticeDate || "")), u = SIG.unmatched || [];
    el.innerHTML = `<div class="big-label">Distress signals</div>
      <div class="kpis"><div><b>${m.length}</b><span>Reston matches (${pf.matched || 0} pre-foreclosure, ${dl.matched || 0} delinquent tax)</span></div><div><b>${u.length}</b><span>Reston-area notices not matched</span></div></div>
      <div class="hint">Fairfax County notices scanned: ${pf.countyNotices != null ? pf.countyNotices : "\u2014"} trustee sales, ${dl.countyNotices != null ? dl.countyNotices : "\u2014"} delinquent-tax parcels. ${SIG.asOf ? "Updated " + esc(new Date(SIG.asOf).toLocaleString()) : "Loading\u2026"}</div>
      <div class="badges" style="margin:6px 0">${srcs}</div>
      <div class="tc-h" style="margin-top:10px">Matched to Reston homes</div>${m.length ? m.map(row).join("") : '<div class="hint">None right now.</div>'}
      <div class="tc-h" style="margin-top:12px">Reston-area notices not matched (check by hand)</div>${u.length ? u.map(x => `<div class="sgadm"><div><b>${esc(x.address)}</b>, ${esc(x.city || "Reston")} ${esc(x.zip || "")}</div><div class="tc-sm">${esc(x.type === "preforeclosure" ? "Pre-foreclosure " + x.state + " " + sdate(x.saleDate) : "Delinquent tax notice " + sdate(x.noticeDate))} \u00b7 ${srcLinks(x)} \u00b7 ${esc(x.reason)}</div></div>`).join("") : '<div class="hint">None. Every Reston-area notice matched a parcel.</div>'}
      <div class="tc-src" style="margin-top:8px">Sources: public trustee-sale advertisements (refreshed daily) and the TACS delinquent real-estate-tax notice (refreshed weekly). Nothing here is stored in the code repository.</div>`;
  }
  function renderStreetList() {
    const q = ($("#aStreetQ").value || "").toLowerCase(), f = $("#aStreetF").value, zf = $("#aStreetZone").value; const groups = new Map();
    STREETS.forEach(s => { if (zf && s.zone !== zf) return; const k = s.n + "|" + s.zone; const g = groups.get(k) || { n: s.n, zone: s.zone, segs: [], d: 0, len: 0, dlen: 0 }; g.segs.push(s.id); g.len += s.len; if (isDriven(s.id)) { g.d++; g.dlen += s.len; } groups.set(k, g); });
    let rows = [...groups.values()].filter(g => !q || g.n.toLowerCase().includes(q));
    if (f === "driven") rows = rows.filter(g => g.d === g.segs.length); if (f === "missed") rows = rows.filter(g => g.d < g.segs.length); if (f === "partial") rows = rows.filter(g => g.d > 0 && g.d < g.segs.length);
    rows.sort((a, b) => a.n.localeCompare(b.n));
    $("#aStreetCount").textContent = `${rows.length} streets`;
    $("#aStreets").innerHTML = rows.slice(0, 300).map(g => `<div class="srow" data-segs="${g.segs.join(",")}"><span class="dot ${g.d === g.segs.length ? "ok" : g.d ? "part" : "no"}"></span><b>${esc(g.n)}</b><span class="meta">${esc(zoneName(g.zone))} · ${g.d}/${g.segs.length} segs · ${(g.len / 1609.34).toFixed(2)} mi</span></div>`).join("") + (rows.length > 300 ? `<div class="hint">Showing 300 of ${rows.length}. Narrow the search.</div>` : "");
    $("#aStreets").querySelectorAll(".srow").forEach(r => r.onclick = () => { initAdminMap(); const ids = r.dataset.segs.split(","); const b = L.latLngBounds(ids.flatMap(id => SEG.get(id).g.map(p => [p[1], p[0]]))); amap.fitBounds(b, { padding: [30, 30], maxZoom: 18 }); ids.forEach(id => segLayersA.get(id).setStyle({ weight: 8 })); setTimeout(() => ids.forEach(id => segLayersA.get(id).setStyle(segStyle(id))), 2500); $("#amap").scrollIntoView({ behavior: "smooth" }); });
  }
  function renderSessions() {
    $("#aSessions").innerHTML = aData.sessions.length ? aData.sessions.map(s => `<div class="sess"><div><b>${esc(s.driver)}</b> ${s.sim ? '<span class="chip test">SIM</span>' : ""} ${s.status === "ended" ? "" : `<span class="chip warn">${esc(s.status)}</span>`}
      <div class="meta">${new Date(s.startedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET · ${s.activeMs ? fmtDur(s.activeMs) : "–"} · ${s.distanceMi} mi · ${s.segmentsVerified} streets · ${s.flags} flagged · ${esc(zoneName(s.zone))}</div></div>
      <button class="btn btn-small" data-replay="${s.id}">▶ Replay</button></div>`).join("") : `<div class="hint">No drive sessions yet.</div>`;
    $("#aSessions").querySelectorAll("[data-replay]").forEach(b => b.onclick = () => replay(b.dataset.replay));
  }
  async function replay(id) {
    initAdminMap(); let track;
    try { const r = await fetch("/api/sessions/" + id); if (!r.ok) throw 0; track = (await r.json()).track; } catch { const s = sessions.find(x => x.id === id); track = s ? s.points : []; }
    if (!track || !track.length) { alert("No GPS points recorded for this session."); return; }
    replayLayer && amap.removeLayer(replayLayer); replayLayer = L.layerGroup().addTo(amap);
    const ll = track.map(p => [p[0], p[1]]); L.polyline(ll, { color: "#2563eb", weight: 3, opacity: .35 }).addTo(replayLayer);
    const live = L.polyline([], { color: "#2563eb", weight: 4 }).addTo(replayLayer), mk = L.circleMarker(ll[0], { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 }).addTo(replayLayer);
    amap.fitBounds(L.latLngBounds(ll), { padding: [30, 30] }); $("#amap").scrollIntoView({ behavior: "smooth" });
    let i = 0; const stepN = Math.max(1, Math.ceil(ll.length / 300)); const tm = setInterval(() => { for (let k = 0; k < stepN && i < ll.length; k++, i++) live.addLatLng(ll[i]); mk.setLatLng(ll[Math.min(i, ll.length - 1)]);
      $("#aReplayInfo").textContent = `Replay: ${new Date(track[Math.min(i, ll.length - 1)][2]).toLocaleTimeString()} · point ${Math.min(i, ll.length)}/${ll.length}`; if (i >= ll.length) clearInterval(tm); }, 30);
  }
  function renderFlags() {
    const fl = aData.flags.slice().sort((a, b) => (b.at || "").localeCompare(a.at || ""));
    $("#aFlags").innerHTML = fl.length ? fl.map(f => `<div class="sess"><div><b>${esc(f.address)}</b> ${f.sim ? '<span class="chip test">SIM</span>' : ""}<div class="chips">${(f.tags || []).map(t => `<span class="chip">${esc(APP().tagLabel(t))}</span>`).join("")}</div>
      <div class="meta">${esc(f.homeType || "")} · ${esc(f.driver || "")} · ${f.at ? new Date(f.at).toLocaleDateString() : ""}</div></div><a class="linkbtn" target="_blank" rel="noopener" href="${APP().zillowUrl({ address: f.address })}">🏠 Zillow</a></div>`).join("") : `<div class="hint">No flagged homes yet.</div>`;
  }
  function exportFlagsBatchLeads() {
    const fl = aData.flags; if (!fl.length) { alert("No flagged homes to export."); return; }
    APP().exportBatchLeads(fl.map(f => ({ address: f.address, standardized: f.address, tags: f.tags, note: f.note, homeType: f.homeType, parcelId: f.parcelId, driver: f.driver, createdAt: f.at })));
  }
  function initAdminMap() { if (amap) { setTimeout(() => amap.invalidateSize(), 50); return; } amap = baseMap("amap"); drawSegments(amap, segLayersA); }

  // ---------- wiring ----------
  function onShow(t) {
    if (t === "reston") ready.then(() => { initDriverMap(); setTimeout(() => dmap.invalidateSize(), 60); setBtns(); renderDriverStats(); });
    if (t === "admin") ready.then(() => { initAdminMap(); loadAdmin(); });
  }
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on("#rStart", () => { if (startSession({})) startGps(); });
  on("#rPause", pause); on("#rResume", resume); on("#rEnd", () => { if (confirm("End this drive?")) end(); });
  on("#rSim", () => { if (active && active.sim) return; simulate(); });
  on("#rSold", () => { onlySold = !onlySold; const b = $("#rSold"); b.classList.toggle("on", onlySold); b.textContent = onlySold ? "🔵 Showing only sold <12 mo" : "🔵 Only sold <12 mo"; paintSold();
    const n = homeMarkers.filter(m => RECENT[m._home.pin]).length; $("#rStatus").textContent = !Object.keys(RECENT).length ? "🔵 Loading county sales data\u2026" : onlySold ? `🔵 Showing only the ${n} homes sold in the last 12 months. Tap again to show all.` : "Showing all homes. Blue dots = sold in the last 12 months."; });
  on("#rSig", () => { onlySig = !onlySig; const b = $("#rSig"); b.classList.toggle("on", onlySig); b.textContent = onlySig ? "\u26A0\uFE0F Showing only signals" : "\u26A0\uFE0F Signals only"; paintSold();
    const n = homeMarkers.filter(m => m._sig).length; $("#rStatus").textContent = !SIG.asOf ? "\u26A0\uFE0F Loading public distress notices\u2026" : onlySig ? `\u26A0\uFE0F Showing only the ${n} home${n === 1 ? "" : "s"} with a pre-foreclosure or delinquent-tax notice (condo-unit matches show on the \ud83c\udfe2 building pins). Tap again to show all.` : "Showing all homes."; });
  on("#rCondos", () => { if (!dmap) return; const b = $("#rCondos"); if (dmap.hasLayer(condoLayer)) { dmap.removeLayer(condoLayer); b.textContent = "🏢 Show condos"; } else { condoLayer.addTo(dmap); b.textContent = "🏢 Hide condos"; } });
  on("#rLocate", () => { if (posMarker && dmap.hasLayer(posMarker)) dmap.setView(posMarker.getLatLng(), 17); else { const z = ZONES.find(x => x.id === $("#rZone").value); dmap.setView(z ? z.center : [38.955, -77.35], z ? 15 : 13); } });
  $("#rZone") && ($("#rZone").onchange = () => { recolorAll(); renderDriverStats(); const z = ZONES.find(x => x.id === $("#rZone").value); if (dmap) dmap.setView(z ? z.center : [38.955, -77.35], z ? 15 : 13); });
  ["#aStreetQ", "#aStreetF", "#aStreetZone"].forEach(s => { const el = $(s); if (el) el.oninput = el.onchange = () => ready.then(renderStreetList); });
  $("#aSim") && ($("#aSim").onchange = () => ready.then(loadAdmin));
  on("#aRefresh", () => ready.then(loadAdmin)); on("#aExport", exportFlagsBatchLeads);
  on("#aSheetSync", async () => {
    const b = $("#aSheetSync"); if (!b || b.disabled) return; const label = b.textContent; b.disabled = true; b.textContent = "Syncing…";
    try {
      const props = APP().getProps().filter(p => !p.test);
      for (const p of props) { try { await fetch("/api/flags", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...APP().flagPayload(p), skipSheet: true }) }); } catch {} }
      const r = await fetch("/api/sheets/sync", { method: "POST" }); const j = await r.json();
      if (!j.configured) alert("Google Sheet is not connected yet. Add GOOGLE_SHEET_WEBHOOK_URL on Render. Flagged homes are still saved.");
      else if (!j.ok) alert("Sync failed: " + (j.error || "unknown error") + ". Flagged homes are still saved.");
      else alert("Synced " + j.synced + " flagged home" + (j.synced === 1 ? "" : "s") + " to the Google Sheet" + (j.skipped ? " (" + j.skipped + " test or simulated left out)" : "") + ".");
    } catch (e) { alert("Could not reach the server to sync. Flagged homes on this phone are unchanged."); }
    finally { b.disabled = false; b.textContent = label; loadSheetStatus(); }
  });
  on("#aClearSim", async () => { if (!confirm("Delete all SIMULATED sessions and flags (server + this phone)?")) return; try { await fetch("/api/sim", { method: "DELETE" }); } catch {}
    sessions = sessions.filter(s => !s.sim); localFlags = localFlags.filter(f => !f.sim); sv(K.flags, localFlags);
    tracker = COV.Tracker(INDEX, null); sessions.forEach(s => s.points.forEach(p => tracker.add(p[0], p[1], p[2], p[3]))); persist(); loadAdmin().then(recolorAll); drawFlags(); });
  window.__dmapFit = pts => { if (dmap && pts.length) dmap.fitBounds(L.latLngBounds(pts), { padding: [20, 20] }); };
  window.D4D_RESTON = { onShow, ready, simulate, state: () => ({ active, sessions, outbox, serverCov }), loadAdmin, openFlag, openCondo, saveFlag, getMap: () => dmap };
})();
