import * as M from './model.js';
import * as native from './native.js';
import { toCsv, readBackup } from './csv.js';
import { readShowers, syncConfig } from './sync.js';
import { parseLeds, validLitres, validPause } from './protocol.js';

const $ = (id) => document.getElementById(id);
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const dec = (x, n) => x.toFixed(n).replace('.', ',');
const orDash = (f) => (x) => (x === null ? '–' : f(x));
const MODES = {
  v: { tab: 'Volume', unit: 'L', name: 'Volume', title: 'Volume moyen', color: '#1f6fd6', fmt: orDash((x) => `${Math.round(x)} L`), min: 30 },
  d: { tab: 'Durée', unit: 'min', name: 'Durée', title: 'Durée moyenne', color: '#0f766e', fmt: orDash(duration), min: 6 },
  t: { tab: 'Temp.', unit: '°C', name: 'Température moyenne', title: 'Température moyenne', color: '#c2410c', fmt: orDash((x) => `${dec(x, 1)} °C`), min: 45 },
  e: { tab: 'Énergie', unit: 'kWh', name: 'Énergie', title: 'Énergie moyenne', color: '#6d3fc4', fmt: orDash((x) => `${dec(x, 1)} kWh`), min: 0.9 },
  c: { tab: '€', unit: '€', name: 'Coût total', title: 'Coût moyen', color: '#10233f', fmt: orDash((x) => `${dec(x, 2)} €`), min: 0.03 },
};
const WATER = MODES.v.color, HEAT = MODES.e.color; // les deux parts du coût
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
let page = null; // null (le graphe), 'settings', 'leds' (réglages du pommeau), 'people' ou 'compare'
let filter = 'all'; // 'all', 'none' (non attribuées) ou l'identifiant d'une personne
let sheet = null; // liste des personnes ouverte : { key } pour attribuer cette douche, {} pour filtrer
let newName = null; // nom en cours de saisie pour une nouvelle personne
let syncing = null, message = '', confirmImport = null;
let leds = null; // réglages du pommeau : les 4 volumes saisis, en texte
let pause = null; // et la pause maximale : [minutes, secondes], en texte

const head = () => state.heads[state.current];
const nameOf = (id) => state.people.find((p) => p.id === id)?.name ?? '';
const filterName = () => (filter === 'all' ? 'Tous' : filter === 'none' ? 'Non attribuées' : nameOf(filter));
/** Les couleurs viennent toujours de la dernière configuration lue du pommeau, jamais des douches. */
const headLeds = () => (head()?.leds ? parseLeds(head().leds) : null);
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
  const every = M.view(head(), state.settings), ranges = head() ? M.stayRanges(head()) : [];
  const shown = M.keep(edit ? 'all' : filter), periods = every.map((p) => ({ ...p, showers: p.showers.filter(shown) }));
  const id = state.settings.mode;
  // L'heure n'est utile que si deux synchros ont eu lieu le même jour.
  const days = periods.flatMap((p) => [p.at, p.since]).filter(Boolean).map((t) => `${day(t)}|${t}`);
  const twice = new Set([...new Set(days)].map((x) => x.split('|')[0]).filter((d, i, a) => a.indexOf(d) !== i));
  const date = (t) => day(t) + (twice.has(day(t)) ? ` ${hour(t)}` : '');
  const list = (a, b) => periods.slice(a, b + 1).flatMap((p) => p.showers);
  const span = (a, b) => (periods[a].since ? `du ${date(periods[a].since)} au ${date(periods[b].at)}` : `jusqu’au ${date(periods[b].at)}`);
  return { every, periods, ranges, id, mode: MODES[id], leds: headLeds(), date, list, span };
}

