// routine-schedule.js — the schedule of a routine (routines.js), shared by the page
// and sandpie-worker.js (write_routine validates with it, so a schedule the tool
// accepts is one the scheduler runs). Classic script: sets self.SandpieSchedule.
//
//   parse(src) -> { kind, text, prev(now, anchorMs), next(now, anchorMs) } | throws
//     src: a 5-field cron ("0 8 * * 1-5"), an alias (@hourly @daily @weekly @monthly
//     @yearly), or an interval ("every 90m", "every 2h", "every 1d"; 15 min minimum,
//     counted from anchorMs = the routine's creation time).
//   prev(now): the latest slot at or before now (null if none); next(now): the first after.
// Local time throughout.
(function (root) {
  'use strict';
  const MIN_EVERY_MS = 15 * 60000;   // "every 1m" would burn money while the tab is open
  const ALIASES = {
    '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *',
    '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *',
  };
  const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function parseField(src, lo, hi, names, nameBase) {
    const out = new Set();
    const num = (t) => {
      const k = t.toLowerCase();
      if (names && names.includes(k)) return names.indexOf(k) + nameBase;
      if (!/^\d+$/.test(t)) throw new Error('"' + t + '" is not a number');
      return parseInt(t, 10);
    };
    for (const part of src.split(',')) {
      const m = /^([^/]+)(?:\/(\d+))?$/.exec(part);
      if (!m) throw new Error('bad field "' + src + '"');
      const step = m[2] ? parseInt(m[2], 10) : 1;
      if (step < 1) throw new Error('bad step in "' + src + '"');
      let a, b;
      if (m[1] === '*' || m[1] === '?') { a = lo; b = hi; }
      else if (m[1].includes('-')) { const [x, y] = m[1].split('-'); a = num(x); b = num(y); }
      else { a = num(m[1]); b = m[2] ? hi : a; }
      if (a < lo || b > hi || a > b) throw new Error('"' + part + '" is out of range ' + lo + '-' + hi);
      for (let v = a; v <= b; v += step) out.add(v);
    }
    return out;
  }
  function parseCron(expr) {
    const f = expr.trim().split(/\s+/);
    if (f.length !== 5) throw new Error('a cron schedule has 5 fields (minute hour day-of-month month day-of-week), got ' + f.length);
    const dow = parseField(f[4], 0, 7, DOW, 0);
    if (dow.has(7)) { dow.delete(7); dow.add(0); }   // 7 = Sunday too
    return {
      min: [...parseField(f[0], 0, 59)].sort((a, b) => a - b),
      hour: [...parseField(f[1], 0, 23)].sort((a, b) => a - b),
      dom: parseField(f[2], 1, 31), mon: parseField(f[3], 1, 12, MON, 1), dow,
      domStar: f[2] === '*' || f[2] === '?', dowStar: f[4] === '*' || f[4] === '?',
    };
  }
  // Classic cron: when both day fields are restricted, either one matching is enough.
  function dayMatches(c, d) {
    if (!c.mon.has(d.getMonth() + 1)) return false;
    const a = c.dom.has(d.getDate()), b = c.dow.has(d.getDay());
    if (c.domStar && c.dowStar) return true;
    if (c.domStar) return b;
    if (c.dowStar) return a;
    return a || b;
  }
  // Walks whole days (local time), so DST is handled by Date: a time that does not
  // exist that day (02:30 on spring-forward) is skipped, never shifted.
  function cronStep(c, from, dir) {
    for (let k = 0; k <= 366 * 5; k++) {
      const d = new Date(from); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + dir * k);
      if (!dayMatches(c, d)) continue;
      const hours = dir < 0 ? c.hour.slice().reverse() : c.hour;
      const mins = dir < 0 ? c.min.slice().reverse() : c.min;
      for (const h of hours) for (const m of mins) {
        const t = new Date(d); t.setHours(h, m, 0, 0);
        if (t.getHours() !== h || t.getMinutes() !== m) continue;
        if (dir < 0 ? t <= from : t > from) return t;
      }
    }
    return null;
  }
  const UNITS = { m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000, h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000, d: 86400000, day: 86400000, days: 86400000, w: 604800000, week: 604800000, weeks: 604800000 };
  // → { kind, text, prev(date, anchorMs), next(date, anchorMs) }
  function parse(src) {
    const s = String(src == null ? '' : src).trim();
    if (!s) throw new Error('"schedule" is empty');
    const ev = /^every\s+(\d+)\s*([a-z]+)$/i.exec(s);
    if (ev) {
      const unit = UNITS[ev[2].toLowerCase()];
      if (!unit) throw new Error('unknown unit "' + ev[2] + '" (use m, h, d or w)');
      const iv = parseInt(ev[1], 10) * unit;
      if (iv < MIN_EVERY_MS) throw new Error('the shortest interval is 15 minutes');
      return {
        kind: 'every', text: s,
        prev: (now, anchor) => { const n = now.getTime(); if (!(anchor <= n)) return null; return new Date(anchor + Math.floor((n - anchor) / iv) * iv); },
        next: (now, anchor) => { const n = now.getTime(); if (!(anchor <= n)) return new Date(anchor); return new Date(anchor + (Math.floor((n - anchor) / iv) + 1) * iv); },
      };
    }
    const c = parseCron(ALIASES[s.toLowerCase()] || s);
    return { kind: 'cron', text: s, prev: (now) => cronStep(c, now, -1), next: (now) => cronStep(c, now, 1) };
  }
  root.SandpieSchedule = { parse };
})(typeof self !== 'undefined' ? self : this);
