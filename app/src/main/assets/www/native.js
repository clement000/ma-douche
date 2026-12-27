// Pont avec Kotlin (MainActivity). Chaque appel reçoit un numéro ; Kotlin répond par window.nativeReply.
const waiting = new Map();
let next = 1;
window.nativeReply = (id, error, value) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (error) w?.reject(new Error(error)); else w?.resolve(value);
};
const call = (method, ...args) => new Promise((resolve, reject) => {
  const id = next++;
  waiting.set(id, { resolve, reject });
  window.Android[method](id, ...args);
});
export const ble = {
  connect: async () => ({ address: await call('connect') }),
  read: (uuid) => call('read', uuid),
  write: (uuid, hex) => call('write', uuid, hex),
  disconnect: () => call('disconnect'),
};
export const load = () => window.Android.load();
export const save = (json) => window.Android.save(json);
export const exportFile = (name, text) => call('exportFile', name, text);
export const importFile = () => call('importFile');
export const keepScreenOn = (on) => window.Android.keepScreenOn(on);
export const version = () => window.Android.version();