function render({ keepTools = false } = {}) {
  const c = context(), blank = !c.periods.length;
  document.body.classList.toggle('blank', blank);
  document.body.classList.toggle('full', !!page); // les autres pages remplacent le graphe
  document.body.classList.toggle('compare', page === 'compare');
  document.body.style.setProperty('--c', c.mode.color);
  renderHeader();
  $('modes').innerHTML = Object.keys(MODES).map((k) => `<button data-a="mode" data-v="${k}" aria-pressed="${k === state.settings.mode}">${MODES[k].tab}</button>`).join('');
  if (!keepTools) renderTools(c);
  renderChart(c, blank);
  renderPanel(c, blank);
}
function renderHeader() {
  const last = head()?.lastSync;
  $('sync').textContent = syncing ? 'Annuler' : 'Synchroniser';
  $('status').textContent = syncing?.text || message || (last ? `Synchro ${day(last) === day(Date.now()) ? 'aujourd’hui' : `le ${day(last)}`} à ${hour(last)}` : 'Aucune synchro');
}
const icon = (d, width = 1.8) => `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const PERSON = icon('<circle cx="10" cy="6.5" r="3.3"/><path d="M3.8 17c.5-3.6 3-5.4 6.2-5.4s5.7 1.8 6.2 5.4"/>'), RANKS = icon('<path d="M4 5h6M4 10h12M4 15h9"/>', 2.4);
const PLUS = icon('<path d="M10 4v12M4 10h12"/>', 2), CHECK = icon('<path d="m4 10.5 4 4 8-9"/>', 2.4), BIN = icon('<path d="M3.5 5.5h13M8 5.5v-2h4v2M5 5.5l.7 11h8.6l.7-11M8.5 8.5v5M11.5 8.5v5"/>', 1.7);
const swatch = (color) => `<i class="swatch" style="background:${color}"></i>`;
const comma = (x) => esc(String(x).replace('.', ','));
function renderTools(c) {
  if (edit) { $('tools').innerHTML = '<div class="hint">Touche les périodes voisines pour les ajouter ou les retirer.</div>'; return; }
  const euros = c.id === 'c', field = (id, name, unit, color) => `<div><label for="${id}">${swatch(color)}<b>${name}</b>${unit}</label><input id="${id}" inputmode="decimal" value="${comma(state.settings[id])}"></div>`;
  $('tools').innerHTML = `<div class="tools${euros ? ' euros' : ''}"><button class="pill${filter === 'all' ? '' : ' active'}" data-a="filter" aria-label="Filtrer par personne : ${esc(filterName())}">${PERSON}${euros ? '' : `<span>${esc(filterName())}</span>`}</button><button class="pill" data-a="compare" aria-label="Comparer les personnes">${RANKS}${euros ? '' : '<span>Comparer</span>'}</button>${euros
    ? `<div class="prices">${field('water', 'Eau', '€/L', WATER)}${field('price', 'Énergie', '€/kWh', HEAT)}</div>`
    : filter === 'all' ? '<div class="hint">En gris :<br>moins de 5 L</div>' : ''}</div>`;
}

function scopeOf(c) {
  if (edit) return c.list(edit.from, edit.to);
  if (sel?.type === 'shower') return c.list(0, c.periods.length - 1).filter((s) => s.key === sel.key);
  if (sel?.type === 'stay') { const s = c.ranges.find((x) => x.id === sel.id); return c.list(s.from, s.to); }
  return sel ? c.list(sel.i, sel.i) : [];
}
const PEN = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 15l.8-3.6L12.2 3l2.8 2.8-8.4 8.4zM10.4 4.8l2.8 2.8"/></svg>';

/** Morceaux d'une barre, du début à la fin : [valeur, couleur]. `s` est une douche ou une moyenne. */
function partsOf({ id, mode, leds }, s) {
  if (id === 'v' && leds) return M.bands(leds, s.v).map(({ i, v }) => [v, soft(leds[i].rgb)]);
  if (id === 'c') return [[s.w ?? 0, WATER], [s.q ?? 0, HEAT]];
  return [[s[id] ?? 0, mode.color]];
}
const total = (parts) => parts.reduce((x, [v]) => x + v, 0);
const stack = (parts, strong = true) => parts.filter(([v]) => v > 0).map(([v, color]) => `<b style="flex:${((v / total(parts)) * 100).toFixed(2)} 1 0;background:${strong ? color : `color-mix(in srgb, ${color} 35%, white)`}"></b>`).join('');

function renderChart(c, blank) {
  if (blank) {
    $('grid').innerHTML = '';
    $('scroll').innerHTML = `<div class="empty"><h2>Première synchro</h2>Fais couler l’eau dans la douche, garde le téléphone à côté et touche « Synchroniser ». L’app relira les douches gardées en mémoire par le pommeau.</div>`;
    return;
  }
  const { every, periods, ranges, id: k, mode: m } = c, scope = new Set(scopeOf(c).map((s) => s.key));
  const step = M.axisStep(Math.max(m.min, ...M.values(every.flatMap((p) => p.showers), k))); // même échelle quel que soit le filtre
  $('grid').innerHTML = [0, 1, 2, 3].map((i) => {
    const top = (100 - (i / 3) * 100).toFixed(2), v = i * step;
    return `<div style="top:${top}%"></div><span style="top:${top}%">${k === 'c' ? dec(v, 2) : String(+v.toFixed(2)).replace('.', ',')}</span>`;
  }).join('') + `<b>${m.unit}</b>`;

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
        const inside = scope.has(s.key), small = s.v < M.MIN_LITRES, parts = small ? [[s[k] ?? 0, inside ? '#8a96a8' : '#cdd4de']] : partsOf(c, s);
        const h = (total(parts) / (step * 3)) * 100, reached = !small && k === 'v' && c.leds ? `, ${colorName(c.leds[M.bands(c.leds, s.v).at(-1).i].rgb).toLowerCase()}` : '';
        return `<button ${edit ? pick : `data-a="shower" data-v="${esc(s.key)}"`} data-key="${esc(s.key)}" aria-label="Douche n° ${s.n}, ${m.fmt(s[k])}${reached}"><i class="stack${k === 'c' ? ' split' : ''}" style="height:${h.toFixed(2)}%">${stack(parts.reverse(), inside || small)}</i></button>`;
      }).join('')}</div></div>`;
    }).join('')}</div></section>`;
  }).join('');
}

function renderPanel(c, blank) {
  const pages = { settings: settingsPanel, leds: ledsPanel, people: peoplePanel, compare: () => comparePanel(c) };
  $('panel').innerHTML = page ? pages[page]() : edit ? editPanel(c) : blank || !sel ? '' : sel.type === 'shower' ? showerPanel(c) : periodPanel(c);
}
const stat = (name, value, note, color) => `<div>${color ? swatch(color) : ''}${name}<b>${value}</b>${note}</div>`;

/** Les quatre chiffres du détail. Dans l'onglet €, l'eau et l'énergie sont en euros, avec leur quantité. */
function stats(c, list, one) {
  const { v, e, c: cost } = MODES, part = (name, k, of, color) => stat(name, cost.fmt(M.sum(list, k)), of.fmt(M.sum(list, of === v ? 'v' : 'e')), color);
  return `<div class="stats">${c.id === 'c' ? one('c') + one('d') + part('Eau', 'w', v, WATER) + part('Énergie', 'q', e, HEAT) : ['v', 'd', 't', 'e'].map(one).join('')}</div>`;
}
function periodPanel(c) {
  const stay = sel.type === 'stay' ? c.ranges.find((s) => s.id === sel.id) : M.stayAt(c.ranges, sel.i);
  const whole = sel.type === 'stay', a = whole ? stay.from : sel.i, b = whole ? stay.to : sel.i, list = c.list(a, b);
  const temps = M.values(M.real(list), 't'), t = MODES.t.fmt;
  const partial = c.periods.slice(a, b + 1).some((p) => p.partial);
  return `<h2>${whole ? esc(stay.name) : countOf(list)}</h2><div class="sub">${filter === 'all' ? '' : `${esc(filterName())} · `}${whole ? `${countOf(list)} · ` : stay ? `${esc(stay.name)} · ` : ''}${esc(c.span(a, b))}</div>
    ${stats(c, list, (k) => (k === 't'
      ? stat(MODES.t.name, t(M.mean(list, 't')), temps.length ? `de ${t(Math.min(...temps))} à ${t(Math.max(...temps))}` : '')
      : stat(MODES[k].name, MODES[k].fmt(M.sum(list, k)), M.real(list).length ? `${MODES[k].fmt(M.mean(list, k))} par douche` : '')))}
    ${partial ? '<p class="note">Lecture interrompue : synchronise à nouveau pour récupérer la suite.</p>' : ''}`;
}
function showerPanel(c) {
  const list = c.list(0, c.periods.length - 1); // les flèches suivent le filtre, mais la douche affichée peut ne plus y être
  const p = c.every.find((x) => x.showers.some((y) => y.key === sel.key)), s = p.showers.find((x) => x.key === sel.key);
  const rank = (x) => c.every.flatMap((y) => y.showers).findIndex((y) => y.key === x.key), here = rank(s);
  const before = list.findLast((x) => rank(x) < here), after = list.find((x) => rank(x) > here);
  const stay = M.stayAt(c.ranges, p.i), small = s.v < M.MIN_LITRES, who = nameOf(s.who), group = c.periods[p.i].showers;
  const arrow = (to, label, d) => `<button class="round" data-a="shower" data-v="${esc(to?.key ?? '')}" ${to ? '' : 'disabled'} aria-label="${label}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg></button>`;
  const when = p.since ? `prise entre le ${c.date(p.since)} et le ${c.date(p.at)}` : `prise avant le ${c.date(p.at)}`;
  return `<div class="row"><h2>${small ? 'Usage' : 'Douche'} n° ${s.n}</h2><button class="${who ? 'pill active' : 'round'}" data-a="who" data-v="${esc(s.key)}" aria-label="${who ? `Douche de ${esc(who)}, changer` : 'Attribuer cette douche'}">${PERSON}${who ? `<span>${esc(who)}</span>` : ''}</button>${arrow(before, 'Douche précédente', 'M11 3 5 9l6 6')}${arrow(after, 'Douche suivante', 'm7 3 6 6-6 6')}</div>
    <div class="sub">${small ? 'Moins de 5 L : compte dans les totaux, pas dans les moyennes.' : esc((stay ? `${stay.name} · ` : '') + when)}</div>
    ${stats(c, [s], (k) => stat(MODES[k].name, MODES[k].fmt(s[k]), `moy. période : ${MODES[k].fmt(M.mean(group, k))}`))}`;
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
    ? `<p>Remplacer toutes les données de ce téléphone par celles du fichier (${plural(Object.values(confirmImport.heads).flatMap((h) => h.periods.flatMap((p) => p.showers)).length, 'douche')}) ?</p><div class="actions"><button class="light" data-a="import-no">Annuler</button><button class="dark grow" data-a="import-yes">Remplacer</button></div>`
    : `<div class="actions"><button class="light" data-a="export">Exporter mes données</button><button class="light" data-a="import">Importer</button></div>`;
  return `<div class="row"><h2>Réglages</h2><button class="light" data-a="close">Fermer</button></div>
    <div class="field"><label for="cold">Température de l’eau froide</label><input id="cold" inputmode="decimal" value="${esc(String(state.settings.cold).replace('.', ','))}"><span>°C</span></div><p class="note under">L’eau froide coûte 0 kWh à chauffer.</p><div class="actions"><button class="light with-icon" data-a="people">${PERSON}Personnes</button>${h ? '<button class="light" data-a="leds">Réglages du pommeau</button>' : ''}</div>${heads}${backup}
    <p class="note">Tout reste sur ce téléphone. L’eau que tu fais couler pour synchroniser apparaîtra à la synchro suivante.</p>
    <p class="note">Version ${esc(native.version())}${h ? ` · pommeau v${esc(h.hardware ?? '?')}, firmware ${esc(h.firmware ?? '?')}` : ''}</p>`;
}

