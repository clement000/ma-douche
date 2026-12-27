// État de l'app et calculs, sans affichage. Tout tient dans un objet JSON.
export const MIN_LITRES = 5; // en dessous : un test ou du ménage, exclu des moyennes

export const emptyState = () => ({ version: 1, current: null, heads: {}, people: [], settings: { mode: 'v', price: 0.2, water: 0.004, cold: 12 } }); // prix en €/kWh et en €/L

const allShowers = (state) => Object.values(state.heads).flatMap((h) => h.periods.flatMap((p) => p.showers));

/** Vérifie un fichier importé ou relu. Renvoie l'état, ou lève une erreur. */
export function checkState(s) {
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const ok = s?.version === 1 && s.heads && typeof s.heads === 'object' && Object.values(s.heads).every((h) =>
    Array.isArray(h.periods) && Array.isArray(h.stays)
    && h.periods.every((p) => num(p.id) && num(p.at) && Array.isArray(p.showers)
      && p.showers.every((x) => num(x.n) && num(x.v) && [x.t, x.f].every((y) => y === null || num(y))))
    && h.stays.every((x) => num(x.id) && typeof x.name === 'string' && [x.from, x.to].every((id) => h.periods.some((p) => p.id === id))));
  const people = s?.people ?? []; // absent des sauvegardes d'avant la 1.4
  if (!ok || !Array.isArray(people) || !people.every((p) => num(p?.id) && typeof p.name === 'string')) throw new Error('format');
  const d = emptyState();
  for (const h of Object.values(s.heads)) if (!/^[0-9a-f]{32,64}$/.test(h.leds)) delete h.leds;
  for (const h of Object.values(s.heads)) if (h.pause !== null && !num(h.pause)) delete h.pause;
  for (const x of allShowers(s)) if (!people.some((p) => p.id === x.who)) delete x.who;
  const { euro, ...settings } = { ...d.settings, ...s.settings };
  if (euro && settings.mode === 'e') settings.mode = 'c'; // l'ancien bouton kWh/€ est devenu un onglet
  if (!['v', 'd', 't', 'e', 'c'].includes(settings.mode)) settings.mode = 'v';
  for (const k of ['price', 'water', 'cold']) if (!num(settings[k])) settings[k] = d.settings[k];
  return { ...d, ...s, people, current: s.heads[s.current] ? s.current : Object.keys(s.heads)[0] ?? null, settings };
}

const lastShower = (head) => head?.periods.findLast((p) => p.showers.length && p.epoch === head.epoch)?.showers.at(-1) ?? null;
export function lastKnown(state, id) {
  const s = lastShower(state.heads[id]);
  return s && { index: s.n, volume: s.v };
}

/** Range le résultat d'une synchro. Renvoie le nombre de nouvelles douches. */
export function applySync(state, { head: info, reset, complete, records }, now) {
  const head = (state.heads[info.id] ??= { epoch: 0, lastSync: null, periods: [], stays: [] });
  Object.assign(head, { firmware: info.firmware, hardware: info.hardware, leds: info.leds ?? head.leds, pause: info.pause ?? head.pause ?? null }); // pause null : le pommeau n'en donne pas
  if (reset) head.epoch++;
  const last = lastShower(head);
  const convert = (r) => ({ n: r.index, v: r.volume, t: r.temperature, f: r.flow, raw: r.raw });
  const known = last && records.find((r) => r.index === last.n);
  if (known) Object.assign(last, convert(known));
  const fresh = records.filter((r) => !last || r.index > last.n).map(convert);
  const open = head.periods.at(-1);
  if (open?.partial && open.epoch === head.epoch) { // synchro précédente interrompue : on la termine
    open.showers.push(...fresh);
    open.at = now;
    open.partial = !complete;
  } else if (fresh.length) {
    head.periods.push({ id: (open?.id ?? 0) + 1, at: now, since: head.lastSync, epoch: head.epoch, partial: !complete, showers: fresh });
  }
  // Même sans nouvelle douche, cette synchro borne la période suivante.
  head.lastSync = now;
  state.current = info.id;
  return fresh.length;
}

