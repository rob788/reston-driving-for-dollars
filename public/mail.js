// ============================================================
// Direct mail UI (Lob). All sending happens on the server; the Lob key never reaches this page.
//  - House card: "Mail letter"      - Admin: "Mail all flagged", settings, Mail log
// Mail endpoints need the admin password (asked once, remembered on this device).
// ============================================================
(function () {
  const CFG = window.D4D_CONFIG, LET = window.D4D_LETTERS, APP = () => window.D4D_APP;
  const $ = s => document.querySelector(s), esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const PWK = "d4d.adminpw", DAY = 864e5;
  let status = null, busy = false;

  async function loadStatus() { try { const r = await fetch("/api/mail/status"); status = r.ok ? await r.json() : null; } catch { status = null; } if (!status) status = { connected: false, adminConfigured: false, offline: true }; return status; }
  const usable = () => !!(status && status.connected && status.adminConfigured);
  const test = () => !!(status && status.testMode);
  const btnLabel = () => !status || !status.connected ? "✉️ Mail not connected yet" : !status.adminConfigured ? "🔒 Mail locked (admin password not set on server)" : "✉️ Mail letter";
  function banner() {
    if (!status) return "";
    if (!status.connected) return `<div class="mailbanner off">✉️ <b>Mail not connected yet.</b> Add a Lob key on the server (see README) to mail letters from here.</div>`;
    const lock = !status.adminConfigured ? `<div style="margin-top:4px">🔒 Locked: set ADMIN_PASSWORD on the server to enable sending.</div>` : "";
    return test() ? `<div class="mailbanner test">🧪 <b>TEST MODE</b>: letters are created in Lob's test environment. <b>No real mail is sent and nothing is charged.</b>${lock}</div>`
      : `<div class="mailbanner live">🟢 <b>LIVE</b>: letters are really printed and mailed through Lob (charges apply).${lock}</div>`;
  }

  // ---------- server calls (admin password) ----------
  async function api(method, path, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let pw = localStorage.getItem(PWK);
      if (!pw) { pw = prompt("Admin password (needed to mail letters):"); if (!pw) throw new Error("cancelled"); }
      const r = await fetch(path, { method, headers: { "Content-Type": "application/json", "X-Admin-Password": pw }, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { localStorage.removeItem(PWK); if (attempt === 0) { alert("That admin password was not accepted. Try again."); continue; } }
      if (r.status !== 401 && r.status !== 503 && r.status !== 429) localStorage.setItem(PWK, pw);
      return { s: r.status, j };
    }
    return { s: 401, j: { error: "Admin password not accepted." } };
  }

  // ---------- recipient + letter data ----------
  const parseMailing = str => { const m = String(str || "").match(/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?$/); return m ? { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] } : null; };
  function recipientOf(p) {
    const own = parseMailing(p.ownerMailing) || (p.ownerMailing ? null : p.ownerMailingParts && p.ownerMailingParts.street ? p.ownerMailingParts : null);
    if (own) return { mailing: own, toHouse: false };
    const house = parseMailing(p.standardized) || parseMailing(p.address);
    return { mailing: house, toHouse: true, bad: p.ownerMailing && !house ? "Owner mailing address could not be read: " + p.ownerMailing : null };
  }
  const mailedCount = p => (p.mailLog || []).filter(e => e.status === "created").length;
  const nameOf = p => p.ownerWithheld || !p.ownerName ? "Current Owner" : p.ownerName;
  function itemFor(p, letterNo) {
    const r = recipientOf(p);
    return { propId: p.id, parcelId: p.parcelId || null, property: String(p.standardized || p.address || "").split(",")[0], ownerName: nameOf(p), ownerWithheld: nameOf(p) === "Current Owner", mailing: r.mailing || {}, letterNo };
  }
  const lineOf = m => m && m.street ? `${m.street}, ${m.city}, ${m.state} ${m.zip}` : "(no address)";
  const statusText = e => e.status === "skipped" ? "⛔ Not mailed: " + (e.reason || "address problem") : e.status === "error" ? "⚠️ Error: " + (e.reason || "") : (e.mode === "test" ? "🧪 TEST: " : "") + (e.tracking || "Created");

  // ---------- sending ----------
  async function sendFor(p, letterNo, override) {
    const pseudo = { ...p }, dateStr = APP().fmtDate(new Date());
    const pdf = await LET.pdfBase64(pseudo, letterNo, dateStr);
    return api("POST", "/api/mail/send", { item: { ...itemFor(p, letterNo), pdf }, override: !!override });
  }
  function record(p, e) { p.mailLog = p.mailLog || []; p.mailLog.unshift({ at: e.at, lobId: e.lobId || null, letterNo: e.letterNo, status: e.status, tracking: e.tracking || null, previewUrl: e.previewUrl || null, mode: e.mode, reason: e.reason || null, to: e.to ? `${e.to.name}, ${e.to.line1}, ${e.to.city}, ${e.to.state} ${e.to.zip}` : null, expectedDelivery: e.expectedDelivery || null }); APP().save(); }
  async function mailOne(p, letterNo) {
    if (busy) return; const r0 = recipientOf(p), it = itemFor(p, letterNo);
    if (!r0.mailing) { alert(r0.bad || "No mailing address on file for this house yet."); return; }
    const recent = (p.mailLog || []).find(e => e.status === "created" && Date.now() - new Date(e.at).getTime() < 30 * DAY);
    let override = false;
    if (recent && !confirm(`A letter to this owner was already mailed on ${recent.at.slice(0, 10)} (within 30 days).\n\nMail another one anyway?`)) return; if (recent) override = true;
    if (!confirm(`${test() ? "TEST MODE (no real mail, no charge)\n\n" : "LIVE: this will print and mail a real letter.\n\n"}Mail Letter ${letterNo} to:\n${it.ownerName}\n${lineOf(it.mailing)}${r0.toHouse ? "\n(no owner mailing address on file, so this goes to the house itself)" : ""}\n\nFrom: The CAZA Group, 11600 Sunrise Valley Dr, Suite 470, Reston, VA 20191`)) return;
    busy = true; const btn = $("#lobSend"); if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    try {
      let r = await sendFor(p, letterNo, override);
      if (r.s === 409 && confirm((r.j.error || "Duplicate.") + "\n\nMail anyway?")) r = await sendFor(p, letterNo, true);
      if (r.j.entry) record(p, r.j.entry);
      if (r.s === 200) { alert(`${test() ? "TEST letter created (nothing mailed)." : "Letter created and sent to print."}\nLob id: ${r.j.entry.lobId}\nExpected delivery: ${r.j.entry.expectedDelivery || "n/a"}`); }
      else alert(r.s === 422 && r.j.skipped ? "Not mailed: " + r.j.error : "Could not mail: " + (r.j.error || r.s));
    } catch (e) { if (e.message !== "cancelled") alert("Could not mail: " + e.message); }
    busy = false; if (APP().openDetail && !$("#sheet").hidden) APP().openDetail(p.id);
  }
  async function refreshProp(p) {
    const ids = (p.mailLog || []).filter(e => e.lobId).map(e => e.lobId); if (!ids.length) return;
    try { const r = await api("POST", "/api/mail/refresh", { ids }); (r.j.log || []).forEach(s => { const e = (p.mailLog || []).find(x => x.lobId === s.lobId); if (e) { e.tracking = s.tracking; e.previewUrl = s.previewUrl || e.previewUrl; e.expectedDelivery = s.expectedDelivery || e.expectedDelivery; } }); APP().save(); APP().openDetail(p.id); } catch {}
  }

  // ---------- house card ----------
  function renderCard(el, p) {
    if (!el) return; loadStatus().then(() => {
      const ok = usable(), n = Math.min(mailedCount(p) + 1, LET.TEMPLATES ? 3 : 1), r = recipientOf(p), to = r.mailing;
      const hist = (p.mailLog || []).map(e => `<div class="mailrow"><b>${esc((e.at || "").slice(0, 10))}</b> · Letter ${esc(e.letterNo)} ${e.mode === "test" ? '<span class="chip test">TEST</span>' : ""}<div class="meta">${esc(statusText(e))}${e.previewUrl ? ` · <a target="_blank" rel="noopener" href="${esc(e.previewUrl)}">PDF preview</a>` : ""}${e.lobId ? " · " + esc(e.lobId) : ""}</div></div>`).join("");
      el.innerHTML = `<h4>Direct mail (Lob)</h4>${banner()}
        <div class="src" style="margin:6px 0">To: <b>${esc(nameOf(p))}</b><br>${to ? esc(lineOf(to)) : '<span class="need">no mailing address yet</span>'}${r.toHouse && to ? "<br><i>(owner mailing not on file, so this goes to the house)</i>" : ""}</div>
        <label class="k">Which letter</label><select id="lobLetterNo" class="field-input">${[1, 2, 3].map(i => `<option value="${i}" ${i === n ? "selected" : ""}>Letter ${i}${i === 1 ? " (options)" : i === 2 ? " (follow-up)" : " (last note)"}</option>`).join("")}</select>
        <button class="btn btn-mail" id="lobSend" ${ok && to ? "" : "disabled"}>${ok ? (to ? btnLabel() : "✉️ Add a mailing address first") : btnLabel()}</button>
        ${hist ? `<div style="margin-top:8px">${hist}<button class="btn btn-pdf" id="lobRefresh">↻ Refresh delivery status</button></div>` : ""}`;
      const b = el.querySelector("#lobSend"); if (b) b.onclick = () => mailOne(p, +el.querySelector("#lobLetterNo").value);
      const rb = el.querySelector("#lobRefresh"); if (rb) rb.onclick = () => refreshProp(p);
    });
  }

  // ---------- admin: settings, mail all flagged, mail log ----------
  const modal = html => { let m = $("#mailModal"); if (!m) { m = document.createElement("div"); m.id = "mailModal"; m.className = "sheet"; document.body.appendChild(m); } m.hidden = false; m.innerHTML = `<div class="sheet-inner"><button class="sheet-close" id="mmX">✕</button>${html}</div>`; $("#mmX").onclick = () => { m.hidden = true; }; return m; };
  async function gatherFlagged() {
    const local = APP().getProps().filter(p => !p.test), items = local.slice(), have = new Set(local.map(p => p.parcelId).filter(Boolean));
    try { const r = await fetch("/api/flags"); const fl = r.ok ? await r.json() : []; fl.filter(f => !f.sim && f.parcelId && !have.has(f.parcelId)).forEach(f => { have.add(f.parcelId); items.push({ id: "srv-" + f.id, address: f.address, standardized: f.address, parcelId: f.parcelId, _server: true }); }); } catch {}
    // owner lookups for server-only flags (public county data, same endpoint as the tax card)
    const todo = items.filter(p => p.parcelId && !p.ownerMailing && (p._server || p.county === "Fairfax")); let i = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { while (i < todo.length) { const p = todo[i++]; try { const d = await (await fetch("/api/parcel/" + encodeURIComponent(p.parcelId))).json(); const o = d.owner || {};
      Object.assign(p, { ownerName: o.name || null, ownerWithheld: !!o.nameWithheld, ownerSalutation: o.salutation || null, ownerMailing: o.mailing || null, ownerMailingParts: o.mailingParts || null }); } catch {} } }));
    if (todo.some(p => !p._server)) APP().save();
    return items;
  }
  async function mailAll() {
    if (!usable()) return; const root = modal(`<h2>Mail all flagged</h2><div class="hint">Collecting flagged houses and checking addresses…</div>`);
    let items; try { items = await gatherFlagged(); } catch (e) { root.querySelector(".sheet-inner").innerHTML += "Could not load flagged houses."; return; }
    let slog = []; try { const r = await api("GET", "/api/mail/log"); slog = r.j.log || []; } catch (e) { root.hidden = true; return; }
    const rows = items.map(p => { const sc = slog.filter(e => e.status === "created" && (e.propId === p.id || (p.parcelId && e.parcelId === p.parcelId))).length; const n = Math.min(Math.max(mailedCount(p), sc) + 1, 3); const it = itemFor(p, n); return { p, n, it: { key: p.id, ...it } }; });
    const r = await api("POST", "/api/mail/preview", { items: rows.map(x => x.it) }); if (r.s !== 200) { root.querySelector(".sheet-inner").innerHTML = `<h2>Mail all flagged</h2><div class="tc-err">${esc(r.j.error || r.s)}</div>`; return; }
    const pv = r.j, byKey = new Map(pv.items.map(x => [x.key, x])), good = rows.filter(x => (byKey.get(x.p.id) || {}).ok);
    const bad = pv.items.filter(x => !x.ok);
    root.querySelector(".sheet-inner").innerHTML = `<button class="sheet-close" id="mmX2">✕</button><h2 style="margin:4px 50px 8px 0">Mail all flagged</h2>${banner()}
      <div class="sec"><div class="tc-big">${pv.sendable} letter${pv.sendable === 1 ? "" : "s"} will be mailed</div>
        <div class="kv" style="margin-top:8px"><span class="k">Flagged houses</span><span class="v">${pv.total}</span>
        <span class="k">Already mailed in last 30 days (skipped)</span><span class="v">${pv.duplicates}</span>
        <span class="k">Address problems (skipped)</span><span class="v">${pv.problems}</span>
        <span class="k">Estimated cost</span><span class="v">${pv.estTotal != null ? "$" + pv.estTotal.toFixed(2) : "see Lob after sending"}</span></div>
        <div class="hint" style="margin-top:8px">${pv.estTotal != null ? "Estimate = $" + (+pv.estCostPerLetter).toFixed(2) + " per letter (set in LOB_EST_COST_PER_LETTER). " : "Lob returns the exact price per letter after sending; it is saved in the Mail log. "}First Class · ${status.settings.color ? "color" : "black &amp; white"} · single-sided · #10 window envelope.</div></div>
      ${bad.length ? `<div class="sec"><h4>Skipped</h4>${bad.map(x => `<div class="mailrow"><b>${esc(x.property || "")}</b><div class="meta">${esc(x.reason || "")}</div></div>`).join("")}</div>` : ""}
      <button class="btn btn-mail" id="mmGo" ${pv.sendable ? "" : "disabled"}>${test() ? "🧪 Create " + pv.sendable + " TEST letters (nothing mailed)" : "✉️ Mail " + pv.sendable + " real letters"}</button>
      <button class="btn btn-ghost" id="mmNo">Cancel</button><div id="mmProg" class="hint"></div>`;
    $("#mmX2").onclick = $("#mmNo").onclick = () => { $("#mailModal").hidden = true; };
    if (!pv.sendable) return;
    $("#mmGo").onclick = async () => {
      if (!test() && !confirm(`Really mail ${pv.sendable} real letters? This charges your Lob account.`)) return;
      $("#mmGo").disabled = true; busy = true; let done = 0, okN = 0, fails = [];
      for (const x of good) { $("#mmProg").textContent = `Sending ${++done} of ${good.length}…`;
        try { const rr = await sendFor(x.p, x.n, false); if (rr.j.entry) { if (!x.p._server) record(x.p, rr.j.entry); } if (rr.s === 200) okN++; else fails.push((x.it.property || "") + ": " + (rr.j.error || rr.s)); } catch (e) { fails.push((x.it.property || "") + ": " + e.message); } }
      busy = false; $("#mmProg").innerHTML = `<b>Done.</b> ${okN} ${test() ? "test letters created (nothing mailed)" : "letters sent to print"}${fails.length ? `, ${fails.length} not sent:<br>${fails.map(esc).join("<br>")}` : ""}`; renderAdmin();
    };
  }
  async function renderAdmin() {
    const el = $("#aMail"); if (!el) return; await loadStatus();
    const ok = usable(), pwSaved = !!localStorage.getItem(PWK), s = status.settings || {};
    el.innerHTML = `<div class="big-label">Direct mail (Lob)</div>${banner()}
      ${ok ? `<div class="row2" style="margin:8px 0"><label class="hint"><input type="checkbox" id="mColor" ${s.color ? "checked" : ""}> Print in color (default: black &amp; white, cheaper)</label></div>
      <div class="hint">First Class · single-sided · standard #10 window envelope · address printed on an inserted page so the designed letter is untouched · USPS address check before every send · 30-day duplicate guard.</div>
      <button class="btn btn-mail" id="mAll">✉️ Mail all flagged…</button>
      <div class="big-label" style="margin-top:14px">Mail log</div><div id="mLog" class="hint">${pwSaved ? "Loading…" : ""}</div>
      <button class="btn btn-pdf" id="mLogBtn">${pwSaved ? "↻ Refresh log + delivery status" : "🔓 Unlock mail log"}</button>`
      : `<button class="btn btn-mail" disabled>${btnLabel()}</button>`}`;
    if (!ok) return;
    $("#mAll").onclick = mailAll; $("#mLogBtn").onclick = loadLog;
    $("#mColor").onchange = async e => { const r = await api("POST", "/api/mail/settings", { color: e.target.checked }); if (r.s === 200) { status.settings = r.j; } else e.target.checked = !e.target.checked; };
    if (pwSaved) loadLog();
  }
  async function loadLog() {
    const box = $("#mLog"); if (!box) return; box.textContent = "Loading…";
    try { const r = await api("GET", "/api/mail/log?refresh=1"); if (r.s !== 200) { box.textContent = r.j.error || "Could not load log."; return; }
      const log = r.j.log || [];
      // mirror delivery status back onto the saved house records on this device
      APP().getProps().forEach(p => (p.mailLog || []).forEach(e => { const s = log.find(x => x.lobId && x.lobId === e.lobId); if (s) { e.tracking = s.tracking; e.previewUrl = s.previewUrl || e.previewUrl; } }));
      box.innerHTML = log.length ? log.slice(0, 200).map(e => `<div class="mailrow"><b>${esc((e.at || "").slice(0, 10))}</b> · Letter ${esc(e.letterNo)} → ${esc(e.to && e.to.name)} ${e.mode === "test" ? '<span class="chip test">TEST</span>' : '<span class="chip ok">LIVE</span>'}
        <div class="meta">${esc(e.to ? `${e.to.line1}, ${e.to.city}, ${e.to.state} ${e.to.zip}` : "")}<br>${esc(e.property || "")} · ${esc(statusText(e))}${e.price != null ? " · $" + esc(e.price) : ""}${e.previewUrl ? ` · <a target="_blank" rel="noopener" href="${esc(e.previewUrl)}">PDF preview</a>` : ""}${e.lobId ? " · " + esc(e.lobId) : ""}</div></div>`).join("") : "Nothing mailed yet.";
      $("#mLogBtn").textContent = "↻ Refresh log + delivery status";
    } catch (e) { box.textContent = e.message === "cancelled" ? "Locked. Tap Unlock." : e.message; }
  }


  // ---------- mail-house export (REIPrintMail or similar) ----------
  // One row per flagged home, cumulative, so each monthly download is the updated full list.
  // Uses the owner's mailing address from the county record; falls back to the house only when that is missing.
  function splitProp(p) {
    const parsed = parseMailing(p.standardized) || parseMailing(p.address);
    if (parsed) return parsed;
    const raw = String(p.standardized || p.address || "");
    return { street: raw.split(",")[0].trim(), city: "Reston", state: "VA", zip: (raw.match(/\b(\d{5})\b/) || [])[1] || "" };
  }
  async function exportMailHouse(btn) {
    const label = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Looking up owner mailing addresses…"; }
    try {
      const items = await gatherFlagged();
      const seen = new Set(), rows = [];
      items.forEach(p => {
        const key = p.parcelId || String(p.standardized || p.address || "").toUpperCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        const r = recipientOf(p), m = r.mailing || {}, prop = splitProp(p);
        rows.push([
          nameOf(p),
          m.street || "", m.city || "", m.state || "", m.zip || "",
          prop.street || "", prop.city || "", prop.state || "", prop.zip || "",
          r.toHouse ? "Property address (owner mailing not on file)" : "Owner mailing address",
          (p.createdAt || p.at || "").slice(0, 10),
          p.parcelId || ""
        ]);
      });
      if (!rows.length) { alert("No flagged homes yet."); return; }
      rows.sort((a, b) => String(a[10]).localeCompare(String(b[10])) || String(a[5]).localeCompare(String(b[5])));
      APP().downloadCsv([
        ["Owner Name", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip", "Property Street", "Property City", "Property State", "Property Zip", "Mail To", "Date Added", "Parcel ID"],
        ...rows
      ], "mail-house-list");
      const missing = rows.filter(r => r[9] !== "Owner mailing address").length;
      if (missing) alert(`${rows.length} home${rows.length === 1 ? "" : "s"} exported. ${missing} ${missing === 1 ? "has" : "have"} no owner mailing address on file, so ${missing === 1 ? "it is" : "they are"} set to the property address. Check the Mail To column.`);
    } catch (e) {
      alert("Could not build the mail-house list. " + (e && e.message ? e.message : ""));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label; }
    }
  }
  document.addEventListener("click", e => {
    const b = e.target.closest("#mailHouseBtn, #aMailHouse");
    if (b) exportMailHouse(b);
  });

  document.addEventListener("click", e => { const b = e.target.closest('.bottomnav button[data-tab="admin"]'); if (b) setTimeout(renderAdmin, 50); });
  loadStatus().then(() => { renderAdmin(); if (APP().renderAll) APP().renderAll(); });
  window.D4D_MAIL = { banner, renderCard, renderAdmin, status: () => status, _mailOne: mailOne, _mailAll: mailAll };
})();
