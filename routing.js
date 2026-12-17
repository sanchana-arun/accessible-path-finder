// builds a walkable graph from the path lines, then runs Dijkstra.
(function () {
  const rad = Math.PI / 180, R = 6371000;
  const xy = ([lng, lat]) => [lng * rad * R * Math.cos(19.134 * rad), lat * rad * R];
  const dist = (a, b) => { const p = xy(a), q = xy(b); return Math.hypot(p[0] - q[0], p[1] - q[1]); };
  const key = (p) => p[0].toFixed(6) + ',' + p[1].toFixed(6);

  const PROFILES = {
    wheelchair: { label: 'Wheelchair', speed: 1.0, maxSlope: 8.3, minWidth: 0.9 }
  };

  // closest point to p on the segment a-b
  function project(p, a, b) {
    const P = xy(p), A = xy(a), B = xy(b), dx = B[0] - A[0], dy = B[1] - A[1];
    const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (dx * dx + dy * dy || 1)));
    const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return { t, point, d: dist(p, point) };
  }

  function parseBuildings(text) {
    return [...text.matchAll(/POINT\s*\(([\d.-]+) ([\d.-]+)\)",("[^"]*"|[^,\n]*)/g)]
      .map((m) => ({ lng: +m[1], lat: +m[2], name: m[3].replace(/"/g, '').trim() }));
  }

  // joins line ends to nearby lines (T-junctions and small drawing gaps)
  function build(geojson) {
    const lines = geojson.features.filter((f) => f.geometry.type === 'LineString')
      .map((f) => ({ pts: f.geometry.coordinates, props: f.properties }));
    const cuts = lines.map((l) => l.pts.slice(1).map(() => []));
    const edges = [], links = [];
    const add = (a, b, props, gap = 0) => {
      if (key(a) !== key(b)) edges.push({ a, b, props, gap, len: dist(a, b), id: [key(a), key(b)].sort().join('|') });
    };
    lines.forEach((line, i) => {
      for (const end of [line.pts[0], line.pts[line.pts.length - 1]]) {
        const near = [];
        lines.forEach((other, j) => {
          if (i === j) return;
          let best;
          for (let k = 0; k < other.pts.length - 1; k++) {
            const s = project(end, other.pts[k], other.pts[k + 1]);
            if (!best || s.d < best.d) best = { ...s, j, k };
          }
          if (best && best.d <= 15) near.push(best);
        });
        near.sort((a, b) => a.d - b.d);
        const close = near.filter((n) => n.d <= 4);
        for (const n of close.length ? close : near.slice(0, 1)) {
          cuts[n.j][n.k].push(n);
          links.push([end, n.point, line.props, n.d]);
        }
      }
    });
    lines.forEach((line, i) => cuts[i].forEach((list, k) => {
      const pts = [line.pts[k], ...list.sort((a, b) => a.t - b.t).map((c) => c.point), line.pts[k + 1]];
      for (let n = 1; n < pts.length; n++) add(pts[n - 1], pts[n], line.props);
    }));
    links.forEach((l) => add(...l));
    return edges;
  }

  function route(edges, from, to, profile, blocked) {
    const usable = edges.filter((e) => !blocked.has(e.id) && e.props.is_accessible !== false &&
      (e.props.slope_percentage ?? 0) <= profile.maxSlope && (e.props.width_meters ?? 9) >= profile.minWidth);
    const snap = (p) => usable.reduce((best, e) => {
      const s = project(p, e.a, e.b);
      return !best || s.d < best.d ? { ...s, e } : best;
    }, null);
    const s = snap(from), t = snap(to);
    if (!s || !t) return null;

    const adj = new Map(), pos = new Map();
    const link = (a, b, gap) => {
      for (const [u, v] of [[a, b], [b, a]]) {
        const k = key(u);
        pos.set(k, u);
        if (!adj.has(k)) adj.set(k, []);
        adj.get(k).push({ to: key(v), w: dist(u, v), gap });
      }
    };
    usable.forEach((e) => link(e.a, e.b, e.gap));
    for (const n of [s, t]) { link(n.point, n.e.a, n.e.gap); link(n.point, n.e.b, n.e.gap); }
    if (s.e === t.e) link(s.point, t.point, 0);

    const start = key(s.point), goal = key(t.point);
    const best = new Map([[start, 0]]), prev = new Map(), open = new Set([start]);
    while (open.size) {
      let u;
      for (const k of open) if (u === undefined || best.get(k) < best.get(u)) u = k;
      open.delete(u);
      if (u === goal) break;
      for (const n of adj.get(u)) {
        const d = best.get(u) + n.w;
        if (d < (best.get(n.to) ?? Infinity)) { best.set(n.to, d); prev.set(n.to, { u, gap: n.gap }); open.add(n.to); }
      }
    }
    if (!best.has(goal)) return null;

    const coords = [pos.get(goal)], gaps = [];
    for (let k = goal; k !== start;) {
      const { u, gap } = prev.get(k);
      if (gap > 4) gaps.push([pos.get(u), pos.get(k)]);
      coords.unshift(pos.get(u));
      k = u;
    }
    return { coords, gaps, length: best.get(goal), startOff: s.d, endOff: t.d };
  }

  function directions(coords) {
    const pts = [coords[0]];
    for (const c of coords.slice(1, -1)) if (dist(pts[pts.length - 1], c) > 5) pts.push(c);
    pts.push(coords[coords.length - 1]);
    const compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    const steps = [];
    for (let i = 1; i < pts.length; i++) {
      const p = xy(pts[i - 1]), q = xy(pts[i]), d = dist(pts[i - 1], pts[i]);
      if (d < 1) continue;
      const b = (Math.atan2(q[0] - p[0], q[1] - p[1]) / rad + 360) % 360;
      const last = steps[steps.length - 1];
      const turn = last ? ((b - last.b + 540) % 360) - 180 : 0;
      if (last && Math.abs(turn) < 35) { last.d += d; last.b = b; continue; }
      const text = !last ? `Head ${compass[Math.round(b / 45) % 8]}` : Math.abs(turn) > 150 ? 'Turn back'
        : `${Math.abs(turn) < 65 ? 'Bear' : 'Turn'} ${turn > 0 ? 'right' : 'left'}`;
      steps.push({ b, d, text, at: pts[i - 1] });
    }
    return steps;
  }

  window.Routing = { PROFILES, parseBuildings, build, route, directions, dist, project };
})();