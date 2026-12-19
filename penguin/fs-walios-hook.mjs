// HOOK=./fs-walios-hook.mjs for run-chrome.mjs: boots Penguin with walios's files (fs-walios.js) wired to walios's own kernel/opfs-worker.js,
// unchanged, served as /bin/walios-opfs-worker.js (fs-walios-test.sh copies it there). The rest is fs-hook.mjs (profile on disk, BOOTS, WHEN, FILES).
//   WRUN   JSON: the run message's file options (default: the image on /root, the bridge on /root/app, as a sandpie chat with its own /root)
//   WCFG   JSON: the host-cfg message (default appDir 'app', privateDirs ['/root/app/secrets'])
//   WSCOPE the bridge's scope (default 'app')
// In the page: window.__wf (waliosFiles()), window.__ev (every message it posted), window.__fsop(m) -> the fsop-r reply, window.__sh (beforeRun's lines).
import * as H from './fs-hook.mjs';
// remote.mjs passes on the settings it finds written like this: process.env.WRUN process.env.WCFG process.env.WSCOPE
const E = process.env;
export const { launch, files, init, serve, after } = H;
const RUN = E.WRUN || JSON.stringify({ disk: '/root', diskStore: '.walios-image', diskMigrate: { skip: ['app'], max: 512 << 20 }, opfs: '/root/app', opfsHidden: ['.mnt'] });
const CFG = E.WCFG || JSON.stringify({ t: 'host-cfg', appDir: 'app', privateDirs: ['/root/app/secrets'] });
export const page = H.page + `
window.__ev = []; const fwait = new Map();
const ow = new Worker('/bin/walios-opfs-worker.js'); const owFirst = new Promise((r) => ow.addEventListener('message', r, { once: true }));
const owReady = new Promise((r) => ow.addEventListener('message', (e) => { if (e.data && e.data.ready) r(e.data); }));
window.__plugins = async () => { const t = performance.now();
  await Promise.race([owFirst, new Promise((r) => setTimeout(r, 2000))]);
  const sab = new SharedArrayBuffer(32 + (1 << 20)), cfg = ${CFG}, scope = ${JSON.stringify(E.WSCOPE ?? 'app')};
  ow.postMessage(cfg); ow.postMessage({ t: 'sab', sab, scope }); await Promise.race([owReady, new Promise((r) => setTimeout(r, 5000))]);
  const { waliosFiles } = await import('/fs-walios.js');
  const wf = window.__wf = await waliosFiles({ post: (m) => { window.__ev.push(m); if (m.t === 'fsop-r' && fwait.has(m.id)) { fwait.get(m.id)(m); fwait.delete(m.id); } console.log('[out] event ' + JSON.stringify(m, (k, v) => v instanceof ArrayBuffer ? '<' + v.byteLength + ' bytes>' : v).slice(0, 200)); } });
  window.__st.walios = wf;
  await wf.hostCfg(cfg); await wf.opfsSab({ sab, scope });
  window.__sh = await wf.beforeRun(${RUN}); console.log('[out] beforeRun: ' + JSON.stringify(window.__sh));
  window.__storageMs = performance.now() - t; return wf.devices; };
let fid = 0; window.__fsop = (m) => new Promise((r) => { const id = 'p' + (++fid); fwait.set(id, r); window.__wf.fsop({ t: 'fsop', id, ...m }); });
`;
