// HOOK=./t-tmp-pjd-hook.mjs for run-chrome.mjs (pg-mem-caps): the machine's scratch folder (each conversation's /tmp, fs-walios.js) as Linux gets
// it: the images device (fs-worker.js 'walios-images') with its '.tmp' folder in browser storage, tag wimage. A fixed folder, so later boots
// of the same test find the results. The rest is fs-hook.mjs (profile on disk, BOOTS, FILES).
import * as H from './fs-hook.mjs';
export const { launch, files, init, serve, after } = H;
export const page = H.page + `
window.__plugins = async () => { const t = performance.now(), s = await storage({ kind: 'walios-images', tag: 'wimage' }); window.__st.wimage = s;
  const ok = await s.call('add', { sid: '.tmp', tmpFolder: '.penguin-tmp-pjd/t' }); console.log('[out] scratch folder: ' + JSON.stringify(ok));
  window.__storageMs = performance.now() - t; return [s.device]; };
`;
