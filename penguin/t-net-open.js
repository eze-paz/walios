// NETPAGE file: walios's page-to-Linux connections ('tcp-open') and 'listening', with walios's messages. Linux runs t-net-open.sh.
const o = { push(s) { console.log('[out] ' + s); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = async (n, f) => { const a = performance.now(); try { const r = await f(); o.push((r === true ? 'ok   ' : 'FAIL ') + n + ' ' + (r === true ? Math.round(performance.now() - a) + ' ms' : JSON.stringify(r))); } catch (e) { o.push('FAIL ' + n + ' ' + e.message); } };
// one connection the way walios's page makes it: a MessagePort, {t:'data', b} both ways; resolves with what came, in order
function open(port, send, { close = false } = {}) {
  const ch = new MessageChannel(), got = [], bytes = []; net.tcpOpen(port, ch.port2);
  return new Promise((done) => { ch.port1.onmessage = ({ data: d }) => { got.push(d.t);
    if (d.t === 'open') { for (const s of send) { const b = new TextEncoder().encode(s).buffer; ch.port1.postMessage({ t: 'data', b }, [b]); } if (close) ch.port1.postMessage({ t: 'close' }); }
    if (d.t === 'data') bytes.push(new Uint8Array(d.b));
    if (d.t === 'eof' || d.t === 'refused') { const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0)); let k = 0; for (const b of bytes) { all.set(b, k); k += b.length; } done({ got, n: all.length, text: all.length > 1e6 ? '' : new TextDecoder().decode(all), tail: new TextDecoder().decode(all.subarray(-30)), why: d.why }); } }; });
}
let closed = 0; net.onTcpClosed = () => closed++;
for (const p of [8000, 8002, 8005]) for (let i = 0; i < 600; i++) { try { (await net.connect(p)).close(); break; } catch { await sleep(200); } }   // Linux's web servers are up
await t('tcp-open: a web page', async () => { const r = await open(8000, ['GET / HTTP/1.0\r\n\r\n']); return (r.got[0] === 'open' && r.text.endsWith('<h1>from Linux</h1>\n') && r.got.at(-1) === 'eof') || r; });
await t('tcp-open: server on 10.0.2.15 only', async () => { const r = await open(8002, ['GET / HTTP/1.0\r\n\r\n']); return r.text.endsWith('<h1>from Linux</h1>\n') || r; });
await t('tcp-open: nobody listens', async () => { const r = await open(8555, []); return (r.got.join() === 'refused' && /nothing is listening on 127.0.0.1:8555/.test(r.why)) || r; });
await t('tcp-open: 50 MB from Linux', async () => { const r = await open(8000, ['GET /big HTTP/1.0\r\n\r\n']); return (r.n > 50000000 && r.n < 50001000) || { n: r.n, got: r.got.slice(0, 3) }; });
await t('tcp-open: page closes first', async () => { const ch = new MessageChannel(); net.tcpOpen(8003, ch.port2); await new Promise((r) => { ch.port1.onmessage = (e) => { if (e.data.t === 'open') r(); }; }); ch.port1.postMessage({ t: 'close' }); await sleep(300); const s = await net.stats(); return s.open <= 1 || s; });
net.setAutostart([{ ports: [7777], wait: 15000 }]); let kicked = 0; net.onAutostart = (A, port) => { kicked = port; net.connect(7776).then((c) => c.close(), () => {}); };   // the starter in Linux (t-net-open.sh)
await t('tcp-open: server started on its first client', async () => { const r = await open(7777, ['GET / HTTP/1.0\r\n\r\n']); return (r.got[0] === 'starting' && r.got.includes('open') && kicked === 7777 && r.text.endsWith('<h1>from Linux</h1>\n')) || { ...r, kicked }; });
await t('tcp-open: 100 at once', async () => { const rs = await Promise.all(Array.from({ length: 100 }, (_, i) => open(8005, ['GET / HTTP/1.0\r\n\r\n']))); const bad = rs.filter((r) => !r.text.endsWith('<h1>from Linux</h1>\n')); return !bad.length || { bad: bad.length, first: bad.slice(0, 2).map((r) => ({ got: r.got.join(), why: r.why, tail: r.tail, n: r.n })) }; });
await t('tcp-closed: told for each', async () => { await sleep(500); return closed >= 106 || closed; });
const { listeningPorts } = await import('/host/dist/net-host.js');
await t('listening: from /proc/net/tcp', async () => { const p = listeningPorts('  sl  local_address rem_address   st\n   0: 0100007F:1F41 00000000:0000 0A\n   1: 00000000:1F40 00000000:0000 0A\n   2: 0F02000A:1F42 00000000:0000 0A\n   3: 0100007F:1F40 0100007F:9C41 01\n   4: 0101A8C0:0050 00000000:0000 0A'); return p.join() === '8000,8001,8002' || p; });
o.push('     ' + JSON.stringify(await net.stats())); const c = await net.connect(8099); await c.writable.getWriter().close(); return 'finished';