const NAMES = [[20, 'Rouge'], [45, 'Orange'], [70, 'Jaune'], [165, 'Vert'], [195, 'Turquoise'], [255, 'Bleu'], [345, 'Violet'], [361, 'Rouge']];
/** Teinte de 0 à 360, ou null pour du blanc ou du gris. */
function hueOf([r, g, b]) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  return d < 40 ? null : (60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
}
function colorName(rgb) {
  const hue = hueOf(rgb);
  return !Math.max(...rgb) ? 'Éteint' : hue === null ? 'Blanc' : NAMES.find(([limit]) => hue < limit)[1];
}
/** Même teinte que la lumière du pommeau, adoucie pour l'écran. */
const soft = (rgb) => { const hue = hueOf(rgb); return hue === null ? '#7b899e' : `hsl(${Math.round(hue)} 62% 48%)`; };
const ledLitres = () => leds.map((x) => (/^\d+$/.test(x.trim()) ? Number(x) : NaN));
const ledHint = () => (validLitres(ledLitres()) ? `Au-delà de ${ledLitres()[3]} L, la dernière couleur clignote.` : 'Il faut des nombres entiers de 1 à 100, chacun plus grand que le précédent.');
/** Pause saisie, en secondes. NaN si ce ne sont pas des nombres, null si le pommeau n'en donne pas. */
function pauseSeconds() {
  if (typeof head()?.pause !== 'number') return null;
  const [min, s] = pause.map((x) => (/^\d*$/.test(x.trim()) ? Number(x) : NaN));
  return s < 60 ? min * 60 + s : NaN;
}
const pauseOk = () => { const s = pauseSeconds(); return s === null || validPause(s); };
const configOk = () => validLitres(ledLitres()) && pauseOk();
const pauseHint = () => (pauseOk() ? 'Eau coupée moins longtemps : la douche continue. Plus longtemps : une nouvelle commence.' : 'La pause doit durer de 10 secondes à 10 minutes.');
function pauseFields(value) {
  if (value === undefined) return '<p class="note">Pause maximale : pas encore lue. Fais couler l’eau, puis touche le bouton.</p><div class="actions"><button class="light grow" data-a="leds-read">Lire les réglages</button></div>';
  if (value === null) return '<p class="note">Ce pommeau ne donne pas sa pause maximale.</p>';
  const field = (i, name, unit) => `<input id="pause${i}" class="short" data-pause="${i}" aria-label="Pause maximale, ${name}" inputmode="numeric" maxlength="2" value="${esc(pause[i])}"><span>${unit}</span>`;
  return `<div class="field"><label for="pause0">Pause maximale</label>${field(0, 'minutes', 'min')}${field(1, 'secondes', 's')}</div><p class="note under" id="pause-hint">${pauseHint()}</p>`;
}
function ledsPanel() {
  const known = headLeds();
  const top = `<div class="row"><h2>Réglages du pommeau</h2><button class="light" data-a="settings">Retour</button></div>`;
  if (!known) return `${top}<p class="note">L’app doit d’abord lire les réglages actuels. Fais couler l’eau, puis touche le bouton.</p><div class="actions"><button class="dark grow" data-a="leds-read">Lire les réglages</button></div>`;
  return `${top}${known.map(({ rgb }, i) => `<div class="field"><i class="led" style="background:${soft(rgb)}"></i><label for="led${i}">${colorName(rgb)} jusqu’à</label><input id="led${i}" data-led="${i}" inputmode="numeric" maxlength="3" value="${esc(leds[i])}"><span>L</span></div>`).join('')}
    <p class="note under" id="led-hint">${ledHint()}</p>
    ${pauseFields(head().pause)}
    <div class="actions"><button id="led-send" class="dark grow" data-a="leds-send" ${configOk() ? '' : 'disabled'}>Envoyer au pommeau</button></div>
    <p class="note">L’eau doit couler pendant l’envoi. Réglages gardés dans le pommeau, pour tout le monde. Les couleurs s’appliquent aussi aux douches passées du graphe, la pause seulement aux prochaines.</p>`;
}

