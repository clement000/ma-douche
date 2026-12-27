import * as M from './model.js';
import * as native from './native.js';
import { readShowers, syncLeds } from './sync.js';
import { parseLeds, validLitres } from './protocol.js';

const $ = (id) => document.getElementById(id);
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const BAR_H = 194, BASE = 306; // hauteur utile des barres, et position du zéro dans #chart
const dec = (x, n) => x.toFixed(n).replace('.', ',');
const orDash = (f) => (x) => (x === null ? '–' : f(x));
const MODES = {
  v: { tab: 'Volume', unit: 'L', name: 'Volume', color: '#1f6fd6', fmt: orDash((x) => `${Math.round(x)} L`), min: 30 },
  d: { tab: 'Durée', unit: 'min', name: 'Durée', color: '#0f766e', fmt: orDash(duration), min: 6 },
  t: { tab: 'Temp.', unit: '°C', name: 'Température moyenne', color: '#c2410c', fmt: orDash((x) => `${dec(x, 1)} °C`), min: 45 },
  e: { tab: 'Énergie', unit: 'kWh', name: 'Énergie', color: '#6d3fc4', fmt: orDash((x) => `${dec(x, 1)} kWh`), min: 0.9 },
  c: { tab: 'Énergie', unit: '€', name: 'Coût', color: '#6d3fc4', fmt: orDash((x) => `${dec(x, 2)} €`), min: 0.03 },
};
function duration(min) {
  const s = Math.round(min * 60), m = Math.round(min);
  if (s < 60) return `${s} s`;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
const ERRORS = {
  timeout: 'Pommeau introuvable. Fais couler l’eau et approche le téléphone.',
  lost: 'Liaison perdue. Laisse couler l’eau et réessaie.',
  other: 'C’est un autre pommeau qui a répondu.',
  permission: 'Autorise l’accès aux appareils à proximité, puis réessaie.',
  bluetooth: 'Active le Bluetooth, puis réessaie.',
  location: 'Active la localisation : cette version d’Android l’exige pour le Bluetooth.',
  unsupported: 'Ce téléphone ne gère pas le Bluetooth basse consommation.',
  refused: 'Le pommeau n’a pas accepté ces réglages.',
  cancelled: '',
};

let state, damaged = false;
let sel = null; // { type: 'period', i } | { type: 'stay', id } | { type: 'shower', key }
let edit = null; // { id, name, from, to } : positions des périodes
let settings = false, syncing = null, message = '', confirmImport = null;
let leds = null; // menu des couleurs ouvert : les 4 valeurs saisies, en texte

const head = () => state.heads[state.current];
const persist = () => native.save(JSON.stringify(state));
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const countOf = (list) => plural(M.real(list).length, 'douche');
const day = (t) => {
  const d = new Date(t), old = new Date().getFullYear() !== d.getFullYear();
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(old && { year: '2-digit' }) });
};
const hour = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// --- Affichage -------------------------------------------------------------
function context() {
  const periods = M.view(head(), state.settings), ranges = head() ? M.stayRanges(head()) : [];
  const id = state.settings.mode === 'e' && state.settings.euro ? 'c' : state.settings.mode;
  const all = ['v', 'd', 't', id === 'c' ? 'c' : 'e']; // en euros seulement dans l'onglet Énergie
  // L'heure n'est utile que si deux synchros ont eu lieu le même jour.
  const days = periods.flatMap((p) => [p.at, p.since]).filter(Boolean).map((t) => `${day(t)}|${t}`);
  const twice = new Set([...new Set(days)].map((x) => x.split('|')[0]).filter((d, i, a) => a.indexOf(d) !== i));
  const date = (t) => day(t) + (twice.has(day(t)) ? ` ${hour(t)}` : '');
  const list = (a, b) => periods.slice(a, b + 1).flatMap((p) => p.showers);
  const span = (a, b) => (periods[a].since ? `du ${date(periods[a].since)} au ${date(periods[b].at)}` : `jusqu’au ${date(periods[b].at)}`);
  return { periods, ranges, id, mode: MODES[id], all, date, list, span };
}