/** Douches avec durée (min), énergie (kWh) et coût (€) : w pour l'eau, q pour l'énergie, c en tout. `null` quand la mesure manque. */
export function view(head, { cold, price, water }) {
  return (head?.periods ?? []).map((p, i) => ({
    ...p, i,
    showers: p.showers.map((s) => {
      const e = s.t === null ? null : (s.v * Math.max(0, s.t - cold) * 1.163) / 1000;
      return { ...s, key: `${p.id}-${s.n}`, d: s.f ? s.v / s.f : null, e, w: s.v * water, q: e === null ? null : e * price, c: e === null ? null : s.v * water + e * price };
    }),
  }));
}
export const real = (list) => list.filter((s) => s.v >= MIN_LITRES);
export const values = (list, k) => list.map((s) => s[k]).filter((x) => x !== null);
export const sum = (list, k) => { const a = values(list, k); return a.length ? a.reduce((x, y) => x + y, 0) : null; };
export const mean = (list, k) => { const a = values(real(list), k); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; };

// --- Personnes : une douche porte au plus un identifiant de personne (`who`).
export const plain = (text) => text.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const byName = (people) => [...people].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
export const findPerson = (state, name) => state.people.find((p) => plain(p.name) === plain(name));
/** Crée la personne, ou retrouve celle qui porte déjà ce nom. Renvoie son identifiant. */
export function addPerson(state, name) {
  const same = findPerson(state, name);
  if (same) return same.id;
  const id = Math.max(0, ...state.people.map((p) => p.id)) + 1;
  state.people.push({ id, name: name.trim() });
  return id;
}
export const showersOf = (state, id) => allShowers(state).filter((s) => s.who === id).length;
/** Retire la personne. Ses douches restent, sans attribution. */
export function removePerson(state, id) {
  for (const s of allShowers(state)) if (s.who === id) delete s.who;
  state.people = state.people.filter((p) => p.id !== id);
}
/** Attribue la douche `key` (voir `view`) à une personne, ou à personne si `id` est null. */
export function assign(head, key, id) {
  for (const p of head.periods) for (const s of p.showers) if (`${p.id}-${s.n}` === key) { if (id) s.who = id; else delete s.who; }
}
/** `filter` : 'all', 'none' (non attribuées) ou un identifiant de personne. */
export const keep = (filter) => (s) => filter === 'all' || (s.who ?? 'none') === filter;
/** Moyennes par douche de chaque personne, de la plus basse à la plus haute, puis celles sans mesure. */
export function compare(people, showers, k) {
  const rows = byName(people).map((person) => { const list = real(showers.filter((s) => s.who === person.id)); return { person, list, value: mean(list, k) }; });
  const ranked = rows.filter((r) => r.value !== null).sort((a, b) => a.value - b.value);
  return { ranked, others: rows.filter((r) => r.value === null), group: mean(ranked.flatMap((r) => r.list), k) };
}

/** Découpe un volume selon les couleurs du pommeau traversées. La dernière couleur n'a pas de fin. */
export function bands(leds, volume) {
  let from = 0;
  return leds.flatMap(({ litres }, i) => {
    const to = i === leds.length - 1 ? volume : Math.min(volume, Math.max(from, litres)), v = to - from;
    from = to;
    return v > 0 ? [{ i, v }] : [];
  });
}

// --- Séjours : suites continues de périodes, repérées par les identifiants de la première et de la dernière.
export function stayRanges(head) {
  const at = (id) => head.periods.findIndex((p) => p.id === id);
  return (head?.stays ?? []).map((s) => ({ id: s.id, name: s.name, from: at(s.from), to: at(s.to) }));
}
export const stayAt = (ranges, i, except) => ranges.find((s) => s.id !== except && s.from <= i && i <= s.to);

/** On n'ajoute qu'une voisine libre, on ne retire qu'une extrémité : jamais de trou. */
export function canToggle(edit, ranges, i, length) {
  if (i < 0 || i >= length) return false;
  if (i === edit.from || i === edit.to) return edit.from < edit.to;
  return (i === edit.from - 1 || i === edit.to + 1) && !stayAt(ranges, i, edit.id);
}
export function toggle(edit, i) {
  let { from, to } = edit;
  if (i < from) from = i; else if (i > to) to = i; else if (i === from) from++; else to--;
  return { ...edit, from, to };
}
export function saveStay(head, edit) {
  const id = edit.id ?? Math.max(0, ...head.stays.map((s) => s.id)) + 1;
  const stay = { id, name: edit.name.trim(), from: head.periods[edit.from].id, to: head.periods[edit.to].id };
  head.stays = head.stays.filter((s) => s.id !== id).concat(stay);
  return id;
}

/** Graduation « ronde » telle que trois intervalles couvrent le maximum. */
export function axisStep(max) {
  const raw = (max || 1) / 3, p = 10 ** Math.floor(Math.log10(raw));
  return [1, 1.5, 2, 3, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.9999);
}
