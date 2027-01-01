// Comptes, réglages de zone, carte partagée, chat, signalements
let X = {}, layer, draft, sent = 0;
const val = id => $(id).value;
const opts = a => a.map(v => `<option value="${v}">${v}</option>`).join('');
const time = t => new Date(t).toLocaleTimeString('fr');
$('dur').innerHTML = $('min').innerHTML = opts([15,30,45,60,75,90,105,120,135,150,165,180]);
$('gps').innerHTML = opts([3,5,10,15]); $('slow').innerHTML = opts([5,10,15,30]);

function bounds(lat, lng, w, h) {
  const a = h / 111320, b = w / (111320 * Math.cos(lat * Math.PI / 180));
  return [[lat - a, lng - b], [lat + a, lng + b]];
}
function inZone(g) {
  if (g.shape === 'cercle') return map.distance([pos.latitude, pos.longitude], [g.lat, g.lng]) <= g.radius;
  return L.latLngBounds(bounds(g.lat, g.lng, g.radius, g.h2)).contains([pos.latitude, pos.longitude]);
}
function drawZone(g) {
  zone?.remove();
  zone = (g.shape === 'cercle' ? L.circle([g.lat, g.lng], { radius: g.radius })
    : L.rectangle(bounds(g.lat, g.lng, g.radius, g.h2))).addTo(map);
}

const baseRender = render;
render = function () {
  baseRender();
  const { game: g, me: m, players } = S, host = g.host === m.uid, lobby = g.status === 'lobby';
  $('settings').hidden = !host || g.status === 'ended';
  if (last.form !== g.id) {
    last.form = g.id; draft = null;
    $('shape').value = g.shape; $('w').value = g.radius; $('h').value = g.h2;
    $('dur').value = g.duration / 60; $('gps').value = g.gps_every; $('slow').value = g.slow;
    map?.on('click', e => { if (S.game.status === 'lobby' && S.game.host === S.me.uid) { draft = e.latlng; drawZone({ ...S.game, lat: draft.lat, lng: draft.lng, shape: val('shape'), radius: +val('w'), h2: +val(val('shape') === 'rectangle' ? 'h' : 'w') }); } });
  }
  html('mycode', X.code ? `Votre code secret : <strong>${X.code}</strong>` : '');
  const others = players.filter(p => !p.gone && p.uid !== m.uid);
  html('target', others.map(p => `<option value="${p.uid}">${esc(p.name)}</option>`).join(''));
  html('admin', !host ? '' : others.map(p => `<li>${esc(p.name)} ${(p.role === 'fugitif' && X.codes?.[p.uid]) || ''}<button data-a="kick" data-u="${p.uid}">Expulser</button></li>`).join('')
    + (g.status === 'playing' || g.status === 'paused' ? `<li>${btn('Terminer la partie', 'end')}</li>` : ''));
  html('chat', (X.chat || []).map(c => `<li><span>${time(c.at)} <b>${esc(c.name)}</b> ${esc(c.body)}</span></li>`).join(''));
  const reps = X.reports || [];
  html('reports', reps.map(r => `<li><span>${time(r.at)} ${esc(r.by)} signale ${esc(r.on)} : ${esc(r.reason)}. ${esc(r.detail || '')}</span>
    <span>${[['ignore','Ignorer'],['warn','Avertir'],['kick','Expulser']].map(([a, l]) => `<button data-a="handle" data-u="${r.id}" data-r="${a}">${l}</button>`).join('')}</span></li>`).join(''));
  if (reps.length > (last.reps || 0)) { alertUser(520); say('Nouveau signalement.'); }
  last.reps = reps.length;
  if (!map) return;
  layer ||= L.layerGroup().addTo(map); layer.clearLayers();
  for (const p of X.pos || []) {
    if (p.u === m.uid) continue;
    L.circleMarker([p.lat, p.lng], { color: p.r === 'chasseur' ? '#ff5470' : '#00ff41' })
      .bindTooltip(`${esc(p.n)}, il y a ${p.age} s${p.age > 30 ? ' (position perdue)' : ''}`).addTo(layer);
  }
};

$('game').addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a, g = gid;
  if (a === 'elim') { await rpc('eliminate', { g, p_code: val('elimcode') }); $('elimcode').value = ''; say('Fugitif éliminé.'); }
  if (a === 'save') await rpc('configure', { g, p_lat: draft?.lat ?? S.game.lat, p_lng: draft?.lng ?? S.game.lng, p_shape: val('shape'), p_w: +val('w'), p_h: +val('h'), p_minutes: +val('dur'), p_gps: +val('gps'), p_slow: +val('slow') });
  if (a === 'send' && val('text').trim()) { await rpc('send', { g, p: val('text') }); $('text').value = '';
    let n = S.game.slow; b.disabled = true;
    const t = setInterval(() => { b.textContent = --n > 0 ? `Attendez ${n} s` : 'Envoyer'; if (n <= 0) { b.disabled = false; clearInterval(t); } }, 1000); }
  if (a === 'report') { await rpc('report', { g, p_target: val('target'), p_reason: val('reason'), p_detail: val('detail') }); say('Signalement envoyé à l’hôte.'); }
  if (a === 'kick' && b.closest('#admin')) await rpc('kick', { g, p: b.dataset.u });
  if (a === 'handle') await rpc('handle', { r: +b.dataset.u, act: b.dataset.r });
  if (a === 'end') await rpc('end_game', { g });
});

stats = async function () {
  const { games: h, name } = await rpc('my_stats');
  if (name) $('name').value = name;
  $('stats').innerHTML = `<p>${h.length} partie(s), ${h.filter(x => x.won).length} victoire(s), ${h.reduce((a, x) => a + x.captures, 0)} capture(s)</p>
    <ul>${h.slice(0, 10).map(x => `<li>${new Date(x.at).toLocaleDateString('fr')}, ${x.role}, ${x.won ? 'gagné' : 'perdu'}</li>`).join('')}</ul>`;
};
async function start() {
  const { data } = await db.auth.getSession(), ok = !!data.session;
  $('auth').hidden = ok; $('home').hidden = !ok;
  if (!ok) return;
  await stats();
  if (gid) enter(gid);
}
const credentials = () => ({ email: val('email'), password: val('password') });
const auth = async call => { const { error } = await call; if (error) return say(error.message); await start(); };
$('login').onclick = () => auth(db.auth.signInWithPassword(credentials()));
$('signup').onclick = async () => { await auth(db.auth.signUp(credentials())); say('Si un e-mail de confirmation arrive, validez-le puis connectez-vous.'); };
$('google').onclick = () => auth(db.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.href } }));
$('logout').onclick = async () => { await db.auth.signOut(); location.reload(); };
$('setname').onclick = async () => { await rpc('set_username', { p: val('name') }); say('Nom enregistré.'); };
$('code').value = new URLSearchParams(location.search).get('code') || '';
start();
