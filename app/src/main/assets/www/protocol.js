// Décodage des registres BLE des pommeaux Hydrao. Fonctions pures, voir docs/PROTOCOLE.md.
export const CHAR = {
  firmware: '2a26', historyCount: 'ca21', historySelect: 'ca22', historyRecord: 'ca23', hardware: 'ca24', deviceId: 'ca28', leds: 'ca1d', pause: 'ca33',
};
const u16 = (v, o) => v.getUint16(o, true);
export const toHex = (v) =>
  Array.from({ length: v.byteLength }, (_, i) => v.getUint8(i).toString(16).padStart(2, '0')).join('');

export const parseHistoryCount = (v) => u16(v, 2);
/**
 * numéro u16, volume u16, température moyenne (demi-degrés), débit moyen (registre ca31 / 4),
 * puis 2 octets non élucidés. Le pommeau ne stocke pas de durée : on l'estime par volume / débit.
 */
export function parseHistoryRecord(v) {
  const volume = u16(v, 2), t = v.getUint8(4) / 2, f = 450 / v.getUint8(5);
  const flow = f < 40 ? f : null;
  return {
    index: u16(v, 0), volume, flow,
    temperature: t > 0 && t <= 60 ? t : null, // en v8 cet octet a un autre codage
    duration: flow ? Math.round((volume / flow) * 60) : null,
    raw: toHex(v),
  };
}
export const fromHex = (hex) => new DataView(Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16)).buffer);
export const historySelector = (index) => toHex(new DataView(new Uint16Array([index]).buffer));

/** Couleurs : 4 paliers de 4 octets (litres, R, V, B). Chaque palier donne le volume où sa couleur s'arrête. */
export const parseLeds = (hex) => {
  const v = fromHex(hex);
  return [0, 4, 8, 12].map((o) => ({ litres: v.getUint8(o), rgb: [1, 2, 3].map((i) => v.getUint8(o + i)) }));
};
/** Change les litres sans toucher au reste de la trame. */
export const withLitres = (hex, litres) =>
  litres.reduce((h, l, i) => h.slice(0, i * 8) + l.toString(16).padStart(2, '0') + h.slice(i * 8 + 2), hex);
export const validLitres = (l) => l.length === 4 && l.every((x, i) => Number.isInteger(x) && x >= 1 && x <= 100 && (!i || x > l[i - 1]));

/** Pause maximale, en secondes : l'eau coupée moins longtemps ne termine pas la douche. */
export const parsePause = (hex) => (/^[0-9a-f]{4}/.test(hex ?? '') ? u16(fromHex(hex), 0) : null);
export const withPause = (hex, seconds) => toHex(new DataView(new Uint16Array([seconds]).buffer)) + hex.slice(4);
export const validPause = (s) => Number.isInteger(s) && s >= 10 && s <= 600;
