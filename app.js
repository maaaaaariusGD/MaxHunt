const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id), val = id => $(id).value;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const radio = n => document.querySelector(`[name=${n}]:checked`).value;
const btn = (label, a, cls = '', extra = '') => `<button class="${cls}" data-a="${a}" ${extra}>${label}</button>`;
let gid = localStorage.gid, S, X = {}, pos, watch, timer, audio, lock, sent = 0, last = {}, tab = 'map', placing = false, zone, markers = [], meDot;
const hm = t => new Date(t).toLocaleTimeString('fr');
const dots = new Map(); let editing = false, until = 0, lost = new Set();
const say = t => $('msg').textContent = t || '';
const html = (id, v) => { if (last[id] !== v) $(id).innerHTML = last[id] = v; };

// Carte
const STYLES = ['https://tiles.openfreemap.org/styles/dark', 'https://tiles.openfreemap.org/styles/liberty'];
let styleNo = 0;
const map = new maplibregl.Map({ container: 'map', style: STYLES[0], center: [2.35, 48.85], zoom: 14, attributionControl: false });
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
const M = 111320, cos = a => Math.cos(a * Math.PI / 180);
function ring(z) {
  const pt = (x, y) => [z.lng + x / (M * cos(z.lat)), z.lat + y / M], w = z.radius, h = z.h2;
  if (z.shape !== 'cercle') return [pt(-w, -h), pt(w, -h), pt(w, h), pt(-w, h), pt(-w, -h)];
  return Array.from({ length: 65 }, (_, i) => pt(w * Math.cos(i * Math.PI / 32), w * Math.sin(i * Math.PI / 32)));
}
const geo = () => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: zone ? [ring(zone)] : [] } });
function paint() {
  try {
    if (map.getSource('zone')) return;
    map.addSource('zone', { type: 'geojson', data: geo() });
    map.addLayer({ id: 'zf', type: 'fill', source: 'zone', paint: { 'fill-color': '#ff4d6d', 'fill-opacity': .12 } });
    map.addLayer({ id: 'zl', type: 'line', source: 'zone', paint: { 'line-color': '#ff4d6d', 'line-width': 4 } });
  } catch (e) { /* style pas encore prêt */ }
}
map.on('styledata', paint);
// Teinte le fond sombre en vert
map.on('style.load', () => {
  if (styleNo) return;
  for (const { id, type, 'source-layer': src } of map.getStyle().layers) {
    const set = (k, v) => map.setPaintProperty(id, k, v);
    if (type === 'background') set('background-color', '#060a08');
    else if (type === 'fill') set('fill-color', src === 'water' ? '#06281b' : src === 'building' ? '#102018' : '#0a130e');
    else if (type === 'line') set('line-color', src === 'transportation' ? '#1f6b3a' : '#143322');
    else if (type === 'symbol') { set('text-color', '#8fd6a5'); set('text-halo-color', '#050505'); }
  }
});
function drawZone(z) { zone = z; map.getSource('zone') ? map.getSource('zone').setData(geo()) : paint(); }
function marker(lat, lng, color, label) {
  const el = document.createElement('div'); el.className = 'dot'; el.style.background = color;
  const m = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]);
  if (label) m.setPopup(new maplibregl.Popup().setText(label));
  return m.addTo(map);
}
function showMe(c) { meDot?.remove(); meDot = marker(c.latitude, c.longitude, '#2f8cff'); }
const locate = (ok) => navigator.geolocation.getCurrentPosition(({ coords: c }) => { showMe(c); map.jumpTo({ center: [c.longitude, c.latitude], zoom: 15 }); ok?.(); },
  () => say('Autorise la localisation pour voir la carte autour de toi.'), { enableHighAccuracy: true });
function inZone(g) {
  const dy = (pos.latitude - g.lat) * M, dx = (pos.longitude - g.lng) * M * cos(g.lat);
  return g.shape === 'cercle' ? Math.hypot(dx, dy) <= g.radius : Math.abs(dx) <= g.radius && Math.abs(dy) <= g.h2;
}
function draft() {
  const c = map.getCenter(), shape = val('shape'), w = +val('w'), h = shape === 'rectangle' ? +val('h') : w;
  $('wv').textContent = w + ' m'; $('hv').textContent = h + ' m'; $('hl').hidden = shape !== 'rectangle';
  return { lat: c.lat, lng: c.lng, shape, radius: w, h2: h };
}
const preview = () => { if (placing) drawZone(draft()); };
map.on('move', preview);
$('place').oninput = preview;