function render({ keepTools = false } = {}) {
  const c = context(), blank = !c.periods.length;
  document.body.classList.toggle('blank', blank);
  document.body.style.setProperty('--c', c.mode.color);
  renderHeader();
  $('modes').innerHTML = ['v', 'd', 't', 'e'].map((k) => `<button data-a="mode" data-v="${k}" aria-pressed="${k === state.settings.mode}">${MODES[k].tab}</button>`).join('');
  if (!keepTools) renderTools(c);
  renderChart(c, blank);
  renderPanel(c, blank);
}
function renderHeader() {
  const last = head()?.lastSync;
  $('sync').textContent = syncing ? 'Annuler' : 'Synchroniser';
  $('status').textContent = syncing?.text || message || (last ? `Synchro ${day(last) === day(Date.now()) ? 'aujourd’hui' : `le ${day(last)}`} à ${hour(last)}` : 'Aucune synchro');
}
function renderTools(c) {
  if (edit) $('tools').textContent = 'Touche les périodes voisines pour les ajouter ou les retirer.';
  else if (state.settings.mode !== 'e') $('tools').textContent = 'Trait vertical : une synchro. Barre grise : moins de 5 L.';
  else {
    const unit = (name, v) => `<button data-a="unit" data-v="${v}" aria-pressed="${state.settings.euro === !!v}">${name}</button>`;
    $('tools').innerHTML = `<div class="units"><div class="switch" role="group" aria-label="Unité">${unit('kWh', '')}${unit('€', '1')}</div>${state.settings.euro
      ? `<div class="price"><label for="price">Prix du kWh</label><input id="price" inputmode="decimal" value="${esc(String(state.settings.price).replace('.', ','))}"><span>€</span></div>` : ''}</div>`;
  }
}

function scopeOf(c) {
  if (edit) return c.list(edit.from, edit.to);
  if (sel?.type === 'shower') return c.list(0, c.periods.length - 1).filter((s) => s.key === sel.key);
  if (sel?.type === 'stay') { const s = c.ranges.find((x) => x.id === sel.id); return c.list(s.from, s.to); }
  return sel ? c.list(sel.i, sel.i) : [];
}
const PEN = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 15l.8-3.6L12.2 3l2.8 2.8-8.4 8.4zM10.4 4.8l2.8 2.8"/></svg>';

function renderChart(c, blank) {
  if (blank) {
    $('grid').innerHTML = '';
    $('scroll').innerHTML = `<div class="empty"><h2>Première synchro</h2>Fais couler l’eau dans la douche, garde le téléphone à côté et touche « Synchroniser ». L’app relira les douches gardées en mémoire par le pommeau.</div>`;
    return;
  }
  const { periods, ranges, id: k, mode: m } = c, scope = new Set(scopeOf(c).map((s) => s.key));
  const step = M.axisStep(Math.max(m.min, ...M.values(c.list(0, periods.length - 1), k)));
  $('grid').innerHTML = [0, 1, 2, 3].map((i) => {
    const top = BASE - (i / 3) * BAR_H, v = i * step;
    return `<div style="top:${top}px"></div><span style="top:${top}px">${k === 'c' ? dec(v, 2) : String(+v.toFixed(2)).replace('.', ',')}</span>`;
  }).join('') + `<b style="top:${BASE - BAR_H - 24}px">${m.unit}</b>`;

  const named = ranges.filter((s) => s.id !== edit?.id), bands = [];
  for (let i = 0; i < periods.length; i++) {
    const stay = named.find((s) => s.from === i);
    bands.push({ stay, from: i, to: stay ? stay.to : i });
    if (stay) i = stay.to;
  }
  $('scroll').innerHTML = bands.map(({ stay, from, to }) => {
    const picked = !!edit && !stay && edit.from <= from && from <= edit.to;
    const can = !!edit && !stay && M.canToggle(edit, ranges, from, periods.length);
    const locked = edit && !can ? 'disabled' : '';
    const cls = picked ? 'on' : stay ? (edit ? '' : `named${sel?.type === 'stay' && sel.id === stay.id ? ' sel' : ''}`) : can ? 'add' : '';
    const label = stay ? esc(stay.name) : picked ? '✓ Incluse' : edit ? (can ? '+ Ajouter' : '') : '+ Nommer';
    const action = edit ? `data-a="toggle" data-v="${from}"` : stay ? `data-a="stay" data-v="${stay.id}"` : `data-a="new" data-v="${from}"`;
    return `<section class="band"><div class="name ${cls}"><button class="label" ${action} ${locked}><span>${label}</span></button>${stay && !edit
      ? `<button class="pen" data-a="edit" data-v="${stay.id}" aria-label="Modifier ${esc(stay.name)}">${PEN}</button>` : ''}</div><div class="periods">${periods.slice(from, to + 1).map((p) => {
      const on = edit ? picked : sel?.type === 'period' && sel.i === p.i;
      const pick = edit ? `data-a="toggle" data-v="${p.i}" ${locked}` : `data-a="period" data-v="${p.i}"`;
      return `<div class="period${on ? ' on' : ''}${stay ? ' named' : ''}"><button class="date" ${pick} aria-label="Période lue le ${esc(c.date(p.at))}, ${esc(countOf(p.showers))}"><b>${esc(c.date(p.at))}</b><span>${countOf(p.showers)}</span></button><div class="bars">${p.showers.map((s) => {
        const h = Math.max(2, ((s[k] ?? 0) / (step * 3)) * BAR_H), inside = scope.has(s.key);
        const color = s.v < M.MIN_LITRES ? (inside ? '#8a96a8' : '#cdd4de') : inside ? m.color : `color-mix(in srgb, ${m.color} 35%, white)`;
        return `<button ${edit ? pick : `data-a="shower" data-v="${esc(s.key)}"`} data-key="${esc(s.key)}" aria-label="Douche n° ${s.n}, ${m.fmt(s[k])}"><i style="height:${h.toFixed(1)}px;background:${color}"></i></button>`;
      }).join('')}</div></div>`;
    }).join('')}</div></section>`;
  }).join('');
}

