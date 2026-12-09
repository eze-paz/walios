'use strict';
// DESKTOP ONLY. Two more stream kinds for the relay on the user's PC (wisp.js onConnect):
//
//   0x02 UDP     standard WISP: the stream is a connected UDP socket to host:port, and every
//                DATA frame is one datagram, both ways. Off on the server, whose public address
//                must not send UDP for anyone (amplification).
//   0x80 SERIAL  sandpie extension: host = a COM port name ("COM3"); DATA frames are the bytes
//                read and written. walios opens /dev/ttyS<N> as COM<N+1> (the WSL convention).
//                Control frames, client → relay, on the stream's id:
//                  0xF7 SERIALCFG [baud:u32][dataBits:u8][parity:u8 0 none 1 odd 2 even
//                                  3 mark 4 space][stopBits:u8 1|2][rtscts:u8]
//                  0xF8 SIGNALS   [dtr:u8][rts:u8][brk:u8]   (0/1, 0xFF = leave as is)
//                and, on a request id of its own, 0xF9 SERIALLIST → 0xF9 reply, utf8 lines
//                "COM3\t<manufacturer>".
// The port opens at 9600 8N1, as Linux opens a tty, until the guest's tcsetattr says otherwise.
const dgram = require('dgram');
const net = require('net');

const PARITY = ['none', 'odd', 'even', 'mark', 'space'];

function openUdp({ stream, host, port, entry, streams, wisp, close, resolve, log }) {
  return (async () => {
    let ip;
    try { ip = await resolve(host); } catch (e) {
      log.warn?.(`[wisp] udp ${host}: ${e.message}`);
      if (streams.delete(stream)) close(stream, e.blocked ? 0x48 : 0x42);
      return;
    }
    if (!streams.has(stream)) return;
    const s = dgram.createSocket(net.isIPv6(ip) ? 'udp6' : 'udp4');
    let gone = false;
    const destroy = () => { if (gone) return; gone = true; try { s.close(); } catch (_) {} };
    s.on('message', (m) => { entry.rx += m.length; wisp(0x02, stream, m); });
    s.on('error', (e) => {
      log.warn?.(`[wisp] udp ${host}:${port}: ${e.message}`);
      destroy();
      if (streams.delete(stream)) close(stream, entry.sock ? 0x03 : 0x42);
    });
    s.connect(port, ip, () => {
      if (!streams.has(stream)) return destroy();
      entry.sock = { write: (b) => s.send(b), destroy };
      for (const c of entry.pending) s.send(c);
      entry.pending = [];
    });
  })();
}

function openSerial({ stream, name, entry, streams, wisp, close, SerialPort, log }) {
  return (async () => {
    if (!SerialPort || !/^COM\d{1,3}$/i.test(name)) { if (streams.delete(stream)) close(stream, 0x41); return; }
    let cfg = { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, rtscts: false };
    // busy: a reconfigure queued or running. Writes wait for it (tcsetattr then write must
    // reach the port with the new settings, not the one being closed).
    let port = null, reopening = false, busy = 0, chain = Promise.resolve();
    const open = () => new Promise((ok, no) => {
      const p = new SerialPort({ path: name, ...cfg, autoOpen: false });
      p.open((e) => (e ? no(e) : ok(p)));
    });
    const attach = (p) => {
      p.on('data', (d) => { entry.rx += d.length; wisp(0x02, stream, d); });
      p.on('error', (e) => log.warn?.(`[wisp] ${name}: ${e.message}`));
      // Only the CURRENT port's close ends the stream: a reopen's old port reports its close late.
      p.on('close', () => { if (p === port && !reopening && streams.delete(stream)) close(stream, 0x02); });
    };
    try { port = await open(); } catch (e) {
      log.warn?.(`[wisp] ${name}: ${e.message}`);
      if (streams.delete(stream)) close(stream, 0x42);
      return;
    }
    if (!streams.has(stream)) { port.close(() => {}); return; }
    attach(port);
    const write = (b) => { if (port && port.isOpen && !busy) port.write(b); else entry.pending.push(Buffer.from(b)); };
    const flush = () => { if (!port || !port.isOpen || busy) return; const q = entry.pending; entry.pending = []; for (const c of q) port.write(c); };
    entry.sock = {
      write,
      destroy: () => { const p = port; port = null; if (p && p.isOpen) p.close(() => {}); },
      // tcsetattr: only the speed changed → update in place; anything else → reopen.
      configure: (want) => { busy++; chain = chain.then(async () => {
        if (!port) return;
        const next = { ...cfg, ...want };
        if (JSON.stringify(next) === JSON.stringify(cfg)) return;
        const speedOnly = ['dataBits', 'parity', 'stopBits', 'rtscts'].every((k) => next[k] === cfg[k]);
        cfg = next;
        if (speedOnly) { await new Promise((ok) => port.update({ baudRate: cfg.baudRate }, () => ok())); return; }
        reopening = true;
        await new Promise((ok) => port.close(() => ok()));
        try { port = await open(); attach(port); } catch (e) {
          log.warn?.(`[wisp] ${name} reopen: ${e.message}`); port = null;
          reopening = false; if (streams.delete(stream)) close(stream, 0x03); return;
        }
        reopening = false;
      }).catch(() => {}).finally(() => { busy--; flush(); }); },
      signals: (set) => { chain = chain.then(() => new Promise((ok) => { if (!port || !port.isOpen) return ok(); port.set(set, () => ok()); })).catch(() => {}); },
    };
    const q = entry.pending; entry.pending = []; for (const c of q) port.write(c);
  })();
}

// 0xF7 payload → serialport options
function parseSerialCfg(p) {
  if (p.length < 8) return null;
  return { baudRate: p.readUInt32LE(0) || 9600, dataBits: [5, 6, 7, 8].includes(p[4]) ? p[4] : 8,
    parity: PARITY[p[5]] || 'none', stopBits: p[6] === 2 ? 2 : 1, rtscts: !!p[7] };
}
// 0xF8 payload → serialport set() options (0xFF = unchanged)
function parseSignals(p) {
  const o = {};
  if (p.length > 0 && p[0] !== 0xff) o.dtr = !!p[0];
  if (p.length > 1 && p[1] !== 0xff) o.rts = !!p[1];
  if (p.length > 2 && p[2] !== 0xff) o.brk = !!p[2];
  return o;
}
async function listSerial(SerialPort) {
  if (!SerialPort) return '';
  try { return (await SerialPort.list()).map((p) => `${p.path}\t${p.manufacturer || p.friendlyName || ''}`).join('\n'); }
  catch (_) { return ''; }
}

module.exports = { openUdp, openSerial, parseSerialCfg, parseSignals, listSerial };