// Navigation
function show(t) {
  tab = t; placing = editing = false; $('create-btn').textContent = 'Créer la partie'; $('place').hidden = $('create').hidden = true;
  document.querySelectorAll('nav button').forEach(b => b.dataset.t === t ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  document.querySelectorAll('[class*=tab-]').forEach(e => e.hidden = !e.classList.contains('tab-' + t));
  $('hud').hidden = t !== 'map'; document.querySelector('nav').hidden = false;
  if (!gid) drawZone(null);
}
const overlay = id => { show('map'); $('sheet').hidden = true; $(id).hidden = false; document.querySelector('nav').hidden = id === 'create'; };

async function rpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) { say(error.message); throw error; }
  return data;
}
function alertUser(freq) {
  if (!$('sound').checked) return;
  navigator.vibrate?.(300);
  if (!audio) return;
  const o = audio.createOscillator(); o.frequency.value = freq; o.connect(audio.destination); o.start(); o.stop(audio.currentTime + .25);
}
const wake = () => navigator.wakeLock?.request('screen').then(l => lock = l).catch(() => {});
function gpsOn() {
  if (watch != null) return;
  watch = navigator.geolocation.watchPosition(p => { pos = p.coords; showMe(pos); }, () => say('Localisation refusée ou indisponible : autorise-la dans le navigateur.'), { enableHighAccuracy: true });
  wake();
}
function gpsOff() {
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = pos = null; lock?.release(); lock = null;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (watch != null) wake(); if (gid) tick(); });

function enter(id) {
  gid = localStorage.gid = id; last = {};
  $('home').hidden = true; $('game').hidden = false; say(); show('map'); tick();
}
function home() {
  clearTimeout(timer); gpsOff(); delete localStorage.gid; gid = S = null; X = {}; last = {};
  dots.forEach(m => m.remove()); dots.clear(); lost.clear(); until = 0; $('sheet').classList.remove('full'); $('config').hidden = true; document.body.className = '';
  $('home').hidden = false; $('game').hidden = $('tools').hidden = $('write').hidden = $('pill').hidden = true;
  $('players').innerHTML = '<li>Rejoins une partie pour voir les joueurs.</li>'; $('chat').innerHTML = '<li>Le chat s’ouvre quand tu rejoins une partie.</li>'; $('reports').innerHTML = '';
  show('map'); stats();
}
async function tick() {
  clearTimeout(timer);
  const id = gid; if (!id) return;
  try {
    if (S?.game.id === id && S.game.status === 'playing' && pos && Date.now() - sent >= S.game.gps_every * 1000 - 500) { sent = Date.now(); await rpc('ping', { g: id, p_lat: pos.latitude, p_lng: pos.longitude }); }
    const x = await rpc('extra', { g: id }), s = await rpc('state', { g: id });
    if (id !== gid) return;
    X = x; S = s; render();
  } catch (e) { if (e.message === 'Accès refusé') return home(); }
  clearTimeout(timer); timer = setTimeout(tick, 3000);
}