function renderPanel(c, blank) {
  $('panel').innerHTML = settings ? (leds ? ledsPanel() : settingsPanel()) : edit ? editPanel(c) : blank || !sel ? '' : sel.type === 'shower' ? showerPanel(c) : periodPanel(c);
}
const stat = (name, value, note) => `<div>${name}<b>${value}</b>${note}</div>`;
const energyNote = () => (state.settings.mode === 'e' ? `<p class="note">Estimation pour une eau froide à ${dec(state.settings.cold, state.settings.cold % 1 ? 1 : 0)} °C, hors pertes du chauffe-eau.</p>` : '');

function periodPanel(c) {
  const stay = sel.type === 'stay' ? c.ranges.find((s) => s.id === sel.id) : M.stayAt(c.ranges, sel.i);
  const whole = sel.type === 'stay', a = whole ? stay.from : sel.i, b = whole ? stay.to : sel.i, list = c.list(a, b);
  const temps = M.values(M.real(list), 't'), t = MODES.t.fmt;
  const partial = c.periods.slice(a, b + 1).some((p) => p.partial);
  return `<h2>${whole ? esc(stay.name) : countOf(list)}</h2><div class="sub">${whole ? `${countOf(list)} · ` : stay ? `${esc(stay.name)} · ` : ''}${esc(c.span(a, b))}</div>
    <div class="stats">${c.all.map((k) => (k === 't'
      ? stat(MODES.t.name, t(M.mean(list, 't')), temps.length ? `de ${t(Math.min(...temps))} à ${t(Math.max(...temps))}` : '')
      : stat(MODES[k].name, MODES[k].fmt(M.sum(list, k)), `${MODES[k].fmt(M.mean(list, k))} par douche`))).join('')}</div>${energyNote()}
    ${partial ? '<p class="note">Lecture interrompue : synchronise à nouveau pour récupérer la suite.</p>' : ''}`;
}
function showerPanel(c) {
  const list = c.list(0, c.periods.length - 1), at = list.findIndex((s) => s.key === sel.key), s = list[at];
  const p = c.periods.find((x) => x.showers.includes(s)), stay = M.stayAt(c.ranges, p.i), small = s.v < M.MIN_LITRES;
  const arrow = (i, label, d) => `<button class="round" data-a="shower" data-v="${esc(list[i]?.key ?? '')}" ${list[i] ? '' : 'disabled'} aria-label="${label}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg></button>`;
  const when = p.since ? `prise entre le ${c.date(p.since)} et le ${c.date(p.at)}` : `prise avant le ${c.date(p.at)}`;
  return `<div class="row"><h2>${small ? `N° ${s.n}, moins de 5 L` : `Douche n° ${s.n}`}</h2>${arrow(at - 1, 'Douche précédente', 'M11 3 5 9l6 6')}${arrow(at + 1, 'Douche suivante', 'm7 3 6 6-6 6')}</div>
    <div class="sub">${small ? 'Test ou ménage : compte dans les totaux, pas dans les moyennes.' : esc((stay ? `${stay.name} · ` : '') + when)}</div>
    <div class="stats">${c.all.map((k) => stat(MODES[k].name, MODES[k].fmt(s[k]), `moy. période : ${MODES[k].fmt(M.mean(p.showers, k))}`)).join('')}</div>${energyNote()}`;
}
function editPanel(c) {
  return `<h2>${edit.id ? 'Modifier le séjour' : 'Nommer un séjour'}</h2><div class="sub">${plural(edit.to - edit.from + 1, 'période')} · ${countOf(c.list(edit.from, edit.to))} · ${esc(c.span(edit.from, edit.to))}</div>
    <label for="name">Nom du séjour</label><input id="name" maxlength="40" autocomplete="off" placeholder="Noël, amis à la maison…" value="${esc(edit.name)}">
    <div class="actions">${['En famille', 'Amis', 'Location'].map((n) => `<button class="light" data-a="idea" data-v="${n}">${n}</button>`).join('')}</div>
    <div class="actions"><button class="light" data-a="cancel">Annuler</button><button id="save" class="dark grow" data-a="save" ${edit.name.trim() ? '' : 'disabled'}>Enregistrer</button></div>
    ${edit.id ? '<button class="danger" data-a="unname">Retirer ce nom</button>' : ''}`;
}
function settingsPanel() {
  const ids = Object.keys(state.heads), h = head();
  const heads = ids.length > 1 ? `<div class="field"><label for="head">Pommeau affiché</label><select id="head">${ids.map((id, i) => `<option value="${esc(id)}" ${id === state.current ? 'selected' : ''}>Pommeau ${i + 1}</option>`).join('')}</select></div>` : '';
  const backup = confirmImport
    ? `<p>Remplacer toutes les données de ce téléphone par celles du fichier ?</p><div class="actions"><button class="light" data-a="import-no">Annuler</button><button class="dark grow" data-a="import-yes">Remplacer</button></div>`
    : `<div class="actions"><button class="light" data-a="export">Exporter mes données</button><button class="light" data-a="import">Importer</button></div>`;
  return `<div class="row"><h2>Réglages</h2><button class="light" data-a="settings">Fermer</button></div>
    <div class="field"><label for="cold">Température de l’eau froide</label><input id="cold" inputmode="decimal" value="${esc(String(state.settings.cold).replace('.', ','))}"><span>°C</span></div><p class="note under">L’eau froide coûte 0 kWh à chauffer.</p>${h ? '<div class="actions"><button class="light" data-a="leds">Couleurs du pommeau</button></div>' : ''}${heads}${backup}
    <p class="note">Tout reste sur ce téléphone. L’eau que tu fais couler pour synchroniser apparaîtra à la synchro suivante.</p>
    <p class="note">Version ${esc(native.version())}${h ? ` · pommeau v${esc(h.hardware ?? '?')}, firmware ${esc(h.firmware ?? '?')}` : ''}</p>`;
}

