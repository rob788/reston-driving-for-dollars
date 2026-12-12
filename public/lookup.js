// ============================================================
// Property lookups. Everything here is FREE public data:
//  - Geocoding: OpenStreetMap Nominatim (light use only, 1 req/sec)
//  - Fairfax County: open-data ArcGIS layers (address -> parcel,
//    assessed value, last sale, year built, sq ft, condition).
//    Fairfax does NOT publish owner names in open data.
//  - Arlington County: datahub-v2 API (owner MAILING address,
//    assessed value, year built). Owner NAME is "Redacted" in the API.
// Paid data (owner name everywhere, phones, market value) goes
// through the local server (/api/...) when you add API keys.
// ============================================================
(function () {
  const FFX = "https://services1.arcgis.com/ioennV6PpG5Xodq0/ArcGIS/rest/services";
  const ARL = "https://datahub-v2.arlingtonva.us/api/RealEstate";
  const STREET_TYPES = new Set("ST STREET RD ROAD DR DRIVE CT COURT LN LANE WAY PL PLACE AVE AV AVENUE BLVD BOULEVARD CIR CIRCLE TER TERRACE PKWY PARKWAY TRL TRAIL SQ SQUARE HWY HIGHWAY PLZ PLAZA LOOP RUN XING ROW PATH PIKE GRN GREEN CV COVE".split(" "));
  const DIRS = new Set("N S E W NE NW SE SW NORTH SOUTH EAST WEST".split(" "));
  const WORDNUM = {ONE:1,TWO:2,THREE:3,FOUR:4,FIVE:5,SIX:6,SEVEN:7,EIGHT:8,NINE:9,TEN:10};

  // "1234 north glade drive reston va" -> {num:1234, name:"GLADE", suffixDir:null}
  function parseAddress(raw) {
    let s = (raw || "").toUpperCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
    const toks = s.split(" ").filter(Boolean);
    if (!toks.length) return null;
    // voice sometimes gives "twelve oh eighty" — we only handle digits + small words
    let numTok = toks[0];
    if (WORDNUM[numTok]) numTok = String(WORDNUM[numTok]);
    const m = numTok.match(/^(\d+)([A-Z]?)$/);
    if (!m) return null;
    const out = { num: parseInt(m[1], 10), numSuffix: m[2] || "", name: "", type: "", suffixDir: "" };
    let i = 1;
    if (DIRS.has(toks[i]) && toks.length > i + 2) i++; // leading direction
    const nameToks = [];
    for (; i < toks.length; i++) {
      if (STREET_TYPES.has(toks[i]) && nameToks.length) { out.type = toks[i]; i++; break; }
      nameToks.push(toks[i]);
    }
    if (toks[i] && DIRS.has(toks[i])) out.suffixDir = toks[i][0];
    // ordinals: "TWENTY NINTH" not handled; "29TH" ok
    out.name = nameToks.join(" ");
    if (!out.type) out.name = nameToks.slice(0, 2).join(" "); // best effort
    return out.name ? out : null;
  }

  async function getJSON(url, opts) {
    const r = await fetch(url, opts);
    if (!r.ok) throw new Error(r.status + " " + url);
    return r.json();
  }

  async function nominatimSearch(q) {
    const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=1&countrycodes=us&q=" + encodeURIComponent(q);
    const d = await getJSON(url, { headers: { "Accept-Language": "en" } });
    if (!d.length) return null;
    const a = d[0].address || {};
    return {
      lat: +d[0].lat, lon: +d[0].lon,
      county: (a.county || a.city || "").replace(/ County$/, ""),
      city: a.city || a.town || a.village || a.hamlet || a.suburb || "",
      state: a.state || "", zip: a.postcode || "",
      display: d[0].display_name
    };
  }

  async function nominatimReverse(lat, lon) {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lon}`;
    const d = await getJSON(url, { headers: { "Accept-Language": "en" } });
    const a = d.address || {};
    const line1 = [a.house_number, a.road].filter(Boolean).join(" ");
    const city = a.city || a.town || a.village || a.hamlet || a.suburb || "";
    return { text: [line1, city, a.state ? "VA" : "", a.postcode].filter(Boolean).join(", ").replace(", VA,", ", VA"), hasNumber: !!a.house_number, county: (a.county || "").replace(/ County$/, "") };
  }

  // ---------- Fairfax ----------
  async function ffxQuery(layer, where, fields, extra) {
    const p = new URLSearchParams({ where, outFields: fields, f: "json", ...(extra || {}) });
    const d = await getJSON(`${FFX}/${layer}/FeatureServer/0/query?` + p.toString());
    return d.features || [];
  }
  async function fairfax(parsed) {
    const name = parsed.name.replace(/'/g, "''");
    let where = `STREET_NUM=${parsed.num} AND STREET_NAME='${name}' AND UNIT_NUMBER IS NULL`;
    let feats = await ffxQuery("Master_Address_Repository", where, "ADDRESS_1,PARCEL_PIN,CITY,ZIP,STATE", { outSR: 4326, resultRecordCount: 5 });
    if (!feats.length) {
      where = `STREET_NUM=${parsed.num} AND STREET_NAME LIKE '${name}%'`;
      feats = await ffxQuery("Master_Address_Repository", where, "ADDRESS_1,PARCEL_PIN,CITY,ZIP,STATE", { outSR: 4326, resultRecordCount: 5 });
    }
    if (!feats.length) return null;
    const f = feats[0], a = f.attributes, pin = a.PARCEL_PIN;
    const q = `PARID='${pin}'`;
    const [vals, dw, sales] = await Promise.all([
      ffxQuery("Tax_Administration_Real_Estate_Assessed_Values", q, "TAXYR,APRTOT,APRLAND,APRBLDG").catch(() => []),
      ffxQuery("Tax_Administration_Real_Estate_Dwelling_Data", q, "YRBLT,SFLA,RMBED,FIXBATH,FIXHALF,CDU_DESC,STYLE_DESC").catch(() => []),
      ffxQuery("Tax_Administration_Real_Estate_Sales_Data", q, "SALEDT,PRICE,SALEVAL_DESC", { orderByFields: "SALEDT DESC", resultRecordCount: 1 }).catch(() => [])
    ]);
    const v = vals[0] && vals[0].attributes, d = dw[0] && dw[0].attributes, s = sales[0] && sales[0].attributes;
    return {
      county: "Fairfax", parcelId: pin,
      standardized: `${a.ADDRESS_1}, ${a.CITY}, VA ${a.ZIP}`,
      lat: f.geometry && f.geometry.y, lon: f.geometry && f.geometry.x,
      assessedValue: v ? v.APRTOT : null, assessedYear: v ? v.TAXYR : null,
      yearBuilt: d ? d.YRBLT : null, sqft: d ? d.SFLA : null, beds: d ? d.RMBED : null,
      baths: d ? (d.FIXBATH || 0) + (d.FIXHALF ? 0.5 * d.FIXHALF : 0) : null,
      condition: d ? d.CDU_DESC : null, style: d ? d.STYLE_DESC : null,
      lastSaleDate: s && s.SALEDT ? new Date(s.SALEDT).toISOString().slice(0, 10) : null,
      lastSalePrice: s ? s.PRICE : null,
      ownerName: null, // not in Fairfax open data
      ownerMailing: null,
      recordUrl: "https://icare.fairfaxcounty.gov/ffxcare/datalets/datalet.aspx?mode=profileall&UseSearch=no&pin=" + encodeURIComponent(pin),
      source: "Fairfax County open data (Tax Administration), free"
    };
  }

  // ---------- Arlington ----------
  async function arlington(parsed) {
    const nm = parsed.name.replace(/'/g, "''");
    let filter = `propertyStreetNbr eq ${parsed.num} and propertyStreetName eq '${nm}' and propertyExpiredInd eq false`;
    let d = await getJSON(`${ARL}/Property?$top=5&$filter=` + encodeURIComponent(filter));
    if (!d.length) return null;
    let p = d[0];
    if (parsed.suffixDir && d.length > 1) p = d.find(x => (x.propertyStreetDirectionSuffixCode || "") === parsed.suffixDir) || p;
    const rpc = p.realEstatePropertyCode;
    const as = await getJSON(`${ARL}/Assessment?$top=1&$orderby=assessmentDate desc&$filter=` + encodeURIComponent(`realEstatePropertyCode eq '${rpc}'`)).catch(() => []);
    const a = as[0];
    const masked = p.maskOwnerAddressInd;
    const ownerMailing = masked ? null : [p.ownerStreetText, p.ownerStreet2Text, [p.ownerCityName && p.ownerCityName.trim(), p.ownerStateCode].filter(Boolean).join(", ") + " " + (p.ownerZipCode || "")].filter(x => x && x.trim()).map(x => x.trim()).join(", ");
    const name = (p.firstOwnerName && p.firstOwnerName !== "Redacted") ? [p.firstOwnerName, p.secondOwnerName].filter(x => x && x !== "Redacted").join(" & ") : null;
    return {
      county: "Arlington", parcelId: rpc,
      standardized: `${p.propertyStreetNbrNameText}, ${p.propertyCityName}, VA ${p.propertyZipCode}`,
      lat: +p.latitudeCrd, lon: +p.longitudeCrd,
      assessedValue: a ? a.totalValueAmt : null, assessedYear: a ? a.assessmentDate.slice(0, 4) : null,
      yearBuilt: p.propertyYearBuilt, sqft: p.grossFloorAreaSquareFeetQty, condition: null,
      propertyType: p.propertyClassTypeDsc,
      ownerName: name, ownerMailing: ownerMailing || null,
      recordUrl: "https://propertysearch.arlingtonva.us/",
      source: "Arlington County datahub API, free (owner name redacted by county)"
    };
  }

  const COUNTY_PORTALS = {
    "Loudoun": "https://reparcelasmt.loudoun.gov/pt/search/commonsearch.aspx?mode=address",
    "Prince William": "https://www.pwcva.gov/department/real-estate-assessments/",
    "Montgomery": "https://sdat.dat.maryland.gov/RealProperty/",
    "Prince George's": "https://sdat.dat.maryland.gov/RealProperty/",
    "Alexandria": "https://realestate.alexandriava.gov/",
    "District of Columbia": "https://mytax.dc.gov/_/#2"
  };

  // Main entry: address text -> enrichment object
  async function lookup(text) {
    const parsed = parseAddress(text);
    let geo = null;
    try { geo = await nominatimSearch(text); } catch (e) { console.warn("geocode failed", e); }
    let county = geo ? geo.county : "";
    if (/arlington/i.test(text)) county = "Arlington";
    let rec = null, errors = [];
    if (parsed) {
      const tryOrder = /arlington/i.test(county) ? [arlington, fairfax] : /fairfax/i.test(county) ? [fairfax, arlington] : [fairfax, arlington];
      for (const fn of tryOrder) {
        try { rec = await fn(parsed); if (rec) break; } catch (e) { errors.push(e.message); }
      }
    }
    const out = rec || { county: county || "Unknown", source: null };
    if (!rec && COUNTY_PORTALS[county]) out.recordUrl = COUNTY_PORTALS[county];
    out.lat = out.lat || (geo && geo.lat) || null;
    out.lon = out.lon || (geo && geo.lon) || null;
    out.geocodeSource = rec && rec.lat ? rec.county + " County GIS" : geo ? "OpenStreetMap" : null;
    out.lookupErrors = errors;
    return out;
  }

  function streetViewUrl(p) {
    if (p.lat && p.lon) return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat}%2C${p.lon}`;
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(p.address);
  }
  function zillowUrl(p) { return "https://www.zillow.com/homes/" + encodeURIComponent((p.standardized || p.address).replace(/,/g, "")) + "_rb/"; }
  function redfinUrl(p) { return "https://www.google.com/search?q=" + encodeURIComponent("redfin " + (p.standardized || p.address)); }

  window.D4D_LOOKUP = { lookup, parseAddress, nominatimReverse, streetViewUrl, zillowUrl, redfinUrl };
})();