function render() {
  const { game: g, me: m, players, near } = S, host = g.host === m.uid, lobby = g.status === 'lobby', ended = g.status === 'ended';
  const active = players.filter(p => !p.gone), others = active.filter(p => p.uid !== m.uid);
  const live = g.status === 'playing' && (m.role === 'chasseur' || !m.caught_at) && !m.elim;
  live ? gpsOn() : gpsOff();
  document.body.className = lobby ? '' : m.role;
  $('tools').hidden = $('write').hidden = false;
  let top, actions = '';
  if (lobby) {
    top = `Code d’invitation<strong>${g.code}</strong><p>${active.length}/${g.max_players} joueurs · ${g.duration / 60} min · ${g.mode === 'infection' ? 'attrapé = chasseur' : 'attrapé = éliminé'}</p>`;
    actions = host ? btn('Lancer la partie', 'start') : '<p>En attente du lancement par l’hôte.</p>';
  } else if (ended) {
    const len = (new Date(g.ended_at) - new Date(g.started_at)) / 1000;
    const t0 = new Date(g.started_at), life = p => p.caught_at ? (new Date(p.caught_at) - t0) / 1000 : len;
    const hiders = players.filter(p => p.start_role === 'fugitif');
    const list = (title, a, f) => `<h3>${title} (${a.length})</h3><ul>${a.map(p => `<li><b>${esc(p.name)}</b><span>${f(p)}</span></li>`).join('') || '<li>Aucun</li>'}</ul>`;
    top = `Victoire : ${esc(g.winner)}<strong>${clock(len)}</strong>`
      + `<p>Ton résultat : ${m.captures} capture(s)${m.start_role === 'fugitif' ? `, survie ${clock(life(m))}` : ''}</p>`
      + list('Trouvés ou éliminés', hiders.filter(p => p.caught_at), p => `après ${clock(life(p))}`)
      + list('Survivants', hiders.filter(p => !p.caught_at), p => `${p.gone ? 'parti' : 'en vie'}`)
      + list('Chasseurs', players.filter(p => p.start_role === 'chasseur' || p.captures > 0).sort((x, y) => y.captures - x.captures), p => `${p.captures} capture(s)`)
      + `<h3>Historique</h3><ul>${S.history.map(c => `<li>${clock(c.s)} : ${esc(c.h)} a attrapé ${esc(c.t)}</li>`).join('')}</ul>`;
    if (host) actions = btn('Rejouer avec le même groupe', 'again');
  } else {
    top = `${m.role === 'chasseur' ? 'Chasseur' : m.caught_at ? 'Fugitif attrapé' : 'Fugitif'}<strong>${clock(S.left)}</strong>`;
    if (g.status === 'paused') top += '<p>Pause de sécurité : arrête-toi. Localisation coupée.</p>';
    actions = g.status === 'playing' ? (m.role === 'chasseur' && !m.elim ? btn('Valider le code', 'elim') : '') + btn('Pause de sécurité', 'pause', 'alt') : host ? btn('Reprendre la partie', 'pause') : '';
    if (host) actions += btn('Terminer la partie', 'end', 'danger');
  }
  if (ended && last.done !== g.ended_at) { last.done = g.ended_at; show('map'); $('sheet').hidden = false; }
  $('sheet').classList.toggle('full', ended);
  html('top', top); html('actions', actions);
  $('elimcode').hidden = !(g.status === 'playing' && m.role === 'chasseur' && !m.elim);
  html('mycode', X.code && !ended ? `<p>Ton code secret : <b>${X.code}</b></p>` : '');

  const where = Object.fromEntries((X.pos || []).map(p => [p.u, p]));
  const playing = g.status === 'playing', since = (Date.now() - new Date(g.started_at)) / 1000;
  const noGps = p => !(m.role === 'chasseur' && p.role === 'fugitif' && (g.head || g.reveal)) && playing && since > 30 && !p.gone && !p.elim && (p.role === 'chasseur' || !p.caught_at) && !(where[p.uid]?.age <= 30);
  const gone = active.filter(noGps);
  const fresh = gone.filter(p => !lost.has(p.uid));
  if (fresh.length) say(`Position perdue : ${fresh.map(p => p.name).join(', ')}`);
  lost = new Set(gone.map(p => p.uid));
  html('players', (ended ? players : active).map(p => `<li><b>${esc(p.name)}</b><span>${
    lobby && host ? btn(p.role, 'role', 'alt', `data-u="${p.uid}" data-r="${p.role}"`)
    : ended ? `${p.start_role}, ${p.captures} capture(s)`
    : `${p.caught_at ? 'attrapé' : p.role}${p.out_zone ? ', hors zone' : ''}${p.role === 'chasseur' ? `, ${p.captures} trouvé(s)` : ''}${noGps(p) ? ', position perdue' : where[p.uid] ? `, vu à ${hm(Date.now() - where[p.uid].age * 1000)}` : ''} ${host && m.role !== 'chasseur' && p.role === 'fugitif' ? X.codes?.[p.uid] || '' : ''}`
  } ${host && p.uid !== m.uid ? btn('Expulser', 'kick', 'danger', `data-u="${p.uid}"`) : ''}</span></li>`).join(''));
  html('target', others.map(p => `<option value="${p.uid}">${esc(p.name)}</option>`).join(''));
  html('chat', (X.chat || []).map(c => `<li><span><small>${hm(c.at)}${c.team ? ' équipe' : ''}</small> <b>${esc(c.name)}</b> ${esc(c.body)}</span></li>`).join('') || '<li>Aucun message.</li>');
  const reps = X.reports || [];
  html('reports', reps.map(r => `<li><span><small>${hm(r.at)}</small> ${esc(r.by)} signale ${esc(r.on)} : ${esc(r.reason)}. ${esc(r.detail || '')}</span><span>${[['ignore', 'Ignorer'], ['warn', 'Avertir'], ['kick', 'Expulser']].map(([a, l]) => btn(l, 'handle', 'alt', `data-u="${r.id}" data-r="${a}"`)).join(' ')}</span></li>`).join(''));
  if (reps.length > (last.reps || 0)) { alertUser(520); say('Nouveau signalement.'); }
  last.reps = reps.length;

  const code = lobby ? g.code : '';
  if (last.code !== code) {
    $('qr').innerHTML = ''; last.code = code;
    if (code) new QRCode($('qr'), { text: `${location.origin}${location.pathname}?code=${code}`, width: 140, height: 140 });
  }
  $('pill').hidden = $('radar').hidden = !live;
  $('pill').textContent = { proche: 'Très proche', moyen: 'À proximité', loin: 'Loin' }[near] || 'Aucun signal';
  if (near === 'proche' && last.near !== 'proche') alertUser(880);
  last.near = near;

  const zk = [g.id, g.lat, g.lng, g.shape, g.radius, g.h2].join();
  if (last.zone !== zk) { last.zone = zk; drawZone(g); const r = ring(g); map.fitBounds(r.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(r[0], r[0])), { padding: { top: 80, bottom: innerHeight * .5, left: 30, right: 30 } }); }
  const seen = new Set();
  for (const p of Object.values(where)) {
    if (p.u === m.uid) continue;
    seen.add(p.u);
    let d = dots.get(p.u);
    if (!d) { d = marker(p.lat, p.lng, '', ''); d.getElement().append(document.createElement('span')); dots.set(p.u, d); }
    d.setLngLat([p.lng, p.lat]);
    d.getElement().style.background = p.age > 30 ? '#777' : p.r === 'chasseur' ? '#ff4d6d' : '#14b87a';
    d.getElement().firstElementChild.textContent = `${p.n} ${hm(Date.now() - p.age * 1000)}`;
  }
  dots.forEach((d, u) => { if (!seen.has(u)) { d.remove(); dots.delete(u); } });
  // Réglages de l'hôte
  $('config').hidden = !host || ended;
  $('lobbyonly').hidden = !lobby;
  if (host && last.form !== g.id + g.status) {
    last.form = g.id + g.status;
    const plan = JSON.parse(localStorage['plan:' + g.id] || '{"pick":"random","n":1}');
    $('sdur').value = g.duration / 60; $('sgps').value = g.gps_every; $('sslow').value = g.slow; $('shunters').value = plan.n; $('spick').value = plan.pick === 'random' ? 'random' : 'manual';
  }
  if (pos && g.status === 'playing') {
    const out = !inZone(g);
    if (out) { if (!last.out) alertUser(220); last.since ||= Date.now(); say(`Hors zone : élimination dans ${Math.max(0, 60 - Math.round((Date.now() - last.since) / 1000))} s.`); }
    else if (last.out) { say(); last.since = 0; }
    last.out = out;
  }
}

