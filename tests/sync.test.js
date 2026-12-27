import test from 'node:test';
import assert from 'node:assert/strict';
import { readShowers, syncLeds } from '../app/src/main/assets/www/sync.js';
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

test('couleurs : ne change que les litres, puis relit', async () => {
  const head = fakeHead([], { id: 'aa' });
  assert.equal(await syncLeds(head, 'aa', null, { pause: 0 }), '0a00ff00140000ff1eff00ff28ff0000');
  assert.deepEqual(head.log, []);
  assert.equal(await syncLeds(head, 'aa', [5, 12, 30, 45], { pause: 0 }), '0500ff000c0000ff1eff00ff2dff0000');
  assert.deepEqual(head.log, [['ca1d', '0500ff000c0000ff1eff00ff2dff0000']]);
  await syncLeds(head, 'aa', [5, 12, 30, 45], { pause: 0 });
  assert.equal(head.log.length, 1); // déjà à jour : rien à écrire
});
test('couleurs : jamais sur un autre pommeau, ni de valeurs invalides', async () => {
  let t = 0;
  const head = fakeHead([], { id: 'bb' }), options = { pause: 0, now: () => (t += 10_000) };
  await assert.rejects(syncLeds(head, 'aa', [1, 2, 3, 4], options), /other/);
  for (const bad of [[1, 2, 3], [5, 5, 6, 7], [0, 1, 2, 3], [1, 2, 3, 101], [1, 2.5, 3, 4]]) await assert.rejects(syncLeds(head, 'bb', bad), /refused/);
  assert.deepEqual(head.log, []);
  await assert.rejects(syncLeds(fakeHead([], { id: 'aa', stubborn: true }), 'aa', [1, 2, 3, 4]), /refused/);
});
test('la synchro garde les couleurs lues', async () => {
  const state = M.emptyState(); await run(state, fakeHead([frame(1, 10)]), 1000);
  assert.equal(only(state).leds, '0a00ff00140000ff1eff00ff28ff0000');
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
