import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../app/src/main/assets/www/protocol.js';
const v = P.fromHex;

test('douche relevée sur un pommeau v9', () => {
  const r = P.parseHistoryRecord(v('05001000505c4000'));
  assert.deepEqual([r.index, r.volume, r.temperature], [5, 16, 40]);
  assert.ok(Math.abs(r.flow - 4.89) < 0.01);
});
test('trames v8 (captures de kamaradclimber/hydrao-dump) : température et débit aberrants ignorés', () => {
  assert.equal(P.parseHistoryRecord(v('02003400876b0200')).temperature, null);
  assert.equal(P.parseHistoryRecord(v('0200010087090500')).flow, null);
});
test('nombre de douches et sélecteur', () => {
  assert.equal(P.parseHistoryCount(v('00003600')), 54);
  assert.equal(P.historySelector(0x136), '3601');
});
