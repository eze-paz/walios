// NETPAGE file (NETCFG='{"wisp":"sab"}'): one network, several walios wisp-sab buffers, as a walios host gives one per conversation and ends
// that conversation's worker when it drops it (net.addWispSab / net.dropWispSab). Linux runs t-net-multi.sh; the two take turns through
// connections the page opens to ports in Linux. RELAY: net-hook.mjs gives it.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), say = (s) => console.log('[out] ' + s);
const kick = async (port) => { for (let i = 0; i < 600; i++) { try { (await net.connect(port)).close(); return; } catch { await sleep(100); } } throw new Error('nothing listens on ' + port); };
const wisp = async () => { const w = (await net.stats()).wisp; return w.sab + ' of ' + w.sabs; };
const { startWispWorker } = await import('/host/dist/net-host.js'), url = '/walios/kernel/wisp-worker.js';
net.addWispSab('b', await startWispWorker(url, RELAY)); await kick(6101);
await kick(6102); net.dropWispSab(''); say('     dropped the buffer in use; now using: ' + await wisp());
await kick(6103); net.dropWispSab('b'); say('     dropped b; now using: ' + await wisp()); await kick(6104);
await kick(6105); net.addWispSab('c', await startWispWorker(url, RELAY)); say('     added c; now using: ' + await wisp()); await kick(6106);
await kick(8099); return 'finished';
