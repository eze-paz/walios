// The tab's one Linux: a module worker that holds the machine (machine.js) and serves every conversation of the tab.
// Made by tab.js. Messages: {t:'open', sid, port} a conversation on its own MessagePort (walios's kernel messages both ways);
// {t:'end', sid} it is over; {t:'boot'} start Linux now; {t:'mem', id} -> {t:'mem', id, pool, sessions, bootMs};
// {t:'ctl', id, argv, stdin} -> {t:'ctl', id, code, out, err}: a command in Linux's base namespace (tests, diagnosis).
// Out: {t:'machine-up', ms}, {t:'machine-dead', why}.
import { startMachine } from './machine.js';
import { wiredPlugs } from './walios-plugs.js';
import './node-host.js';   // self.penguinNode: node's worker
let mach = null, booting = null;
const convs = new Map();   // sid -> { s, port, ended }
const log = (s) => { if (self.PENGUIN_DEBUG) console.log(s); };
function get() {
  if (mach && !mach.dead) return Promise.resolve(mach);
  return (booting ??= wiredPlugs().then((plugs) => startMachine({ post: (m) => self.postMessage(m), log, plugs })).then((m) => {
    mach = m; booting = null; self.postMessage({ t: 'machine-up', ms: m.bootMs });
    m.onDead = (e) => { self.postMessage({ t: 'machine-dead', why: String((e && e.message) || e) }); for (const [sid, c] of convs) if (c.s && c.s.mach === m) { try { c.port.postMessage({ t: '__error', message: 'the Linux machine stopped' }); } catch (_) {} } };
    return m;
  }, (e) => { booting = null; throw e; }));
}
self.onmessage = async ({ data: d }) => {
  if (d.url && (d.t === 'open' || !self.PENGUIN_WALIOS_BASE)) self.PENGUIN_WALIOS_BASE = d.url;   // walios's kernel url (relative manifest entries): the host's own wins
  if (d.t === 'open') {
    const c = { s: null, port: d.port, q: [], ended: false }; convs.set(d.sid, c);
    c.port.onmessage = (e) => { if (c.s) c.s.handle(e.data); else c.q.push(e.data); };
    try { const M = await get(); if (c.ended) return; c.s = M.session(d.sid, (m, tr) => c.port.postMessage(m, tr || [])); for (const m of c.q) c.s.handle(m); c.q = null; }
    catch (e) { try { c.port.postMessage({ t: '__error', message: 'Linux did not start: ' + ((e && e.message) || e) }); } catch (_) {} }
  } else if (d.t === 'end') {
    const c = convs.get(d.sid); if (!c) return; convs.delete(d.sid); c.ended = true; try { c.port.close(); } catch (_) {}
    if (c.s) await c.s.end();
  } else if (d.t === 'boot') get().catch(() => {});
  else if (d.t === 'ctl') { try { const M = await get(); self.postMessage({ t: 'ctl', id: d.id, ...(await M.ctl(d.argv, { stdin: d.stdin })) }); } catch (e) { self.postMessage({ t: 'ctl', id: d.id, code: -1, out: '', err: String(e) }); } }   // a command in the base namespace (tests, diagnosis)
  else if (d.t === 'mem') self.postMessage({ t: 'mem', id: d.id, pool: mach && mach.memory(), sessions: mach ? mach.sessions.size : 0, bootMs: mach && mach.bootMs });
};