// --- Personnes
/** Dernière ligne des listes : un bouton, ou le champ du nom une fois touché. */
const addRow = (label = 'Ajouter une personne') => (newName === null
  ? `<button class="choice add" data-a="add">${PLUS}<span>${label}</span></button>`
  : `<div class="add-form"><input id="new-name" aria-label="Nom de la personne" placeholder="Nom" maxlength="30" autocomplete="off" value="${esc(newName)}"><button id="add-save" class="dark" data-a="add-save" ${newName.trim() ? '' : 'disabled'}>Ajouter</button></div>`);
function peoplePanel() {
  return `<div class="row"><h2>Personnes</h2><button class="light" data-a="settings">Retour</button></div>
    <div class="card">${M.byName(state.people).map((p) => `<div class="person"><span>${esc(p.name)}</span><small>${plural(M.showersOf(state, p.id), 'douche')}</small><button data-a="remove" data-v="${p.id}" aria-label="Supprimer ${esc(p.name)}">${BIN}</button></div>`).join('')}${addRow()}</div>`;
}
function comparePanel(c) {
  const { ranked, others, group } = M.compare(state.people, c.every.flatMap((p) => p.showers), c.id), { mode: m, id: k, leds: colors } = c;
  const max = Math.max(...ranked.map((r) => r.value)) || 1, last = colors?.at(-1), lastName = last && colorName(last.rgb).toLowerCase();
  const row = ({ person, list, value }, i) => {
    const gap = value - group, same = m.fmt(Math.abs(gap)) === m.fmt(0);
    const hot = k === 'v' && last ? list.filter((s) => M.bands(colors, s.v).at(-1).i === colors.length - 1).length : 0;
    const bar = partsOf(c, k === 'c' ? { w: M.mean(list.filter((s) => s.c !== null), 'w'), q: M.mean(list, 'q') } : { [k]: value });
    return `<li><div class="line"><span class="rank">${i + 1}</span><b>${esc(person.name)}</b><strong>${m.fmt(value)}</strong></div>
      <div class="bar"><i class="stack${k === 'c' ? ' split' : ''}" style="width:${((value / max) * 100).toFixed(2)}%">${stack(bar)}</i></div>
      <div class="line note-line"><span>${plural(list.length, 'douche')}${hot ? `, dont ${hot} ${lastName === 'orange' ? 'à l’' : 'au '}${lastName}` : ''}</span><span>${same ? 'dans la moyenne' : (gap > 0 ? '+' : '−') + m.fmt(Math.abs(gap))}</span></div></li>`;
  };
  return `<div class="row"><h2>${m.title}</h2><button class="light" data-a="close">Retour</button></div>
    <div class="sub">${ranked.length ? `Par douche. Moyenne du groupe : ${m.fmt(group)}` : 'Touche une douche sur le graphe, puis le bouton personne, pour dire qui l’a prise.'}</div>
    ${k === 'c' ? `<div class="legend"><span>${swatch(WATER)}Eau</span><span>${swatch(HEAT)}Énergie</span></div>` : ''}
    <ol>${ranked.map(row).join('')}${others.map(({ person, list }) => `<li><div class="line"><span class="rank">–</span><b>${esc(person.name)}</b></div><div class="line note-line"><span>${list.length ? 'Pas de mesure' : 'Aucune douche'}</span></div></li>`).join('')}</ol>`;
}

