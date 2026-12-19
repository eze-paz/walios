// walios's 'fbuf-open' under Penguin: the page reads Xvfb's screen where Xvfb draws it, without copies (kernel/walios-x11.js fbStart, unchanged).
// Xvfb (-fbdir /tmp) maps /tmp/Xvfb_screen0 shared; the adapter marks that mapping in the pool (pool.js FB), and every program lives in the one shared
// memory, so the answer is that memory's own buffer and the place in it: {t:'fbuf', path, buf, base, len}, as walios sends it.
// While marked, Xvfb's block is not moved or sent out for other programs, so `base` stays right. It can still move when Xvfb itself grows and no room
// is next to it; walios-x11.js reads `base` once, so the picture would then be wrong until the page opens the display again. Not seen; not tested.
// Like walios: tries for 8 s (Xvfb maps it when the session starts), saying {t:'starting'} once, then {t:'fbuf', ok: false, why}.
import { Pool } from './pool.js';
export function fbufOpen(mp, pool, t0 = 0) {
  if (!mp) return; const p = pool instanceof Pool ? pool : new Pool(pool), d = p.display();
  if (d) { p.memory.grow(0); try { mp.postMessage({ t: 'fbuf', path: '/tmp/Xvfb_screen0', buf: p.memory.buffer, base: d.base, len: d.len }); } catch {} return; }
  if (!t0) { t0 = Date.now(); try { mp.postMessage({ t: 'starting' }); } catch {} }
  if (Date.now() - t0 < 8000) setTimeout(() => fbufOpen(mp, p, t0), 250);
  else try { mp.postMessage({ t: 'fbuf', ok: false, why: 'no Xvfb -fbdir framebuffer mmap seen' }); } catch {}
}
