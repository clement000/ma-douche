import test from 'node:test';
import assert from 'node:assert/strict';
import { readShowers, syncConfig } from '../app/src/main/assets/www/sync.js';
import * as M from '../app/src/main/assets/www/model.js';
import { fakeHead, frame } from './fake-head.js';

const run = async (state, head, now, opts = {}) => {
  const r = await readShowers(head, (id) => M.lastKnown(state, id), { pause: 0, ...opts });
  return { r, n: M.applySync(state, r, now) };
};
const only = (state) => state.heads[state.current];
const numbers = (state) => only(state).periods.map((p) => p.showers.map((s) => s.n));

test('première synchro, puis seulement les nouvelles', async () => {
  const state = M.emptyState(), head = fakeHead([frame(1, 10), frame(2, 20)]);
  assert.equal((await run(state, head, 1000)).n, 2);
  head.showers.push(frame(3, 30));
  head.log.length = 0;
  assert.equal((await run(state, head, 2000)).n, 1);
  assert.deepEqual(numbers(state), [[1, 2], [3]]);
  assert.deepEqual(head.log, [['ca22', '0200'], ['ca22', '0300']]); // la 2 est relue, pas la 1
  assert.equal(only(state).periods[1].since, 1000);
});
test('une synchro sans nouveauté borne quand même la période suivante', async () => {
  const state = M.emptyState(), head = fakeHead([frame(1, 10)]);
  await run(state, head, 1000); assert.equal((await run(state, head, 2000)).n, 0);
  head.showers.push(frame(2, 20)); await run(state, head, 3000);
  assert.deepEqual(only(state).periods.map((p) => p.since), [null, 2000]);
});
test('pommeau vide', async () => {
  const state = M.emptyState();
  assert.equal((await run(state, fakeHead([]), 1000)).n, 0);
  assert.equal(only(state).lastSync, 1000);
});
test('la dernière douche, lue en cours, est corrigée', async () => {
  const state = M.emptyState(), head = fakeHead([frame(1, 10)]);
  await run(state, head, 1000); head.showers[0] = frame(1, 25); await run(state, head, 2000);
  assert.deepEqual(only(state).periods.map((p) => p.showers.map((s) => s.v)), [[25]]);
});
test('coupure : reprend sans rien relire ni perdre', async () => {
  const state = M.emptyState(), head = fakeHead([1, 2, 3, 4, 5].map((n) => frame(n, 10 + n)), { dropAfter: 3, unreachable: 2 });
  const { r } = await run(state, head, 1000);
  assert.equal(r.complete, true);
  assert.deepEqual(numbers(state), [[1, 2, 3, 4, 5]]);
  assert.equal(head.log.length, 6); // 5 douches, dont une demandée deux fois
});
test('annulation au milieu : la synchro suivante complète la même période', async () => {
  const state = M.emptyState(), head = fakeHead([1, 2, 3, 4].map((n) => frame(n, 10 + n)));
  let stop = false;
  const { r } = await run(state, head, 1000, { cancelled: () => stop, onStep: (s) => { stop = s.done === 2; } });
  assert.equal(r.complete, false); assert.equal(only(state).periods[0].partial, true);
  await run(state, head, 2000);
  assert.deepEqual(numbers(state), [[1, 2, 3, 4]]); assert.equal(only(state).periods[0].partial, false);
});
test('mémoire remise à zéro : les anciennes douches restent', async () => {
  for (const after of [[frame(1, 7)], [frame(1, 7), frame(2, 8), frame(3, 9)]]) {
    const state = M.emptyState();
    await run(state, fakeHead([frame(1, 50), frame(2, 60)]), 1000);
    await run(state, fakeHead(after), 2000);
    assert.deepEqual(numbers(state), [[1, 2], after.map((_, i) => i + 1)]);
    const keys = M.view(only(state), state.settings).flatMap((p) => p.showers.map((s) => s.key));
    assert.equal(new Set(keys).size, keys.length);
  }
});
test('deux pommeaux restent séparés', async () => {
  const state = M.emptyState();
  await run(state, fakeHead([frame(1, 50)], { id: 'aa' }), 1000); await run(state, fakeHead([frame(1, 9)], { id: 'bb' }), 2000);
  assert.deepEqual(Object.keys(state.heads), ['aa', 'bb']); assert.equal(state.current, 'bb');
});
test('abandon après 90 s, et refus immédiat sans autorisation', async () => {
  let t = 0;
  await assert.rejects(readShowers(fakeHead([], { unreachable: Infinity }), () => null, { pause: 0, now: () => (t += 10_000) }), /timeout/);
  await assert.rejects(readShowers({ connect: async () => { throw new Error('permission'); }, disconnect: async () => {} }, () => null), /permission/);
});