const dialog = $('dialog');
function openSheet(options) {
  sheet = options; newName = null;
  const shower = sheet.key && context().every.flatMap((p) => p.showers).find((s) => s.key === sheet.key);
  sheet.value = shower ? shower.who ?? 'none' : filter;
  dialog.className = 'sheet';
  dialog.innerHTML = `<div class="row"><h2>${shower ? `Qui a pris la douche n° ${shower.n} ?` : 'Afficher les douches de…'}</h2><button class="light" data-a="dismiss">Fermer</button></div>
    <input id="search" type="search" aria-label="Rechercher une personne" placeholder="Rechercher une personne" autocomplete="off"><div id="choices"></div><div id="add"></div>`;
  renderChoices();
  dialog.showModal();
}
function renderChoices() {
  const q = $('search').value.trim(), found = M.byName(state.people).filter((p) => M.plain(p.name).includes(M.plain(q)));
  const choice = (id, name) => `<button class="choice" data-a="pick" data-v="${id}" aria-pressed="${sheet.value === id}"><span>${esc(name)}</span>${sheet.value === id ? CHECK : ''}</button>`;
  $('choices').innerHTML = (!q && !sheet.key ? choice('all', 'Tout le monde') : '') + found.map((p) => choice(p.id, p.name)).join('')
    + (q ? (found.length ? '' : '<p>Aucune personne de ce nom.</p>') : choice('none', sheet.key ? 'Non attribuée' : 'Non attribuées'));
  $('add').innerHTML = sheet.key ? addRow(q && !M.findPerson(state, q) ? `Ajouter « ${esc(q)} »` : undefined) : '';
}
function askRemove(id) {
  const n = M.showersOf(state, id);
  dialog.className = 'ask';
  dialog.innerHTML = `<h2>Supprimer ${esc(nameOf(id))} ?</h2><p>Cette personne a ${plural(n, 'douche')} enregistrée${n > 1 ? 's' : ''}, la supprimer quand même ?</p><p class="sub">Ses douches restent dans le graphe, sans personne.</p>
    <div class="actions"><button class="light grow" data-a="dismiss">Annuler</button><button class="dark grow red" data-a="remove-yes" data-v="${id}">Supprimer</button></div>`;
  dialog.showModal();
}
function dismiss() { dialog.close(); sheet = null; newName = null; }
dialog.addEventListener('cancel', (e) => { e.preventDefault(); dismiss(); });
function choose(id) {
  if (sheet.key) { M.assign(head(), sheet.key, id === 'none' ? null : id); persist(); dismiss(); render(); return; }
  filter = id;
  const s = sel?.type === 'shower' && context().every.flatMap((p) => p.showers.map((x) => ({ ...x, i: p.i }))).find((x) => x.key === sel.key);
  if (s && !M.keep(filter)(s)) sel = { type: 'period', i: s.i };
  dismiss(); render();
  $('scroll').querySelector('.period.on,.name.sel')?.scrollIntoView({ block: 'nearest', inline: 'end' });
}
/** Crée la personne ; depuis la liste d'une douche, la lui attribue aussitôt. */
function create(name) {
  const id = M.addPerson(state, name);
  newName = null;
  persist();
  if (sheet) choose(id); else render();
}

