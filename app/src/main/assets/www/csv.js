// Sauvegarde en CSV, pour Excel en français : points-virgules, virgule décimale, BOM (sinon les accents sont perdus).
// Un tableau d'une ligne par douche, une ligne vide, puis les réglages, les personnes et les pommeaux.
import * as M from './model.js';
import { fromHex, parseHistoryRecord } from './protocol.js';

const HEADER = ['Pommeau', 'Période', 'Synchro précédente', 'Synchro', 'Séjour', 'Douche n°', 'Personne', 'Volume (L)', 'Durée (min)', 'Température (°C)', 'Débit (L/min)',
  'Énergie (kWh)', 'Coût eau (€)', 'Coût énergie (€)', 'Coût total (€)', 'Séjour n°', 'Mémoire n°', 'Période incomplète', 'Trame'];
const SETTINGS = { price: 'Prix du kWh (€)', water: 'Prix de l’eau (€/L)', cold: 'Eau froide (°C)' };

const round = (x, d) => (x === null || x === undefined ? null : Number(x.toFixed(d)));
const two = (n) => String(n).padStart(2, '0');
const date = (t) => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
/** Un texte qui commence par = + - @ serait pris pour une formule. */
const label = (s) => (/^'*[=+\-@]/.test(s) ? `'${s}` : s);
const unlabel = (s) => (/^'+[=+\-@]/.test(s) ? s.slice(1) : s);
/** Excel prend certains codes pour des nombres et les arrondit : le « x » l'en empêche. */
const code = (s) => (s ? `x${s}` : '');
const uncode = (s) => s.replace(/^x/, '');
const cell = (x) => { const s = typeof x === 'number' ? String(x).replace('.', ',') : x ?? ''; return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function toCsv(state) {
  const rows = [HEADER], name = (id) => label(state.people.find((p) => p.id === id)?.name ?? '');
  const heads = Object.entries(state.heads);
  heads.forEach(([, head], h) => {
    const ranges = M.stayRanges(head);
    for (const p of M.view(head, state.settings)) for (const s of p.showers) {
      const stay = M.stayAt(ranges, p.i);
      rows.push([h + 1, p.id, date(p.since), date(p.at), label(stay?.name ?? ''), s.n, name(s.who), s.v, round(s.d, 1), s.t, round(s.f, 2),
        round(s.e, 3), round(s.w, 3), round(s.q, 3), round(s.c, 3), stay?.id, p.epoch, p.partial ? 'oui' : '', code(s.raw)]);
    }
  });
  rows.push([], ['Réglage', 'Valeur'], ...Object.entries(SETTINGS).map(([k, l]) => [l, state.settings[k]]));
  rows.push(...state.people.map((p) => ['Personne', label(p.name)]));
  heads.forEach(([id, head], h) => {
    const add = (what, value) => rows.push([`Pommeau ${h + 1}, ${what}`, value]);
    add('identifiant', code(id)); add('dernière synchro', date(head.lastSync)); add('mémoire n°', head.epoch);
    add('version', head.hardware); add('firmware', code(head.firmware)); add('couleurs', code(head.leds));
    add('pause maximale (s)', head.pause === null ? 'aucune' : head.pause);
    if (id === state.current) add('affiché', 'oui');
  });
  return `\ufeff${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

function split(text, separator) {
  const rows = [[]];
  let value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c; else if (text[i + 1] === '"') { value += c; i++; } else quoted = false;
    } else if (c === '"' && !value) quoted = true;
    else if (c === separator || c === '\n') { rows.at(-1).push(value.trim()); value = ''; if (c === '\n') rows.push([]); }
    else value += c;
  }
  rows.at(-1).push(value.trim());
  return rows;
}

