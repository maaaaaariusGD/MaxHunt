const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let gid = localStorage.gid, S, pos, watch, timer, map, me, zone, audio, lock, last = {};
const say = t => $('msg').textContent = t || '';

async function rpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) { say(error.message); throw error; }
  return data;
}
function alertUser(freq = 660) {
  if (!$('sound').checked) return;
  navigator.vibrate?.(300);
  if (!audio) return;
  const o = audio.createOscillator(); o.frequency.value = freq;
  o.connect(audio.destination); o.start(); o.stop(audio.currentTime + .25);
}
document.addEventListener('click', () => audio ||= new AudioContext());

function gpsOn() {
  if (watch != null) return;
  watch = navigator.geolocation.watchPosition(p => pos = p.coords,
    () => say('Localisation refusée ou indisponible : autorisez-la dans le navigateur.'), { enableHighAccuracy: true });
  navigator.wakeLock?.request('screen').then(l => lock = l).catch(() => {});
}
function gpsOff() {
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = pos = null; lock?.release(); lock = null;
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && watch != null) navigator.wakeLock?.request('screen').then(l => lock = l).catch(() => {});
  if (!document.hidden && gid) tick();
});
function enter(id) {
  gid = localStorage.gid = id; last = {};
  $('home').hidden = true; $('game').hidden = false; say(); tick();
}
function home() {
  clearTimeout(timer); gpsOff(); delete localStorage.gid; gid = null;
  document.body.className = ''; $('home').hidden = false; $('game').hidden = true; stats();
}
async function tick() {
  clearTimeout(timer);
  const id = gid; if (!id) return;
  try {
    const playing = S?.game.id === id && S.game.status === 'playing';
    if (playing && pos && Date.now() - sent >= S.game.gps_every * 1000 - 500) { sent = Date.now(); await rpc('ping', { g: id, p_lat: pos.latitude, p_lng: pos.longitude }); }
    X = await rpc('extra', { g: id });
    const s = await rpc('state', { g: id });
    if (id !== gid) return;
    S = s; render();
  } catch (e) { if (e.message === 'Accès refusé') return home(); }
  timer = setTimeout(tick, 3000);
}

const btn = (label, action, alt) => `<button class="${alt ? 'alt' : ''}" data-a="${action}">${label}</button>`;
function html(id, value) { if (last[id] !== value) $(id).innerHTML = last[id] = value; }

