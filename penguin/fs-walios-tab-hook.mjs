// HOOK=./fs-walios-tab-hook.mjs for run-chrome.mjs: one Linux, two conversations (c1, c2) on the same two walios file devices
// (fs-walios.js waliosTab), against walios's own opfs-worker.js (/bin/walios-opfs-worker.js), one SAB channel and scope each.
// The page writes what waliosTab says each conversation needs (initLines, beforeRun with $M = /c1, /c2) to OPFS c1/.wf-lines.sh,
// which the guest runs from the bridge: the lines tested are the real ones. window.__tab, __fsop(sid, m), __ev as in fs-walios-hook.mjs.
import * as H from './fs-hook.mjs';
export const { launch, files, init, serve, after } = H;
export const page = H.page + `
window.__ev = []; const fwait = new Map();
const ow = new Worker('/bin/walios-opfs-worker.js'); const owFirst = new Promise((r) => ow.addEventListener('message', r, { once: true }));
window.__plugins = async () => { const t = performance.now();
  await Promise.race([owFirst, new Promise((r) => setTimeout(r, 2000))]);
  const cfg = { t: 'host-cfg', appDir: 'app' }, sabs = { c1: new SharedArrayBuffer(32 + (1 << 20)), c2: new SharedArrayBuffer(32 + (1 << 20)) };
  ow.postMessage(cfg); ow.postMessage({ t: 'sab', sab: sabs.c1, scope: 'c1' }); ow.postMessage({ t: 'sab', ch: 1, sab: sabs.c2, scope: 'c2' });
  await new Promise((r) => setTimeout(r, 300));
  const { waliosTab } = await import('/fs-walios.js');
  const tab = window.__tab = await waliosTab({ post: (sid, m) => { window.__ev.push([sid, m]); if (m.t === 'fsop-r' && fwait.has(m.id)) { fwait.get(m.id)(m); fwait.delete(m.id); } console.log('[out] event ' + sid + ' ' + JSON.stringify(m, (k, v) => v instanceof ArrayBuffer ? '<' + v.byteLength + ' bytes>' : v).slice(0, 160)); } });
  window.__st.walios = tab;
  let sh = tab.initLines() + '\\n';
  for (const sid of ['c1', 'c2']) { await tab.hostCfg(sid, cfg); await tab.opfsSab(sid, { sab: sabs[sid], scope: sid });
    sh += 'M=/' + sid + '\\n' + await tab.beforeRun(sid, { disk: '/root', diskStore: '.walios-image', diskPrefix: 'chats/' + sid, opfs: '/root/app', links: { '/files': '/root' } }) + '\\n'; }
  console.log('[out] lines: ' + JSON.stringify(sh));
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('c1', { create: true }), w = await (await d.getFileHandle('.wf-lines.sh', { create: true })).createWritable(); await w.write(sh); await w.close();
  window.__storageMs = performance.now() - t; return tab.devices; };
let fid = 0; window.__fsop = (sid, m) => new Promise((r) => { const id = 'p' + (++fid); fwait.set(id, r); window.__tab.fsop(sid, { t: 'fsop', id, ...m }); });
`;
