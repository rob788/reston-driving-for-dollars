// Minimal local stand-in for Lob's API (us_verifications, letters create/get). For tests only. Mirrors Lob's documented shapes.
//   node test-support/mock-lob.js [port]   or   require("./mock-lob").start(port)
const http = require("http");
function start(port = 0) {
  const letters = new Map(), seen = new Map(), calls = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks);
    const auth = (req.headers.authorization || "").startsWith("Basic ") ? Buffer.from(req.headers.authorization.slice(6), "base64").toString().replace(/:$/, "") : "";
    const send = (code, o) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    const u = new URL(req.url, "http://x"); calls.push({ method: req.method, path: u.pathname, auth });
    if (!/^(test|live)_/.test(auth)) return send(401, { error: { message: "Your API key is invalid.", status_code: 401 } });
    const test = auth.startsWith("test_");
    if (req.method === "POST" && u.pathname === "/v1/us_verifications") {
      const b = JSON.parse(raw.toString() || "{}"), pl = String(b.primary_line || "");
      if (test) return send(200, { id: "us_ver_test", deliverability: "", primary_line: "", components: {} }); // real Lob: empty in test mode
      const dl = /UNDELIVER/i.test(pl) ? "undeliverable" : /MISSINGUNIT/i.test(pl) ? "deliverable_missing_unit" : "deliverable";
      return send(200, { id: "us_ver_" + Math.random().toString(36).slice(2), recipient: (b.recipient || "").toUpperCase(), primary_line: pl.toUpperCase(), secondary_line: "", last_line: `${b.city} ${b.state} ${b.zip_code}-1234`.toUpperCase(), deliverability: dl,
        components: { city: (b.city || "").toUpperCase(), state: b.state, zip_code: b.zip_code, zip_code_plus_4: "1234" } });
    }
    if (req.method === "POST" && u.pathname === "/v1/letters") {
      const fd = await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData(), g = k => fd.get(k);
      const idem = req.headers["idempotency-key"]; if (idem && seen.has(idem)) return send(200, letters.get(seen.get(idem)));
      const f = g("file"); const bytes = f ? Buffer.from(await f.arrayBuffer()) : Buffer.alloc(0);
      if (!g("to[name]") || String(g("to[name]")).length > 40) return send(422, { error: { message: "to.name must be at most 40 characters", status_code: 422 } });
      if (bytes.slice(0, 4).toString() !== "%PDF") return send(422, { error: { message: "file must be a PDF", status_code: 422 } });
      const id = "ltr_" + Math.random().toString(36).slice(2, 12);
      const l = { id, description: g("description"), to: { name: g("to[name]"), address_line1: g("to[address_line1]"), address_city: g("to[address_city]"), address_state: g("to[address_state]"), address_zip: g("to[address_zip]") },
        from: { name: g("from[name]"), address_line1: g("from[address_line1]"), address_line2: g("from[address_line2]"), address_city: g("from[address_city]"), address_state: g("from[address_state]"), address_zip: g("from[address_zip]") },
        color: g("color") === "true", double_sided: g("double_sided") === "true", address_placement: g("address_placement"), mail_type: g("mail_type"), use_type: g("use_type"), metadata: { source: g("metadata[source]"), propId: g("metadata[propId]") },
        url: `https://lob-assets.example/${id}.pdf?sig=mock`, expected_delivery_date: "2026-12-24", send_date: "2026-12-15", carrier: "USPS", price: test ? "0.00" : "0.87", pdfBytes: bytes.length, tracking_events: [], object: "letter", _live: !test };
      letters.set(id, l); if (idem) seen.set(idem, id); return send(200, l);
    }
    const m = u.pathname.match(/^\/v1\/letters\/(ltr_\w+)$/);
    if (req.method === "GET" && m) { const l = letters.get(m[1]); return l ? send(200, l) : send(404, { error: { message: "letter not found", status_code: 404 } }); }
    send(404, { error: { message: "not found", status_code: 404 } });
  });
  return new Promise(ok => srv.listen(port, "127.0.0.1", () => ok({ srv, port: srv.address().port, letters, calls, close: () => srv.close() })));
}
module.exports = { start };
if (require.main === module) start(+process.argv[2] || 8765).then(m => console.log("mock Lob on", m.port));
