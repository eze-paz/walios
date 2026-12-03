// diagram-core.js — the engine behind the diagram() tool. No DOM, no domain knowledge:
// it runs in the page (modules/diagram.js) and in Node (tests/diagram/).
//
//   readers  : vector PDF (pdf.js operator list + text) and Visio VSDX (zip XML)
//              → one graph: nodes / edges / labels / symbols, free-string types
//   symbols  : learned from the drawing itself — native masters (VSDX), shapes repeated
//              in the drawing (rotation-normalised occupancy signature), legend rows
//   edits    : like-based (a new node copies an existing one), resolved to positions
//              once, then written natively (VSDX XML splice) or as a redline (pdf-lib)
//   check    : the caller re-reads the output and verifyEdits() matches each op
//
// Units: points (1/72 in), origin top-left of the page as displayed (rotation applied).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SandpieDiagramCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- geometry
  const bbOf = (pts) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return [x0, y0, x1, y1];
  };
  const bbUnion = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  const bbGrow = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
  const bbHit = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  const bbIn = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];   // a inside b
  const bbW = (b) => b[2] - b[0], bbH = (b) => b[3] - b[1];
  const bbC = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const bbArea = (b) => Math.max(0, bbW(b)) * Math.max(0, bbH(b));
  const bbDist = (a, b) => {
    const dx = Math.max(0, a[0] - b[2], b[0] - a[2]), dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
    return Math.hypot(dx, dy);
  };
  const bbOverlap = (a, b) => {   // intersection / smaller area
    const i = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
    if (i[0] > i[2] || i[1] > i[3]) return 0;
    const m = Math.min(bbArea(a), bbArea(b));
    return m > 0 ? bbArea(i) / m : 1;
  };
  const r1 = (v) => Math.round(v * 10) / 10;
  const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const inv = (m) => {
    const d = m[0] * m[3] - m[1] * m[2];
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  };
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  // Parameter intervals of segment a→b that lie inside box b (Liang–Barsky) or null.
  const clipT = (a, c, b) => {
    let t0 = 0, t1 = 1; const dx = c[0] - a[0], dy = c[1] - a[1];
    const P = [-dx, dx, -dy, dy], Q = [a[0] - b[0], b[2] - a[0], a[1] - b[1], b[3] - a[1]];
    for (let i = 0; i < 4; i++) {
      if (P[i] === 0) { if (Q[i] < 0) return null; continue; }
      const r = Q[i] / P[i];
      if (P[i] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
    return [t0, t1];
  };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

  class UF {
    constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
    find(i) { while (this.p[i] !== i) { this.p[i] = this.p[this.p[i]]; i = this.p[i]; } return i; }
    join(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[b] = a; }
  }
  // Uniform grid over boxes for neighbour queries (keeps grouping/snapping ~O(n)).
  function grid(boxes, cell) {
    const m = new Map();
    const key = (i, j) => i + ',' + j;
    boxes.forEach((b, k) => {
      for (let i = Math.floor(b[0] / cell); i <= Math.floor(b[2] / cell); i++)
        for (let j = Math.floor(b[1] / cell); j <= Math.floor(b[3] / cell); j++) {
          const s = key(i, j); if (!m.has(s)) m.set(s, []); m.get(s).push(k);
        }
    });
    return {
      near(b) {
        const out = new Set();
        for (let i = Math.floor(b[0] / cell); i <= Math.floor(b[2] / cell); i++)
          for (let j = Math.floor(b[1] / cell); j <= Math.floor(b[3] / cell); j++)
            for (const k of (m.get(key(i, j)) || [])) out.add(k);
        return out;
      },
    };
  }
  const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

  // ---------------------------------------------------------------- PDF primitives
  // → { width, height, rotate, toPdf (viewport pt → PDF user space), items, texts }
  // items: { polys: [[[x,y]…]…], closed, stroke: '#rrggbb'|null, fill, width, dash, bb }
  async function extractPdf(pdfjsLib, bytes, pageNo) {
    const doc = await pdfjsLib.getDocument({ data: bytes, disableFontFace: true, isEvalSupported: false, verbosity: 0 }).promise;
    const n = Math.max(1, Math.min(pageNo || 1, doc.numPages));
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const V = vp.transform;
    const OPS = pdfjsLib.OPS;
    const ol = await page.getOperatorList();
    const hex = (a) => {
      if (typeof a[0] === 'string') return a[0].toLowerCase();
      const h = (v) => ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2);
      return '#' + h(a[0]) + h(a[1]) + h(a[2]);
    };
    let st = { m: [1, 0, 0, 1, 0, 0], stroke: '#000000', fill: '#000000', lw: 1, dash: false };
    const stack = [];
    let pend = [];   // subpaths (in viewport coords) waiting for a paint op
    const items = [];
    const flat = (p0, c1, c2, p3, out) => {
      for (let k = 1; k <= 8; k++) {
        const t = k / 8, u = 1 - t;
        out.push([u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
          u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1]]);
      }
    };
    const paint = (stroke, fill, close) => {
      const M = mul(st.m, V);
      const sc = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
      const lw = Math.max(0.1, (st.lw || 0) * sc);
      for (const sp of pend) {
        const pts = sp.pts.map(([x, y]) => ap(M, x, y));
        if (pts.length < 2) continue;
        const closed = sp.closed || close;
        items.push({ polys: [pts], closed, curved: sp.curved, stroke: stroke ? st.stroke : null, fill: fill ? st.fill : null, width: lw, dash: stroke && st.dash, bb: bbOf(pts) });
      }
      pend = [];
    };
    const fa = ol.fnArray, aa = ol.argsArray;
    for (let i = 0; i < fa.length; i++) {
      const f = fa[i], a = aa[i];
      switch (f) {
        case OPS.save: stack.push(Object.assign({}, st)); break;
        case OPS.restore: if (stack.length) st = stack.pop(); break;
        case OPS.transform: st.m = mul(a, st.m); break;
        case OPS.paintFormXObjectBegin: stack.push(Object.assign({}, st)); if (a && a[0]) st.m = mul(a[0], st.m); break;
        case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
        case OPS.setLineWidth: st.lw = a[0]; break;
        case OPS.setDash: st.dash = !!(a && a[0] && a[0].length && a[0].some(v => v > 0)); break;
        case OPS.setStrokeRGBColor: st.stroke = hex(a); break;
        case OPS.setFillRGBColor: st.fill = hex(a); break;
        case OPS.setStrokeGray: st.stroke = hex([a[0] * 255, a[0] * 255, a[0] * 255]); break;
        case OPS.setFillGray: st.fill = hex([a[0] * 255, a[0] * 255, a[0] * 255]); break;
        case OPS.constructPath: {
          const ops = a[0], c = a[1]; let k = 0, cur = null, sp = null;
          for (const o of ops) {
            if (o === OPS.moveTo) { cur = [c[k], c[k + 1]]; k += 2; sp = { pts: [cur], closed: false }; pend.push(sp); }
            else if (o === OPS.lineTo) { cur = [c[k], c[k + 1]]; k += 2; if (!sp) { sp = { pts: [cur], closed: false }; pend.push(sp); } else sp.pts.push(cur); }
            else if (o === OPS.curveTo) { const p3 = [c[k + 4], c[k + 5]]; if (sp && cur) { flat(cur, [c[k], c[k + 1]], [c[k + 2], c[k + 3]], p3, sp.pts); sp.curved = true; } cur = p3; k += 6; }
            else if (o === OPS.curveTo2) { const p3 = [c[k + 2], c[k + 3]]; if (sp && cur) { flat(cur, cur, [c[k], c[k + 1]], p3, sp.pts); sp.curved = true; } cur = p3; k += 4; }
            else if (o === OPS.curveTo3) { const p3 = [c[k + 2], c[k + 3]]; if (sp && cur) { flat(cur, [c[k], c[k + 1]], p3, p3, sp.pts); sp.curved = true; } cur = p3; k += 4; }
            else if (o === OPS.closePath) { if (sp) { sp.closed = true; if (sp.pts.length) sp.pts.push(sp.pts[0]); } }
            else if (o === OPS.rectangle) {
              const x = c[k], y = c[k + 1], w = c[k + 2], h = c[k + 3]; k += 4;
              sp = { pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], closed: true }; pend.push(sp); cur = [x, y];
            }
          }
          break;
        }
        case OPS.stroke: paint(true, false, false); break;
        case OPS.closeStroke: paint(true, false, true); break;
        case OPS.fill: case OPS.eoFill: paint(false, true, true); break;
        case OPS.fillStroke: case OPS.eoFillStroke: paint(true, true, false); break;
        case OPS.closeFillStroke: case OPS.closeEOFillStroke: paint(true, true, true); break;
        case OPS.endPath: pend = []; break;
        default: break;
      }
    }
    const tc = await page.getTextContent();
    const texts = [];
    for (const it of tc.items) {
      const s = (it.str || '').replace(/\s+/g, ' ').trim();
      if (!s) continue;
      const t = it.transform; const nd = Math.hypot(t[0], t[1]) || 1, nu = Math.hypot(t[2], t[3]) || 1;
      const dir = [t[0] / nd, t[1] / nd], up = [t[2] / nu, t[3] / nu];
      const h = it.height || nu, w = it.width || s.length * h * 0.5;
      const o = [t[4], t[5]];
      const corners = [o, [o[0] + dir[0] * w, o[1] + dir[1] * w], [o[0] + up[0] * h, o[1] + up[1] * h],
        [o[0] + dir[0] * w + up[0] * h, o[1] + dir[1] * w + up[1] * h]].map(p => ap(V, p[0], p[1]));
      const vd = [V[0] * dir[0] + V[2] * dir[1], V[1] * dir[0] + V[3] * dir[1]];
      texts.push({ str: s, bb: bbOf(corners), h, angle: Math.round(Math.atan2(vd[1], vd[0]) * 180 / Math.PI) });
    }
    try { doc.destroy(); } catch (_) {}
    return { format: 'pdf', page: n, pages: doc.numPages, width: vp.width, height: vp.height, rotate: vp.rotation, toPdf: inv(V), items, texts };
  }

  // ---------------------------------------------------------------- PDF → graph
  // Merge pdf.js text runs that sit on one baseline into words/phrases.
  function mergeTexts(texts) {
    const ts = texts.map(t => Object.assign({}, t)).sort((a, b) => a.angle - b.angle || a.bb[1] - b.bb[1] || a.bb[0] - b.bb[0]);
    const out = [];
    for (const t of ts) {
      const last = out[out.length - 1];
      const horiz = t.angle === 0;
      if (last && last.angle === t.angle && horiz && Math.abs(last.bb[1] - t.bb[1]) < 0.3 * t.h && t.bb[0] - last.bb[2] < 0.6 * t.h && t.bb[0] - last.bb[2] > -0.5 * t.h) {
        last.str += (t.bb[0] - last.bb[2] > 0.15 * t.h ? ' ' : '') + t.str; last.bb = bbUnion(last.bb, t.bb);
      } else out.push(t);
    }
    return out;
  }

  // Rotation/mirror-normalised occupancy signature of a set of polylines.
  const SIG = 12;
  function signature(polys, bb) {
    const w = bbW(bb), h = bbH(bb), s = Math.max(w, h) || 1;
    const ox = bb[0] - (s - w) / 2, oy = bb[1] - (s - h) / 2;
    const g = new Uint8Array(SIG * SIG);
    const put = (x, y) => {
      const i = Math.min(SIG - 1, Math.max(0, Math.floor((x - ox) / s * SIG))), j = Math.min(SIG - 1, Math.max(0, Math.floor((y - oy) / s * SIG)));
      g[j * SIG + i] = 1;
    };
    for (const pl of polys) for (let k = 1; k < pl.length; k++) {
      const a = pl[k - 1], b = pl[k], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / s * SIG * 2));
      for (let q = 0; q <= n; q++) put(a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n);
    }
    const variants = [];
    for (let r = 0; r < 8; r++) {
      let v = '';
      for (let j = 0; j < SIG; j++) for (let i = 0; i < SIG; i++) {
        let x = i, y = j;
        if (r & 4) x = SIG - 1 - x;
        for (let q = 0; q < (r & 3); q++) { const t = x; x = SIG - 1 - y; y = t; }
        v += g[y * SIG + x];
      }
      variants.push(v);
    }
    let best = 0; for (let r = 1; r < 8; r++) if (variants[r] < variants[best]) best = r;
    return { key: variants[best], rot: best };
  }
  const hamming = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; };

  const isAxis = (pl) => pl.every((p, k) => k === 0 || Math.abs(p[0] - pl[k - 1][0]) < 0.05 || Math.abs(p[1] - pl[k - 1][1]) < 0.05);
  const plLen = (pl) => { let L = 0; for (let k = 1; k < pl.length; k++) L += Math.hypot(pl[k][0] - pl[k - 1][0], pl[k][1] - pl[k - 1][1]); return L; };
  const isWhite = (c) => c && /^#f[0-9a-f]f[0-9a-f]f[0-9a-f]$/.test(c);

  function graphFromPdf(prim, opts) {
    opts = opts || {};
    const W = prim.width, H = prim.height, diag = Math.hypot(W, H);
    const texts = mergeTexts(prim.texts);
    const u = median(prim.texts.map(t => t.h).filter(h => h > 0.3)) || diag / 300;   // text height = the drawing's unit
    // Drop page frames and invisible ink.
    const items = prim.items.filter(it => {
      if (!it.stroke && (!it.fill || isWhite(it.fill))) return false;
      if (it.stroke && isWhite(it.stroke) && (!it.fill || isWhite(it.fill))) return false;
      if (bbW(it.bb) > 0.6 * W && bbH(it.bb) > 0.6 * H) return false;
      return true;
    });
    // 1. wires vs parts.
    const LONG = 8 * u;
    const T = opts.tune || {};   // test-only knobs (tests/diagram sweeps them)
    const wires = [], parts = [], links = [];
    for (const it of items) {
      const pl = it.polys[0], open = !it.closed && !it.fill;
      const L = plLen(pl), sz = Math.max(bbW(it.bb), bbH(it.bb));
      if (open && !it.curved && ((isAxis(pl) && L >= 2 * u) || sz >= LONG)) wires.push(it);
      // short straight lines (any angle): a connection when they bridge two separate shapes,
      // else part of the one they touch — decided below
      else if (open && !it.curved && (isAxis(pl) || (T.diag !== false && pl.length === 2)) && L >= 0.5 * u) links.push(it);
      else parts.push(it);
    }
    // 2. parts → shapes (touching parts). Big closed outlines become shapes of their own
    // but don't swallow what they contain (a vessel, a frame around a legend…).
    const tol = (T.ct || 0.15) * u;
    const pb = parts.map(p => bbGrow(p.bb, tol));
    const BIG = 12 * u;
    const big = parts.map(p => Math.max(bbW(p.bb), bbH(p.bb)) > BIG);
    const uf = new UF(parts.length), gr = grid(pb, Math.max(4 * u, 1));
    // Parts join on real contact (their lines meet) or when one sits inside the other's
    // outline — not because their boxes overlap: two valves side by side have touching
    // boxes and separate lines.
    const segsOf = parts.map(p => { const out = []; for (const pl of p.polys) for (let k = 1; k < pl.length; k++) out.push([pl[k - 1], pl[k]]); return out; });
    const cross = (a, b, c, d) => {
      const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
      return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
    };
    const contact = (i, j) => {
      const A = segsOf[i], B = segsOf[j];
      for (const [a, b] of A) {
        const sa = bbGrow(bbOf([a, b]), tol);
        for (const [c, d] of B) {
          if (!bbHit(sa, bbOf([c, d]))) continue;
          if (cross(a, b, c, d) || segDist(a, c, d) < tol || segDist(b, c, d) < tol || segDist(c, a, b) < tol || segDist(d, a, b) < tol) return true;
        }
      }
      return false;
    };
    const inside = (pt, pl) => {   // even-odd point in polygon
      let c = false;
      for (let k = 0, m = pl.length - 1; k < pl.length; m = k++) {
        const [xi, yi] = pl[k], [xj, yj] = pl[m];
        if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    // inner part of a symbol: inside a closed outline, or (outline drawn in open arcs)
    // well inside its box and clearly smaller
    const within = (i, j) => {
      const P = parts[i], Q = parts[j];
      if (!bbIn(P.bb, Q.bb)) return false;
      if (Q.closed) return inside(P.polys[0][0], Q.polys[0]);
      return bbIn(P.bb, bbGrow(Q.bb, -tol)) && Math.max(bbW(P.bb), bbH(P.bb)) < 0.7 * Math.max(bbW(Q.bb), bbH(Q.bb));
    };
    for (let i = 0; i < parts.length; i++) {
      for (const j of gr.near(pb[i])) {
        if (j <= i || !bbHit(pb[i], pb[j])) continue;
        if (big[i] !== big[j]) {   // a big outline joins a small part only if the part straddles its border
          const B = big[i] ? parts[i].bb : parts[j].bb, s = big[i] ? parts[j].bb : parts[i].bb;
          if (bbIn(s, bbGrow(B, -tol))) continue;
          if (contact(i, j)) uf.join(i, j);
          continue;
        }
        if (contact(i, j) || within(i, j) || within(j, i)) uf.join(i, j);
      }
    }
    // Recurring arrangements: contact alone splits symbols drawn in separate pieces (a
    // valve body and its actuator dome). Pieces that sit next to each other in the SAME
    // relative arrangement more than once in the drawing are one symbol; two different
    // neighbouring symbols don't repeat a tight arrangement. Learned per drawing.
    {
      const RG = (T.rg != null ? T.rg : 0.6) * u, RC = T.rc || 2, Q = 0.5 * u;
      const frag = new Map();
      parts.forEach((p, i) => { const r = uf.find(i); if (!frag.has(r)) frag.set(r, { idx: [], bb: p.bb }); const f = frag.get(r); f.idx.push(i); f.bb = bbUnion(f.bb, p.bb); });
      const F = [...frag.values()].filter(f => Math.max(bbW(f.bb), bbH(f.bb)) <= BIG);
      for (const f of F) { f.type = signature(f.idx.flatMap(i => parts[i].polys), f.bb).key + ':' + Math.round(Math.log2(Math.max(bbW(f.bb), bbH(f.bb), 0.01) / u) * 4); f.c = bbC(f.bb); }
      const fg = grid(F.map(f => bbGrow(f.bb, RG)), Math.max(4 * u, 1));
      const rel = new Map(), pairs = [];
      F.forEach((a, x) => {
        for (const y of fg.near(bbGrow(a.bb, RG))) {
          if (y <= x) continue;
          const b = F[y];
          if (bbDist(a.bb, b.bb) > RG) continue;
          let [p, q] = a.type <= b.type ? [a, b] : [b, a];
          let dx = Math.round((q.c[0] - p.c[0]) / Q), dy = Math.round((q.c[1] - p.c[1]) / Q);
          if (p.type === q.type && (dx < 0 || (dx === 0 && dy < 0))) { dx = -dx; dy = -dy; }
          const k = p.type + '|' + q.type + '|' + dx + ',' + dy;
          rel.set(k, (rel.get(k) || 0) + 1); pairs.push([a, b, k]);
        }
      });
      // …and only when one piece (almost) never appears without the other: a dome always
      // sits on its valve, but a valve next to an indicator in three identical column
      // assemblies is still two symbols (valves appear all over the sheet on their own)
      const RF = T.rf != null ? T.rf : 0.7;
      const typeN = new Map(); for (const f of F) typeN.set(f.type, (typeN.get(f.type) || 0) + 1);
      for (const [a, b, k] of pairs) {
        const n = rel.get(k);
        if (n >= RC && Math.max(n / typeN.get(a.type), n / typeN.get(b.type)) >= RF) uf.join(a.idx[0], b.idx[0]);
      }
    }
    // A short straight line between two separate shapes connects them (adjacent valves
    // in a run); one hanging off a single shape is part of it (a stem, a stub).
    const pgr0 = grid(pb, Math.max(4 * u, 1));
    const touching = (pt) => {
      const out = new Set();
      for (const k of pgr0.near([pt[0] - tol, pt[1] - tol, pt[0] + tol, pt[1] + tol])) {
        if (!bbHit(pb[k], [pt[0], pt[1], pt[0], pt[1]])) continue;
        if (segsOf[k].some(([c, d]) => segDist(pt, c, d) < tol)) out.add(uf.find(k));
      }
      return out;
    };
    const absorbed = [];
    for (const it of links) {
      const pl = it.polys[0];
      const A = touching(pl[0]), B = touching(pl[pl.length - 1]);
      const shared = [...A].some(x => B.has(x));
      if (A.size && B.size && !shared) wires.push(it);
      else if (A.size || B.size) absorbed.push([it, [...A, ...B][0]]);
      else wires.push(it);
    }
    const groups = new Map();
    parts.forEach((p, i) => { const r = uf.find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(p); });
    for (const [it, r] of absorbed) groups.get(r).push(it);
    let shapes = [...groups.values()].map(ps => {
      let bb = ps[0].bb; for (const p of ps) bb = bbUnion(bb, p.bb);
      const colors = {}; for (const p of ps) { const c = p.stroke || p.fill; colors[c] = (colors[c] || 0) + 1; }
      return { parts: ps, bb, color: Object.keys(colors).sort((a, b) => colors[b] - colors[a])[0] };
    });
    // Short wire pieces lying inside a shape belong to it (the bar through a bubble).
    const sgr = grid(shapes.map(s => s.bb), Math.max(6 * u, 1));
    let freeWires = [];
    for (const w of wires) {
      let home = null;
      for (const k of sgr.near(w.bb)) if (bbIn(w.bb, bbGrow(shapes[k].bb, 0.3 * u)) && Math.max(bbW(shapes[k].bb), bbH(shapes[k].bb)) < BIG) { home = shapes[k]; break; }
      if (home) home.parts.push(w); else freeWires.push(w);
    }
    // Tiny filled dots are wire junction markers, not symbols.
    const dots = [];
    shapes = shapes.filter(s => {
      const sz = Math.max(bbW(s.bb), bbH(s.bb));
      if (sz < 0.7 * u && s.parts.every(p => p.fill)) { dots.push(s.bb); return false; }
      return sz > 0.25 * u;
    });
    for (const s of shapes) s.size = Math.max(bbW(s.bb), bbH(s.bb));
    // 3. wires → nets, cut at shapes, attached to the shapes they touch.
    const snap = 0.35 * u;
    const wireNets = () => {
      const nodesBB = shapes.map(s => s.bb);
      const ngr = grid(nodesBB.map(b => bbGrow(b, 0.4 * u)), Math.max(6 * u, 1));
      const pieces = [];   // {a, b, it, ends: [shapeIdx|null, shapeIdx|null]}
      for (const it of freeWires) {
        const pl = it.polys[0];
        for (let k = 1; k < pl.length; k++) {
          const a = pl[k - 1], b = pl[k];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
          // intervals of t inside shapes (not big outlines: lines run along vessels)
          const cuts = [];
          for (const ni of ngr.near(bbGrow(bbOf([a, b]), 0.4 * u))) {
            if (shapes[ni].size > BIG) continue;
            const tt = clipT(a, b, bbGrow(nodesBB[ni], 0.05 * u)); if (tt && tt[1] - tt[0] > 1e-6) cuts.push([tt[0], tt[1], ni]);
          }
          cuts.sort((x, y) => x[0] - y[0]);
          let t = 0, left = null;
          for (const [c0, c1, ni] of cuts) {
            if (c0 > t + 1e-6) pieces.push({ a: lerp(a, b, t), b: lerp(a, b, c0), it, ends: [left, ni] });
            if (c1 > t) { t = c1; left = ni; }
          }
          if (t < 1 - 1e-6) pieces.push({ a: lerp(a, b, t), b, it, ends: [left, null] });
        }
      }
      const pgr = grid(pieces.map(p => bbGrow(bbOf([p.a, p.b]), snap)), Math.max(6 * u, 1));
      const puf = new UF(pieces.length);
      pieces.forEach((p, i) => {
        for (const j of pgr.near(bbGrow(bbOf([p.a, p.b]), snap))) {
          if (j <= i) continue;
          const q = pieces[j];
          // an end touching the other piece = joined (T or L); a plain crossing is not
          const touch = segDist(p.a, q.a, q.b) < snap || segDist(p.b, q.a, q.b) < snap || segDist(q.a, p.a, p.b) < snap || segDist(q.b, p.a, p.b) < snap;
          if (touch) puf.join(i, j);
        }
      });
      for (const d of dots) {   // a junction dot joins every piece through it
        const hit = [...pgr.near(bbGrow(d, snap))].filter(i => segDist(bbC(d), pieces[i].a, pieces[i].b) < snap + bbW(d));
        for (let k = 1; k < hit.length; k++) puf.join(hit[0], hit[k]);
      }
      const endNode = (pt) => {   // a loose end touching a shape attaches to it
        let best = null, bd = Infinity;
        for (const ni of ngr.near(bbGrow([pt[0], pt[1], pt[0], pt[1]], 0.4 * u))) {
          if (shapes[ni].legend) continue;   // big outlines too: a pipe ending on a vessel connects to it
          const d = bbDist([pt[0], pt[1], pt[0], pt[1]], nodesBB[ni]);
          if (d < 0.4 * u && d < bd) { bd = d; best = ni; }
        }
        return best;
      };
      const nets = new Map();
      pieces.forEach((p, i) => {
        const r = puf.find(i); if (!nets.has(r)) nets.set(r, { pieces: [], nodes: new Set() });
        const net = nets.get(r); net.pieces.push(p);
        const e0 = p.ends[0] != null ? p.ends[0] : endNode(p.a), e1 = p.ends[1] != null ? p.ends[1] : endNode(p.b);
        p.n0 = e0; p.n1 = e1;
        if (e0 != null) net.nodes.add(e0); if (e1 != null) net.nodes.add(e1);
      });
      return [...nets.values()];
    };
    let nets = wireNets();
    // Bodies drawn as loose lines (a column's two walls between its domes, an exchanger
    // shell between its flanges): a net joining exactly two shapes through two parallel,
    // equally long, overlapping pieces is an outline, not a pipe. Merge it into one shape.
    {
      const par = (p, q) => {
        const dp = [p.b[0] - p.a[0], p.b[1] - p.a[1]], dq = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
        const lp = Math.hypot(dp[0], dp[1]), lq = Math.hypot(dq[0], dq[1]);
        if (lp < 2 * u || lq < 2 * u || Math.abs(lp - lq) > 0.15 * Math.max(lp, lq)) return false;
        if (Math.abs(dp[0] * dq[1] - dp[1] * dq[0]) / (lp * lq) > 0.02) return false;
        const off = segDist(q.a, p.a, [p.a[0] + dp[0] * 1e3, p.a[1] + dp[1] * 1e3]);
        return off > 0.8 * u && off < 1.2 * lp + 30 * u;
      };
      const into = new Map();   // shape idx → merged group
      for (const net of nets) {
        if (net.nodes.size < 2) continue;
        // straight runs: collinear axis-aligned pieces joined across the small cuts
        const runs = [];
        for (const p of net.pieces) {
          const v = Math.abs(p.a[0] - p.b[0]) < 0.05 * u, hz = Math.abs(p.a[1] - p.b[1]) < 0.05 * u;
          if (!v && !hz) continue;
          const lo = v ? Math.min(p.a[1], p.b[1]) : Math.min(p.a[0], p.b[0]), hi = v ? Math.max(p.a[1], p.b[1]) : Math.max(p.a[0], p.b[0]), at = v ? p.a[0] : p.a[1];
          const r = runs.find(r => r.v === v && Math.abs(r.at - at) < 0.1 * u && lo <= r.hi + snap && hi >= r.lo - snap);
          if (r) { r.lo = Math.min(r.lo, lo); r.hi = Math.max(r.hi, hi); r.its.push(p.it); } else runs.push({ v, at, lo, hi, its: [p.it] });
        }
        const nearest = (pt) => { let best = null, bd = 0.4 * u; for (const k of net.nodes) { const d = bbDist([pt[0], pt[1], pt[0], pt[1]], shapes[k].bb); if (d < bd) { bd = d; best = k; } } return best; };
        const byPair = new Map();
        for (const r of runs) {
          const a = r.v ? [r.at, r.lo] : [r.lo, r.at], b = r.v ? [r.at, r.hi] : [r.hi, r.at];
          const i = nearest(a), j = nearest(b);
          if (i == null || j == null || i === j) continue;
          const key = Math.min(i, j) + ':' + Math.max(i, j);
          if (!byPair.has(key)) byPair.set(key, []);
          byPair.get(key).push({ a, b, its: r.its, i, j });
        }
        for (const spans of byPair.values()) {
          let pair = null;
          for (let x = 0; x < spans.length && !pair; x++) for (let y = x + 1; y < spans.length && !pair; y++) if (par(spans[x], spans[y])) pair = [spans[x], spans[y]];
          if (!pair) continue;
          const { i, j } = pair[0];
          const bb = bbUnion(bbUnion(shapes[i].bb, shapes[j].bb), bbOf([pair[0].a, pair[0].b, pair[1].a, pair[1].b]));
          if (bbW(bb) > 0.3 * W || bbH(bb) > 0.3 * H) continue;
          const gi = into.get(i) || into.get(j) || { shapes: new Set(), wires: new Set() };
          gi.shapes.add(i); gi.shapes.add(j); for (const it of pair[0].its.concat(pair[1].its)) gi.wires.add(it);
          into.set(i, gi); into.set(j, gi);
        }
      }
      const groupsM = new Set(into.values());
      if (groupsM.size) {
        const gone = new Set(), takenW = new Set();
        const added = [];
        for (const gm of groupsM) {
          const ss = [...gm.shapes].map(k => shapes[k]);
          const ps = ss.flatMap(s => s.parts).concat([...gm.wires]);
          let bb = ss[0].bb; for (const s2 of ss) bb = bbUnion(bb, s2.bb); for (const w of gm.wires) bb = bbUnion(bb, w.bb);
          // anything else drawn inside the body (the X of a packed bed) belongs to it
          for (const w of freeWires) if (!gm.wires.has(w) && bbIn(w.bb, bbGrow(bb, 0.3 * u))) { ps.push(w); takenW.add(w); }
          for (const w of gm.wires) takenW.add(w);
          for (const k of gm.shapes) gone.add(k);
          added.push({ parts: ps, bb, color: ss[0].color, size: Math.max(bbW(bb), bbH(bb)), body: true });
        }
        // shapes swallowed by a body (nozzles stay: they straddle its border)
        shapes = shapes.filter((s, k) => !gone.has(k) && !added.some(a => bbIn(s.bb, bbGrow(a.bb, -0.5 * u)))).concat(added);
        freeWires = freeWires.filter(w => !takenW.has(w));
        nets = wireNets();
      }
    }
    // 4. signatures → symbol clusters.
    for (const s of shapes) { const sg = signature(s.parts.flatMap(p => p.polys), s.bb); s.sig = sg.key; s.rot = sg.rot; }
    const clusters = [];
    for (const s of shapes) {
      const sb = Math.round(Math.log2(s.size / u) * 4);
      let c = clusters.find(c => Math.abs(c.sb - sb) <= 1 && (c.sig === s.sig || hamming(c.sig, s.sig) <= 8));
      if (!c) { c = { sig: s.sig, sb, members: [] }; clusters.push(c); }
      c.members.push(s);
    }
    // 5. text → legend rows, shape labels, wire labels, free text.
    const tAssigned = new Array(texts.length).fill(null);
    // Legend: a shape with a description to its right, ≥3 such rows stacked in a column.
    const pairs = [];
    texts.forEach((t, ti) => {
      if (t.angle !== 0 || !/[A-Za-zÀ-ÿ]{4,}/.test(t.str)) return;
      let best = null, bd = Infinity;
      for (const s of shapes) {
        const gap = t.bb[0] - s.bb[2], cy = bbC(s.bb)[1];
        if (gap < 0 || gap > Math.max(10 * u, 3 * s.size) || cy < t.bb[1] - u || cy > t.bb[3] + u) continue;
        if (gap < bd) { bd = gap; best = s; }
      }
      if (best) pairs.push({ s: best, ti, cx: bbC(best.bb)[0] });
    });
    for (const p of pairs) {
      // a legend lists DIFFERENT symbols, one per row, descriptions left-aligned; a stack of
      // identical valves with their tags beside them is not one
      const col = pairs.filter(q => Math.abs(q.cx - p.cx) < 4 * u && Math.abs(texts[q.ti].bb[0] - texts[p.ti].bb[0]) < 4 * u);
      const kinds = new Set(col.map(q => q.s.sig));
      if (col.length >= 3 && kinds.size >= Math.max(3, 0.7 * col.length)) { p.s.legend = texts[p.ti].str; tAssigned[p.ti] = 'legend'; }
    }
    const shapeOf = new Map();
    texts.forEach((t, ti) => {
      if (tAssigned[ti]) return;
      let best = null, bd = Infinity;
      for (const s of shapes) {
        if (s.legend) continue;
        if (bbIn(t.bb, bbGrow(s.bb, 0.3 * u)) && (s.size < BIG || s.body)) { best = s; bd = -1; break; }
        const d = bbDist(t.bb, s.bb);
        if (d < bd) { bd = d; best = s; }
      }
      if (best && bd <= 1.2 * Math.max(t.h, u)) { shapeOf.set(ti, best); tAssigned[ti] = 'node'; }
    });
    // 6. assemble the graph.
    const g = newGraph(prim.format, prim, u);
    const order = shapes.map((s, i) => i).sort((a, b) => Math.round(shapes[a].bb[1] / u) - Math.round(shapes[b].bb[1] / u) || shapes[a].bb[0] - shapes[b].bb[0]);
    const nid = new Map();
    clusters.sort((a, b) => b.members.length - a.members.length || a.members[0].bb[1] - b.members[0].bb[1]);
    const cid = new Map();
    clusters.forEach((c, i) => {
      const id = 'S' + (i + 1);
      const name = (c.members.find(m => m.legend) || {}).legend || null;
      g.symbols.push({ id, count: c.members.length, name, size: r1(median(c.members.map(m => m.size))), color: c.members[0].color, sig: c.sig });
      for (const m of c.members) cid.set(m, id);
    });
    order.forEach((si, k) => {
      const s = shapes[si], id = 'N' + (k + 1); nid.set(si, id);
      const cl = cid.get(s), sym = g.symbols.find(x => x.id === cl);
      const lab = [...shapeOf.entries()].filter(([, sh]) => sh === s).map(([ti]) => texts[ti])
        .sort((a, b) => Math.round(a.bb[1] / u) - Math.round(b.bb[1] / u) || a.bb[0] - b.bb[0]).map(t => t.str).join(' ');
      g.nodes.push({ id, type: sym.name || (sym.count > 1 ? cl : 'shape'), symbol: cl, label: lab, bb: s.bb.map(r1), color: s.color,
        legend: s.legend ? true : undefined, big: (s.size > BIG && !s.body) || undefined, conf: 0.8, rot: s.rot, geom: s.parts.flatMap(p => p.polys) });
    });
    let ek = 0, jk = 0;
    const netList = nets.slice().sort((a, b) => bbOf(a.pieces.flatMap(p => [p.a, p.b]))[1] - bbOf(b.pieces.flatMap(p => [p.a, p.b]))[1]);
    for (const net of netList) {
      const pts = net.pieces.flatMap(p => [p.a, p.b]);
      const ends = [...net.nodes].map(i => nid.get(i)).sort((a, b) => +a.slice(1) - +b.slice(1));
      const it = net.pieces[0].it;
      const style = { color: it.stroke, width: r1(it.width), dash: !!it.dash };
      const path = net.pieces.map(p => [p.a.map(r1), p.b.map(r1)]);
      const first = 'E' + (ek + 1);
      if (ends.length <= 2) {
        g.edges.push({ id: 'E' + (++ek), from: ends[0] || null, to: ends[1] || null, label: '', style, path, bb: bbOf(pts).map(r1) });
      } else {
        const jid = 'J' + (++jk), bb = bbOf(pts);
        g.nodes.push({ id: jid, type: 'junction', label: '', bb: [bbC(bb)[0], bbC(bb)[1], bbC(bb)[0], bbC(bb)[1]].map(r1), conf: 0.6 });
        for (const e of ends) g.edges.push({ id: 'E' + (++ek), from: e, to: jid, label: '', style, path, bb: bb.map(r1), shared: true });
      }
      // loose ends: a piece end that touches no shape and no other piece of its line
      for (const p of net.pieces) for (const [pt, n] of [[p.a, p.n0], [p.b, p.n1]]) {
        if (n != null) continue;
        if (net.pieces.some(q => q !== p && segDist(pt, q.a, q.b) < snap)) continue;
        if (dots.some(d => bbDist([pt[0], pt[1], pt[0], pt[1]], d) < snap)) continue;
        g._loose.push({ at: pt.map(r1), edge: first });
      }
    }
    // labels on wires, then free text
    let tk = 0;
    texts.forEach((t, ti) => {
      if (tAssigned[ti]) return;
      let best = null, bd = Infinity;
      for (const e of g.edges) {
        if (bbDist(t.bb, e.bb) > 1.5 * t.h) continue;
        for (const [a, b] of e.path) { const d = Math.min(segDist(bbC(t.bb), a, b), bbDist(t.bb, bbOf([a, b]))); if (d < bd) { bd = d; best = e; } }
      }
      if (best && bd <= 1.0 * Math.max(t.h, u)) { best.label = (best.label ? best.label + ' ' : '') + t.str; return; }
      g.texts.push({ id: 'T' + (++tk), text: t.str, bb: t.bb.map(r1), angle: t.angle });
    });
    selfCheck(g);
    return g;
  }

  // ---------------------------------------------------------------- self-check
  // Signals that need no answer key, so the model can say what it doubts instead of
  // presenting a partial reading as complete. Each doubted node gets n.doubt = [reasons];
  // places with no node get g.doubts = [{at, near, reason}]; g.quality sums it up.
  const TAG = /^[A-Z]{1,5}[-_ ]?\d{1,4}[A-Za-z]?$/;
  // whole words only: "80-GT-02-SS316L" is a line number, not two tags
  const tagsIn = (s) => String(s || '').split(/[\s,;/]+/).filter(t => TAG.test(t) && !/^(DN|PN|NPS)/.test(t));
  function selfCheck(g) {
    const u = g.source.unit || 6, W = g.source.width, H = g.source.height;
    const real = g.nodes.filter(n => n.type !== 'junction' && !n.legend && !n.big);
    const deg = new Map(); for (const e of g.edges) for (const k of [e.from, e.to]) if (k) deg.set(k, (deg.get(k) || 0) + 1);
    const sym = new Map(g.symbols.map(s => [s.id, s]));
    const typical = median(real.filter(n => (sym.get(n.symbol) || {}).count > 1).map(n => Math.max(bbW(n.bb), bbH(n.bb)))) || 4 * u;
    // kind 'identity': the node may not be one symbol / a symbol may be missing;
    // kind 'connection': the node is fine but its lines may be incomplete
    const add = (n, kind, why) => { (n.doubt = n.doubt || []).push({ kind, why }); if (kind === 'identity') n.conf = Math.min(n.conf || 1, 0.4); };
    for (const n of real) {
      const tags = [...new Set(tagsIn(n.label))];
      if (tags.length >= 2) add(n, 'identity', 'carries ' + tags.length + ' tags (' + tags.slice(0, 3).join(', ') + '): probably ' + tags.length + ' symbols read as one');
      const size = Math.max(bbW(n.bb), bbH(n.bb)), s = sym.get(n.symbol);
      if (s && s.count === 1 && size > 2.2 * typical && size < 12 * typical) add(n, 'identity', 'unique shape ' + (size / typical).toFixed(1) + '× the usual symbol size: may be several symbols, or equipment');
      if (!deg.get(n.id) && g.edges.length && !(sym.get(n.symbol) || {}).native) add(n, 'connection', 'no line reaches it: a connection may be missed');
    }
    g.doubts = [];
    for (const t of g.texts) {
      const tags = tagsIn(t.text);
      if (tags.length) g.doubts.push({ kind: 'identity', at: bbC(t.bb).map(r1), near: t.id, reason: 'tag "' + tags[0] + '" belongs to no symbol: a symbol may be missed here' });
    }
    const margin = 2 * u;
    const loose = g._loose || [];
    for (const l of loose) {
      // another loose end right next to it: a gap in a line (dashes, a crossing jump)
      if (loose.some(o => o !== l && Math.hypot(o.at[0] - l.at[0], o.at[1] - l.at[1]) < 1.5 * u)) continue;
      const [x, y] = l.at;
      if (x < margin || y < margin || x > W - margin || y > H - margin) continue;   // runs off the sheet
      if (g.texts.some(t => bbDist(t.bb, [x, y, x, y]) < 1.5 * u)) continue;          // ends at a label (off-page, "to …")
      // ends just short of a symbol: attachment slack, not a missing symbol (that node
      // still gets "no line reaches it" if nothing else reaches it)
      if (g.nodes.some(n => n.type !== 'junction' && bbDist(n.bb, [x, y, x, y]) < 2 * u)) continue;
      g.doubts.push({ kind: 'connection', at: l.at, near: l.edge, reason: 'line ' + l.edge + ' ends in the open: a symbol or connection may be missed there' });
    }
    delete g._loose;
    const nd = real.filter(n => (n.doubt || []).some(d => d.kind === 'identity')).length;
    g.quality = {
      nodes: real.length, doubtedNodes: nd, places: g.doubts.length,
      text: real.length ? `${nd} of ${real.length} nodes doubted (${Math.round(100 * nd / real.length)}%), ${g.doubts.length} places where something may be missing` : 'no nodes read',
    };
  }

  function newGraph(format, prim, u) {
    return { version: 1, source: { format, page: prim.page, pages: prim.pages, width: r1(prim.width), height: r1(prim.height), rotate: prim.rotate || 0, unit: r1(u), toPdf: prim.toPdf },
      symbols: [], nodes: [], edges: [], texts: [], _loose: [] };
  }

  // ---------------------------------------------------------------- tiny XML reader
  // Elements with attributes, children, text and source offsets (start/end) so writers
  // can splice the original string instead of re-serialising the document.
  function parseXml(s) {
    const rootEl = { name: '#root', attrs: {}, kids: [], start: 0, end: s.length };
    const stack = [rootEl]; let i = 0;
    const ent = (t) => t.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)));
    while (i < s.length) {
      const lt = s.indexOf('<', i);
      if (lt < 0) break;
      if (lt > i) { const top = stack[stack.length - 1]; top.kids.push({ text: ent(s.slice(i, lt)) }); }
      if (s.startsWith('<!--', lt)) { i = s.indexOf('-->', lt) + 3; continue; }
      if (s.startsWith('<?', lt)) { i = s.indexOf('?>', lt) + 2; continue; }
      if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); stack[stack.length - 1].kids.push({ text: s.slice(lt + 9, e) }); i = e + 3; continue; }
      if (s.startsWith('<!', lt)) { i = s.indexOf('>', lt) + 1; continue; }
      const gt = s.indexOf('>', lt);
      if (s[lt + 1] === '/') {
        const el = stack.pop(); el.end = gt + 1; el.innerEnd = lt; i = gt + 1; continue;
      }
      const selfClose = s[gt - 1] === '/';
      const body = s.slice(lt + 1, selfClose ? gt - 1 : gt);
      const m = /^([^\s/>]+)/.exec(body);
      const el = { name: m[1].replace(/^.*:/, ''), attrs: {}, kids: [], start: lt, innerStart: gt + 1 };
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g; let am;
      while ((am = re.exec(body.slice(m[1].length)))) el.attrs[am[1].replace(/^.*:/, '')] = ent(am[3] != null ? am[3] : am[4]);
      stack[stack.length - 1].kids.push(el);
      if (selfClose) { el.end = gt + 1; el.innerEnd = gt + 1; } else stack.push(el);
      i = gt + 1;
    }
    return rootEl;
  }
  const kids = (el, name) => (el.kids || []).filter(k => k.name === name);
  const kid = (el, name) => (el.kids || []).find(k => k.name === name);
  const allText = (el) => (el.kids || []).map(k => k.text != null ? k.text : allText(k)).join('');
  const xmlEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------- VSDX → graph
  // files: { 'visio/pages/page1.xml': string, … } (all XML parts as text)
  function vsdxIndex(files, pageNo) {
    const pagesXml = parseXml(files['visio/pages/pages.xml']);
    const pagesEl = kid(pagesXml, 'Pages');
    const pageEls = kids(pagesEl, 'Page').filter(p => p.attrs.Background !== '1');
    const rels = {};
    const rx = files['visio/pages/_rels/pages.xml.rels'];
    if (rx) for (const r of kids(kid(parseXml(rx), 'Relationships'), 'Relationship')) rels[r.attrs.Id] = r.attrs.Target;
    const n = Math.max(1, Math.min(pageNo || 1, pageEls.length));
    const pe = pageEls[n - 1];
    const relEl = kid(pe, 'Rel');
    const target = 'visio/pages/' + (relEl && rels[relEl.attrs.id] ? rels[relEl.attrs.id] : 'page' + n + '.xml');
    const cellsOf = (el) => { const c = {}; for (const x of kids(el, 'Cell')) c[x.attrs.N] = x.attrs.V; return c; };
    const ps = kid(pe, 'PageSheet');
    const pc = ps ? cellsOf(ps) : {};
    // masters: id → { name, cells of the master's first shape }
    const masters = {};
    const mx = files['visio/masters/masters.xml'];
    if (mx) {
      const mrels = {};
      const mr = files['visio/masters/_rels/masters.xml.rels'];
      if (mr) for (const r of kids(kid(parseXml(mr), 'Relationships'), 'Relationship')) mrels[r.attrs.Id] = r.attrs.Target;
      for (const m of kids(kid(parseXml(mx), 'Masters'), 'Master')) {
        const rel = kid(m, 'Rel'); const f = rel && mrels[rel.attrs.id] ? 'visio/masters/' + mrels[rel.attrs.id] : null;
        let shapes = {};
        if (f && files[f]) {
          const sh = kid(kid(kid(parseXml(files[f]), 'MasterContents') || {}, 'Shapes') || {}, 'Shape');
          const walk = (s) => { shapes[s.attrs.ID] = cellsOf(s); for (const k of kids(kid(s, 'Shapes') || {}, 'Shape')) walk(k); };
          if (sh) walk(sh);
        }
        masters[m.attrs.ID] = { name: (m.attrs.NameU || m.attrs.Name || '').replace(/\.\d+$/, ''), shapes, first: Object.keys(shapes)[0] };
      }
    }
    return { target, pageNo: n, pages: pageEls.length, pw: parseFloat(pc.PageWidth) || 11, ph: parseFloat(pc.PageHeight) || 8.5, masters, cellsOf };
  }

  function graphFromVsdx(files, pageNo) {
    const ix = vsdxIndex(files, pageNo);
    const xml = files[ix.target];
    if (!xml) throw new Error('page XML ' + ix.target + ' missing');
    const doc = parseXml(xml);
    const pcEl = kid(doc, 'PageContents');
    const shapesEl = kid(pcEl, 'Shapes');
    const PT = 72, H = ix.ph * PT;
    const top = shapesEl ? kids(shapesEl, 'Shape') : [];
    const owner = {};   // any shape id (incl. group members) → top-level id
    const walk = (s, t) => { owner[s.attrs.ID] = t; for (const k of kids(kid(s, 'Shapes') || {}, 'Shape')) walk(k, t); };
    for (const s of top) walk(s, s.attrs.ID);
    const cell = (s, n) => {
      const c = ix.cellsOf(s); if (c[n] != null && c[n] !== '') return parseFloat(c[n]);
      const m = ix.masters[s.attrs.Master]; if (m) { const ms = m.shapes[s.attrs.MasterShape || m.first]; if (ms && ms[n] != null) return parseFloat(ms[n]); }
      return NaN;
    };
    const conns = kids(kid(pcEl, 'Connects') || {}, 'Connect');
    const glue = {};   // connector id → { BeginX: shapeId, EndX: shapeId }
    for (const c of conns) { (glue[c.attrs.FromSheet] = glue[c.attrs.FromSheet] || {})[c.attrs.FromCell] = owner[c.attrs.ToSheet] || c.attrs.ToSheet; }
    const g = newGraph('vsdx', { page: ix.pageNo, pages: ix.pages, width: ix.pw * PT, height: H }, 0);
    const shapes = [], conn = [], loose = [];
    for (const s of top) {
      const m = ix.masters[s.attrs.Master];
      const type = m ? m.name : (s.attrs.NameU || s.attrs.Name || '').replace(/\.\d+$/, '') || (s.attrs.Type === 'Group' ? 'group' : 'shape');
      const text = allText(kid(s, 'Text') || { kids: [] }).replace(/\s+/g, ' ').trim();
      const oneD = !isNaN(cell(s, 'BeginX')) && !isNaN(cell(s, 'EndX'));
      if (oneD) {
        const b = [cell(s, 'BeginX') * PT, H - cell(s, 'BeginY') * PT], e = [cell(s, 'EndX') * PT, H - cell(s, 'EndY') * PT];
        // the routed path: Geometry rows are in the shape's local frame
        // (page = Pin + rot(Angle)·(local − LocPin)); falls back to the straight begin→end
        let route = null;
        const geo = kids(s, 'Section').find(x => x.attrs.N === 'Geometry');
        if (geo) {
          const px = cell(s, 'PinX'), py = cell(s, 'PinY'), lx = cell(s, 'LocPinX') || 0, ly = cell(s, 'LocPinY') || 0, an = cell(s, 'Angle') || 0;
          const ca = Math.cos(an), sa = Math.sin(an);
          const pts = [];
          for (const row of kids(geo, 'Row')) {
            if (!/^(MoveTo|LineTo|RelMoveTo|RelLineTo)$/.test(row.attrs.T || '')) continue;
            const c = ix.cellsOf(row); let x = parseFloat(c.X), y = parseFloat(c.Y);
            if (isNaN(x) || isNaN(y)) { pts.length = 0; break; }
            if (/^Rel/.test(row.attrs.T)) { x *= cell(s, 'Width') || 0; y *= cell(s, 'Height') || 0; }
            const dx = x - lx, dy = y - ly;
            pts.push([(px + ca * dx - sa * dy) * PT, H - (py + sa * dx + ca * dy) * PT]);
          }
          if (pts.length >= 2 && !isNaN(pts[0][0])) route = pts;
        }
        conn.push({ s, type, text, b, e, route });
        continue;
      }
      const px = cell(s, 'PinX'), py = cell(s, 'PinY');
      let w = cell(s, 'Width') || 0, h = cell(s, 'Height') || 0;
      const lx = isNaN(cell(s, 'LocPinX')) ? w / 2 : cell(s, 'LocPinX'), ly = isNaN(cell(s, 'LocPinY')) ? h / 2 : cell(s, 'LocPinY');
      const ang = cell(s, 'Angle') || 0;
      let x0 = px - lx, y0 = py - ly;
      if (Math.abs(Math.abs(ang) - Math.PI / 2) < 0.1) { x0 = px - ly; y0 = py - lx; const t = w; w = h; h = t; }
      const bb = [x0 * PT, H - (y0 + h) * PT, (x0 + w) * PT, H - y0 * PT];
      if (isNaN(px)) continue;
      // a text box: no master, not a group, draws no line or fill of its own
      const draws = s.attrs.Type === 'Group' || kids(s, 'Section').some(x => x.attrs.N === 'Geometry' && (() => { const c = ix.cellsOf(x); return c.NoLine !== '1' || c.NoFill !== '1'; })());
      if (!m && text && !draws && !glueTarget(s.attrs.ID)) { loose.push({ text, bb }); continue; }
      shapes.push({ s, type, text, bb, master: m ? s.attrs.Master : null });
    }
    function glueTarget(id) { return conns.some(c => owner[c.attrs.ToSheet] === id); }
    shapes.sort((a, b) => Math.round(a.bb[1] / 4) - Math.round(b.bb[1] / 4) || a.bb[0] - b.bb[0]);
    const byV = {};
    const symCount = {};
    for (const sh of shapes) symCount[sh.type] = (symCount[sh.type] || 0) + 1;
    const types = Object.keys(symCount).sort((a, b) => symCount[b] - symCount[a]);
    types.forEach((t, i) => g.symbols.push({ id: 'S' + (i + 1), count: symCount[t], name: t, native: true }));
    shapes.forEach((sh, k) => {
      const id = 'N' + (k + 1); byV[sh.s.attrs.ID] = id;
      g.nodes.push({ id, type: sh.type, symbol: g.symbols.find(x => x.name === sh.type).id, label: sh.text, bb: sh.bb.map(r1), vid: sh.s.attrs.ID, conf: 1 });
    });
    conn.sort((a, b) => Math.min(a.b[1], a.e[1]) - Math.min(b.b[1], b.e[1]) || Math.min(a.b[0], a.e[0]) - Math.min(b.b[0], b.e[0]));
    conn.forEach((c, k) => {
      const gl = glue[c.s.attrs.ID] || {};
      const pts = c.route || [c.b, c.e];
      const path = []; for (let q = 1; q < pts.length; q++) path.push([pts[q - 1].map(r1), pts[q].map(r1)]);
      g.edges.push({ id: 'E' + (k + 1), from: byV[gl.BeginX] || null, to: byV[gl.EndX] || null, label: c.text, style: { kind: c.type },
        path, bb: bbOf(pts).map(r1), vid: c.s.attrs.ID, conf: 1 });
    });
    // free text: attach to the nearest shape when it sits on/next to it
    let tk = 0;
    for (const t of loose) {
      let best = null, bd = Infinity;
      for (const n of g.nodes) { const d = bbDist(t.bb, n.bb); if (d < bd) { bd = d; best = n; } }
      if (best && bd < 6) best.label = (best.label ? best.label + ' ' : '') + t.text;
      else g.texts.push({ id: 'T' + (++tk), text: t.text, bb: t.bb.map(r1), angle: 0 });
    }
    g.source.unit = 8;
    return g;
  }

  // ---------------------------------------------------------------- summary
  function summarize(g, name) {
    const L = [];
    const src = g.source;
    const kind = src.format === 'vsdx' ? 'Visio drawing (exact: shapes, masters and glued connectors)' : 'vector PDF (read from the drawing\'s geometry and text layer)';
    L.push(`${name} — page ${src.page}/${src.pages}, ${kind}; ${Math.round(src.width)}×${Math.round(src.height)} pt, origin top-left.`);
    const real = g.nodes.filter(n => n.type !== 'junction');
    L.push(`${real.length} nodes, ${g.nodes.length - real.length} junctions, ${g.edges.length} edges, ${g.symbols.length} symbol types, ${g.texts.length} free texts.`);
    L.push('');
    if (src.format === 'pdf') {
      // the self-check comes first: the model must not present this as a complete reading
      const dn = real.filter(n => n.doubt && n.doubt.length);
      L.push('SELF-CHECK — read from geometry, so it is INCOMPLETE. On test drawings this reader found 50–100 % of the symbols (P&IDs with touching symbols at the low end, flowcharts at the high end), and its flags catch only some of the errors.');
      L.push('  ' + (g.quality ? g.quality.text : '') + '.');
      for (const n of dn.slice(0, 25)) L.push(`  ${n.id}${n.label ? ' "' + n.label.slice(0, 24) + '"' : ''}: ${n.doubt.map(d => d.why).join('; ')}`);
      if (dn.length > 25) L.push(`  … ${dn.length - 25} more doubted nodes in the JSON`);
      (g.doubts || []).slice(0, 15).forEach((d, i) => L.push(`  P${i + 1} at [${d.at.map(Math.round)}]: ${d.reason}`));
      L.push('  Before relying on this reading, run diagram({action:"audit"}) and judge the tiles: it measures how much is wrong. Tell the user what you doubt.');
      L.push('');
    }
    L.push('Symbol types (id ×count — name — sample labels):');
    const unnamed = [];
    for (const s of g.symbols.slice(0, 40)) {
      const ex = g.nodes.filter(n => n.symbol === s.id && n.label).slice(0, 4).map(n => '"' + n.label.slice(0, 24) + '"');
      const first = g.nodes.find(n => n.symbol === s.id);
      L.push(`  ${s.id} ×${s.count} — ${s.name || '(unnamed)'}${s.color ? ' ' + s.color : ''}${ex.length ? ' — ' + ex.join(', ') : ''}${first ? ' — e.g. ' + first.id : ''}`);
      if (!s.name && s.count > 1 && first) unnamed.push(first.id);
    }
    if (g.symbols.length > 40) L.push(`  … ${g.symbols.length - 40} more in the JSON`);
    L.push('');
    // grouped by type, no coordinates (they are in the JSON): a dense sheet stays readable
    L.push('Nodes by type (id "label"; positions in the JSON):');
    const shown = real.filter(n => !n.legend);
    const byType = new Map(); for (const n of shown) { if (!byType.has(n.type)) byType.set(n.type, []); byType.get(n.type).push(n); }
    let listed = 0;
    for (const [type, ns] of byType) {
      if (listed >= 220) break;
      const part = ns.slice(0, 220 - listed); listed += part.length;
      L.push(`  ${type}: ` + part.map(n => n.id + (n.label ? ' "' + n.label.slice(0, 28) + '"' : '')).join(', ') + (part.length < ns.length ? ', …' : ''));
    }
    if (shown.length > listed) L.push(`  … ${shown.length - listed} more in the JSON`);
    L.push('');
    L.push('Edges (id from → to "line label" style):');
    const lab = (id) => id || 'open';   // labels are in the node list above
    // lines that touch no symbol (frames, table grids, title blocks, notes) only clutter
    const linked = g.edges.filter(e => e.from || e.to), loose = g.edges.length - linked.length;
    for (const e of linked.slice(0, 200)) {
      const st = e.style ? [e.style.kind, e.style.color, e.style.dash ? 'dashed' : ''].filter(Boolean).join(' ') : '';
      L.push(`  ${e.id} ${lab(e.from)} → ${lab(e.to)}${e.label ? ' "' + e.label.slice(0, 30) + '"' : ''}${st ? ' ' + st : ''}`);
    }
    if (linked.length > 200) L.push(`  … ${linked.length - 200} more in the JSON`);
    if (loose) L.push(`  (${loose} more lines touch no symbol — frames, tables, notes — they are in the JSON)`);
    if (g.texts.length) {
      L.push('');
      L.push('Free text (not attached to a node or edge):');
      L.push('  ' + g.texts.slice(0, 80).map(t => t.id + ' "' + t.text.slice(0, 30) + '"').join(', ') + (g.texts.length > 80 ? ', …' : ''));
    }
    const leg = g.nodes.filter(n => n.legend);
    if (leg.length) { L.push(''); L.push('Legend found: ' + leg.map(n => '"' + (g.symbols.find(s => s.id === n.symbol) || {}).name + '"').join(', ')); }
    if (unnamed.length) { L.push(''); L.push('Unnamed symbol types: look at them with diagram({action:"render", ids:[' + unnamed.slice(0, 8).map(x => '"' + x + '"').join(',') + ']}) before relying on what they are.'); }
    return L.join('\n');
  }

  // ---------------------------------------------------------------- edits
  // Validate ops and fix every position once; writers and the check use the result.
  function planEdits(g, ops) {
    if (!Array.isArray(ops) || !ops.length) throw new Error('"ops" must be a non-empty array');
    const u = g.source.unit || 8;
    // nodes added earlier in the same batch can be connected to / placed near (not copied)
    const made = new Map();
    const node = (id, existingOnly) => {
      const n = g.nodes.find(x => x.id === id) || (!existingOnly && made.get(id));
      if (!n) throw new Error(made.has(id) ? '"' + id + '" was added in this same edit — copy an existing node instead' : 'unknown node "' + id + '"');
      return n;
    };
    const edge = (id) => { const e = g.edges.find(x => x.id === id); if (!e) throw new Error('unknown edge "' + id + '"'); return e; };
    const occupied = g.nodes.filter(n => n.type !== 'junction' && !n.big).map(n => n.bb).concat(g.texts.map(t => t.bb));
    let nextN = Math.max(0, ...g.nodes.map(n => +String(n.id).slice(1) || 0)) + 1;
    let nextE = Math.max(0, ...g.edges.map(e => +String(e.id).slice(1) || 0)) + 1;
    const free = (w, h, around) => {
      const gap = Math.max(u, 0.6 * Math.max(w, h));
      const c = bbC(around);
      const cand = [
        [around[2] + gap, c[1] - h / 2], [c[0] - w / 2, around[3] + gap], [around[0] - gap - w, c[1] - h / 2], [c[0] - w / 2, around[1] - gap - h],
        [around[2] + 3 * gap, c[1] - h / 2], [c[0] - w / 2, around[3] + 3 * gap],
      ];
      for (const [x, y] of cand) {
        const b = [x, y, x + w, y + h];
        if (b[0] < 0 || b[1] < 0 || b[2] > g.source.width || b[3] > g.source.height) continue;
        if (!occupied.some(o => bbHit(bbGrow(b, 0.3 * u), o))) return b;
      }
      const [x, y] = cand[0]; return [x, y, x + w, y + h];
    };
    const plan = [];
    for (const raw of ops) {
      const op = Object.assign({}, raw), kind = op.op || op.type || op.action;
      if (kind === 'add_node') {
        if (!op.like) throw new Error('add_node needs "like": the id of an existing node to copy (its symbol, colour and style)');
        const proto = node(op.like, true);
        if (proto.type === 'junction') throw new Error('add_node like a junction makes no sense — pick a real node');
        const w = bbW(proto.bb), h = bbH(proto.bb);
        let bb, on = null, rot90 = false;
        if (op.at) { bb = [op.at[0] - w / 2, op.at[1] - h / 2, op.at[0] + w / 2, op.at[1] + h / 2]; }
        else if (op.on) {
          on = edge(op.on);
          let best = null, bl = -1;
          for (const [a, b] of on.path) { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; best = [a, b]; } }
          let p = lerp(best[0], best[1], 0.5);
          if (op.near) { const nb = node(op.near).bb, nc = bbC(nb); let bd = Infinity;
            for (const [a, b] of on.path) for (let t = 0; t <= 1; t += 0.05) { const q = lerp(a, b, t), d = Math.hypot(q[0] - nc[0], q[1] - nc[1]) - 0; if (d < bd && bbDist([q[0], q[1], q[0], q[1]], nb) > Math.max(w, h)) { bd = d; p = q; best = [a, b]; } } }
          const vert = Math.abs(best[1][0] - best[0][0]) < Math.abs(best[1][1] - best[0][1]);
          const ww = vert && w > h * 1.2 && g.source.format === 'pdf' ? h : w, hh = vert && w > h * 1.2 && g.source.format === 'pdf' ? w : h;
          rot90 = ww !== w;
          bb = [p[0] - ww / 2, p[1] - hh / 2, p[0] + ww / 2, p[1] + hh / 2];
        } else {
          bb = free(w, h, node(op.near || op.like).bb);
        }
        const id = 'N' + (nextN++);
        occupied.push(bb);
        const ins = on ? { edge: on.id, from: on.from, to: on.to, newEdge: 'E' + (nextE++) } : null;
        plan.push({ op: 'add_node', id, like: proto.id, bb: bb.map(r1), label: op.label != null ? String(op.label) : '', on: ins, rot90 });
        made.set(id, { id, type: proto.type, symbol: proto.symbol, label: op.label != null ? String(op.label) : '', bb: bb.map(r1), made: true });
      } else if (kind === 'add_edge') {
        const a = node(op.from), b = node(op.to);
        const like = op.like ? edge(op.like) : (g.edges.find(e => e.from === a.id || e.to === a.id) || g.edges[0] || null);
        // orthogonal route: leave A towards B horizontally, then vertically
        const ca = bbC(a.bb), cb = bbC(b.bb);
        const sx = cb[0] > ca[0] ? a.bb[2] : a.bb[0], ex = ca[0] > cb[0] ? b.bb[2] : b.bb[0];
        let path;
        if (Math.abs(ca[1] - cb[1]) < 0.5 * u) path = [[sx, ca[1]], [ex, ca[1]]];
        else if (cb[0] >= a.bb[0] && cb[0] <= a.bb[2]) path = [[ca[0], cb[1] > ca[1] ? a.bb[3] : a.bb[1]], [ca[0], cb[1] > ca[1] ? b.bb[1] : b.bb[3]]];
        else path = [[sx, ca[1]], [cb[0], ca[1]], [cb[0], cb[1] > ca[1] ? b.bb[1] : b.bb[3]]];
        plan.push({ op: 'add_edge', id: 'E' + (nextE++), from: a.id, to: b.id, like: like ? like.id : null, label: op.label != null ? String(op.label) : '', path: path.map(p => p.map(r1)) });
      } else if (kind === 'set_label') {
        const t = g.nodes.find(x => x.id === op.id) || g.edges.find(x => x.id === op.id) || g.texts.find(x => x.id === op.id);
        if (!t) throw new Error('unknown id "' + op.id + '"');
        if (op.label == null) throw new Error('set_label needs "label"');
        plan.push({ op: 'set_label', id: op.id, label: String(op.label), old: t.label != null ? t.label : t.text });
      } else if (kind === 'move') {
        const n = node(op.id), w = bbW(n.bb), h = bbH(n.bb);
        const bb = op.at ? [op.at[0] - w / 2, op.at[1] - h / 2, op.at[0] + w / 2, op.at[1] + h / 2] : free(w, h, node(op.near || op.id).bb);
        plan.push({ op: 'move', id: n.id, from: n.bb, bb: bb.map(r1) });
      } else if (kind === 'delete') {
        const t = g.nodes.find(x => x.id === op.id) || g.edges.find(x => x.id === op.id) || g.texts.find(x => x.id === op.id);
        if (!t) throw new Error('unknown id "' + op.id + '"');
        plan.push({ op: 'delete', id: op.id });
      } else throw new Error('unknown op "' + kind + '" — use add_node, add_edge, set_label, move, delete');
    }
    return plan;
  }

  // ---------------------------------------------------------------- VSDX writer
  // Returns the new page XML. Splices the original string: untouched shapes keep
  // every byte, so Visio-specific data we don't model survives.
  function vsdxApply(files, g, plan, pageNo) {
    const ix = vsdxIndex(files, pageNo);
    let xml = files[ix.target];
    const PT = 72, H = ix.ph * PT;
    const inX = (x) => (x / PT).toFixed(6), inY = (y) => ((H - y) / PT).toFixed(6);
    const vidOf = (id) => { const n = g.nodes.find(x => x.id === id) || g.edges.find(x => x.id === id); return n && n.vid; };
    let maxId = 0; xml.replace(/<Shape\b[^>]*\bID=['"](\d+)['"]/g, (m, d) => { maxId = Math.max(maxId, +d); return m; });
    const newVid = {};
    // Every edit re-parses (offsets move after each splice); diagrams are small.
    const topShape = (vid) => {
      const doc = parseXml(xml); const sh = kid(kid(kid(doc, 'PageContents'), 'Shapes'), 'Shape') && kids(kid(kid(doc, 'PageContents'), 'Shapes'), 'Shape');
      return (sh || []).find(s => s.attrs.ID === String(vid));
    };
    const setCell = (str, name, val) => {
      const re = new RegExp("(<Cell\\s+N=['\"]" + name + "['\"][^>]*?\\bV=)(['\"])[^'\"]*\\2");
      if (re.test(str)) return str.replace(re, (m, a, q) => a + q + val + q);
      return str.replace(/(<Shape\b[^>]*?)(\/?)>/, (m, a, sc) => a + '>' + "<Cell N='" + name + "' V='" + val + "'/>" + (sc ? '</Shape>' : ''));
    };
    // Visio text keeps its run markers (<cp/> char, <pp/> paragraph, <tp/> tab props) in
    // front of the characters; readers drop text without them. Fields are replaced.
    const setText = (str, label) => {
      const t = xmlEsc(label);
      const m = /<Text\b[^>]*>([\s\S]*?)<\/Text>/.exec(str);
      if (m) {
        const marks = (m[1].match(/<(cp|pp|tp)\b[^>]*\/>/g) || ["<cp IX='0'/>"]).filter((x, i, a) => a.indexOf(x) === i).join('');
        return str.slice(0, m.index) + '<Text>' + marks + t + '</Text>' + str.slice(m.index + m[0].length);
      }
      if (/<Text\s*\/>/.test(str)) return str.replace(/<Text\s*\/>/, "<Text><cp IX='0'/>" + t + '</Text>');
      return str.replace(/<\/Shape>\s*$/, "<Text><cp IX='0'/>" + t + '</Text></Shape>');
    };
    const insertShape = (str) => {
      const doc = parseXml(xml); const sh = kid(kid(doc, 'PageContents'), 'Shapes');
      xml = xml.slice(0, sh.innerEnd) + str + xml.slice(sh.innerEnd);
    };
    const addConnect = (from, cell, to) => {
      const rec = "<Connect FromSheet='" + from + "' FromCell='" + cell + "' FromPart='" + (cell === 'BeginX' ? 9 : 12) + "' ToSheet='" + to + "' ToCell='PinX' ToPart='3'/>";
      const doc = parseXml(xml); const pc = kid(doc, 'PageContents'); const cs = kid(pc, 'Connects');
      if (cs) xml = xml.slice(0, cs.innerEnd) + rec + xml.slice(cs.innerEnd);
      else xml = xml.slice(0, pc.innerEnd) + '<Connects>' + rec + '</Connects>' + xml.slice(pc.innerEnd);
    };
    const replaceShape = (vid, fn) => {
      const s = topShape(vid); if (!s) throw new Error('shape ' + vid + ' not found in the page XML');
      xml = xml.slice(0, s.start) + fn(xml.slice(s.start, s.end)) + xml.slice(s.end);
    };
    const cloneShape = (vid) => {
      const s = topShape(vid); if (!s) throw new Error('shape ' + vid + ' not found in the page XML');
      const map = {};
      let str = xml.slice(s.start, s.end).replace(/(<Shape\b[^>]*?\bID=)(['"])(\d+)\2/g, (m, a, q, d) => { map[d] = String(++maxId); return a + q + map[d] + q; });
      const nid = map[vid];
      for (const at of ['NameU', 'Name']) str = str.replace(new RegExp('(<Shape\\b[^>]*?\\s' + at + "=)(['\"])([^'\"]*)\\2", 'g'), (m, a, q, v) => a + q + v.replace(/\.\d+$/, '') + '.' + nid + q);
      str = str.replace(/\s+UniqueID=(['"])[^'"]*\1/g, '');
      return { str, nid };
    };
    const pinOf = (vid) => { const n = g.nodes.find(x => x.vid === vid); return n ? bbC(n.bb) : null; };
    const connectorEnds = (str, a, b) => {
      str = setCell(str, 'BeginX', inX(a[0])); str = setCell(str, 'BeginY', inY(a[1]));
      str = setCell(str, 'EndX', inX(b[0])); str = setCell(str, 'EndY', inY(b[1]));
      str = setCell(str, 'PinX', inX((a[0] + b[0]) / 2)); str = setCell(str, 'PinY', inY((a[1] + b[1]) / 2));
      return str;
    };
    const anyConnector = () => (g.edges.find(e => e.vid) || {}).vid;
    for (const p of plan) {
      if (p.op === 'add_node') {
        const c = cloneShape(vidOf(p.like));
        let str = c.str; const [cx, cy] = bbC(p.bb);
        str = setCell(str, 'PinX', inX(cx)); str = setCell(str, 'PinY', inY(cy));
        str = setText(str, p.label);
        insertShape(str); newVid[p.id] = c.nid;
        if (p.on) {
          const ev = vidOf(p.on.edge);
          const toV = p.on.to ? vidOf(p.on.to) : null;
          // old connector now ends at the new node; a copy of it runs new node → old target
          xml = xml.replace(new RegExp("<Connect\\b(?=[^>]*FromSheet=['\"]" + ev + "['\"])(?=[^>]*FromCell=['\"]EndX['\"])[^>]*/>"), '');
          addConnect(ev, 'EndX', c.nid);
          const e = g.edges.find(x => x.id === p.on.edge);
          const begin = e.path[0][0];
          replaceShape(ev, (s) => connectorEnds(s, begin, [cx, cy]));
          const k = cloneShape(ev);
          const end = toV ? pinOf(toV) : e.path[e.path.length - 1][1];
          insertShape(connectorEnds(k.str, [cx, cy], end));
          addConnect(k.nid, 'BeginX', c.nid); if (toV) addConnect(k.nid, 'EndX', toV);
          newVid[p.on.newEdge] = k.nid;
        }
      } else if (p.op === 'add_edge') {
        const base = (p.like && vidOf(p.like)) || anyConnector();
        if (!base) throw new Error('no connector on this page to copy — add_edge needs "like" or an existing connector');
        const k = cloneShape(base);
        let str = connectorEnds(k.str, p.path[0], p.path[p.path.length - 1]);
        str = setText(str, p.label);
        insertShape(str);
        addConnect(k.nid, 'BeginX', vidOf(p.from) || newVid[p.from]); addConnect(k.nid, 'EndX', vidOf(p.to) || newVid[p.to]);
        newVid[p.id] = k.nid;
      } else if (p.op === 'set_label') {
        const v = vidOf(p.id) || newVid[p.id];
        if (!v) throw new Error('set_label: ' + p.id + ' is not a Visio shape (free text is not editable here)');
        replaceShape(v, (s) => setText(s, p.label));
      } else if (p.op === 'move') {
        const v = vidOf(p.id) || newVid[p.id]; const [cx, cy] = bbC(p.bb);
        replaceShape(v, (s) => setCell(setCell(s, 'PinX', inX(cx)), 'PinY', inY(cy)));
      } else if (p.op === 'delete') {
        const v = vidOf(p.id) || newVid[p.id];
        if (!v) throw new Error('delete: ' + p.id + ' is not a Visio shape');
        const s = topShape(v); xml = xml.slice(0, s.start) + xml.slice(s.end);
        xml = xml.replace(new RegExp("<Connect\\b(?=[^>]*(?:FromSheet|ToSheet)=['\"]" + v + "['\"])[^>]*/>", 'g'), '');
      }
    }
    return { target: ix.target, xml, newVid };
  }

  // ---------------------------------------------------------------- PDF redline writer
  const MARK_RGB = [224, 97, 26];
  const markColor = (c) => !!c && /^#[0-9a-f]{6}$/.test(c) && [0, 1, 2].every(k => Math.abs(parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16) - MARK_RGB[k]) <= 3);
  // the redline re-read without its annotations: copies stand alone, as drawn
  const graphForCheck = (prim) => graphFromPdf(Object.assign({}, prim, { items: prim.items.filter(it => !markColor(it.stroke) && !markColor(it.fill)) }));

  async function redlinePdf(PDFLib, bytes, g, plan, opts) {
    opts = opts || {};
    const { PDFDocument, rgb, StandardFonts, degrees } = PDFLib;
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const page = doc.getPage((g.source.page || 1) - 1);
    const M = g.source.toPdf;
    const P = (p) => { const q = ap(M, p[0], p[1]); return { x: q[0], y: q[1] }; };
    const font = await doc.embedFont(StandardFonts.Helvetica);
    // RED = what the drawing would gain (copied symbols, new lines, new text); MARK =
    // the redline's own annotations (clouds, numbers, strike-outs), kept apart so the
    // check can re-read the copies without them (markColor / graphForCheck)
    const RED = rgb(0.86, 0.08, 0.08), MARK = rgb(MARK_RGB[0] / 255, MARK_RGB[1] / 255, MARK_RGB[2] / 255), WHITE = rgb(1, 1, 1);
    const u = g.source.unit || 6;
    const th = Math.max(2, u);
    const winAnsi = (s) => String(s).replace(/[^\x20-\x7e -ÿ]/g, '?');
    const line = (a, b, w) => page.drawLine({ start: P(a), end: P(b), thickness: w || 0.6, color: MARK });
    // one path per polyline (closed when it ends where it starts), so a copied symbol is
    // drawn — and re-reads — as the same outline, not as loose segments
    const poly = (pl, w, col) => {
      if (pl.length < 2) return;
      const q = pl.map(P), closed = Math.hypot(pl[0][0] - pl[pl.length - 1][0], pl[0][1] - pl[pl.length - 1][1]) < 1e-3 && pl.length > 2;
      const d = 'M ' + q.map(p => p.x.toFixed(3) + ' ' + (-p.y).toFixed(3)).join(' L ') + (closed ? ' Z' : '');
      page.drawSvgPath(d, { x: 0, y: 0, borderColor: col || RED, borderWidth: w || 0.6 });
    };
    const rectFill = (bb, color) => {
      const c = [P([bb[0], bb[1]]), P([bb[2], bb[3]])];
      page.drawRectangle({ x: Math.min(c[0].x, c[1].x), y: Math.min(c[0].y, c[1].y), width: Math.abs(c[1].x - c[0].x), height: Math.abs(c[1].y - c[0].y), color });
    };
    const text = (s, at, size, col) => {
      const q = P(at);
      // a /Rotate'd page is turned clockwise by the viewer: turn the text back so it reads upright
      page.drawText(winAnsi(s), { x: q.x, y: q.y, size: size || th, font, color: col || RED, rotate: degrees(g.source.rotate || 0) });
    };
    const cloud = (bb) => {
      const b = bbGrow(bb, u), r = Math.max(0.6 * u, Math.min(bbW(b), bbH(b)) / 8);
      const edges = [[[b[0], b[1]], [b[2], b[1]]], [[b[2], b[1]], [b[2], b[3]]], [[b[2], b[3]], [b[0], b[3]]], [[b[0], b[3]], [b[0], b[1]]]];
      for (const [a, c] of edges) {
        const L = Math.hypot(c[0] - a[0], c[1] - a[1]), n = Math.max(1, Math.round(L / (2 * r)));
        const nx = (c[1] - a[1]) / L, ny = -(c[0] - a[0]) / L;   // outward for a clockwise box in y-down coords
        for (let k = 0; k < n; k++) {
          const p0 = lerp(a, c, k / n), p1 = lerp(a, c, (k + 1) / n), m = lerp(p0, p1, 0.5), rr = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 2;
          const arc = [];
          for (let q = 0; q <= 6; q++) { const t = Math.PI * q / 6; const dx = (p0[0] - m[0]) * Math.cos(t) + nx * rr * Math.sin(t), dy = (p0[1] - m[1]) * Math.cos(t) + ny * rr * Math.sin(t); arc.push([m[0] + dx, m[1] + dy]); }
          poly(arc, 0.5, MARK);
        }
      }
    };
    const nodeOf = (id) => g.nodes.find(n => n.id === id);
    const log = [];
    plan.forEach((p, i) => {
      const tag = String(i + 1);
      if (p.op === 'add_node') {
        const proto = nodeOf(p.like);
        rectFill(p.bb, WHITE);
        const pc = bbC(proto.bb), nc = bbC(p.bb);
        for (const pl of proto.geom || [[[proto.bb[0], proto.bb[1]], [proto.bb[2], proto.bb[1]], [proto.bb[2], proto.bb[3]], [proto.bb[0], proto.bb[3]], [proto.bb[0], proto.bb[1]]]]) {
          poly(pl.map(([x, y]) => {
            let dx = x - pc[0], dy = y - pc[1];
            if (p.rot90) { const t = dx; dx = -dy; dy = t; }
            return [nc[0] + dx, nc[1] + dy];
          }), 0.6);
        }
        if (p.label) text(p.label, [p.bb[2] + 0.4 * u, p.bb[1] - 0.3 * u]);
        cloud(p.bb); text(tag, [p.bb[0] - 2 * u, p.bb[1] - 0.6 * u], th * 1.2, MARK);
        log.push(`${tag}. add ${proto.type} like ${p.like}${p.label ? ' "' + p.label + '"' : ''}${p.on ? ' inline on ' + p.on.edge : ''} at [${p.bb.map(Math.round).join(',')}] → ${p.id}`);
      } else if (p.op === 'add_edge') {
        poly(p.path, 0.8);
        if (p.label) text(p.label, [p.path[0][0] + u, p.path[0][1] - 0.4 * u]);
        cloud(bbOf(p.path)); text(tag, [p.path[0][0] - 2 * u, p.path[0][1] - u], th * 1.2, MARK);
        log.push(`${tag}. connect ${p.from} → ${p.to}${p.label ? ' "' + p.label + '"' : ''} → ${p.id}`);
      } else if (p.op === 'set_label') {
        const t = nodeOf(p.id) || g.edges.find(e => e.id === p.id) || g.texts.find(e => e.id === p.id);
        const bb = t.bb;
        line([bb[0], bb[3] + 0.5 * u], [bb[2], bb[1] - 0.5 * u], 0.6);
        text(p.label, [bb[0], bb[3] + 1.4 * u]);
        cloud(bb); text(tag, [bb[0] - 2 * u, bb[1] - 0.6 * u], th * 1.2, MARK);
        log.push(`${tag}. relabel ${p.id} "${p.old || ''}" → "${p.label}"`);
      } else if (p.op === 'delete') {
        const t = nodeOf(p.id) || g.edges.find(e => e.id === p.id) || g.texts.find(e => e.id === p.id);
        const bb = t.bb;
        line([bb[0], bb[1]], [bb[2], bb[3]], 0.8); line([bb[0], bb[3]], [bb[2], bb[1]], 0.8);
        cloud(bb); text(tag, [bb[0] - 2 * u, bb[1] - 0.6 * u], th * 1.2, MARK);
        log.push(`${tag}. delete ${p.id}${t.label ? ' "' + t.label + '"' : ''}`);
      } else if (p.op === 'move') {
        const n = nodeOf(p.id);
        line([n.bb[0], n.bb[1]], [n.bb[2], n.bb[3]], 0.6); line([n.bb[0], n.bb[3]], [n.bb[2], n.bb[1]], 0.6);
        const pc = bbC(n.bb), nc = bbC(p.bb);
        for (const pl of n.geom || []) poly(pl.map(([x, y]) => [x - pc[0] + nc[0], y - pc[1] + nc[1]]), 0.6);
        cloud(bbUnion(n.bb, p.bb)); text(tag, [p.bb[0] - 2 * u, p.bb[1] - 0.6 * u], th * 1.2, MARK);
        log.push(`${tag}. move ${p.id} to [${p.bb.map(Math.round).join(',')}]`);
      }
    });
    // change list
    const cl = doc.addPage([595, 842]);
    let y = 800;
    cl.drawText(winAnsi('Redline — ' + (opts.title || 'changes')), { x: 40, y, size: 14, font, color: RED }); y -= 24;
    cl.drawText(winAnsi('Proposed changes drawn in red on page ' + (g.source.page || 1) + '. The original drawing is unchanged underneath.'), { x: 40, y, size: 9, font }); y -= 20;
    for (const l of log) { for (const part of l.match(/.{1,100}(\s|$)/g) || [l]) { cl.drawText(winAnsi(part.trim()), { x: 40, y, size: 9, font }); y -= 13; } if (y < 40) break; }
    return { bytes: await doc.save(), log };
  }

  // ---------------------------------------------------------------- check
  // before: graph of the source; after: graph re-read from the output. VSDX matches by
  // Visio shape id; PDF by position (the redline adds red geometry where planned).
  // PDF: after = graphForCheck(output) (copies alone), all = graphFromPdf(output) (with marks).
  function verifyEdits(before, after, plan, newVid, all) {
    const out = [];
    const vsdx = before.source.format === 'vsdx';
    const byVid = (vid) => after.nodes.find(n => n.vid === vid) || after.edges.find(e => e.vid === vid);
    const vidMapBefore = (id) => { const n = before.nodes.find(x => x.id === id) || before.edges.find(x => x.id === id); return n && n.vid; };
    const red = (c) => !!c && /^#[0-9a-f]{6}$/.test(c) && parseInt(c.slice(1, 3), 16) > 0xc0 && parseInt(c.slice(3, 5), 16) < 0x40 && parseInt(c.slice(5, 7), 16) < 0x40;
    const wasRed = before.nodes.filter(n => red(n.color)).map(n => n.bb);
    for (const p of plan) {
      let ok = false, why = '';
      if (vsdx) {
        const v = newVid && newVid[p.id];
        if (p.op === 'add_node') {
          const n = v && byVid(v);
          const proto = before.nodes.find(x => x.id === p.like);
          ok = !!n && n.type === proto.type && (!p.label || n.label.includes(p.label)) && bbOverlap(n.bb, p.bb) > 0.5;
          why = n ? `found ${n.id} ${n.type} "${n.label}" at [${n.bb.map(Math.round)}] (planned [${p.bb.map(Math.round)}])` : 'new shape ' + v + ' not found on re-read';
          if (ok && p.on) {
            const e1 = after.edges.find(e => e.vid === vidMapBefore(p.on.edge)), e2 = byVid(newVid[p.on.newEdge]);
            const toNode = p.on.to ? after.nodes.find(x => x.vid === vidMapBefore(p.on.to)) : null;
            ok = !!e1 && e1.to === n.id && !!e2 && e2.from === n.id && (!toNode || e2.to === toNode.id);
            why += ok ? `; ${p.on.edge} now ends at it and ${e2.id} continues to ${e2.to || 'open'}` : '; inline rewire not confirmed';
          }
        } else if (p.op === 'add_edge') {
          const e = v && byVid(v);
          const A = after.nodes.find(x => x.vid === (vidMapBefore(p.from) || newVid[p.from])), B = after.nodes.find(x => x.vid === (vidMapBefore(p.to) || newVid[p.to]));
          ok = !!e && !!A && !!B && e.from === A.id && e.to === B.id;
          why = e ? `${e.id}: ${e.from} → ${e.to}` : 'new connector not found';
        } else if (p.op === 'set_label') {
          const t = byVid(vidMapBefore(p.id)); ok = !!t && (t.label || '').includes(p.label); why = t ? `label now "${t.label}"` : 'not found';
        } else if (p.op === 'move') {
          const t = byVid(vidMapBefore(p.id)); ok = !!t && bbOverlap(t.bb, p.bb) > 0.5; why = t ? `now at [${t.bb.map(Math.round)}]` : 'not found';
        } else if (p.op === 'delete') {
          ok = !byVid(vidMapBefore(p.id)); why = ok ? 'gone' : 'still present';
        }
      } else {
        // PDF redline: the red copy must re-read as a new shape where planned
        const newNodes = after.nodes.filter(n => red(n.color) && !wasRed.some(b => bbOverlap(b, n.bb) > 0.8));
        if (p.op === 'add_node') {
          const proto = before.nodes.find(x => x.id === p.like);
          const n = newNodes.find(x => bbOverlap(x.bb, p.bb) > 0.5 && bbArea(x.bb) <= 4 * Math.max(1, bbArea(p.bb)) && bbArea(p.bb) <= 4 * Math.max(1, bbArea(x.bb)));
          const sameShape = n && proto && proto.symbol && (() => { const s1 = before.symbols.find(s => s.id === proto.symbol), s2 = after.symbols.find(s => s.id === n.symbol); return s1 && s2 && hamming(s1.sig, s2.sig) <= 12; })();
          ok = !!n; why = n ? `red ${sameShape ? 'copy of ' + proto.symbol : 'shape'} at [${n.bb.map(Math.round)}]` : 'no red shape found where planned';
        } else if (p.op === 'add_edge') {
          // a red line whose two ends land on the two nodes (planned new ones included)
          const U = before.source.unit || 6;
          const bbOfId = (id) => { const n = before.nodes.find(x => x.id === id); if (n) return n.bb; const q = plan.find(x => x.op === 'add_node' && x.id === id); return q && q.bb; };
          const A = bbOfId(p.from), B = bbOfId(p.to);
          const ends = (x) => x.path.flatMap(s => s);
          const touches = (x, b) => b && ends(x).some(pt => bbDist([pt[0], pt[1], pt[0], pt[1]], b) < 2 * U);
          // the new line may be cut into pieces where it crosses other symbols: follow
          // touching red pieces from A until one reaches B
          const R = after.edges.filter(x => red(x.style && x.style.color));
          const meet = (x, y) => ends(x).some(a => ends(y).some(b => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2 * U)) || (x.from && (x.from === y.from || x.from === y.to)) || (x.to && (x.to === y.from || x.to === y.to));
          const seen = new Set(R.filter(x => touches(x, A))), q = [...seen];
          let e = null;
          while (q.length && !e) { const x = q.shift(); if (touches(x, B)) { e = x; break; } for (const y of R) if (!seen.has(y) && meet(x, y)) { seen.add(y); q.push(y); } }
          ok = !!e; why = e ? `red line from ${p.from} to ${p.to} (${seen.size} piece${seen.size > 1 ? 's' : ''})` : 'no red line joining ' + p.from + ' and ' + p.to + ' on re-read';
        } else {
          const t = before.nodes.find(x => x.id === p.id) || before.edges.find(x => x.id === p.id) || before.texts.find(x => x.id === p.id);
          const bb = bbGrow(t.bb, 2 * (before.source.unit || 6));
          const A = all || after, hot = (c) => red(c) || markColor(c);
          const any = A.nodes.some(n => hot(n.color) && bbHit(n.bb, bb)) || A.edges.some(e => hot(e.style && e.style.color) && bbHit(e.bb, bb));
          const txt = p.op !== 'set_label' || A.texts.concat(A.nodes.map(n => ({ text: n.label })), A.edges.map(e => ({ text: e.label }))).some(x => (x.text || '').includes(p.label));
          ok = any && txt; why = ok ? 'red mark present' + (p.op === 'set_label' ? ' with the new text' : '') : 'red mark not found on re-read';
        }
      }
      out.push({ op: p.op, id: p.id, ok, why });
    }
    return out;
  }

  // ---------------------------------------------------------------- overlays
  // SVG drawn over the page image (read: every id; edit: the planned changes).
  function overlaySvg(g, opts) {
    opts = opts || {};
    const W = g.source.width, H = g.source.height, u = g.source.unit || 6;
    const fs = Math.max(4, Math.min(12, u * 1.1));
    const ids = opts.ids ? new Set(opts.ids) : null;
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`];
    if (opts.schematic) {   // no page image (VSDX): draw the graph itself
      out.push(`<rect width="${W}" height="${H}" fill="#fff"/>`);
      for (const e of g.edges) for (const [a, b] of e.path) out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#444" stroke-width="0.8"/>`);
      for (const n of g.nodes) if (n.type !== 'junction') out.push(`<rect x="${n.bb[0]}" y="${n.bb[1]}" width="${Math.max(1, bbW(n.bb))}" height="${Math.max(1, bbH(n.bb))}" fill="none" stroke="#222" stroke-width="0.6"/>` +
        (n.label ? `<text x="${n.bb[0]}" y="${n.bb[3] + fs}" font-size="${fs}" font-family="sans-serif">${xmlEsc(n.label.slice(0, 20))}</text>` : ''));
      for (const t of g.texts) out.push(`<text x="${t.bb[0]}" y="${t.bb[3]}" font-size="${fs}" font-family="sans-serif" fill="#555">${xmlEsc(t.text.slice(0, 30))}</text>`);
    }
    const want = (id) => !ids || ids.has(id);
    for (const e of g.edges) if (want(e.id) && e.path.length) {
      const [a, b] = e.path.reduce((best, s) => Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) > Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1]) ? s : best, e.path[0]);
      const m = lerp(a, b, 0.5);
      out.push(`<text x="${m[0]}" y="${m[1] - 1}" font-size="${fs * 0.8}" font-family="sans-serif" fill="#0a7d2c" stroke="#fff" stroke-width="${fs * 0.25}" paint-order="stroke">${e.id}</text>`);
    }
    for (const n of g.nodes) if (want(n.id) && !n.legend) {
      const col = n.type === 'junction' ? '#888' : '#0057d9';
      out.push(`<rect x="${n.bb[0] - 1}" y="${n.bb[1] - 1}" width="${bbW(n.bb) + 2}" height="${bbH(n.bb) + 2}" fill="none" stroke="${col}" stroke-width="${Math.max(0.4, fs * 0.08)}" opacity="0.8"/>` +
        `<text x="${n.bb[0]}" y="${n.bb[1] - 1.5}" font-size="${fs}" font-family="sans-serif" fill="${col}" stroke="#fff" stroke-width="${fs * 0.25}" paint-order="stroke">${n.id}</text>`);
    }
    if (!ids) for (const t of g.texts) out.push(`<text x="${t.bb[0]}" y="${t.bb[1] - 0.5}" font-size="${fs * 0.7}" font-family="sans-serif" fill="#b35c00" stroke="#fff" stroke-width="${fs * 0.2}" paint-order="stroke">${t.id}</text>`);
    for (const p of opts.plan || []) {
      const bb = p.bb || (p.path ? bbOf(p.path) : null); if (!bb) continue;
      out.push(`<rect x="${bb[0] - u}" y="${bb[1] - u}" width="${bbW(bb) + 2 * u}" height="${bbH(bb) + 2 * u}" fill="none" stroke="#d40000" stroke-width="${fs * 0.15}" stroke-dasharray="${fs * 0.5}"/>` +
        `<text x="${bb[0] - u}" y="${bb[1] - u - 1}" font-size="${fs}" font-family="sans-serif" fill="#d40000">${p.id || ''}</text>`);
    }
    out.push('</svg>');
    return out.join('');
  }

  // Region (graph units) that frames the given ids / plan, with margin.
  function regionFor(g, ids, plan) {
    const u = g.source.unit || 6;
    let bb = null;
    const add = (b) => { bb = bb ? bbUnion(bb, b) : b.slice(); };
    for (const id of ids || []) { const t = g.nodes.find(x => x.id === id) || g.edges.find(x => x.id === id) || g.texts.find(x => x.id === id); if (t) add(t.bb); }
    for (const p of plan || []) { if (p.bb) add(p.bb); if (p.path) add(bbOf(p.path)); }
    if (!bb) return [0, 0, g.source.width, g.source.height];
    const m = Math.max(10 * u, 0.25 * Math.max(bbW(bb), bbH(bb)));
    bb = bbGrow(bb, m);
    return [Math.max(0, bb[0]), Math.max(0, bb[1]), Math.min(g.source.width, bb[2]), Math.min(g.source.height, bb[3])];
  }

  // JSON for the file the model reads: geometry kept out (it is re-derived per call).
  function graphJson(g) {
    return JSON.stringify(g, (k, v) => (k === 'geom' || k === 'sig' || k === 'toPdf') ? undefined : v);
  }

  return { extractPdf, graphFromPdf, graphForCheck, markColor, graphFromVsdx, parseXml, summarize, planEdits, vsdxApply, redlinePdf, verifyEdits, overlaySvg, regionFor, graphJson, signature, _bb: { bbOf, bbOverlap } };
});
