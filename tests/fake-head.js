/** Faux pommeau : `showers` = trames brutes hexadécimales, dans l'ordre des numéros. */
export function fakeHead(showers, { id = 'aabbccddeeff001122334455', dropAfter = Infinity, unreachable = 0, leds = '0a00ff00140000ff1eff00ff28ff0000', stubborn = false, soap = 'b400', refuse = false } = {}) {
  let selected = 0, reads = 0, tries = 0, up = false;
  const le = (n) => (n & 255).toString(16).padStart(2, '0') + (n >> 8).toString(16).padStart(2, '0');
  const head = {
    showers, leds, soap, log: [], busy: false,
    async op(f) {
      if (head.busy) throw new Error('deux demandes en même temps');
      head.busy = true;
      await new Promise((r) => setTimeout(r));
      head.busy = false;
      if (!up) throw new Error('lost');
      return f();
    },
    async connect() { if (tries++ < unreachable) throw new Error('timeout'); up = true; return { address: '00:11:22:33:44:55' }; },
    async disconnect() { up = false; },
    read: (uuid) => head.op(() => {
      if (uuid === 'ca23') {
        if (++reads > dropAfter) { dropAfter = Infinity; up = false; throw new Error('lost'); }
        return head.showers[selected - 1];
      }
      const v = { ca28: id, ca24: '0900', ca1d: head.leds, ca33: head.soap, '2a26': '3930303430343030', ca21: `0000${le(head.showers.length)}` }[uuid];
      if (!v) throw new Error('missing');
      return v;
    }),
    write: (uuid, hex) => head.op(() => { head.log.push([uuid, hex]); if (uuid !== 'ca22') { if (refuse) throw new Error('gatt-3'); if (!stubborn) head[uuid === 'ca1d' ? 'leds' : 'soap'] = hex; return; } selected = parseInt(hex.slice(2) + hex.slice(0, 2), 16); }),
  };
  return head;
}
export const frame = (n, v, t = 38, f = 90) => {
  const b = (x) => x.toString(16).padStart(2, '0');
  return b(n & 255) + b(n >> 8) + b(v & 255) + b(v >> 8) + b(t * 2) + b(f) + '0000';
};
