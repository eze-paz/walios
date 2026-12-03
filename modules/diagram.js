// sandpie /modules/diagram.js — SandpieDiagram: the page side of the diagram() tool.
//
// The worker (sandpie-worker.js tool_diagram) reads the file's bytes from wherever it
// lives and posts a diagram-request here. The engine is diagram-core.js (no DOM, also
// run by the Node tests); this module feeds it pdf.js, JSZip and pdf-lib, and draws
// the images: the page (or a Visio schematic) with ids on top. Everything stays on
// this device. Reply: { ok, summary, json, png, preview } for read/render,
// { ok, bytes, outExt, checks, log, preview } for edit.
//
// CLASSIC script (global window.SandpieDiagram). Load after opfs.js.

const SandpieDiagram = (() => {
  'use strict';

  const JSZIP = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  const PDFLIB = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';
  const OVERVIEW_PX = 2400;   // saved PNG, long side
  const PREVIEW_PX = 1600;    // image shown to the model, long side

  let coreReady = null;
  const core = () => coreReady || (coreReady = opfs._loadScript('/modules/diagram-core.js?v=4').then(() => {
    if (!window.SandpieDiagramCore) throw new Error('diagram engine failed to load');
    return window.SandpieDiagramCore;
  }));
  const lib = async (name, url) => {
    if (!window[name]) await opfs._loadScript(url);
    if (!window[name]) throw new Error(name + ' failed to load');
    return window[name];
  };

  async function load(C, bytes, ext, page) {
    if (ext === 'vsdx') {
      const JSZip = await lib('JSZip', JSZIP);
      const zip = await JSZip.loadAsync(bytes);
      const files = {};
      for (const n of Object.keys(zip.files)) if (/\.(xml|rels)$/i.test(n)) files[n] = await zip.file(n).async('string');
      return { kind: 'vsdx', zip, files, g: C.graphFromVsdx(files, page) };
    }
    await opfs._ensurePdfjs();
    const prim = await C.extractPdf(window.pdfjsLib, bytes.slice(), page);
    return { kind: 'pdf', g: C.graphFromPdf(prim) };
  }

  // Draw a region of the page (pdf) or of the schematic (vsdx) with an SVG overlay.
  async function view(C, g, pdfBytes, region, svg, longPx, canvasOnly) {
    const rw = Math.max(1, region[2] - region[0]), rh = Math.max(1, region[3] - region[1]);
    const scale = Math.min(longPx / Math.max(rw, rh), 8);
    const w = Math.max(1, Math.round(rw * scale)), h = Math.max(1, Math.round(rh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const cx = canvas.getContext('2d');
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h);
    if (pdfBytes) {
      await opfs._ensurePdfjs();
      const doc = await window.pdfjsLib.getDocument({ data: pdfBytes.slice(), disableFontFace: true, isEvalSupported: false }).promise;
      try {
        const page = await doc.getPage(g.source.page || 1);
        const vp = page.getViewport({ scale });
        // intent 'print': pdf.js paces 'display' renders with requestAnimationFrame, which
        // never fires in a hidden tab — and the user is often in another tab while this runs
        await page.render({ canvasContext: cx, viewport: vp, intent: 'print', transform: [1, 0, 0, 1, -region[0] * scale, -region[1] * scale] }).promise;
      } finally { try { doc.destroy(); } catch (_) {} }
    }
    if (svg) {
      const s = svg.replace(/^<svg [^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${region[0]} ${region[1]} ${rw} ${rh}">`);
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('overlay failed to draw')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s); });
      cx.drawImage(img, 0, 0, w, h);
    }
    if (canvasOnly) return canvas;
    const png = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png')).then(b => b.arrayBuffer());
    // preview for the model: JPEG, smaller
    const k = Math.min(1, PREVIEW_PX / Math.max(w, h));
    let pc = canvas;
    if (k < 1) { pc = document.createElement('canvas'); pc.width = Math.round(w * k); pc.height = Math.round(h * k); pc.getContext('2d').drawImage(canvas, 0, 0, pc.width, pc.height); }
    return { png, preview: pc.toDataURL('image/jpeg', 0.85) };
  }

  function describe(g, plan) {
    const n = (id) => { const x = g.nodes.find(v => v.id === id); return x ? id + (x.label ? ' "' + x.label + '"' : '') : id; };
    return plan.map((p, i) => {
      const k = (i + 1) + '. ';
      if (p.op === 'add_node') { const pr = g.nodes.find(v => v.id === p.like); return k + 'add ' + (pr ? pr.type : '') + ' like ' + p.like + (p.label ? ' "' + p.label + '"' : '') + (p.on ? ' inline on ' + p.on.edge + ' (' + (p.on.from || 'open') + ' → new → ' + (p.on.to || 'open') + ')' : '') + ' → ' + p.id; }
      if (p.op === 'add_edge') return k + 'connect ' + n(p.from) + ' → ' + n(p.to) + (p.label ? ' "' + p.label + '"' : '') + ' → ' + p.id;
      if (p.op === 'set_label') return k + 'relabel ' + p.id + ' "' + (p.old || '') + '" → "' + p.label + '"';
      if (p.op === 'move') return k + 'move ' + n(p.id);
      return k + 'delete ' + n(p.id);
    });
  }

  async function handle(req, reply) {
    const a = req.args || {}, bytes = new Uint8Array(req.bytes);
    const C = await core();
    const page = Math.max(1, parseInt(a.page, 10) || 1);
    const t0 = Date.now();
    const src = await load(C, bytes, a.ext, page);
    const g = src.g;
    const pdf = src.kind === 'pdf' ? bytes : null;
    const W = g.source.width, H = g.source.height;
    if (a.action === 'read') {
      // overview = the drawn content, not the whole sheet (Visio pages are often mostly empty)
      let box = null;
      for (const x of g.nodes.concat(g.edges, g.texts)) box = box ? [Math.min(box[0], x.bb[0]), Math.min(box[1], x.bb[1]), Math.max(box[2], x.bb[2]), Math.max(box[3], x.bb[3])] : x.bb.slice();
      const m = box ? 0.03 * Math.max(box[2] - box[0], box[3] - box[1]) : 0;
      const region = box ? [Math.max(0, box[0] - m), Math.max(0, box[1] - m), Math.min(W, box[2] + m), Math.min(H, box[3] + m)] : [0, 0, W, H];
      const v = await view(C, g, pdf, region, C.overlaySvg(g, { schematic: !pdf }), OVERVIEW_PX);
      const summary = C.summarize(g, a.name || 'diagram') + `\n(read in ${((Date.now() - t0) / 1000).toFixed(1)}s)`;
      reply({ ok: true, summary, json: C.graphJson(g), png: v.png, preview: v.preview }, [v.png]);
      return;
    }
    if (a.action === 'audit') {
      // A contact sheet for a spot check: every doubted node (up to a third of the tiles)
      // plus evenly spread undoubted ones, and the places where something may be missing.
      // The model judges each tile; the share of bad UNDOUBTED tiles estimates how much of
      // the reading is wrong where the tool has no doubt — a number the flags can't give.
      const k = Math.min(24, Math.max(6, parseInt(a.sample, 10) || 16));
      const real = g.nodes.filter(n => n.type !== 'junction' && !n.legend && !n.big);
      const isD = (n) => (n.doubt || []).some(d => d.kind === 'identity');
      const doubted = real.filter(isD).slice(0, Math.floor(k / 3));
      const rest = real.filter(n => !isD(n));
      const nRand = Math.min(rest.length, k - doubted.length);
      const rand = []; for (let i = 0; i < nRand; i++) rand.push(rest[Math.floor((i + 0.5) * rest.length / nRand)]);
      const places = (g.doubts || []).filter(d => d.kind === 'identity').slice(0, 4);
      const u = g.source.unit || 6;
      const tiles = doubted.map(n => ({ n, why: 'doubted: ' + n.doubt.map(d => d.why).join('; ') }))
        .concat(rand.map(n => ({ n, why: 'random' })))
        .concat(places.map((p, i) => ({ place: 'P' + (i + 1), at: p.at, why: p.reason })));
      const TS = 300, cols = 4, rows = Math.ceil(tiles.length / cols);
      const sheet = document.createElement('canvas'); sheet.width = cols * TS; sheet.height = rows * (TS + 22);
      const sx = sheet.getContext('2d'); sx.fillStyle = '#fff'; sx.fillRect(0, 0, sheet.width, sheet.height);
      const lines = [];
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        const bb = t.n ? t.n.bb : [t.at[0], t.at[1], t.at[0], t.at[1]];
        const size = Math.max(bb[2] - bb[0], bb[3] - bb[1], 2 * u);
        const half = Math.max(size * 1.3, 5 * u), c = [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2];
        const region = [c[0] - half, c[1] - half, c[0] + half, c[1] + half];
        const svg = t.n ? C.overlaySvg(g, { ids: [t.n.id], schematic: !pdf }) : C.overlaySvg(g, { ids: [], schematic: !pdf, plan: [{ id: t.place, bb: [c[0] - u, c[1] - u, c[0] + u, c[1] + u] }] });
        const cv = await view(C, g, pdf, region, svg, TS, true);
        const x = (i % cols) * TS, y = Math.floor(i / cols) * (TS + 22);
        sx.drawImage(cv, x, y + 22, TS, TS);
        sx.strokeStyle = '#999'; sx.strokeRect(x + 0.5, y + 22.5, TS - 1, TS - 1);
        sx.fillStyle = t.why === 'random' ? '#0057d9' : '#c2410c'; sx.font = 'bold 15px sans-serif';
        sx.fillText((i + 1) + '. ' + (t.n ? t.n.id : t.place) + (t.why === 'random' ? '' : ' (doubted)'), x + 6, y + 16);
        lines.push((i + 1) + '. ' + (t.n ? t.n.id + ' ' + t.n.type + (t.n.label ? ' "' + t.n.label.slice(0, 30) + '"' : '') : t.place + ' at [' + t.at.map(Math.round) + ']') + ' — ' + t.why);
      }
      const png = await new Promise((res) => sheet.toBlob((b) => res(b), 'image/png')).then(b => b.arrayBuffer());
      const kq = Math.min(1, PREVIEW_PX / Math.max(sheet.width, sheet.height));
      const pc = document.createElement('canvas'); pc.width = Math.round(sheet.width * kq); pc.height = Math.round(sheet.height * kq);
      pc.getContext('2d').drawImage(sheet, 0, 0, pc.width, pc.height);
      reply({ ok: true, text: lines.join('\n'), counts: { doubted: doubted.length, random: rand.length, places: places.length, nodes: real.length }, png, preview: pc.toDataURL('image/jpeg', 0.85) }, [png]);
      return;
    }
    if (a.action === 'render') {
      const ids = Array.isArray(a.ids) ? a.ids.map(String) : (a.ids ? [String(a.ids)] : null);
      let region = Array.isArray(a.region) && a.region.length === 4 ? a.region.map(Number) : C.regionFor(g, ids || []);
      const v = await view(C, g, pdf, region, C.overlaySvg(g, { ids: ids || undefined, schematic: !pdf }), PREVIEW_PX);
      reply({ ok: true, region: region.map(Math.round), png: v.png, preview: v.preview }, [v.png]);
      return;
    }
    if (a.action === 'edit') {
      let plan;
      try { plan = C.planEdits(g, a.ops); } catch (e) { reply({ ok: false, error: 'bad ops: ' + ((e && e.message) || e) + ' (ids come from diagram read of this same file and page)' }); return; }
      const log = describe(g, plan);
      let outBytes, after, checks, previewPdf = null;
      if (src.kind === 'vsdx') {
        const o = C.vsdxApply(src.files, g, plan, page);
        src.zip.file(o.target, o.xml);
        outBytes = await src.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
        after = C.graphFromVsdx(Object.assign({}, src.files, { [o.target]: o.xml }), page);
        checks = C.verifyEdits(g, after, plan, o.newVid);
      } else {
        const PDFLib = await lib('PDFLib', PDFLIB);
        const r = await C.redlinePdf(PDFLib, bytes, g, plan, { title: a.name });
        outBytes = r.bytes;
        const prim2 = await C.extractPdf(window.pdfjsLib, new Uint8Array(outBytes), page);
        after = C.graphForCheck(prim2);
        checks = C.verifyEdits(g, after, plan, null, C.graphFromPdf(prim2));
        previewPdf = new Uint8Array(outBytes);
      }
      const region = C.regionFor(g, [], plan);
      const svg = previewPdf ? C.overlaySvg(g, { ids: [], plan }) : C.overlaySvg(after, { schematic: true, plan });
      const v = await view(C, previewPdf ? g : after, previewPdf, region, svg, PREVIEW_PX);
      const buf = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength);
      reply({ ok: true, bytes: buf, outExt: src.kind === 'vsdx' ? 'vsdx' : 'pdf', checks, log, preview: v.preview }, [buf]);
      return;
    }
    reply({ ok: false, error: 'unknown action ' + a.action });
  }

  return {
    handle: (req, reply) => handle(req, reply).catch((e) => reply({ ok: false, error: String((e && e.message) || e) })),
  };
})();
window.SandpieDiagram = SandpieDiagram;
