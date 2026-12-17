(function () {
  const $ = (id) => document.getElementById(id);
  const say = (text, bad) => { $('msg').textContent = text; $('msg').className = bad ? 'bad' : ''; };
  if (!window.L) return say('The map library did not load. Check your internet connection and reload.', true);
  if (!window.PATHS_GEOJSON || !window.BUILDINGS_DATA) return say('Map data is missing. Keep paths.js and buildings.js in the data folder.', true);

  const { PROFILES, parseBuildings, build, route, directions, dist, project } = window.Routing;
  const edges = build(window.PATHS_GEOJSON);
  const places = parseBuildings(window.BUILDINGS_DATA);
  const ll = ([lng, lat]) => [lat, lng];
  const STORE = 'stepfree-blocked';
  let blocked = new Set(), me = null, reporting = false, spoken = '';
  try { blocked = new Set(JSON.parse(localStorage.getItem(STORE)) || []); } catch { /* storage unavailable */ }

  const map = L.map('map', { zoomControl: false });
  L.control.zoom({ position: 'topright' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  const fit = (points) => {
    const small = innerWidth <= 720;
    map.fitBounds(points, {
      paddingTopLeft: small ? [30, 30] : [400, 40],
      paddingBottomRight: small ? [30, $('sheet').offsetHeight + 20] : [60, 40]
    });
  };
  fit(edges.flatMap((e) => [ll(e.a), ll(e.b)]));
  edges.forEach((e) => L.polyline([ll(e.a), ll(e.b)], { color: '#8f78d6', weight: 4, opacity: 0.5, interactive: false }).addTo(map));
  const routeLayer = L.layerGroup().addTo(map), blocks = L.layerGroup().addTo(map);

  for (const p of places) {
    $('places').append(new Option(p.name, p.name));
    const box = document.createElement('div');
    box.className = 'pop';
    box.append(Object.assign(document.createElement('b'), { textContent: p.name }));
    for (const [label, id] of [['Start here', 'start'], ['Go here', 'dest']]) {
      box.append(Object.assign(document.createElement('button'), {
        type: 'button', textContent: label,
        onclick: () => { $(id).value = p.name; map.closePopup(); plan(true); }
      }));
    }
    L.circleMarker([p.lat, p.lng], { radius: 6, color: '#6d55b8', weight: 2, fillColor: '#a8e6cb', fillOpacity: 1, bubblingMouseEvents: false })
      .bindTooltip(p.name).bindPopup(box).addTo(map);
  }

  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function find(text) {
    const q = norm(text);
    if (me && q === 'my location') return me;
    const exact = places.find((p) => norm(p.name) === q);
    if (exact) return exact;
    const some = places.filter((p) => q && norm(p.name).includes(q));
    return some.length === 1 ? some[0] : null;
  }

  function plan(quiet) {
    routeLayer.clearLayers();
    $('result').hidden = true;
    window.speechSynthesis?.cancel();
    const a = find($('start').value), b = find($('dest').value);
    if (!a || !b) return say(quiet ? '' : 'Choose both places from the suggestions.', !quiet);
    if (a === b) return say('You are already there.');

    const mode = PROFILES.wheelchair;
    const A = [a.lng, a.lat], B = [b.lng, b.lat];
    const r = route(edges, A, B, mode, blocked);
    if (!r) return say('No mapped route connects these places. Clear a blockage or choose other places.', true);

    const line = r.coords.map(ll);
    const draw = (points, style) => L.polyline(points, { interactive: false, ...style }).addTo(routeLayer);
    draw(line, { color: '#6d55b8', weight: 11 });
    draw(line, { color: '#ffb3d1', weight: 7 });
    draw(line, { color: '#6d55b8', weight: 3, dashArray: '2 14', className: 'flow' });
    draw([ll(A), line[0]], { color: '#6d55b8', weight: 3, dashArray: '3 7' });
    draw([ll(B), line[line.length - 1]], { color: '#6d55b8', weight: 3, dashArray: '3 7' });
    r.gaps.forEach((g) => L.polyline(g.map(ll), { color: '#ffb07c', weight: 7 }).bindTooltip('Gap in map data. Check on site.').addTo(routeLayer));
    L.circleMarker(ll(A), { radius: 11, color: '#3b3260', fillColor: '#a8e6cb', fillOpacity: 1 }).bindTooltip(`Start: ${a.name}`).addTo(routeLayer);
    L.circleMarker(ll(B), { radius: 11, color: '#3b3260', fillColor: '#ff8fb8', fillOpacity: 1 }).bindTooltip(`End: ${b.name}`).addTo(routeLayer);

    const metres = r.length + r.startOff + r.endOff;
    $('time').textContent = `${Math.max(1, Math.ceil(metres / mode.speed / 60))} min`;
    $('len').textContent = `${Math.round(metres)} m, ${mode.label.toLowerCase()} pace`;

    const steps = directions(r.coords).map((s) => ({ at: s.at, text: `${s.text} and continue ${Math.max(5, Math.round(s.d / 5) * 5)} m` }));
    if (r.startOff > 5) steps.unshift({ at: A, text: `From ${a.name}, reach the path, about ${Math.round(r.startOff)} m (unmapped)` });
    steps.push({ at: B, text: r.endOff > 5 ? `Leave the path for ${b.name}, about ${Math.round(r.endOff)} m (unmapped)` : `Arrive at ${b.name}` });
    $('steps').replaceChildren(...steps.map((s) => {
      const li = document.createElement('li');
      li.append(Object.assign(document.createElement('button'), { type: 'button', textContent: s.text, onclick: () => map.setView(ll(s.at), 18) }));
      return li;
    }));
    spoken = steps.map((s) => s.text).join('. ');
    $('result').hidden = false;

    const far = Math.max(r.startOff, r.endOff) > 40;
    say(far ? 'Part of this trip is far from any mapped path and may not be step-free.'
      : r.gaps.length ? 'This route crosses a gap in the map data (peach). Check it on site.' : '', far || r.gaps.length > 0);
    fit([ll(A), ll(B), ...line]);
  }

  function drawBlocks() {
    blocks.clearLayers();
    edges.filter((e) => blocked.has(e.id)).forEach((e) =>
      L.polyline([ll(e.a), ll(e.b)], { color: '#f26d8f', weight: 10, bubblingMouseEvents: false })
        .bindTooltip('Blocked. Tap to clear.').on('click', () => toggle(e.id)).addTo(blocks));
  }
  function toggle(id) {
    blocked.has(id) ? blocked.delete(id) : blocked.add(id);
    try { localStorage.setItem(STORE, JSON.stringify([...blocked])); } catch { /* keep in memory */ }
    drawBlocks();
    plan(true);
  }
  function setReporting(on) {
    reporting = on;
    $('report').setAttribute('aria-pressed', on);
    say(on ? 'Tap the blocked spot on a purple path.' : '');
  }

  map.on('click', (event) => {
    if (!reporting) return;
    const p = [event.latlng.lng, event.latlng.lat];
    let best;
    for (const e of edges) {
      if (e.len < 3) continue;
      const d = project(p, e.a, e.b).d;
      if (!best || d < best.d) best = { d, id: e.id };
    }
    if (!best || best.d > 20) return say('Tap closer to a purple path.', true);
    setReporting(false);
    if (!blocked.has(best.id)) toggle(best.id);
    if (!$('msg').textContent) say('Blockage saved on this device. Tap the pink line to clear it.');
  });

  $('form').onsubmit = (e) => { e.preventDefault(); plan(); };
  $('swap').onclick = () => { [$('start').value, $('dest').value] = [$('dest').value, $('start').value]; plan(true); };
  $('report').onclick = () => setReporting(!reporting);
  $('speak').onclick = () => {
    if (!window.speechSynthesis) return say('This browser cannot read aloud.', true);
    if (speechSynthesis.speaking) return speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
  };
  $('locate').onclick = () => {
    if (!navigator.geolocation) return say('Location is not available in this browser.', true);
    say('Finding you…');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const p = [coords.longitude, coords.latitude];
      if (dist(p, [72.9133, 19.1334]) > 2000) return say('You seem to be outside campus. Choose a start instead.', true);
      me = { name: 'My location', lng: p[0], lat: p[1] };
      $('start').value = me.name;
      plan(true);
      if ($('result').hidden) say(`Location found, accurate to about ${Math.round(coords.accuracy)} m. Now choose a destination.`);
    }, () => say('Could not get your location. Allow access or choose a start.', true), { enableHighAccuracy: true, timeout: 10000 });
  };

  drawBlocks();
  say(`Pick two of ${places.length} places, or tap a green dot on the map.`);
})();