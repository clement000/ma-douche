import * as P from './protocol.js';

/** Au-delà de ce délai sans rien lire, on abandonne : l'eau ne coule sans doute pas. */
const GIVE_UP_MS = 90_000;
const FATAL = new Set(['permission', 'bluetooth', 'location', 'unsupported', 'refused']);

/**
 * Appelle `session(ble, info, progress)` une fois connecté, et recommence si la liaison tombe, jusqu'à ce qu'elle renvoie true.
 * `ble` : { connect(), read(uuid) → hex, write(uuid, hex), disconnect() }, chacun rejette une Error dont le message est un code.
 * Renvoie null si tout s'est bien passé, sinon le code de l'échec.
 */
async function withHead(ble, wantedId, session, { onStep = () => {}, cancelled = () => false, now = Date.now, pause = 1000 }) {
  let seen = wantedId, met = false, done = false, lastProgress = now(), failure = 'timeout';
  const progress = () => { lastProgress = now(); };
  while (!done && !cancelled() && now() - lastProgress < GIVE_UP_MS) {
    try {
      onStep({ step: met ? 'reconnecting' : 'searching' });
      const { address } = await ble.connect();
      const id = (await optional(ble, P.CHAR.deviceId)) ?? address;
      if (seen && seen !== id) throw new Error('other');
      seen = id;
      met = true;
      progress();
      done = await session(id, progress);
    } catch (e) {
      if (FATAL.has(e.message)) { await ble.disconnect(); throw e; }
      failure = met ? 'lost' : e.message === 'other' ? 'other' : 'timeout';
    }
    await ble.disconnect();
    if (!done && !cancelled()) await new Promise((r) => setTimeout(r, pause));
  }
  return done ? null : cancelled() ? 'cancelled' : failure;
}

/**
 * Relit les douches que le téléphone ne connaît pas encore.
 * `lastKnown(id)` → { index, volume } de la dernière douche connue de ce pommeau, ou null.
 */
export async function readShowers(ble, lastKnown, options = {}) {
  const { onStep = () => {}, cancelled = () => false } = options, found = new Map();
  let head = null, reset = false;
  const failure = await withHead(ble, null, async (id, progress) => {
    const count = P.parseHistoryCount(P.fromHex(await ble.read(P.CHAR.historyCount)));
    head = {
      id,
      firmware: text(await optional(ble, P.CHAR.firmware)),
      hardware: number(await optional(ble, P.CHAR.hardware)),
      leds: await optional(ble, P.CHAR.leds),
    };
    const last = lastKnown(id);
    reset ||= !!last && count < last.index;
    // On relit aussi la dernière connue : elle a pu être lue alors que l'eau coulait encore.
    let i = last && !reset ? last.index : 1;
    const total = count - i + (last && !reset ? 0 : 1);
    for (; i <= count; i++) {
      if (cancelled()) return false;
      if (found.has(i)) continue;
      const record = await readRecord(ble, i);
      if (last && !reset && i === last.index && record && record.volume < last.volume) {
        reset = true; found.clear(); i = 0; // même numéro, autre douche : mémoire remise à zéro
        continue;
      }
      if (record) found.set(i, record);
      progress();
      onStep({ step: 'reading', done: Math.min(found.size, total), total });
    }
    return true;
  }, options);
  if (!head || (failure && !found.size)) throw new Error(failure);
  return { head, reset, complete: !failure, records: [...found.values()].sort((a, b) => a.index - b.index) };
}

/** Lit les couleurs du pommeau `id`. Si `litres` est donné, change les paliers et vérifie en relisant. Renvoie la trame. */
export async function syncLeds(ble, id, litres, options = {}) {
  if (litres && !P.validLitres(litres)) throw new Error('refused');
  const { onStep = () => {}, cancelled = () => false } = options;
  let leds = null;
  const failure = await withHead(ble, id, async () => {
    leds = await ble.read(P.CHAR.leds);
    if (!/^[0-9a-f]{32}/.test(leds)) throw new Error('refused');
    const wanted = litres ? P.withLitres(leds, litres) : leds;
    if (cancelled()) return false;
    if (leds === wanted) return true;
    onStep({ step: 'writing' });
    await ble.write(P.CHAR.leds, wanted);
    leds = await ble.read(P.CHAR.leds);
    if (leds !== wanted) throw new Error('refused');
    return true;
  }, options);
  if (failure) throw new Error(failure);
  return leds;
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
