import * as P from './protocol.js';

/** Au-delà de ce délai sans rien lire, on abandonne : l'eau ne coule sans doute pas. */
const GIVE_UP_MS = 90_000;
const FATAL = new Set(['permission', 'bluetooth', 'location', 'unsupported']);

/**
 * Relit les douches que le téléphone ne connaît pas encore, en réessayant si la liaison tombe.
 * `ble` : { connect(), read(uuid) → hex, write(uuid, hex), disconnect() }, chacun rejette une Error dont le message est un code.
 * `lastKnown(id)` → { index, raw, volume } de la dernière douche connue de ce pommeau, ou null.
 */
export async function readShowers(ble, lastKnown, { onStep = () => {}, cancelled = () => false, now = Date.now, pause = 1000 } = {}) {
  const found = new Map();
  let head = null, reset = false, complete = false, count = 0, lastProgress = now(), failure = 'timeout';

  while (!complete && !cancelled() && now() - lastProgress < GIVE_UP_MS) {
    try {
      onStep({ step: head ? 'reconnecting' : 'searching' });
      const { address } = await ble.connect();
      const id = (await optional(ble, P.CHAR.deviceId)) ?? address;
      if (head && head.id !== id) throw new Error('other');
      count = P.parseHistoryCount(P.fromHex(await ble.read(P.CHAR.historyCount)));
      head = {
        id,
        firmware: text(await optional(ble, P.CHAR.firmware)),
        hardware: number(await optional(ble, P.CHAR.hardware)),
      };
      lastProgress = now();
      const last = lastKnown(id);
      reset ||= !!last && count < last.index;
      // On relit aussi la dernière connue : elle a pu être lue alors que l'eau coulait encore.
      let i = last && !reset ? last.index : 1;
      const total = count - i + (last && !reset ? 0 : 1);
      for (; i <= count; i++) {
        if (cancelled()) break;
        if (found.has(i)) continue;
        const record = await readRecord(ble, i);
        if (last && !reset && i === last.index) {
          if (record && record.volume < last.volume) { // même numéro, autre douche : mémoire remise à zéro
            reset = true; found.clear(); i = 0;
            continue;
          }
        }
        if (record) found.set(i, record);
        lastProgress = now();
        onStep({ step: 'reading', done: Math.min(found.size, total), total });
      }
      complete = !cancelled();
    } catch (e) {
      if (FATAL.has(e.message)) throw e;
      failure = head ? 'lost' : e.message === 'other' ? 'other' : 'timeout';
    }
    await ble.disconnect();
    if (!complete && !cancelled()) await new Promise((r) => setTimeout(r, pause));
  }
  if (!head || (!complete && !found.size)) throw new Error(cancelled() ? 'cancelled' : failure);
  return { head, reset, complete, records: [...found.values()].sort((a, b) => a.index - b.index) };
}

async function readRecord(ble, index) {
  await ble.write(P.CHAR.historySelect, P.historySelector(index));
  const record = P.parseHistoryRecord(P.fromHex(await ble.read(P.CHAR.historyRecord)));
  return record.index === index ? record : null; // le pommeau peut ne plus avoir les plus anciennes
}
async function optional(ble, uuid) {
  try { return await ble.read(uuid); } catch (e) { if (e.message === 'lost') throw e; return null; }
}
const text = (hex) => hex && new TextDecoder().decode(P.fromHex(hex)).replace(/\0/g, '');
const number = (hex) => (hex ? P.fromHex(hex).getUint8(0) : null);
