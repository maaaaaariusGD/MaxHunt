// Avance, positions par intervalles, rétrécissement, chat d'équipe, confirmations, compte
const note = document.createElement('div'); note.id = 'notice'; note.hidden = true; document.body.append(note);
let flash = { until: 0 }, seenCaught, prevLeft, warned;
const toast = (text, freq) => { flash = { text, until: Date.now() + 6000 }; note.textContent = text; note.hidden = false; alertUser(freq); };
const scale = (g, f) => ({ ...g, radius: g.radius * f, h2: g.h2 * f });
function nextZone(z) {
  const data = { type: 'Feature', geometry: { type: 'Polygon', coordinates: z ? [ring(z)] : [] } };
  try {
    if (map.getSource('next')) return map.getSource('next').setData(data);
    map.addSource('next', { type: 'geojson', data });
    map.addLayer({ id: 'nl', type: 'line', source: 'next', paint: { 'line-color': '#ffd23f', 'line-width': 3, 'line-dasharray': [2, 2] } });
  } catch (e) { /* style pas encore prêt */ }
}
const baseRender = render;
render = function () {
  const g = S.game, playing = g.status === 'playing';
  g.r0 ??= g.radius; g.h0 ??= g.h2;
  const full = { ...g, radius: g.r0, h2: g.h0 }, elapsed = g.duration - S.left;
  const steps = g.shrink && (playing || g.status === 'paused') ? [[g.duration * .5, .75], [g.duration * .75, .5625]] : [];
  const f = steps.filter(s => elapsed >= s[0]).pop()?.[1] ?? 1;
  g.radius = full.radius * f; g.h2 = full.h2 * f;
  baseRender();
  const next = steps.find(s => elapsed < s[0] && s[0] - elapsed <= 180), zone2 = next && scale(full, next[1]);
  nextZone(zone2);
  let text = '';
  if (playing && elapsed < g.head) text = S.me.role === 'chasseur' ? `Fugitifs masqués encore ${clock(g.head - elapsed)}` : `Avance : cache-toi, ${clock(g.head - elapsed)}`;
  if (next) {
    text = `La zone rétrécit dans ${clock(next[0] - elapsed)} (cercle jaune)`;
    if (pos && !inZone(zone2)) text += '. Tu es dehors : rapproche-toi !';
    if (warned !== g.id + g.started_at + next[1]) { warned = g.id + g.started_at + next[1]; toast(text, 520); }
  }
  const caught = S.players.filter(p => p.caught_at).map(p => p.uid);
  if (playing && seenCaught) S.players.filter(p => p.caught_at && !seenCaught.includes(p.uid)).forEach(p => toast(`${p.name} a été trouvé ou éliminé`, 700));
  seenCaught = caught;
  if (playing && prevLeft > 300 && S.left <= 300) toast('Plus que 5 minutes !', 900);
  prevLeft = S.left;
  if (Date.now() > flash.until) { note.textContent = text; note.hidden = !text; }
  $('invite').hidden = g.status !== 'lobby';
  if (last.opt !== g.id + g.status) { last.opt = g.id + g.status; $('shead').value = g.head; $('sreveal').value = g.reveal; $('sshrink').checked = g.shrink; }
};
const times = list => list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
$('head').innerHTML = $('shead').innerHTML = times([[0,'Aucune'],[60,'1 min'],[120,'2 min'],[180,'3 min'],[300,'5 min']]);
$('reveal').innerHTML = $('sreveal').innerHTML = times([[0,'En direct'],[30,'Toutes les 30 s'],[60,'Toutes les 1 min'],[120,'Toutes les 2 min'],[300,'Toutes les 5 min']]);

const opt = (g, p) => rpc('options', { g, p_head: +val(p + 'head'), p_reveal: +val(p + 'reveal'), p_shrink: $(p + 'shrink').checked });
const { create, save, end, leave, kick, handle } = actions;
actions.create = async d => { const fresh = !editing; await create(d); if (fresh && gid) await opt(gid, ''); };
actions.save = async d => { await save(d); if (S.game.status === 'lobby') await opt(gid, 's'); };
actions.end = d => confirm('Terminer la partie pour tout le monde ?') && end(d);
actions.leave = d => confirm('Quitter la partie ?') && leave(d);
actions.kick = d => confirm('Expulser ce joueur ?') && kick(d);
actions.handle = d => (d.r !== 'kick' || confirm('Expulser ce joueur ?')) && handle(d);
actions.send = async () => { if (!val('text').trim()) return; await rpc('send2', { g: gid, p: val('text'), p_team: val('chan') === 'team' }); $('text').value = ''; until = Date.now() + S.game.slow * 1000; };
actions.invite = async () => {
  const url = `${location.origin}${location.pathname}?code=${S.game.code}`;
  if (navigator.share) return navigator.share({ title: 'MaxHunt', text: 'Rejoins ma partie', url }).catch(() => {});
  await navigator.clipboard.writeText(url); say('Lien copié.');
};
actions.forgot = async () => {
  if (!val('email')) return say('Écris d’abord ton e-mail.');
  const { error } = await db.auth.resetPasswordForEmail(val('email'), { redirectTo: location.origin + location.pathname });
  say(error ? error.message : 'E-mail envoyé. Regarde aussi tes spams.');
};
actions.wipe = async () => {
  if (!confirm('Supprimer définitivement ton compte et ton historique ?')) return;
  await rpc('delete_me'); await db.auth.signOut(); localStorage.clear(); location.reload();
};
db.auth.onAuthStateChange?.(async event => {
  if (event !== 'PASSWORD_RECOVERY') return;
  const password = prompt('Nouveau mot de passe (6 caractères minimum)');
  if (password) { const { error } = await db.auth.updateUser({ password }); alert(error ? error.message : 'Mot de passe changé.'); }
});
