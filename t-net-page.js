const o = { push(s) { console.log('[out] ' + s); } }, t = async (n, f) => { const a = performance.now(); try { const r = await f(); o.push((r === true ? 'ok   ' : 'FAIL ') + n + ' ' + (r === true ? ((performance.now() - a) / 1000).toFixed(2) + ' s' : JSON.stringify(r))); } catch (e) { o.push('FAIL ' + n + ' ' + e.message); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), hex = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
for (const p of [8000, 8001, 8002, 8003]) for (let i = 0; i < 200; i++) { try { (await net.connect(p)).close(); break; } catch { await sleep(200); } }
await t('page: web server on every address', async () => (await (await net.fetch(8000, '/')).text()) === '<h1>from Linux</h1>\n');
await t('page: web server on 127.0.0.1 only', async () => (await (await net.fetch(8001, '/')).text()) === '<h1>from Linux</h1>\n');
await t('page: web server on 10.0.2.15 only', async () => (await (await net.fetch(8002, '/')).text()) === '<h1>from Linux</h1>\n');
await t('page: status', async () => { const r = await net.fetch(8000, '/nothing'); await r.text(); return r.status === 404; });
await t('page: nobody listens', async () => { try { await net.connect(8555); return 'connected'; } catch (e) { return e.code === 'ECONNREFUSED'; } });
let big; await t('page: 50 MB from Linux', async () => { big = new Uint8Array(await (await net.fetch(8000, '/big')).arrayBuffer()); return big.length === 50000000; });
await t('page: 50 MB to Linux and back its checksum', async () => { const c = await net.connect(8003), w = c.writable.getWriter(); await w.write(big); await w.close(); return (await new Response(c.readable).text()) === big.length + ' ' + await hex(big); });
await t('page: a page that does not read', async () => { const r = await net.fetch(8000, '/big'), rd = r.body.getReader(); await rd.read(); await sleep(1500); const s = await net.stats(); await rd.cancel(); return s.up < 5000000 && s.queued < 5000000 || s; });
await t('page: 100 connections at once', async () => { const cs = await Promise.all(Array.from({ length: 100 }, () => net.connect(8003))); return (await Promise.all(cs.map(async (c, i) => { const w = c.writable.getWriter(); await w.write('n' + i); await w.close(); return (await new Response(c.readable).text()).startsWith(('n' + i).length + ' '); }))).every(Boolean); });
await t('page: connections are gone afterwards', async () => { let s; for (let i = 0; i < 30; i++) { s = await net.stats(); if (s.open === 0) return true; await sleep(200); } return s; });
o.push('     ' + JSON.stringify(await net.stats())); const c = await net.connect(8099); await c.writable.getWriter().close(); return 'finished';