async function stats() {
  const { games: h, name } = await rpc('my_stats');
  if (name) $('name').value = name;
  $('stats').innerHTML = `<ul><li>Parties<b>${h.length}</b></li><li>Victoires<b>${h.filter(x => x.won).length}</b></li><li>Captures<b>${h.reduce((a, x) => a + x.captures, 0)}</b></li></ul>
    <ul>${h.slice(0, 10).map(x => `<li>${new Date(x.at).toLocaleDateString('fr')}, ${x.role}<b>${x.won ? 'Gagné' : 'Perdu'}</b></li>`).join('')}</ul>`;
}
const named = () => { if ($('name').value.trim()) return true; show('me'); $('sheet').hidden = true; say('Choisis d’abord ton nom d’utilisateur.'); return false; };

const credentials = () => ({ email: val('email'), password: val('password') });
const auth = async call => { const { error } = await call; if (error) return say(error.message); say(); await start(); };
const actions = {
  login: () => auth(db.auth.signInWithPassword(credentials())),
  signup: async () => { await auth(db.auth.signUp(credentials())); say('Si un e-mail de confirmation arrive, valide-le puis connecte-toi.'); },
  google: () => auth(db.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.href } })),
  logout: async () => { await db.auth.signOut(); delete localStorage.gid; location.reload(); },
  setname: async () => { await rpc('set_username', { p: val('name') }); say('Nom enregistré.'); },
  style: () => map.setStyle(STYLES[styleNo = 1 - styleNo]),
  locate: () => locate(),
  new: () => { if (editing) { last.zone = null; show('players'); } else if (named()) overlay('create'); },
  editzone: () => { const g = S.game; overlay('place'); editing = placing = true; $('create-btn').textContent = 'Enregistrer la zone'; $('shape').value = g.shape; $('w').value = g.radius; $('h').value = g.h2; map.jumpTo({ center: [g.lng, g.lat] }); preview(); },
  save: async () => { const g = S.game; await rpc('configure', { g: gid, p_lat: g.lat, p_lng: g.lng, p_shape: g.shape, p_w: g.radius, p_h: g.h2, p_minutes: +val('sdur'), p_gps: +val('sgps'), p_slow: +val('sslow') }); localStorage['plan:' + gid] = JSON.stringify({ pick: val('spick'), n: +val('shunters') }); say('Réglages enregistrés.'); },
  cancel: () => show('map'),
  zone: () => { overlay('place'); placing = true; preview(); locate(preview); },
  create: async () => {
    if (editing) { const g = S.game, z = draft(); await rpc('configure', { g: gid, p_lat: z.lat, p_lng: z.lng, p_shape: z.shape, p_w: z.radius, p_h: z.h2, p_minutes: g.duration / 60, p_gps: g.gps_every, p_slow: g.slow }); last.zone = null; show('map'); $('sheet').hidden = false; return; }
    const z = draft(), pick = radio('pick'), minutes = +val('min');
    const g = await rpc('create_game', { p_name: '', p_mode: radio('mode'), p_minutes: minutes, p_max: +val('max'), p_lat: z.lat, p_lng: z.lng, p_radius: z.radius });
    await rpc('configure', { g, p_lat: z.lat, p_lng: z.lng, p_shape: z.shape, p_w: z.radius, p_h: z.h2, p_minutes: minutes, p_gps: +val('gps'), p_slow: +val('slow') });
    if (pick === 'me') { const { data } = await db.auth.getSession(); await rpc('set_role', { g, p_uid: data.session.user.id, p_role: 'chasseur' }); }
    localStorage['plan:' + g] = JSON.stringify({ pick, n: +val('hunters') });
    enter(g);
  },
  join: async () => { if (named()) enter(await rpc('join_game', { p_code: val('code'), p_name: '' })); },
  start: () => { const p = JSON.parse(localStorage['plan:' + gid] || '{"pick":"random","n":1}'); return rpc('start_game', { g: gid, p_random: p.pick === 'random', p_hunters: p.n }); },
  role: d => rpc('set_role', { g: gid, p_uid: d.u, p_role: d.r === 'chasseur' ? 'fugitif' : 'chasseur' }),
  pause: () => rpc('pause_game', { g: gid }),
  end: () => rpc('end_game', { g: gid }),
  again: () => rpc('new_round', { g: gid }),
  leave: async () => { await rpc('leave_game', { g: gid }); home(); },
  elim: async () => { await rpc('eliminate', { g: gid, p_code: val('elimcode') }); $('elimcode').value = ''; say('Fugitif éliminé.'); },
  send: async () => { if (!val('text').trim()) return; await rpc('send', { g: gid, p: val('text') }); $('text').value = ''; until = Date.now() + S.game.slow * 1000; },
  report: async () => { await rpc('report', { g: gid, p_target: val('target'), p_reason: val('reason'), p_detail: val('detail') }); say('Signalement envoyé à l’hôte.'); },
  kick: d => rpc('kick', { g: gid, p: d.u }),
  handle: d => rpc('handle', { r: +d.u, act: d.r })
};
document.addEventListener('click', async e => {
  audio ||= new AudioContext();
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.t) { say(); show(b.dataset.t); return; }
  say(); b.disabled = true;
  try { await actions[b.dataset.a](b.dataset); if (gid && !['style', 'locate'].includes(b.dataset.a)) tick(); }
  finally { b.disabled = false; }
});

setInterval(() => {
  const b = document.querySelector('[data-a=send]'), n = Math.ceil((until - Date.now()) / 1000);
  if (n > 0) { b.disabled = true; b.textContent = `${n} s`; } else if (b.textContent !== 'Envoyer') { b.disabled = false; b.textContent = 'Envoyer'; }
}, 250);
const opts = (a, unit) => a.map(v => `<option value="${v}">${v} ${unit}</option>`).join('');
$('min').innerHTML = opts([15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180], 'min'); $('min').value = 30;
$('gps').innerHTML = opts([3, 5, 10, 15], 's'); $('gps').value = 5; $('slow').innerHTML = opts([5, 10, 15, 30], 's');
$('sdur').innerHTML = $('min').innerHTML; $('sgps').innerHTML = $('gps').innerHTML; $('sslow').innerHTML = $('slow').innerHTML;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
$('code').value = new URLSearchParams(location.search).get('code') || '';
async function start() {
  const { data } = await db.auth.getSession(), ok = !!data.session;
  $('auth').hidden = ok; $('app').hidden = !ok;
  if (!ok) return;
  await stats(); show('map');
  gid ? enter(gid) : locate();
}
start();
