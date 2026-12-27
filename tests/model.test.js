import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../app/src/main/assets/www/model.js';

const s = (n, v, t = 38, f = 5) => ({ n, v, t, f });
const period = (id, showers) => ({ id, at: id * 1000, since: null, epoch: 0, partial: false, showers });
const head = () => ({ epoch: 0, lastSync: 1, periods: [1, 2, 3, 4, 5].map((id) => period(id, [s(id, 40)])), stays: [{ id: 1, name: 'A', from: 1, to: 2 }] });

test('moins de 5 L : dans les totaux, pas dans les moyennes', () => {
  const [p] = M.view({ periods: [period(1, [s(1, 40), s(2, 20, 36), s(3, 4, 12), s(4, 5)])] }, { cold: 12, price: 0.2 });
  assert.equal(M.sum(p.showers, 'v'), 69);
  assert.equal(M.mean(p.showers, 'v'), 65 / 3); // 5 L pile compte comme une douche
  assert.equal(M.mean(p.showers, 't'), 112 / 3);
});
test('énergie, coût et durée', () => {
  const [x, cold, unknown] = M.view({ periods: [period(1, [s(1, 40), s(2, 10, 8), s(3, 10, null, null)])] }, { cold: 12, price: 0.25, water: 0.004 })[0].showers;
  assert.ok(Math.abs(x.e - 1.2095) < 1e-3); assert.ok(Math.abs(x.q - x.e / 4) < 1e-9); assert.ok(Math.abs(x.w - 0.16) < 1e-9); assert.ok(Math.abs(x.c - x.q - x.w) < 1e-9); assert.equal(x.d, 8);
  assert.equal(cold.e, 0);
  assert.deepEqual([unknown.e, unknown.c, unknown.d], [null, null, null]);
  assert.equal(M.mean([], 'v'), null);
});
test('séjours : voisines libres seulement, jamais de trou', () => {
  const h = head(), r = M.stayRanges(h), edit = { id: null, name: 'B', from: 3, to: 3 };
  const can = (e) => [0, 1, 2, 3, 4].map((i) => M.canToggle(e, r, i, 5));
  assert.deepEqual(can(edit), [false, false, true, false, true]);
  const wide = M.toggle(M.toggle(edit, 2), 4);
  assert.deepEqual([wide.from, wide.to], [2, 4]);
  assert.deepEqual(can(wide), [false, false, true, false, true]); // la 1 est prise, le milieu est verrouillé
  assert.deepEqual(M.toggle(wide, 2).from, 3);
  M.saveStay(h, wide);
  assert.deepEqual(M.stayRanges(h).map((x) => [x.name, x.from, x.to]), [['A', 0, 1], ['B', 2, 4]]);
});
test('graduations rondes qui couvrent le maximum', () => {
  for (const max of [0.03, 0.3, 1, 45, 58, 60, 61, 130]) assert.ok(M.axisStep(max) * 3 >= max * 0.999, String(max));
  assert.equal(M.axisStep(60), 20);
});
test('sauvegarde : aller-retour, et refus des fichiers étrangers', () => {
  const state = { ...M.emptyState(), current: 'x', heads: { x: head() } };
  assert.deepEqual(M.checkState(JSON.parse(JSON.stringify(state))), state);
  const bad = structuredClone(state); bad.heads.x.stays[0].to = 99;
  for (const x of [null, {}, [], { version: 1 }, { version: 2, heads: {} }, bad]) assert.throws(() => M.checkState(x), /format/);
});

test('personnes : ajout sans doublon, attribution, suppression qui garde les douches', () => {
  const state = { ...M.emptyState(), current: 'x', heads: { x: head() } }, h = state.heads.x;
  const lea = M.addPerson(state, ' Léa '), paul = M.addPerson(state, 'Paul');
  assert.equal(M.addPerson(state, 'lea'), lea);
  assert.deepEqual(state.people.map((p) => p.name), ['Léa', 'Paul']);
  M.assign(h, '1-1', lea); M.assign(h, '2-2', lea); M.assign(h, '2-2', paul); M.assign(h, '3-3', paul); M.assign(h, '3-3', null);
  assert.deepEqual([M.showersOf(state, lea), M.showersOf(state, paul)], [1, 1]);
  assert.deepEqual(M.checkState(JSON.parse(JSON.stringify(state))), state);
  const all = h.periods.flatMap((p) => p.showers);
  assert.deepEqual(['all', 'none', lea].map((f) => all.filter(M.keep(f)).length), [5, 3, 1]);
  M.removePerson(state, lea);
  assert.equal(all.length, 5); assert.equal('who' in all[0], false); assert.equal(all[1].who, paul);
});
test('comparaison : la moyenne la plus basse en premier, moins de 5 L exclus', () => {
  const people = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }], w = (who, v) => ({ v, who });
  const { ranked, others, group } = M.compare(people, [w(1, 40), w(1, 50), w(2, 30), w(2, 3), w(3, 2), { v: 90 }], 'v');
  assert.deepEqual(ranked.map((r) => [r.person.name, r.value, r.list.length]), [['B', 30, 1], ['A', 45, 2]]);
  assert.deepEqual(others.map((r) => r.person.name), ['C']);
  assert.equal(group, 40); // les douches non attribuées ne comptent pas
});
test('couleurs : une barre change de couleur à chaque seuil', () => {
  const leds = [10, 20, 30, 40].map((litres) => ({ litres })), cut = (v) => M.bands(leds, v).map((b) => [b.i, b.v]);
  assert.deepEqual(cut(8), [[0, 8]]);
  assert.deepEqual(cut(10), [[0, 10]]);
  assert.deepEqual(cut(36), [[0, 10], [1, 10], [2, 10], [3, 6]]);
  assert.deepEqual(cut(75).at(-1), [3, 45]);
  assert.equal(M.bands([{ litres: 20 }, { litres: 5 }, { litres: 30 }, { litres: 40 }], 35).reduce((x, b) => x + b.v, 0), 35); // réglages incohérents
});
test('données de la version 1.3 : reprises, onglet Énergie en € devenu onglet €', () => {
  const old = { version: 1, current: 'x', heads: { x: head() }, settings: { mode: 'e', euro: true, price: 0.31, cold: 10 } };
  const s2 = M.checkState(structuredClone(old));
  assert.deepEqual(s2.settings, { mode: 'c', price: 0.31, water: 0.004, cold: 10 });
  assert.deepEqual([s2.people, s2.heads], [[], old.heads]);
  old.heads.x.periods[0].showers[0].who = 7; // personne inconnue
  assert.equal('who' in M.checkState(old).heads.x.periods[0].showers[0], false);
  assert.throws(() => M.checkState({ ...old, people: [{ id: 'a' }] }), /format/);
});
