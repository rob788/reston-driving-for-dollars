/**
 * CAZA Driving for Dollars → Google Sheet webhook.
 *
 * Bound to the spreadsheet that feeds Ali Davar's Brivity automation.
 * Paste this whole file into Extensions → Apps Script, set SECRET, then
 * Deploy → New deployment → Web app:
 *   Execute as: Me
 *   Who has access: Anyone
 * Copy the /exec URL into Render as GOOGLE_SHEET_WEBHOOK_URL.
 * If SECRET is set, set the same value as GOOGLE_SHEET_WEBHOOK_SECRET.
 *
 * The app upserts one row per property (Dedupe Key = parcel id, else property
 * id, else address). Lead Status is set to "New" on the first insert and is
 * left alone after that, so Brivity (or a person) can move a lead forward
 * without the next flag update resetting it.
 *
 * Keep HEADERS in the same order as COLUMNS in sheets.js.
 */
var SECRET = "";

var HEADERS = [
  "Timestamp", "Updated At", "Lead Status", "Sync Status", "Synced At",
  "Property ID", "Parcel ID", "Dedupe Key",
  "Property Address", "Property Street", "Property City", "Property State", "Property Zip",
  "Owner Name", "Owner Mailing Address", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip", "Mail To",
  "Distress Tags", "Tag Ids", "Distress Signals",
  "Driver Notes", "Driver Name", "Home Type", "Zone",
  "Assessed Value", "Assessed Year", "Year Built", "Sq Ft", "Last Sale Date", "Last Sale Price",
  "Absentee Owner", "Latitude", "Longitude", "County", "County Record URL", "Home ID"
];

var PRESERVE_IF_BLANK = [
  "Owner Name", "Owner Mailing Address", "Mailing Street", "Mailing City", "Mailing State", "Mailing Zip",
  "Assessed Value", "Assessed Year", "Year Built", "Sq Ft", "Last Sale Date", "Last Sale Price",
  "County Record URL", "Driver Name", "Home Type", "Zone", "Latitude", "Longitude", "County", "Home ID", "Parcel ID"
];

var SHEET_NAME = "Flagged Properties";

function doGet(e) {
  return handle_(e && e.parameter || {}, null);
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e.postData && e.postData.contents) || "{}"); } catch (err) { body = {}; }
  return handle_(e && e.parameter || {}, body);
}

function handle_(params, body) {
  try {
    var got = (body && body.secret) || params.secret || "";
    if (SECRET && String(got) !== String(SECRET)) return out_({ ok: false, error: "unauthorized" });
    var action = (body && body.action) || params.action || "ping";
    if (action === "ping") return out_({ ok: true, service: "caza-d4d-sheet" });
    if (action === "list") return out_({ ok: true, rows: list_() });
    if (action === "upsert") {
      var rows = (body && body.rows) || [];
      if (body && body.row) rows = rows.concat([body.row]);
      var result = upsert_(rows);
      return out_({ ok: true, inserted: result.inserted, updated: result.updated, total: result.total });
    }
    return out_({ ok: false, error: "unknown action" });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err).slice(0, 300) });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAME);
  if (sh) return sh;
  var first = ss.getSheets()[0];
  if (first && first.getLastRow() === 0 && ss.getSheets().length === 1) {
    first.setName(SHEET_NAME);
    return first;
  }
  return ss.insertSheet(SHEET_NAME);
}

function ensureHeaders_(sh) {
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
    sh.setFrozenRows(1);
    textCols_(sh, HEADERS);
    return HEADERS.slice();
  }
  var width = Math.max(sh.getLastColumn(), 1);
  var headers = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h || ""); });
  HEADERS.forEach(function (h) {
    if (headers.indexOf(h) === -1) {
      headers.push(h);
      sh.getRange(1, headers.length).setValue(h).setFontWeight("bold");
    }
  });
  textCols_(sh, headers);
  return headers;
}

function textCols_(sh, headers) {
  ["Parcel ID", "Property Zip", "Mailing Zip", "Dedupe Key", "Property ID"].forEach(function (name) {
    var i = headers.indexOf(name);
    if (i >= 0) sh.getRange(1, i + 1, Math.max(sh.getMaxRows(), 1), 1).setNumberFormat("@");
  });
}

function blank_(v) { return v == null || v === ""; }

function list_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return [];
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h || ""); });
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues();
  var rows = [];
  values.forEach(function (r) {
    if (!r.some(function (c) { return c !== "" && c != null; })) return;
    var o = {};
    headers.forEach(function (h, i) {
      if (!h) return;
      var v = r[i];
      o[h] = v instanceof Date ? v.toISOString() : v;
    });
    rows.push(o);
  });
  return rows;
}

function upsert_(rows) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_();
    var headers = ensureHeaders_(sh);
    var keyCol = headers.indexOf("Dedupe Key");
    var keys = {};
    var last = sh.getLastRow();
    if (last >= 2 && keyCol >= 0) {
      sh.getRange(2, keyCol + 1, last - 1, 1).getValues().forEach(function (r, i) {
        if (r[0] !== "" && r[0] != null) keys[String(r[0])] = i + 2;
      });
    }
    var preserve = {};
    PRESERVE_IF_BLANK.forEach(function (h) { preserve[h] = true; });
    var HOUSE = "Property address (owner mailing not on file)";
    var OWNER = "Owner mailing address";
    var mailCols = { "Owner Mailing Address": 1, "Mailing Street": 1, "Mailing City": 1, "Mailing State": 1, "Mailing Zip": 1, "Mail To": 1 };
    var inserted = 0, updated = 0;
    (rows || []).forEach(function (row) {
      if (!row) return;
      var key = String(row["Dedupe Key"] || "");
      if (!key) return;
      var existingRow = keys[key];
      if (existingRow) {
        var current = sh.getRange(existingRow, 1, 1, headers.length).getValues()[0];
        var mailToCol = headers.indexOf("Mail To");
        var keepOwnerMail = row["Mail To"] === HOUSE && mailToCol >= 0 && current[mailToCol] === OWNER;
        var out = headers.map(function (h, i) {
          if (h === "Lead Status" && !blank_(current[i])) return current[i];
          var incoming = Object.prototype.hasOwnProperty.call(row, h) ? row[h] : undefined;
          if (incoming === undefined) return current[i];
          if (keepOwnerMail && mailCols[h]) return current[i];
          if (h === "Owner Name" && (blank_(incoming) || incoming === "Current Owner") && !blank_(current[i]) && current[i] !== "Current Owner") return current[i];
          if (preserve[h] && blank_(incoming) && !blank_(current[i])) return current[i];
          return incoming == null ? "" : incoming;
        });
        sh.getRange(existingRow, 1, 1, headers.length).setValues([out]);
        updated++;
      } else {
        var created = headers.map(function (h) { return row[h] == null ? "" : row[h]; });
        if (!created[headers.indexOf("Lead Status")]) {
          var li = headers.indexOf("Lead Status");
          if (li >= 0) created[li] = "New";
        }
        var nr = Math.max(sh.getLastRow(), 1) + 1;
        sh.getRange(nr, 1, 1, headers.length).setValues([created]);
        keys[key] = nr;
        inserted++;
      }
    });
    return { inserted: inserted, updated: updated, total: Math.max(sh.getLastRow() - 1, 0) };
  } finally {
    lock.releaseLock();
  }
}
