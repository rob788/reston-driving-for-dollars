# Driving for Dollars (prototype) for The CAZA Group

A simple phone web app: drive, **say or type the address (or tap "📍 I'm here")**, tap what's wrong with the house, hit **SAVE**.
The app plots it on a map, pulls free county tax data, gives one-tap Street View / Zillow / county-record links,
and builds a letter or a 3-letter campaign with print-ready PDFs. Export everything to CSV.

## Run it
```bash
cd /workspace/driving-for-dollars
npm install          # only needed for the test script (puppeteer-core); the app itself has no deps
node server.js       # -> http://localhost:8080
node test-e2e.js     # optional: phone-width smoke test, writes screenshots + sample PDF/CSV
```
**On a phone:** the mic (Web Speech API) and GPS only work over **HTTPS** (or localhost). To use it in the car, host it
somewhere with HTTPS (any static host + a tiny Node host for `server.js`, e.g. Render/Fly/Railway, or a Cursor/Vercel deploy).
Voice works in Chrome (Android) and Safari (iOS). If voice isn't available, the typed box and 📍 button still work.

## What's live today (free, no keys)
| Feature | How |
|---|---|
| Voice/typed address, GPS "I'm here" | Web Speech API; OpenStreetMap Nominatim reverse geocode |
| Distress tags, note, photo | stored on the phone (localStorage), survives refresh |
| Map pins | Leaflet + OpenStreetMap |
| **Fairfax County** record | open-data ArcGIS: parcel ID, **assessed value**, last sale date/price, year built, sq ft, beds/baths, county condition rating, link to iCARE (owner name is shown there) |
| **Arlington County** record | datahub-v2 API: RPC, **assessed value**, year built, **owner mailing address** (flags out-of-state/absentee owners). Owner *name* is "Redacted" in the API |
| Street View / Zillow / Directions | link-outs (no Google key, no Zillow scraping) |
| Letters | 3 templates (`public/letters.js`), print-ready PDF (#10 double-window layout), mail queue with dates |
| Export | list CSV + campaign-schedule CSV |

Other counties (Loudoun, Prince William, Alexandria, MD, DC): the pin and links work; owner/value show
"needs data source" until a county adapter or a paid data feed is added. Owner name can be typed in by hand.

## Rob's decisions (Dec 2, 2026)
- **Owner names, occupant phones, and mailing:** use Rob's existing **BatchLeads** account. BatchLeads has no public API (the API product is BatchData, a different company), so the app does not log into BatchLeads. **Export for BatchLeads** downloads a CSV with Property Street, Property City, Property State and Property Zip in separate columns. Import it in BatchLeads under My Lists → Import properties, then skip-trace and mail from there.
- **Zestimate:** no Zillow API. Each house has an **Open on Zillow** link that opens that property on zillow.com.

## Optional later (not needed for the BatchLeads workflow)
| Feature | Notes |
|---|---|
| Send letters from this app itself | **Built: direct mail through Lob** (see "Direct mail with Lob" below). Needs `LOB_API_KEY` + `ADMIN_PASSWORD`. |
| Automatic skip trace inside this app | Would need a BatchData key. Not connected. |


## Reston street coverage (driver tracking) — added Dec 12, 2026
Tabs: **🛣️ Reston** (driver mode) and **📊 Admin** (Rob's dashboard).

**Data (all real, public, no key):** built by `node scripts/build-reston-data.js` from Fairfax County GIS open data
(ArcGIS org `ioennV6PpG5Xodq0`): `Master_Address_Repository` (addresses + parcel PINs), `Tax_Administration_Real_Estate_Parcels_Data`
(land-use code → SFH / townhome / condo), `Tax_Administration_Real_Estate_Legal_Data` (condo property names), `Roadways` (street centerlines),
and the Reston CDP boundary (U.S. Census 2020, `Census_2020_Designated_Places`). Output: `public/data/reston-*.json`. Counts and rules are in `public/data/reston-meta.json`.

**Driver mode:** name + zone → ▶ Start. GPS (`watchPosition`) + Screen Wake Lock. Breadcrumbs are saved on the phone first and uploaded
every 8 s (or when signal returns). Street segments turn green when ≥70% of the segment was passed within 22 m (either direction).
Tap any house pin → tags/photo/note → 🚩 Flag (goes into the List tab, BatchLeads export and letters). 🧪 Simulate drive runs a test driver over real Reston roads.

**Proof:** the server re-computes coverage from the raw GPS points it received (`public/coverage.js`, same code as the phone) and only
counts those segments in Admin. Raw tracks are kept per session in `data-store/sessions/*.json` (driver, timestamps, accuracy).

**Admin:** overall % and miles, zone progress + assignment, searchable driven/missed street list, session log with ▶ Replay, flagged homes with
Zillow links and **Export flagged homes for BatchLeads**. **Google Sheet** shows whether flagged homes are syncing to Brivity and has **Sync all to Google Sheet**. Simulated drives are hidden unless "include simulated drives" is ticked; 🧹 removes them.

**Tests:** `node test-reston.js` (real `watchPosition` path; deletes its own session) and `node test-reston-sim.js` (simulation + admin screenshots).

### Testing from a phone (HTTPS is required for GPS, mic and Wake Lock)
- Quickest: on a laptop running `node server.js`, run `npx localtunnel --port 8080` or `cloudflared tunnel --url http://localhost:8080` (free) and open the https URL on the phone.
- Lasting: deploy the folder to Render / Railway / Fly.io as a Node web service (`node server.js`) with a persistent disk for `data-store/`.
  A static host (Netlify/Vercel static) works for driving, but Admin then only shows that phone's data.
- iPhone: Safari supports Wake Lock from iOS 16.4; keep the app in the foreground while driving (browsers pause GPS in the background).

## Compliance notes (high level, not legal advice)
- **Calls/texts:** scrub skip-traced numbers against the National DNC list and your internal DNC; TCPA restricts autodialed/prerecorded calls and texts to cell phones without consent. Virginia has its own telephone solicitation law. Talk to counsel before dialing or texting at scale.
- **Mail:** you're a licensee. If you mail as a buyer, check Virginia's licensee-disclosure rules for the letter wording.
- **Zillow:** link-out only. Don't scrape. Zestimates via Bridge are display-only.

## Files
- `public/index.html`, `public/app.js`: UI and logic
- `public/lookup.js`: geocoding + Fairfax/Arlington adapters
- `public/letters.js`: letter wording + PDF
- `public/config.js`: sender name/address/phone (footer: 11600 Sunrise Valley Dr, Suite 470; phone (703) 539-5534, swap to 703-587-0995 on Rob's say-so), distress tags, campaign timing
- `public/reston.js`, `public/coverage.js`: Reston driver mode, admin, coverage matcher
- `scripts/build-reston-data.js`: rebuilds Reston data from Fairfax GIS
- `server.js`: static server + key-holding proxy for Lob / skip trace / AVM + Google Sheet sync
- `sheets.js`: formats flagged homes and talks to the Google Sheet webhook
- `scripts/google-sheet-sync.gs`: Apps Script to paste into the CAZA Google Sheet
- `screenshots-and-samples/`: phone screenshots, sample letter PDF, queue PDF, CSVs (2 TEST entries, not real distress observations)

## County tax record card (tap any dot)

Tapping a house or townhome pin opens a bottom-sheet card with the county's public tax record, looked up **live** on the server
(`GET /api/parcel/:pin`, cached 24 h in `data-store/parcel-cache/`):

| Field | Source | Freshness |
|---|---|---|
| Owner, co-owners, mailing address, sale history (buyer/seller) | Fairfax County iCARE public record page (`icare.fairfaxcounty.gov`), fetched per tapped parcel | county refreshes daily |
| Assessed land / building / total (+ prior year), year built, sq ft, beds/baths, lot | Fairfax County open data, ArcGIS "Tax Administration Real Estate *" layers | county publishes weekly |
| "Recently sold (12 months)" highlight | open-data Sales layer, bulk-fetched by the server (`GET /api/reston/recent-sales`) | refreshed on startup if >7 days old, then re-checked every 6 h |

*Absentee owner* = the owner's mailing street differs from the property's street address. No MLS or paid data is used.
Owner names, mailing addresses and bulk tax files are **never committed**: they are fetched at runtime and live only in
`data-store/` (gitignored). The free Render plan wipes `data-store/` on restart, which just means the cache refills.
Flagging a house copies owner name/mailing/assessment into the saved property so letters go to the owner's mailing address.
`node test-taxcard.js` taps real map pins on a running app and screenshots the card.

## Direct mail with Lob (`lob.js`)

Mail the designed one-page CAZA 3-options letter straight from the app, to the **owner's mailing address** from the county tax record
(owner name on the letter; "Current Owner" if the county withholds the name). Return address: The CAZA Group, 11600 Sunrise Valley Dr, Suite 470, Reston, VA 20191.

**Where:** a house card (List tab → open a house → *Direct mail*) has **Mail letter**; Admin has **Mail all flagged…** (preview with counts, skipped
duplicates/bad addresses, estimated cost, then a confirm step), mail settings and the **Mail log** (date, Lob letter id, address, status, PDF preview link, USPS tracking
when Lob has it; it refreshes when you open the log).

### Environment variables (Render → your service → Environment)
| Variable | Required | What it does |
|---|---|---|
| `LOB_API_KEY` | to mail | Your Lob secret key. **`test_...` = TEST MODE** (letters are created in Lob's test environment; **nothing is printed or mailed, no charge**; the app shows a purple TEST MODE banner). **`live_...` = LIVE** (real letters, real charges; green LIVE banner). Without it the mail buttons say "Mail not connected yet". Lob → Dashboard → Settings → API Keys. |
| `ADMIN_PASSWORD` | to mail | Any password you choose. Every mail endpoint (send, batch, settings, log) requires it. **If it is not set the server refuses all mail actions.** The app asks for it once and remembers it on that device. Wrong guesses are rate-limited. |
| `LOB_EST_COST_PER_LETTER` | optional | e.g. `1.10`. Only used to show an estimated total in the "Mail all flagged" confirm step. Lob does not quote prices in advance; the real price Lob returns for each letter is saved in the Mail log. |

Start with a `test_` key, send a few, check the PDF preview links, then swap in the `live_` key. Keys live only in server environment variables. They are never sent to the browser and never committed.

### How it works / defaults
- First Class, black &amp; white (switch to color in Admin), single-sided, standard #10 double-window envelope.
- Lob prints the address on an **inserted blank first page** so the designed letter is untouched (Lob charges for that extra page).
- Every address goes through Lob's **US address verification** first. Undeliverable / missing-unit addresses are skipped, flagged and logged (verification returns no data in TEST mode, so it only runs with a live key).
- **30-day duplicate guard**: the same owner/address is blocked within 30 days unless you confirm an override on a single letter (batch never overrides). Campaign letters 2 and 3 are normally 21 days apart, so expect to confirm or wait.
- The Lob key never reaches the browser; the page sends the finished PDF to the server and the server talks to Lob.
- The mail log lives in `data-store/mail-log.json` (gitignored). **Render's free plan wipes it on restart/redeploy.** The same history is also saved on each house record on your device, and Lob keeps every letter in your Lob dashboard. For a permanent server-side log, add a Render persistent disk mounted at `/opt/render/project/src/data-store` (paid) or move to a database later.
- Tests (no Lob account needed): `node test-mail.js` (gate + Lob behavior against a local mock) and `node test-mail-ui.js` (phone-size UI against the mock).

## Distress signals (`signals.js`) — pre-foreclosure and delinquent real-estate tax

Free public notices, fetched by the server at runtime and shown on the map, the tax card, the condo summary and Admin.

| Signal | Source | Refresh |
|---|---|---|
| Pre-foreclosure (trustee sale) | Samuel I. White, P.C. sales PDF (`siwpc.net/AutoUpload/Sales.pdf`), Rosenberg & Associates sales table, ForecloseVA Fairfax list (cross-check) | daily |
| Delinquent real-estate tax | TACS Fairfax County notice page (`taxva.com/rs-tax-sales/fairfax-county-…`): Tax Map No. = parcel PIN, exact match | weekly |

- **One fetch per source per refresh.** Rosenberg needs a browser User-Agent (otherwise it answers 406). TACS asks for a 10-second crawl delay; the redirect hop waits it out.
- **Not used:** publicnoticevirginia.com (its terms ban scraping).
- **Matching:** addresses are normalized (suffix/direction/unit) and matched to the Reston single-family/townhome parcels; condo-unit notices (and anything the local index can't place) are looked up in the county's address repository, then shown on the condo **building** card with the unit. Notices that are Reston-area but match nothing are listed in Admin → Distress signals so misses are visible.
- **Lifecycle:** status is scheduled / cancelled / sold; after the sale date it shows "sale passed" for 30 days, then drops. Cancelled sales get no map ring (the card still says so).
- **Map:** ⚠️ red-orange ring = pre-foreclosure, `$` dark-yellow ring = delinquent tax; they coexist with blue (sold) and red (flagged) dots. "⚠️ Signals only" filters to homes with a signal.
- **Data is never committed.** The cache is `data-store/signals.json` (gitignored). The free Render plan wipes it on restart, so the server refills it on startup and then on a timer. `GET /api/signals` serves the matched parcels; `POST /api/signals/refresh` (ADMIN_PASSWORD) forces a refresh.
- The TACS notice lists owner names; the server does **not** store them.
- `/api/skiptrace` is now behind the same `ADMIN_PASSWORD` as direct mail.
- Tests: `node test-signals.js` (parsers + matching, synthetic fixtures), `node test-signals-ui.js` (phone-size UI against a seeded cache).

## Mail-house export (added Dec 16, 2026)

**📬 Export mail-house list** (List tab and Admin → Flagged properties) downloads a CSV for a print-and-mail company such as REIPrintMail. It is the full flagged list so far, one row per home, so each monthly download is the updated list.

Columns: Owner Name, Mailing Street, Mailing City, Mailing State, Mailing Zip, Property Street, Property City, Property State, Property Zip, Mail To, Date Added, Parcel ID.

The mailing address is the owner's mailing address from the county record. If that is missing, the row uses the property address and the Mail To column says so. Test and simulated rows are left out. Homes flagged by a driver are included, and their owner mailing address is looked up from the county record at export time.

## Google Sheet sync (Brivity) — $0/month

Flagged homes are pushed to a Google Sheet as they are saved, one row per parcel, so Ali Davar's Brivity automation can pick them up. The same sheet is the backup for the Render free plan: `data-store/` is wiped on restart, and the server reads the sheet back when the local flagged list is empty.

No Google Cloud project, no service-account JSON, and no Render disk. An Apps Script web app on a normal Google Sheet is free.

Sync never blocks flagging. If the URL is blank, or Google is down, the flag still saves on the phone and on the server. Admin → **Google Sheet** shows Connected, Not connected, or the last error, and **Sync all to Google Sheet** backfills. Test rows and simulated drives are not sent.

### Columns

Same mailing split as the mail-house export, plus the CRM fields Brivity needs:

Timestamp, Updated At, Lead Status, Sync Status, Synced At, Property ID, Parcel ID, Dedupe Key, Property Address, Property Street, Property City, Property State, Property Zip, Owner Name, Owner Mailing Address, Mailing Street, Mailing City, Mailing State, Mailing Zip, Mail To, Distress Tags, Tag Ids, Distress Signals, Driver Notes, Driver Name, Home Type, Zone, Assessed Value, Assessed Year, Year Built, Sq Ft, Last Sale Date, Last Sale Price, Absentee Owner, Latitude, Longitude, County, County Record URL, Home ID.

`Lead Status` starts as **New**. A later update does not change it, so Brivity (or a person) can move a lead on without the next flag resetting it. `Dedupe Key` is the parcel id when we have one, otherwise the property id, otherwise the address. `Mail To` matches the mail-house export: owner mailing, or the property address when the county mailing address is missing.

### Set it up

1. In the CAZA Google account (the one Brivity can read), create a blank spreadsheet. Name it something like `CAZA Driving for Dollars`.
2. **Extensions → Apps Script**. Delete the placeholder and paste the whole file `scripts/google-sheet-sync.gs`.
3. Set `SECRET` at the top to a long random string. Leave it as `""` only for a quick local test.
4. **Deploy → New deployment**. Click the gear → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Authorize the script. It only reads and writes this spreadsheet. Copy the web app URL (it ends in `/exec`).
6. On Render, open the `reston-driving-for-dollars` service → **Environment** and set:

   | Variable | Value |
   |---|---|
   | `GOOGLE_SHEET_WEBHOOK_URL` | the `/exec` URL |
   | `GOOGLE_SHEET_WEBHOOK_SECRET` | the same string as `SECRET` |

7. Save. Render redeploys. Open the app → **Admin → Google Sheet**. It should say **Connected**.
8. Point Ali's Brivity automation at the **Flagged Properties** tab. New leads are the rows whose Lead Status is `New`.

Changing the script later: **Deploy → Manage deployments → Edit → New version**. The URL stays the same.

The webhook URL and secret stay on the server. They are not sent to the phone and not written into the sheet.

### Environment variables

| Variable | Required | What it does |
|---|---|---|
| `GOOGLE_SHEET_WEBHOOK_URL` | to sync | Apps Script web app URL. Blank = sync off, flagging still works. |
| `GOOGLE_SHEET_WEBHOOK_SECRET` | recommended | Must match `SECRET` in the Apps Script. Requests without it are rejected when `SECRET` is set. |

Tests: `node test-sheets.js` (payload shape, upsert/dedupe, startup restore, failures). No Google account needed.
