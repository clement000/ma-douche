import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../app/src/main/assets/www/model.js';
import { toCsv, fromCsv, readBackup } from '../app/src/main/assets/www/csv.js';
import { readShowers } from '../app/src/main/assets/www/sync.js';
import { fakeHead, frame } from './fake-head.js';

const T = new Date(2026, 11, 20, 18, 36, 5).getTime(), DAY = 86_400_000;
async function sample() {
  const state = M.emptyState(), showers = [], head = fakeHead(showers, { id: '123456789012345678901234' });
  const sync = async (now, ...list) => { showers.push(...list.map((v) => frame(showers.length + 1 + list.indexOf(v), v, 37.5, 85))); M.applySync(state, await readShowers(head, (id) => M.lastKnown(state, id), { pause: 0 }), now); };
  await sync(T, 40, 3, 52); await sync(T + DAY, 31); await sync(T + 2 * DAY, 22, 47); await sync(T + 3 * DAY, 35);
  const h = state.heads[state.current];
  for (const n of ['Léa', '=1+1', 'A;"B"', 'Sans douche']) M.addPerson(state, n);
  M.assign(h, '1-1', 1); M.assign(h, '1-3', 2); M.assign(h, '2-4', 3);
  M.saveStay(h, { id: null, name: 'Amis', from: 0, to: 1 }); M.saveStay(h, { id: null, name: 'Amis', from: 2, to: 2 }); // voisins, même nom
  state.heads['00:11:22:33:44:55'] = { ...structuredClone(h), epoch: 2, pause: null };
  state.settings = { ...state.settings, price: 0.31, water: 0.0045 };
  return M.checkState(state);
}
/** Ce que fait Excel en français : dates réécrites sans secondes, colonnes complétées par des vides. */
const excel = (csv) => csv.replace(/^\ufeff/, '').replace(/(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d):\d\d/g, '$3/$2/$1 $4').split('\r\n').map((l) => l + ';'.repeat(Math.max(0, 18 - l.split(';').length))).join('\r\n');

test('csv : aller-retour sans perte', async () => {
  const state = await sample();
  assert.deepEqual(fromCsv(toCsv(state)), state);
  assert.deepEqual(readBackup(JSON.stringify(state)), state); // sauvegardes d'avant la 1.5
  assert.deepEqual(fromCsv(toCsv(M.emptyState())), M.emptyState());
});
test('csv : lisible par Excel en français', async () => {
  const csv = toCsv(await sample()), [header, row] = csv.split('\r\n');
  assert.ok(header.startsWith('\ufeffPommeau;Période;'));
  assert.ok(row.startsWith('1;1;;2026-12-20 18:36:05;Amis;1;Léa;40;7,6;37,5;5,29;1,186;0,18;0,368;0,548;'), row);
  assert.ok(csv.includes("'=1+1") && csv.includes('"A;""B"""') && csv.includes('x123456789012345678901234'));
});
test('csv : relu après un passage dans Excel', async () => {
  const state = await sample(), back = fromCsv(excel(toCsv(state))), minute = (t) => t && t - (t % 60_000);
  for (const h of Object.values(state.heads)) { h.lastSync = minute(h.lastSync); for (const p of h.periods) { p.at = minute(p.at); p.since = minute(p.since); } }
  assert.deepEqual(back, state);
});
test('csv : modifications, tri et erreurs', async () => {
  const lines = toCsv(await sample()).split('\r\n'), end = lines.indexOf('');
  const sorted = [lines[0], ...lines.slice(1, end).reverse(), ...lines.slice(end)].join('\r\n');
  assert.deepEqual(fromCsv(sorted).heads, fromCsv(lines.join('\r\n')).heads);
  const edit = (i, col, value) => { const l = [...lines], c = l[i].split(';'); c[col] = value; l[i] = c.join(';'); return l.join('\r\n'); };
  const s = fromCsv(edit(2, 6, 'Nouvelle'));
  assert.equal(s.people.find((p) => p.id === Object.values(s.heads).find((h) => h.epoch === 0).periods[0].showers[1].who).name, 'Nouvelle');
  assert.throws(() => fromCsv(edit(2, 7, 'abc')), /Ligne 3 : volume illisible/);
  assert.throws(() => fromCsv(edit(2, 3, '32/12/2026')), /Ligne 3 : date/);
  assert.throws(() => fromCsv(edit(2, 3, '21/12/2026')), /Ligne 3 : les dates diffèrent/);
  assert.throws(() => fromCsv(edit(2, 5, '1')), /Ligne 3 : la douche n° 1 est en double/);
  for (const x of ['', 'a;b\nc;d', '{}', '{"version":2}', lines.slice(0, end).join('\r\n')]) assert.throws(() => readBackup(x));
});