const NAMES = [[20, 'Rouge'], [45, 'Orange'], [70, 'Jaune'], [165, 'Vert'], [195, 'Turquoise'], [255, 'Bleu'], [345, 'Violet'], [361, 'Rouge']];
function colorName([r, g, b]) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!max) return 'Éteint';
  if (d < 40) return 'Blanc';
  const hue = (60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
  return NAMES.find(([limit]) => hue < limit)[1];
}
const ledLitres = () => leds.map((x) => (/^\d+$/.test(x.trim()) ? Number(x) : NaN));
const ledHint = () => (validLitres(ledLitres()) ? `Au-delà de ${ledLitres()[3]} L, la dernière couleur clignote.` : 'Il faut des nombres entiers de 1 à 100, chacun plus grand que le précédent.');
function ledsPanel() {
  const known = head()?.leds && parseLeds(head().leds);
  const top = `<div class="row"><h2>Couleurs du pommeau</h2><button class="light" data-a="leds">Retour</button></div>`;
  if (!known) return `${top}<p class="note">L’app doit d’abord lire les réglages actuels. Fais couler l’eau, puis touche le bouton.</p><div class="actions"><button class="dark grow" data-a="leds-read">Lire les réglages</button></div>`;
  return `${top}${known.map(({ rgb }, i) => `<div class="field"><i class="led" style="background:rgb(${rgb.join(',')})"></i><label for="led${i}">${colorName(rgb)} jusqu’à</label><input id="led${i}" data-led="${i}" inputmode="numeric" maxlength="3" value="${esc(leds[i])}"><span>L</span></div>`).join('')}
    <p class="note" id="led-hint">${ledHint()}</p>
    <div class="actions"><button id="led-send" class="dark grow" data-a="leds-send" ${validLitres(ledLitres()) ? '' : 'disabled'}>Envoyer au pommeau</button></div>
    <p class="note">L’eau doit couler pendant l’envoi. Ces réglages sont gardés dans le pommeau, pour tout le monde.</p>`;
}