const config = async (head, id, wanted, options) => { const got = {}; await syncConfig(head, id, wanted, (k, v) => { got[k] = v; }, { pause: 0, ...options }); return got; };
test('réglages : lit, ne change que ce qui diffère, puis relit', async () => {
  const head = fakeHead([], { id: 'aa' });
  assert.deepEqual(await config(head, 'aa', null), { leds: '0a00ff00140000ff1eff00ff28ff0000', pause: 180 });
  assert.deepEqual(head.log, []);
  assert.deepEqual(await config(head, 'aa', { litres: [5, 12, 30, 45], pause: 180 }), { leds: '0500ff000c0000ff1eff00ff2dff0000', pause: 180 });
  assert.deepEqual(head.log, [['ca1d', '0500ff000c0000ff1eff00ff2dff0000']]);
  assert.equal((await config(head, 'aa', { litres: [5, 12, 30, 45], pause: 300 })).pause, 300);
  assert.deepEqual(head.log.slice(1), [['ca33', '2c01']]);
  await config(head, 'aa', { litres: [5, 12, 30, 45], pause: 300 });
  assert.equal(head.log.length, 2); // déjà à jour : rien à écrire
});
test('réglages : jamais sur un autre pommeau, ni de valeurs invalides', async () => {
  let t = 0;
  const head = fakeHead([], { id: 'bb' });
  await assert.rejects(config(head, 'aa', { litres: [1, 2, 3, 4], pause: 60 }, { now: () => (t += 10_000) }), /other/);
  for (const litres of [[1, 2, 3], [5, 5, 6, 7], [0, 1, 2, 3], [1, 2, 3, 101], [1, 2.5, 3, 4]]) await assert.rejects(config(head, 'bb', { litres, pause: 60 }), /refused/);
  for (const pause of [9, 601, 60.5, NaN, undefined]) await assert.rejects(config(head, 'bb', { litres: [1, 2, 3, 4], pause }), /refused/);
  assert.deepEqual(head.log, []);
  await assert.rejects(config(fakeHead([], { id: 'aa', stubborn: true }), 'aa', { litres: [1, 2, 3, 4], pause: 60 }), /refused/);
});
test('réglages : une écriture refusée par le pommeau s’arrête après trois essais', async () => {
  const head = fakeHead([], { id: 'aa', refuse: true });
  await assert.rejects(config(head, 'aa', { litres: [10, 20, 30, 40], pause: 60 }), /refused/);
  assert.equal(head.log.length, 3);
});
test('réglages : un pommeau sans pause garde ses couleurs réglables', async () => {
  const head = fakeHead([], { id: 'aa', soap: null });
  assert.deepEqual(await config(head, 'aa', { litres: [1, 2, 3, 4], pause: null }), { leds: '0100ff00020000ff03ff00ff04ff0000', pause: null });
  await assert.rejects(config(head, 'aa', { litres: [1, 2, 3, 4], pause: 60 }), /refused/);
});
test('la synchro garde les réglages lus', async () => {
  const state = M.emptyState(); await run(state, fakeHead([frame(1, 10)]), 1000);
  assert.equal(only(state).leds, '0a00ff00140000ff1eff00ff28ff0000'); assert.equal(only(state).pause, 180);
  assert.equal(M.checkState(JSON.parse(JSON.stringify(state))).heads[state.current].leds, only(state).leds);
});

test('une synchro garde les personnes attribuées', async () => {
  const state = M.emptyState(), head = fakeHead([frame(1, 10), frame(2, 20)]);
  await run(state, head, 1000);
  const id = M.addPerson(state, 'Léa');
  M.assign(only(state), '1-2', id);
  head.showers[1] = frame(2, 24); head.showers.push(frame(3, 30)); // la n° 2 coulait encore
  await run(state, head, 2000);
  assert.deepEqual(only(state).periods.flatMap((p) => p.showers).map((s) => [s.n, s.v, s.who]), [[1, 10, undefined], [2, 24, id], [3, 30, undefined]]);
});
