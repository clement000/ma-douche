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
  const [x, cold, unknown] = M.view({ periods: [period(1, [s(1, 40), s(2, 10, 8), s(3, 10, null, null)])] }, { cold: 12, price: 0.25 })[0].showers;
  assert.ok(Math.abs(x.e - 1.2095) < 1e-3); assert.ok(Math.abs(x.c - x.e / 4) < 1e-9); assert.equal(x.d, 8);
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