const toEnd = () => { $('scroll').scrollLeft = $('scroll').scrollWidth; };
function reveal(key) {
  const bar = [...$('scroll').querySelectorAll('[data-key]')].find((b) => b.dataset.key === key);
  if (!bar) return;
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
function resetLeds() {
  leds = headLeds()?.map((l) => String(l.litres)) ?? ['', '', '', ''];
  const s = head()?.pause ?? 0;
  pause = [String(Math.floor(s / 60)), String(s % 60).padStart(2, '0')];
}
const exchangeConfig = (wanted) => exchange(async (options) => {
  const target = head();
  await syncConfig(native.ble, state.current, wanted, (name, value) => { target[name] = value; persist(); }, options);
  resetLeds();
  return wanted ? 'Réglages enregistrés dans le pommeau.' : '';
});
async function startSync() {
  if (syncing) { syncing.cancelled = true; syncing.text = 'Arrêt…'; renderHeader(); native.ble.disconnect().catch(() => {}); return; }
  edit = null; page = null;
  await exchange(async (options) => {
    const result = await readShowers(native.ble, (id) => M.lastKnown(state, id), options);
    const n = M.applySync(state, result, Date.now());
    persist();
    selectLast();
    if (!result.complete) return 'Lecture interrompue, synchronise à nouveau.';
    return n ? `Synchro faite : ${n > 1 ? `${n} nouveaux passages` : '1 nouveau passage'}.` : 'Synchro faite : rien de nouveau.';
  }, toEnd);
}
const startEdit = (e) => { edit = e; page = null; render(); };
const open = (name) => { page = name; edit = null; confirmImport = null; newName = null; render(); };
const actions = {
  sync: startSync,
  settings() { open(page === 'settings' ? null : 'settings'); },
  close() { open(null); },
  leds() { resetLeds(); open('leds'); },
  people() { open('people'); },
  compare() { open('compare'); },
  filter() { openSheet({}); },
  who(v) { openSheet({ key: v }); },
  pick(v) { choose(Number(v) || v); },
  dismiss,
  add() {
    const q = sheet ? $('search').value.trim() : '';
    if (q && !M.findPerson(state, q)) return create(q);
    newName = '';
    if (sheet) renderChoices(); else render();
    $('new-name').focus();
  },
  'add-save'() { if (newName?.trim()) create(newName); },
  remove(v) { if (M.showersOf(state, +v)) askRemove(+v); else actions['remove-yes'](v); },
  'remove-yes'(v) { M.removePerson(state, +v); if (filter === +v) filter = 'all'; persist(); if (dialog.open) dismiss(); render(); },
  'leds-read': () => exchangeConfig(null),
  'leds-send'() { if (configOk()) return exchangeConfig({ litres: ledLitres(), pause: pauseSeconds() }); },
  mode(v) { state.settings.mode = v; persist(); render(); },
  period(v) { sel = { type: 'period', i: +v }; render(); },
  stay(v) { sel = { type: 'stay', id: +v }; render(); },
  shower(v) { sel = { type: 'shower', key: v }; render(); reveal(v); },
  new(v) { sel = { type: 'period', i: +v }; startEdit({ id: null, name: '', from: +v, to: +v }); },
  edit(v) { startEdit({ ...M.stayRanges(head()).find((s) => s.id === +v) }); },
  toggle(v) { if (M.canToggle(edit, M.stayRanges(head()), +v, head().periods.length)) { edit = M.toggle(edit, +v); render(); } },
  idea(v) { edit.name = v; render(); },
  cancel() { edit = null; render(); },
  save() { if (!edit.name.trim()) return; sel = { type: 'stay', id: M.saveStay(head(), edit) }; edit = null; persist(); render(); },
  unname() { head().stays = head().stays.filter((s) => s.id !== edit.id); sel = { type: 'period', i: edit.to }; edit = null; persist(); render(); },
  async export() {
    const d = new Date(), name = `ma-douche-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.csv`;
    if (await native.exportFile(name, toCsv(state))) message = 'Données exportées.';
    renderHeader();
  },
  async import() {
    const text = await native.importFile();
    if (!text) return;
    message = '';
    try { confirmImport = readBackup(text); } catch (e) { confirmImport = null; message = e.message.startsWith('Ligne') ? e.message : 'Ce fichier ne vient pas de Ma douche.'; }
    render();
  },
  'import-no'() { confirmImport = null; render(); },
  'import-yes'() { state = confirmImport; confirmImport = null; page = null; filter = 'all'; message = 'Données importées.'; persist(); selectLast(); render(); toEnd(); },
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  if (syncing && !['sync', 'mode', 'period', 'stay', 'shower', 'filter', 'who', 'pick', 'add', 'add-save', 'dismiss', 'compare', 'close'].includes(b.dataset.a)) return;
  if (b.dataset.a !== 'sync' && !syncing) message = damaged ? message : '';
  try { await actions[b.dataset.a](b.dataset.v); } catch (err) { console.error(err); message = `Erreur : ${err.message}`; renderHeader(); }
});
const number = (text) => (text.trim() ? Number(text.replace(',', '.')) : NaN);
document.addEventListener('input', ({ target: t }) => {
  if (t.id === 'name') { edit.name = t.value; $('save').disabled = !t.value.trim(); }
  if (t.dataset.led) { leds[t.dataset.led] = t.value; $('led-hint').textContent = ledHint(); $('led-send').disabled = !configOk(); }
  if (t.dataset.pause) { pause[t.dataset.pause] = t.value; $('pause-hint').textContent = pauseHint(); $('led-send').disabled = !configOk(); }
  if (t.id === 'search') { newName = null; renderChoices(); }
  if (t.id === 'new-name') { newName = t.value; $('add-save').disabled = !newName.trim(); }
  if (t.id === 'price' || t.id === 'water') { const n = number(t.value); if (n >= 0 && n < 100) { state.settings[t.id] = n; persist(); render({ keepTools: true }); } }
  if (t.id === 'cold') { const n = number(t.value); if (n >= 0 && n <= 35) { state.settings.cold = n; persist(); renderChart(context(), !head()?.periods.length); } }
  if (t.id === 'head') { state.current = t.value; persist(); selectLast(); render(); toEnd(); }
});
// « OK » du clavier : le referme.
document.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || !e.target.matches('input')) return;
  if (e.target.id === 'new-name') actions['add-save'](); else e.target.blur();
});
/** Bouton retour d'Android : true si l'app l'a utilisé. */
window.onBack = () => {
  if (dialog.open) { dismiss(); return true; }
  if (page === 'leds' || page === 'people') { open('settings'); return true; }
  if (edit || page) { open(null); return true; }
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
