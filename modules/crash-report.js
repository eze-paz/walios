// crash-report.js — when the app dies, say what it was doing.
//
// Users reported sandpie closing by itself (2026-11-19) and nothing on the server could say why:
// a renderer crash, an out-of-memory kill or the desktop app's forced restart after a hang
// (desktop/main.js HANG_MS) leaves no trace. Now every 15 s the page writes a heartbeat to
// localStorage: the JS heap, the longest main-thread freeze of the last minute, how many chats
// are generating, and what the background memory systems are doing (doctor, reflection, use
// grader, memory upload). A normal close or reload marks it clean (pagehide). On the next start a
// heartbeat that was not marked clean is an unclean exit: it is reported once, with that last
// snapshot, as app_unclean_exit (usage_activity, kind error; Admin -> Database).
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const KEY = 'sandpie-alive', BEAT_MS = 15000;
  let longMax = 0, longTotal = 0, longAt = 0;
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { if (Date.now() - longAt > 60000) { longMax = 0; longTotal = 0; longAt = Date.now(); } longMax = Math.max(longMax, Math.round(e.duration)); longTotal += Math.round(e.duration); } }).observe({ type: 'longtask', buffered: false });
  } catch (_) {}
  const safe = (f) => { try { return f(); } catch (_) { return null; } };
  function snapshot() {
    const m = performance && performance.memory;
    const doc = safe(() => window.SandpieMemoryDoctor && SandpieMemoryDoctor.status());
    const refl = safe(() => window.SandpieMemoryReflect && SandpieMemoryReflect.status());
    return {
      t: Date.now(),
      heapMB: m ? Math.round(m.usedJSHeapSize / 1048576) : null, heapLimitMB: m ? Math.round(m.jsHeapSizeLimit / 1048576) : null,
      longMaxMs: longMax, longTotalMs: longTotal,
      generating: safe(() => document.querySelectorAll('.msg.generating, .lp-now').length),
      hidden: document.hidden,
      doctor: doc ? { running: !!doc.running, phase: doc.phase, done: doc.done, total: doc.total, calls: doc.calls } : null,
      reflect: refl ? { busy: !!refl.busy, runs: refl.runs } : null,
      grader: safe(() => window.SandpieUseGrader ? { idle: SandpieUseGrader.idle() } : null),
      upTime: Math.round(performance.now() / 1000),
      desktop: /sandpie-desktop\/([\d.]+)/.exec(navigator.userAgent) ? RegExp.$1 : null,
    };
  }
  function beat(clean) { try { localStorage.setItem(KEY, JSON.stringify({ ...snapshot(), clean: !!clean })); } catch (_) {} }
  // the last session's heartbeat, read before the first beat overwrites it
  let last = null; try { last = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) {}
  // Every start of the desktop app also says how the previous session ended (app_start): an app
  // that "closes by itself" through a NORMAL close (the desktop process quitting its window) runs
  // pagehide and is not an unclean exit, but shows up here as a short session ended clean.
  const isDesktop = /sandpie-desktop\//.test(navigator.userAgent);
  const report = () => {
    if (!last) return;
    try {
      if (!window.SandpieActivity || !SandpieActivity.fire) return setTimeout(report, 5000);
      const prev = { ...last, sinceBeatS: Math.round((Date.now() - last.t) / 1000) };
      if (!last.clean) SandpieActivity.fire('app_unclean_exit', 'error', '', undefined, prev);
      else if (isDesktop) SandpieActivity.fire('app_start', 'view', '', undefined, { prevClean: true, prevUp: last.upTime, prevEndedS: prev.sinceBeatS, desktop: prev.desktop, doctor: last.doctor && last.doctor.running ? last.doctor.phase : null, reflect: last.reflect && last.reflect.busy });
      last = null;
      if (SandpieActivity.flush) SandpieActivity.flush();
    } catch (_) {}
  };
  setTimeout(report, 8000);
  beat(false);
  setInterval(() => beat(false), BEAT_MS);
  window.addEventListener('pagehide', () => beat(true));
  window.SandpieCrashReport = { snapshot };
})();
