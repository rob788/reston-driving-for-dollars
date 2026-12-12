// Street-coverage matcher, shared by the phone (live map) and the server (proof of coverage
// recomputed from raw GPS breadcrumbs). Works in the browser and in Node.
//
// How it works: every street segment is resampled into points every STEP meters. Each GPS fix
// (plus points interpolated between consecutive fixes) "hits" every sample within BUFFER meters,
// in either direction of travel. A segment counts as DRIVEN when >= COMPLETE share of its samples
// were hit. Fixes with poor accuracy or impossible jumps are ignored.
(function (root, factory) { if (typeof module === "object" && module.exports) module.exports = factory(); else root.D4D_COVERAGE = factory(); })(this, function () {
  const OPTS = { STEP: 10, BUFFER: 22, COMPLETE: 0.7, MAX_ACC: 50, MAX_SPEED: 45, INTERP_MAX: 300, CELL: 30 };
  const LAT0 = 38.95, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
  const toXY = (lat, lon) => [lon * KX, lat * KY];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  function buildIndex(segments, opts) {
    const o = Object.assign({}, OPTS, opts || {});
    const grid = new Map(), byId = new Map();
    const key = (x, y) => Math.floor(x / o.CELL) + ":" + Math.floor(y / o.CELL);
    segments.forEach(seg => {
      const pts = seg.g.map(p => toXY(p[1], p[0])); const samples = [pts[0]];
      for (let i = 1; i < pts.length; i++) { const d = dist(pts[i - 1], pts[i]); const n = Math.max(1, Math.round(d / o.STEP));
        for (let k = 1; k <= n; k++) samples.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k / n, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k / n]); }
      const rec = { id: seg.id, n: samples.length, need: samples.length <= 3 ? Math.max(1, samples.length - 1) : Math.ceil(samples.length * o.COMPLETE) };
      byId.set(seg.id, rec);
      samples.forEach((s, idx) => { const k = key(s[0], s[1]); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push([seg.id, idx, s[0], s[1]]); });
    });
    return { grid, byId, key, o };
  }

  // state = { hits: {segId: [sampleIdx,...]}, done: {segId: timestamp}, last: [lat,lon,t] }
  function Tracker(index, state) {
    const st = state || {}; st.hits = st.hits || {}; st.done = st.done || {};
    const sets = new Map(Object.entries(st.hits).map(([k, v]) => [k, new Set(v)]));
    const { grid, byId, key, o } = index;
    function hitAt(x, y, t, newly) {
      const cx = Math.floor(x / o.CELL), cy = Math.floor(y / o.CELL), r = Math.ceil(o.BUFFER / o.CELL);
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        const a = grid.get((cx + dx) + ":" + (cy + dy)); if (!a) continue;
        for (const [sid, idx, sx, sy] of a) {
          if (st.done[sid]) continue;
          if ((sx - x) * (sx - x) + (sy - y) * (sy - y) > o.BUFFER * o.BUFFER) continue;
          let s = sets.get(sid); if (!s) sets.set(sid, s = new Set()); s.add(idx);
          if (s.size >= byId.get(sid).need) { st.done[sid] = t; newly.push(sid); }
        }
      }
    }
    return {
      state: st,
      // returns array of segment ids that became DRIVEN because of this fix
      add(lat, lon, t, acc) {
        const newly = [];
        if (acc != null && acc > o.MAX_ACC) return newly;
        const p = toXY(lat, lon);
        if (st.last) {
          const q = toXY(st.last[0], st.last[1]), d = dist(p, q), dt = Math.max(0.001, (t - st.last[2]) / 1000);
          if (d / dt > o.MAX_SPEED) { st.last = [lat, lon, t]; return newly; } // GPS jump: don't credit
          if (d <= o.INTERP_MAX) { const n = Math.floor(d / 8); for (let k = 1; k < n; k++) hitAt(q[0] + (p[0] - q[0]) * k / n, q[1] + (p[1] - q[1]) * k / n, t, newly); }
        }
        hitAt(p[0], p[1], t, newly);
        st.last = [lat, lon, t];
        return newly;
      },
      progress(segId) { const r = byId.get(segId); if (!r) return 0; if (st.done[segId]) return 1; const s = sets.get(segId); return s ? s.size / r.n : 0; },
      serialize() { const hits = {}; sets.forEach((v, k) => { if (!st.done[k]) hits[k] = [...v]; }); return { hits, done: st.done, last: st.last }; }
    };
  }
  function haversine(a, b) { const R = 6371000, r = x => x * Math.PI / 180; const dLat = r(b[0] - a[0]), dLon = r(b[1] - a[1]); const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
  return { buildIndex, Tracker, haversine, OPTS };
});
