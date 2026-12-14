// Builds the Reston datasets from Fairfax County's public GIS (no API key).
//   node scripts/build-reston-data.js
// Output: public/data/reston-*.json  (+ raw pulls cached in reston-data/raw)
// Sources (all Fairfax County Open Data, ArcGIS Online org ioennV6PpG5Xodq0):
//   Census_2020_Designated_Places   -> Reston CDP boundary (Census 2020, GEOID 5166672)
//   Master_Address_Repository       -> every address point + parcel PIN
//   Tax_Administration_Real_Estate_Parcels_Data -> land-use code (LUC_DESC) per parcel
//   Tax_Administration_Real_Estate_Legal_Data   -> legal description (condo project names)
//   Roadways                        -> road centerline segments
const fs = require("fs"), path = require("path");
const B = "https://services1.arcgis.com/ioennV6PpG5Xodq0/ArcGIS/rest/services";
const RAW = path.join(__dirname, "..", "reston-data", "raw"), OUT = path.join(__dirname, "..", "public", "data");
fs.mkdirSync(RAW, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function post(layer, params, tries = 4) {
  const body = new URLSearchParams({ f: "json", ...params });
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${B}/${layer}/FeatureServer/0/query`, { method: "POST", body });
      const d = await r.json(); if (d.error) throw new Error(JSON.stringify(d.error)); return d;
    } catch (e) { if (i === tries - 1) throw e; await sleep(1500 * (i + 1)); }
  }
}
async function all(layer, params, cacheName) {
  const cf = path.join(RAW, cacheName + ".json");
  if (fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf, "utf8"));
  let out = [], off = 0;
  for (;;) {
    const d = await post(layer, { ...params, resultOffset: off, resultRecordCount: 2000 });
    out.push(...d.features); process.stdout.write(`\r${layer}: ${out.length}`);
    if (!d.exceededTransferLimit && d.features.length < 2000) break; off += d.features.length;
  }
  console.log(); fs.writeFileSync(cf, JSON.stringify(out)); return out;
}

// --- geometry helpers ---
const R = 6371000, toRad = d => d * Math.PI / 180;
function hav(a, b) { const dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]); const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function inRing(pt, ring) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; }
function inPoly(pt, rings) { if (!inRing(pt, rings[0])) return false; for (let k = 1; k < rings.length; k++) if (inRing(pt, rings[k])) return false; return true; }
// local equirectangular meters around Reston
const LAT0 = 38.95, KX = 111320 * Math.cos(toRad(LAT0)), KY = 110540;
const xy = p => [p[0] * KX, p[1] * KY];
function distPtSeg(p, a, b) { const [px, py] = xy(p), [ax, ay] = xy(a), [bx, by] = xy(b); const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)); }
function distPtLine(p, line) { let m = Infinity; for (let i = 1; i < line.length; i++) m = Math.min(m, distPtSeg(p, line[i - 1], line[i])); return m; }
function lineLen(line) { let s = 0; for (let i = 1; i < line.length; i++) s += hav(line[i - 1], line[i]); return s; }
function midpoint(line) { const L = lineLen(line); let acc = 0; for (let i = 1; i < line.length; i++) { const d = hav(line[i - 1], line[i]); if (acc + d >= L / 2) { const t = d ? (L / 2 - acc) / d : 0; return [line[i - 1][0] + t * (line[i][0] - line[i - 1][0]), line[i - 1][1] + t * (line[i][1] - line[i - 1][1])]; } acc += d; } return line[0]; }
const r6 = n => Math.round(n * 1e6) / 1e6;

// Zones: nearest Reston village / town center (coordinates from Fairfax MAR address points of each center),
// constrained to the correct side of the Dulles Toll Road.
const ZONES = [
  { id: "north-point", name: "North Point", center: [-77.35003, 38.97942], side: "N", ref: "1456 North Point Village Ctr" },
  { id: "lake-anne", name: "Lake Anne", center: [-77.3409, 38.96908], side: "N", ref: "1609 Washington Plz" },
  { id: "tall-oaks", name: "Tall Oaks", center: [-77.33275, 38.95806], side: "N", ref: "12025 North Shore Dr" },
  { id: "town-center", name: "Reston Town Center", center: [-77.3573, 38.95894], side: "N", ref: "11900 Market St" },
  { id: "hunters-woods", name: "Hunters Woods", center: [-77.36231, 38.93579], side: "S", ref: "2310 Hunters Woods Plz" },
  { id: "south-lakes", name: "South Lakes", center: [-77.33049, 38.93869], side: "S", ref: "11160 South Lakes Dr" }
];

(async () => {
  // 1. Boundary
  const cdp = await post("Census_2020_Designated_Places", { where: "NAME='Reston' AND STATEFP='51'", outFields: "NAME,GEOID", outSR: 4326, returnGeometry: true });
  const rings = cdp.features[0].geometry.rings; // esri JSON rings (outer + holes)
  fs.writeFileSync(path.join(OUT, "reston-boundary.json"), JSON.stringify({ type: "Feature", properties: { name: "Reston CDP (Census 2020)", geoid: "5166672" }, geometry: { type: "Polygon", coordinates: rings.map(r => r.map(p => [r6(p[0]), r6(p[1])])) } }));
  const geom = JSON.stringify({ rings, spatialReference: { wkid: 4326 } });
  const spatial = { geometry: geom, geometryType: "esriGeometryPolygon", inSR: 4326, spatialRel: "esriSpatialRelIntersects", outSR: 4326 };

  // 2. Addresses inside Reston
  const addrs = await all("Master_Address_Repository", { ...spatial, where: "ADDRESS_STATUS='Current'", outFields: "ADDRESS_1,STREET_NUM,STREET_NUM_SUF,STREET_PREFIX,STREET_NAME,STREET_TYPE,STREET_SUFFIX,UNIT_TYPE,UNIT_NUMBER,CITY,STATE,ZIP,PARCEL_PIN,ADDRESS_TYPE", returnGeometry: true, orderByFields: "OBJECTID" }, "mar-reston");
  console.log("addresses in Reston CDP:", addrs.length);

  // 3. Land use per parcel
  const pins = [...new Set(addrs.map(a => a.attributes.PARCEL_PIN).filter(Boolean))];
  const lucCache = path.join(RAW, "luc.json"); let luc = fs.existsSync(lucCache) ? JSON.parse(fs.readFileSync(lucCache, "utf8")) : {};
  const todo = pins.filter(p => !(p in luc));
  for (let i = 0; i < todo.length; i += 250) {
    const chunk = todo.slice(i, i + 250); chunk.forEach(p => luc[p] = null);
    const d = await post("Tax_Administration_Real_Estate_Parcels_Data", { where: `PARID IN (${chunk.map(p => "'" + p.replace(/'/g, "''") + "'").join(",")})`, outFields: "PARID,LUC_DESC,LIVUNIT", returnGeometry: false });
    d.features.forEach(f => luc[f.attributes.PARID] = (f.attributes.LUC_DESC || "").trim());
    process.stdout.write(`\rland use: ${Math.min(i + 250, todo.length)}/${todo.length}`);
  }
  console.log(); fs.writeFileSync(lucCache, JSON.stringify(luc));

  const classify = l => {
    if (!l) return "unknown";
    if (/^Single-family, Detached/i.test(l)) return "sfh";
    if (/^Townhouse/i.test(l) || /^Duplex/i.test(l) || /^Single-family, Semidetached/i.test(l)) return "townhome";
    if (/condominium/i.test(l) && !/office|commercial|retail|industrial|warehouse|parking/i.test(l)) return "condo";
    return "other";
  };
  const lucCounts = {}; Object.values(luc).forEach(l => lucCounts[l || "(none)"] = (lucCounts[l || "(none)"] || 0) + 1);

  // zone assignment
  const roads0 = await all("Roadways", { ...spatial, where: "STATUS='B'", outFields: "SEGID,FULLNAME,RW_NAME,RW_TYPE_USPS,RW_PREFIX,RW_SUFFIX_DIR,ROAD_CLASS,FFX_CLASS,MAINT_RES,CFCC,ONEWAY,DRAW_SYMBOL", returnGeometry: true, orderByFields: "OBJECTID" }, "roadways-reston");
  const dtr = []; roads0.filter(r => /DULLES/i.test(r.attributes.FULLNAME || "") && ["INT", "HWY", "PRI"].includes(r.attributes.ROAD_CLASS) || r.attributes.DRAW_SYMBOL === 2).forEach(r => r.geometry.paths.forEach(p => p.forEach(v => dtr.push(v))));
  dtr.sort((a, b) => a[0] - b[0]);
  function side(pt) { // compare with toll road latitude at this longitude (nearest vertex)
    if (!dtr.length) return "N"; let lo = 0, hi = dtr.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; dtr[m][0] < pt[0] ? lo = m : hi = m; }
    return pt[1] >= Math.max(dtr[lo][1], dtr[hi][1]) - 0.0004 ? "N" : "S";
  }
  function zoneOf(pt) { const s = side(pt); let best = null, bd = Infinity; ZONES.filter(z => z.side === s).forEach(z => { const d = hav(pt, z.center); if (d < bd) { bd = d; best = z; } }); return best.id; }

  // 4. Homes and condo buildings
  const title = s => (s || "").toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, x) => n + x.toLowerCase());
  const homes = [], seen = new Set(), condoGroups = new Map(); let excludedCondoUnits = 0;
  for (const f of addrs) {
    const a = f.attributes, t = classify(luc[a.PARCEL_PIN]); const pt = [f.geometry.x, f.geometry.y];
    if (!inPoly(pt, rings)) continue;
    const base = [a.STREET_NUM + (a.STREET_NUM_SUF || ""), a.STREET_PREFIX, a.STREET_NAME, a.STREET_TYPE, a.STREET_SUFFIX].filter(Boolean).join(" ");
    if (t === "sfh" || t === "townhome") {
      const key = base + "|" + (a.UNIT_NUMBER || ""); if (seen.has(key)) continue; seen.add(key);
      homes.push({ id: "h" + homes.length, a: title(a.ADDRESS_1), s: title([a.STREET_PREFIX, a.STREET_NAME, a.STREET_TYPE, a.STREET_SUFFIX].filter(Boolean).join(" ")), z: a.ZIP, t: t === "sfh" ? "S" : "T", pin: a.PARCEL_PIN, luc: luc[a.PARCEL_PIN], lat: r6(pt[1]), lon: r6(pt[0]), zone: zoneOf(pt) });
    } else if (t === "condo") {
      excludedCondoUnits++;
      const g = condoGroups.get(base) || { base, zip: a.ZIP, pts: [], pins: new Set(), units: 0, luc: luc[a.PARCEL_PIN] };
      g.pts.push(pt); g.pins.add(a.PARCEL_PIN); g.units++; condoGroups.set(base, g);
    }
  }
  // condo project names from legal description (every condo parcel), then collapse to one entry per condo property
  const condoUnits = [...condoGroups.values()];
  const allCondoPins = [...new Set(condoUnits.flatMap(c => [...c.pins]))];
  const legalCache = path.join(RAW, "legal.json"); let legal = fs.existsSync(legalCache) ? JSON.parse(fs.readFileSync(legalCache, "utf8")) : {};
  const rep = allCondoPins.filter(p => !(p in legal));
  for (let i = 0; i < rep.length; i += 250) {
    const chunk = rep.slice(i, i + 250); chunk.forEach(p => legal[p] = null);
    const d = await post("Tax_Administration_Real_Estate_Legal_Data", { where: `PARID IN (${chunk.map(p => "'" + p + "'").join(",")})`, outFields: "PARID,LEGAL1", returnGeometry: false });
    d.features.forEach(f => legal[f.attributes.PARID] = (f.attributes.LEGAL1 || "").trim());
    process.stdout.write(`\rcondo names: ${Math.min(i + 250, rep.length)}/${rep.length}`);
  }
  console.log(); fs.writeFileSync(legalCache, JSON.stringify(legal));
  const cleanName = n => { let x = (n || "").replace(/\s+(UNIT|UT|U|BLDG|BLD)\s*[\w-]+.*$/i, "").replace(/\s+/g, " ").trim(); if (/ THE$/i.test(x)) x = "The " + x.replace(/ THE$/i, ""); return x; };
  const projects = new Map();
  condoUnits.forEach(c => { const nm = cleanName(legal[[...c.pins][0]]) || ("Condo at " + c.base); const pr = projects.get(nm) || { name: nm, buildings: [], units: 0, zip: c.zip }; pr.buildings.push(c); pr.units += c.units; projects.set(nm, pr); });
  const condoOut = [...projects.values()].map((pr, i) => {
    const pts = pr.buildings.flatMap(b => b.pts); const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length, lon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const main = pr.buildings.slice().sort((a, b) => b.units - a.units)[0];
    return { id: "c" + i, name: title(pr.name), a: title(main.base), z: pr.zip, buildings: pr.buildings.length, units: pr.units, pins: [...new Set(pr.buildings.flatMap(b => [...b.pins]))], lat: r6(lat), lon: r6(lon), zone: zoneOf([lon, lat]) };
  });
  const condoBuildingAddresses = condoUnits.length;

  // 5. Street segments
  const EXCL_CLASS = new Set(["INT", "RMP", "AIR", "TRL", "MRG", "CRS", "ELE"]), EXCL_FFX = new Set(["FRE", "EXP", "RMH", "RML", "CRO", "MRG"]);
  const drivable = [];
  for (const r of roads0) {
    const a = r.attributes; if (EXCL_CLASS.has(a.ROAD_CLASS) || EXCL_FFX.has(a.FFX_CLASS) || a.DRAW_SYMBOL === 1 || a.DRAW_SYMBOL === 2 || a.DRAW_SYMBOL === 7) continue;
    for (const p of r.geometry.paths) { const line = p.map(v => [r6(v[0]), r6(v[1])]); if (line.length < 2) continue; if (!inPoly(midpoint(line), rings)) continue; drivable.push({ a, line }); }
  }
  // residential = a home (SFH/townhome) addressed on this street name lies within 90 m of the segment,
  // or any home within 35 m (catches unnamed/private courts and parking-lot loops in townhome clusters)
  const norm = s => (s || "").toUpperCase().replace(/\s+/g, " ").trim();
  const grid = new Map(), G = 0.0015; const gk = (x, y) => Math.floor(x / G) + ":" + Math.floor(y / G);
  homes.forEach(h => { const k = gk(h.lon, h.lat); (grid.get(k) || grid.set(k, []).get(k)).push(h); });
  function near(line, rM) { const out = []; const xs = line.map(p => p[0]), ys = line.map(p => p[1]); const pad = rM / 80000 + G;
    for (let x = Math.min(...xs) - pad; x <= Math.max(...xs) + pad; x += G) for (let y = Math.min(...ys) - pad; y <= Math.max(...ys) + pad; y += G) (grid.get(gk(x, y)) || []).forEach(h => { if (distPtLine([h.lon, h.lat], line) <= rM) out.push(h); });
    return [...new Set(out)]; }
  const segs = []; const segHomes = {};
  for (const d of drivable) {
    const nm = norm([d.a.RW_PREFIX, d.a.RW_NAME, d.a.RW_TYPE_USPS, d.a.RW_SUFFIX_DIR].filter(Boolean).join(" "));
    const near90 = near(d.line, 90), named = near90.filter(h => norm(h.s) === nm), close = near(d.line, 35);
    if (!named.length && !close.length) { d.target = null; continue; }
    const id = "s" + segs.length; d.target = id;
    segs.push({ id, n: title(d.a.FULLNAME || [d.a.RW_PREFIX, d.a.RW_NAME, d.a.RW_TYPE_USPS].filter(Boolean).join(" ")) || "(unnamed private drive)", cls: d.a.ROAD_CLASS, pvt: d.a.MAINT_RES === 0 || d.a.MAINT_RES === 12 ? 1 : 0, len: Math.round(lineLen(d.line)), zone: zoneOf(midpoint(d.line)), g: d.line, h: (named.length ? named : close).length });
  }
  // attach nearest residential segment to each home (for "homes on driven streets")
  const sgrid = new Map(); segs.forEach(s => s.g.forEach(p => { const k = gk(p[0], p[1]); (sgrid.get(k) || sgrid.set(k, []).get(k)).push(s); }));
  homes.forEach(h => { let best = null, bd = Infinity; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) (sgrid.get(Math.floor(h.lon / G + dx) + ":" + Math.floor(h.lat / G + dy)) || []).forEach(s => { const d = distPtLine([h.lon, h.lat], s.g) + (norm(s.n) === norm(h.s) ? 0 : 40); if (d < bd) { bd = d; best = s; } }); h.seg = best ? best.id : null; });

  // 6. Write
  const zoneStats = ZONES.map(z => ({ id: z.id, name: z.name, center: [z.center[1], z.center[0]], ref: z.ref,
    segments: segs.filter(s => s.zone === z.id).length, miles: +(segs.filter(s => s.zone === z.id).reduce((t, s) => t + s.len, 0) / 1609.34).toFixed(1),
    sfh: homes.filter(h => h.zone === z.id && h.t === "S").length, townhomes: homes.filter(h => h.zone === z.id && h.t === "T").length }));
  const meta = {
    builtAt: new Date().toISOString(),
    boundary: "Reston CDP, U.S. Census 2020 (GEOID 5166672), via Fairfax County Open Data layer Census_2020_Designated_Places",
    counts: { sfh: homes.filter(h => h.t === "S").length, townhomes: homes.filter(h => h.t === "T").length, condoProperties: condoOut.length, condoBuildingAddresses, condoUnitsCollapsed: excludedCondoUnits,
      residentialSegments: segs.length, residentialMiles: +(segs.reduce((t, s) => t + s.len, 0) / 1609.34).toFixed(1), allDrivableSegmentsInReston: drivable.length, addressPointsScanned: addrs.length, parcelsClassified: pins.length },
    landUseCounts: lucCounts, zones: zoneStats,
    sources: {
      addresses: `${B}/Master_Address_Repository/FeatureServer/0`,
      landUse: `${B}/Tax_Administration_Real_Estate_Parcels_Data/FeatureServer/0 (LUC_DESC)`,
      condoNames: `${B}/Tax_Administration_Real_Estate_Legal_Data/FeatureServer/0 (LEGAL1)`,
      streets: `${B}/Roadways/FeatureServer/0`,
      boundary: `${B}/Census_2020_Designated_Places/FeatureServer/0`
    },
    rules: {
      sfh: "LUC_DESC = 'Single-family, Detached'",
      townhome: "LUC_DESC starts with 'Townhouse' (incl. 'Townhouse in condominium development'), 'Duplex', or 'Single-family, Semidetached'",
      condo: "LUC_DESC contains 'condominium' (residential, not office/retail). All units collapsed to ONE entry per condo property, named from the county legal description (LEGAL1); main address = most common building address.",
      residentialStreet: "Built, drivable Fairfax Roadways segment (no interstates, toll road, ramps, trails) whose midpoint is in Reston and that has a SFH/townhome addressed on that street within 90 m, or any SFH/townhome within 35 m.",
      zones: "Nearest Reston village/town center on the same side of the Dulles Toll Road."
    }
  };
  fs.writeFileSync(path.join(OUT, "reston-streets.json"), JSON.stringify(segs));
  // full drivable network (residential targets + connector roads) used only to route the "Simulate drive" test
  fs.writeFileSync(path.join(OUT, "reston-network.json"), JSON.stringify(drivable.map(d => ({ s: d.target, g: d.line }))));
  fs.writeFileSync(path.join(OUT, "reston-homes.json"), JSON.stringify(homes));
  fs.writeFileSync(path.join(OUT, "reston-condos.json"), JSON.stringify(condoOut));
  fs.writeFileSync(path.join(OUT, "reston-meta.json"), JSON.stringify(meta, null, 1));
  console.log(JSON.stringify(meta.counts, null, 1)); console.log(zoneStats);
})().catch(e => { console.error(e); process.exit(1); });