function render() {
  const { game: g, me: m, players, near } = S;
  const host = g.host === m.uid, active = players.filter(p => !p.gone);
  const live = g.status === 'playing' && (m.role === 'chasseur' || !m.caught_at) && !m.elim;
  live ? gpsOn() : gpsOff();
  document.body.className = g.status === 'lobby' ? '' : m.role;
  let top = '', panel = '', actions = '';
  const row = (p, extra) => `<li><span>${esc(p.name)}</span><span>${extra}</span></li>`;

  if (g.status === 'lobby') {
    top = `Code d’invitation<strong>${g.code}</strong>${g.mode}, ${g.duration / 60} min, zone de ${g.radius} m`;
    panel = `<ul>${active.map(p => row(p, host
      ? `<button class="alt" data-a="role" data-u="${p.uid}" data-r="${p.role}">${p.role}</button>` : p.role)).join('')}</ul>`;
    if (host) actions = `<label>Nombre de chasseurs (tirage au sort)<input id="hunters" type="number" value="1" min="1"></label>`
      + btn('Lancer avec rôles au hasard', 'random') + btn('Lancer avec les rôles affichés', 'manual', 1);
  } else if (g.status === 'ended') {
    const len = (new Date(g.ended_at) - new Date(g.started_at)) / 1000;
    top = `Victoire des ${g.winner}<strong>${clock(len)}</strong>${S.history.length} capture(s)`;
    panel = `<ul>${players.map(p => row(p, `${p.start_role}, ${p.start_role === 'fugitif' ? (p.caught_at ? 'trouvé' : 'en vie') + ', ' : ''}${p.captures} capture(s)`
        + (p.start_role === 'fugitif' ? `, survie ${clock(p.caught_at ? (new Date(p.caught_at) - new Date(g.started_at)) / 1000 : len)}` : ''))).join('')}</ul>
      <h2>Historique</h2><ul>${S.history.map(c => `<li>${clock(c.s)} : ${esc(c.h)} a capturé ${esc(c.t)}</li>`).join('')}</ul>`;
    if (host) actions = btn('Rejouer avec le même groupe', 'again');
  } else {
    const status = m.caught_at && m.role === 'fugitif' ? 'capturé' : 'en jeu';
    top = `${m.role === 'chasseur' ? 'Chasseur' : 'Fugitif'}, ${status}<strong>${clock(S.left)}</strong>`;
    if (g.status === 'paused') top += 'Pause de sécurité : arrêtez-vous. Localisation coupée.';
    panel = `<ul>${active.map(p => row(p, `${p.caught_at ? 'capturé' : p.role}${p.out_zone ? ' ⚠ hors zone' : ''}${p.role === 'chasseur' ? `, ${p.captures} trouvé(s)` : ''}`)).join('')}</ul>`;
    if (m.role === 'chasseur' && g.status === 'playing' && !m.elim) actions = '<input id="elimcode" inputmode="numeric" maxlength="4" placeholder="Code à 4 chiffres">' + btn('Valider le code', 'elim');
    if (g.status === 'playing') actions += btn('Pause de sécurité', 'pause', 1);
    else if (host) actions += btn('Reprendre la partie', 'pause');
  }
  html('top', top); html('panel', panel);
  if (last.key !== actions) $('actions').innerHTML = (last.key = actions) + '<button class="alt" data-a="leave">Quitter la partie</button>';

  // QR code du lien d'invitation
  const qr = g.status === 'lobby' ? g.code : '';
  if (last.qr !== qr) {
    $('qr').innerHTML = ''; last.qr = qr;
    if (qr) new QRCode($('qr'), { text: `${location.origin}${location.pathname}?code=${qr}`, width: 160, height: 160 });
  }
  $('radar').hidden = !live;
  $('near').textContent = { proche: 'Très proche', moyen: 'À proximité', loin: 'Loin' }[near] || 'Aucun signal';
  if (near === 'proche' && last.near !== 'proche') alertUser(880);
  last.near = near;
  if (S.ask && last.ask !== S.ask) alertUser(440);
  last.ask = S.ask;

  $('map').hidden = g.status === 'ended';
  if ($('map').hidden) return;
  if (!map) {
    map = L.map('map');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(map);
  }
  const zk = [g.id, g.lat, g.lng, g.shape, g.radius, g.h2].join();
  if (last.zone !== zk) { map.invalidateSize(); map.setView([g.lat, g.lng], 16); drawZone(g); last.zone = zk; }
  me?.remove();
  if (pos) {
    me = L.circleMarker([pos.latitude, pos.longitude]).addTo(map);
    const out = g.status === 'playing' && !inZone(g);
    if (out && !last.out) alertUser(220);
    if (out) { last.since ||= Date.now(); say(`Hors zone : élimination dans ${Math.max(0, 60 - Math.round((Date.now() - last.since) / 1000))} s.`); }
    else if (last.out) { say(); last.since = 0; }
    last.out = out;
  }
}

function stats() {
  const h = JSON.parse(localStorage.history || '[]');
  $('stats').innerHTML = `<p>${h.length} partie(s), ${h.filter(x => x.won).length} victoire(s), ${h.reduce((a, x) => a + x.captures, 0)} capture(s)</p>
    <ul>${h.slice(0, 5).map(x => `<li>${x.date}, ${x.role}, ${x.won ? 'gagné' : 'perdu'}</li>`).join('')}</ul>`;
}
const pseudo = () => '';

$('create').onclick = () => {
  const p_name = pseudo(); say('Recherche de votre position…');
  navigator.geolocation.getCurrentPosition(async ({ coords }) => enter(await rpc('create_game', {
    p_name, p_mode: $('mode').value, p_minutes: +$('min').value, p_max: +$('max').value,
    p_lat: coords.latitude, p_lng: coords.longitude, p_radius: +$('radius').value })),
    () => say('La localisation est nécessaire pour placer la zone.'), { enableHighAccuracy: true });
};
$('join').onclick = async () => enter(await rpc('join_game', { p_code: $('code').value, p_name: pseudo() }));

$('game').onclick = async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a, g = gid;
  say();
  if (a === 'leave') { gpsOff(); await rpc('leave_game', { g }); return home(); }
  if (a === 'role') await rpc('set_role', { g, p_uid: b.dataset.u, p_role: b.dataset.r === 'chasseur' ? 'fugitif' : 'chasseur' });
  if (a === 'random' || a === 'manual') await rpc('start_game', { g, p_random: a === 'random', p_hunters: +$('hunters').value });
  if (a === 'pause') await rpc('pause_game', { g });
  if (a === 'capture') await rpc('propose_capture', { g });
  if (a === 'yes' || a === 'no') await rpc('answer_capture', { c: S.ask, ok: a === 'yes' });
  if (a === 'again') await rpc('new_round', { g });
  tick();
};