const toEnd = () => { $('scroll').scrollLeft = $('scroll').scrollWidth; };
function reveal(key) {
  const bar = [...$('scroll').querySelectorAll('[data-key]')].find((b) => b.dataset.key === key);
  const b = bar.getBoundingClientRect(), v = $('scroll').getBoundingClientRect();
  if (b.left < v.left) $('scroll').scrollLeft -= v.left - b.left + 40;
  if (b.right > v.right) $('scroll').scrollLeft += b.right - v.right + 40;
}
const selectLast = () => { const n = head()?.periods.length; sel = n ? { type: 'period', i: n - 1 } : null; };

// --- Actions ---------------------------------------------------------------
/** Lance un échange avec le pommeau ; un second appui sur le bouton du haut l'annule. */
async function exchange(work, after = () => {}) {
  const run = (syncing = { cancelled: false, text: 'Fais couler l’eau, je cherche le pommeau…' });
  message = '';
  render();
  native.keepScreenOn(true);
  try {
    message = await work({
      cancelled: () => run.cancelled,
      onStep: ({ step, done, total }) => {
        if (run.cancelled) return;
        run.text = step === 'searching' ? 'Fais couler l’eau, je cherche le pommeau…' : step === 'reconnecting' ? 'Liaison perdue, je réessaie…' : step === 'writing' ? 'Envoi des réglages…' : total ? `Lecture des douches : ${done}/${total}` : 'Connecté…';
        renderHeader();
      },
    });
  } catch (e) {
    message = ERRORS[e.message] ?? `Erreur : ${e.message}`;
  } finally {
    native.keepScreenOn(false);
    syncing = null;
    render();
    after();
  }
}
const resetLeds = () => { leds = head()?.leds ? parseLeds(head().leds).map((l) => String(l.litres)) : ['', '', '', '']; };
const exchangeLeds = (litres) => exchange(async (options) => {
  const id = state.current, frame = await syncLeds(native.ble, id, litres, options);
  state.heads[id].leds = frame;
  persist();
  if (leds) resetLeds();
  return litres ? 'Couleurs enregistrées dans le pommeau.' : '';
});
async function startSync() {
  if (syncing) { syncing.cancelled = true; syncing.text = 'Arrêt…'; renderHeader(); native.ble.disconnect().catch(() => {}); return; }
  edit = null; settings = false; leds = null;
  await exchange(async (options) => {
    const result = await readShowers(native.ble, (id) => M.lastKnown(state, id), options);
    const n = M.applySync(state, result, Date.now());
    persist();
    selectLast();
    if (!result.complete) return 'Lecture interrompue, synchronise à nouveau.';
    return n ? `Synchro faite : ${n > 1 ? `${n} nouveaux passages` : '1 nouveau passage'}.` : 'Synchro faite : rien de nouveau.';
  }, toEnd);
}
const startEdit = (e) => { edit = e; settings = false; render(); };
const actions = {
  sync: startSync,
  settings() { settings = !settings; edit = null; confirmImport = null; leds = null; render(); },
  leds() { if (leds) leds = null; else resetLeds(); render(); },
  'leds-read': () => exchangeLeds(null),
  'leds-send'() { const l = ledLitres(); if (validLitres(l)) return exchangeLeds(l); },
  mode(v) { state.settings.mode = v; persist(); render(); },
  unit(v) { state.settings.euro = !!v; persist(); render(); },
  period(v) { settings = false; leds = null; sel = { type: 'period', i: +v }; render(); },
  stay(v) { settings = false; leds = null; sel = { type: 'stay', id: +v }; render(); },
  shower(v) { settings = false; leds = null; sel = { type: 'shower', key: v }; render(); reveal(v); },
  new(v) { sel = { type: 'period', i: +v }; startEdit({ id: null, name: '', from: +v, to: +v }); },
  edit(v) { startEdit({ ...M.stayRanges(head()).find((s) => s.id === +v) }); },
  toggle(v) { if (M.canToggle(edit, M.stayRanges(head()), +v, head().periods.length)) { edit = M.toggle(edit, +v); render(); } },
  idea(v) { edit.name = v; render(); },
  cancel() { edit = null; render(); },
  save() { if (!edit.name.trim()) return; sel = { type: 'stay', id: M.saveStay(head(), edit) }; edit = null; persist(); render(); },
  unname() { head().stays = head().stays.filter((s) => s.id !== edit.id); sel = { type: 'period', i: edit.to }; edit = null; persist(); render(); },
  async export() {
    const d = new Date(), name = `ma-douche-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    if (await native.exportFile(name, JSON.stringify(state, null, 1))) message = 'Données exportées.';
    renderHeader();
  },
  async import() {
    const text = await native.importFile();
    if (!text) return;
    try { confirmImport = M.checkState(JSON.parse(text)); } catch { message = 'Ce fichier ne vient pas de Ma douche.'; }
    render();
  },
  'import-no'() { confirmImport = null; render(); },
  'import-yes'() { state = confirmImport; confirmImport = null; settings = false; message = 'Données importées.'; persist(); selectLast(); render(); toEnd(); },
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  if (syncing && !['sync', 'mode', 'unit', 'period', 'stay', 'shower'].includes(b.dataset.a)) return;
  if (b.dataset.a !== 'sync' && !syncing) message = damaged ? message : '';
  try { await actions[b.dataset.a](b.dataset.v); } catch (err) { console.error(err); message = `Erreur : ${err.message}`; renderHeader(); }
});
const number = (text) => (text.trim() ? Number(text.replace(',', '.')) : NaN);
document.addEventListener('input', ({ target: t }) => {
  if (t.id === 'name') { edit.name = t.value; $('save').disabled = !t.value.trim(); }
  if (t.dataset.led) { leds[t.dataset.led] = t.value; $('led-hint').textContent = ledHint(); $('led-send').disabled = !validLitres(ledLitres()); }
  if (t.id === 'price') { const n = number(t.value); if (n > 0 && n < 100) { state.settings.price = n; persist(); render({ keepTools: true }); } }
  if (t.id === 'cold') { const n = number(t.value); if (n >= 0 && n <= 35) { state.settings.cold = n; persist(); renderChart(context(), !head()?.periods.length); } }
  if (t.id === 'head') { state.current = t.value; persist(); selectLast(); render(); toEnd(); }
});
// « OK » du clavier : le referme.
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
/** Bouton retour d'Android : true si l'app l'a utilisé. */
window.onBack = () => {
  if (leds) { leds = null; render(); return true; }
  if (edit || settings) { edit = null; settings = false; confirmImport = null; render(); return true; }
  return false;
};

const saved = native.load();
try { state = saved ? M.checkState(JSON.parse(saved)) : M.emptyState(); } catch (e) {
  // Kotlin garde une copie du fichier illisible avant la prochaine écriture.
  console.error(e); damaged = true; state = M.emptyState(); message = 'Données illisibles. Une copie a été gardée ; importe une sauvegarde.';
  window.Android.keepDamaged();
}
selectLast();
render();
toEnd();