/** Relit un export, même modifié et enregistré par Excel. L'erreur dit quelle ligne ne va pas. */
export function fromCsv(text) {
  const clean = text.replace(/^\ufeff/, ''), first = clean.slice(0, clean.indexOf('\n'));
  const rows = split(clean, [';', '\t', ','].find((c) => first.includes(c)));
  const columns = rows[0].map(M.plain), at = HEADER.map((h) => columns.indexOf(M.plain(h)));
  const cut = rows.findIndex((r) => M.plain(r[0]) === 'reglage');
  if (cut < 0 || ['Pommeau', 'Période', 'Synchro', 'Douche n°', 'Volume (L)'].some((h) => at[HEADER.indexOf(h)] < 0)) throw new Error('format');

  let line = 0;
  const fail = (what) => { throw new Error(`Ligne ${line} : ${what} illisible.`); };
  const number = (s, what, empty) => {
    if (!s && empty !== undefined) return empty;
    const t = s.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : fail(what);
  };
  const whole = (s, what, empty) => { const n = number(s, what, empty); return n === empty || Number.isInteger(n) ? n : fail(what); };
  const time = (s, what, empty) => { // 2026-12-27 18:36:05, ou 27/12/2026 18:36 après Excel
    if (!s && empty !== undefined) return empty;
    const m = /^(?:(\d{4})-(\d\d?)-(\d\d?)|(\d\d?)\/(\d\d?)\/(\d{4}|\d\d))(?:[ T]+(\d\d?):(\d\d)(?::(\d\d))?)?$/.exec(s);
    if (!m) fail(what);
    const [y, mo, d] = m[1] ? [m[1], m[2], m[3]] : [m[6].length === 2 ? `20${m[6]}` : m[6], m[5], m[4]];
    const t = new Date(y, mo - 1, d, m[7] ?? 0, m[8] ?? 0, m[9] ?? 0);
    return t.getMonth() === mo - 1 && t.getDate() === Number(d) ? t.getTime() : fail(what);
  };

  const state = M.emptyState(), infos = new Map();
  for (let i = cut + 1; i < rows.length; i++) {
    const [key, value = ''] = rows[i], k = M.plain(key);
    line = i + 1;
    const setting = Object.keys(SETTINGS).find((x) => M.plain(SETTINGS[x]) === k), head = /^pommeau (\d+), (.+)$/.exec(k);
    if (setting) state.settings[setting] = number(value, key);
    else if (k === 'personne' && value) M.addPerson(state, unlabel(value));
    else if (head) { if (!infos.has(head[1])) infos.set(head[1], {}); infos.get(head[1])[head[2]] = [value, line]; }
  }
  const heads = new Map();
  for (const [n, info] of infos) {
    const get = (k) => { const [v, l] = info[M.plain(k)] ?? ['', line]; line = l; return v; };
    const id = uncode(get('identifiant')) || fail('identifiant du pommeau');
    const pause = get('pause maximale (s)');
    const head = state.heads[id] = {
      epoch: whole(get('mémoire n°'), 'mémoire du pommeau', 0), lastSync: time(get('dernière synchro'), 'dernière synchro', null), periods: [], stays: [],
      firmware: uncode(get('firmware')) || null, hardware: whole(get('version'), 'version du pommeau', null),
      leds: uncode(get('couleurs')), pause: M.plain(pause) === 'aucune' ? null : whole(pause, 'pause maximale', undefined),
    };
    if (!state.current || get('affiché')) state.current = id;
    heads.set(n, { head, periods: new Map(), seen: new Set() });
  }

  for (let i = 1; i < cut; i++) {
    const row = rows[i], get = (h) => row[at[HEADER.indexOf(h)]] ?? '';
    line = i + 1;
    if (row.every((x) => !x)) continue;
    const { head, periods, seen } = heads.get(get('Pommeau')) ?? fail('pommeau');
    const id = whole(get('Période'), 'période'), n = whole(get('Douche n°'), 'numéro de douche');
    if (seen.has(`${id}-${n}`)) throw new Error(`Ligne ${line} : la douche n° ${n} est en double.`);
    seen.add(`${id}-${n}`);
    const when = time(get('Synchro'), 'date de synchro'), since = time(get('Synchro précédente'), 'date de synchro précédente', null);
    if (!periods.has(id)) {
      const p = { id, at: when, since, epoch: whole(get('Mémoire n°'), 'mémoire', 0), partial: M.plain(get('Période incomplète')) === 'oui', showers: [] };
      periods.set(id, { p, stay: null });
      head.periods.push(p);
    }
    const period = periods.get(id);
    if (period.p.at !== when || period.p.since !== since) throw new Error(`Ligne ${line} : les dates diffèrent des autres douches de la période ${id}.`);
    const raw = uncode(get('Trame')), who = unlabel(get('Personne')), stay = unlabel(get('Séjour'));
    const s = { n, v: number(get('Volume (L)'), 'volume'), t: number(get('Température (°C)'), 'température', null), f: number(get('Débit (L/min)'), 'débit', null) };
    if (/^[0-9a-f]{16,}$/.test(raw) && raw.length % 2 === 0) {
      s.raw = raw;
      const { flow } = parseHistoryRecord(fromHex(raw)); // le débit exact, si celui du fichier n'en est que l'arrondi
      if (s.f !== null && round(flow, 2) === round(s.f, 2)) s.f = flow;
    }
    if (s.f === 0) s.f = null;
    if (who) s.who = M.addPerson(state, who);
    if (stay) period.stay ??= { name: stay, n: get('Séjour n°') };
    period.p.showers.push(s);
  }
  // Le fichier a pu être trié autrement. Des périodes voisines du même séjour n'en font qu'un.
  for (const { head, periods } of heads.values()) {
    head.periods.sort((a, b) => a.id - b.id);
    let open = null, key = null;
    for (const p of head.periods) {
      p.showers.sort((a, b) => a.n - b.n);
      const { stay } = periods.get(p.id), k = stay && `${stay.n} ${stay.name}`;
      if (!stay) open = null;
      else if (open && k === key) open.to = p.id;
      else head.stays.push(open = { id: head.stays.length + 1, name: stay.name, from: p.id, to: p.id });
      key = k;
    }
  }
  return M.checkState(state);
}

/** Lit une sauvegarde : CSV, ou JSON pour celles d'avant la 1.5. */
export const readBackup = (text) => (/^\ufeff?\s*\{/.test(text) ? M.checkState(JSON.parse(text.replace(/^\ufeff/, ''))) : fromCsv(text));
