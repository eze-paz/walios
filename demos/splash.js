// The desktop demo's splash: an Antarctic night, and a penguin typeset from the names of the packages
// being downloaded. The penguin is the progress: it is complete when the desktop is ready.
//
//   const s = WaliosSplash(canvas);  s.progress(0..1);  s.words([names]);  s.stop();
//
// Drawn with canvas 2D at 30 frames a second at most (15 once the download is over), on layers that are painted once where they can be:
// the kernel is starting at the same time. With "reduce motion" on, nothing moves but the letters appearing.
self.WaliosSplash = function (canvas) {
  'use strict';
  const g = canvas.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const layer = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const INK = { b: '#6c9ad6', r: '#a5efe0', w: '#eef6fb', o: '#ffb136' };   // coat, its edge in the aurora's light, belly, beak and feet

  let W, H, D, horizon, back, ridge, body, ghost, cells = [], eyes, box, words = 'linux kernel busybox bash musl x11 xfce gtk dbus fontconfig python git openssh'.split(' ');
  let goal = 0, shown = 0, landed = 0, flying = [], on = true, last = 0, pointer = null, blinkAt = 3000, tick = 0;

  // The penguin, in a 100 x 118 box, as flat colours: b coat, w white, o orange.
  function penguin(c, s) {
    const e = (col, x, y, rx, ry, a) => { c.fillStyle = col; c.beginPath(); c.ellipse(x * s, y * s, rx * s, ry * s, a || 0, 0, 7); c.fill(); };
    const B = '#00f', Wt = '#fff', O = '#f80';
    e(B, 50, 74, 33, 40); e(B, 50, 24, 19, 22.5); e(B, 50, 44, 21.5, 24);
    e(B, 19.5, 69, 6.5, 26, 0.2); e(B, 80.5, 69, 6.5, 26, -0.2);
    e(Wt, 50, 80, 24, 31); e(Wt, 50, 58, 17.5, 16);
    e(O, 50, 30.5, 9.5, 4.6); e(O, 50, 33.5, 6, 3.6);
    e(O, 31, 111, 16, 6.4, -0.12); e(O, 69, 111, 16, 6.4, 0.12);
  }

  function typeset() {   // which letter each cell of the penguin holds
    const text = words.join(' ') + ' '; let i = 0;
    for (const c of cells) { c.ch = text[i++ % text.length]; if (c.ch === ' ') c.ch = '·'; }
  }
  const font = () => '600 ' + (box.ch * 1.04).toFixed(1) + 'px ui-monospace,"Cascadia Mono",Menlo,Consolas,"DejaVu Sans Mono",monospace';
  function letter(c, k, x, y, alpha) { c.globalAlpha = alpha; c.fillStyle = INK[k.ink]; c.fillText(k.ch, x, y); }

  function layout() {
    D = Math.min(2, self.devicePixelRatio || 1); W = innerWidth; H = innerHeight; seed = 7;
    canvas.width = W * D; canvas.height = H * D;
    horizon = Math.round(H * 0.7);
    const ph = Math.min(H * 0.52, W * 0.86, 560), pw = ph * 100 / 118, ch = Math.max(6, ph / 50), cw = ch * 0.62;
    box = { x: (W - pw) / 2, y: horizon - ph * 0.955, w: pw, h: ph, ch, cw };
    // sample the drawing once per cell
    const s = 4, p = layer(100 * s, 118 * s), pc = p.getContext('2d', { willReadFrequently: true }); penguin(pc, s);
    const px = pc.getImageData(0, 0, p.width, p.height).data;
    const at = (x, y) => { const i = (Math.floor(y / ph * 118 * s) * p.width + Math.floor(x / pw * 100 * s)) * 4; return x < 0 || y < 0 || x >= pw || y >= ph || px[i + 3] < 128 ? '' : px[i] > 200 ? (px[i + 1] > 200 ? 'w' : 'o') : 'b'; };
    cells = [];
    for (let y = ch / 2; y < ph; y += ch) for (let x = cw / 2; x < pw; x += cw) {
      const k = at(x, y); if (!k) continue;
      const rim = k === 'b' && (!at(x - cw * 1.6, y) || !at(x + cw * 1.6, y) || !at(x, y - ch * 1.2));
      cells.push({ x, y, ink: rim ? 'r' : k, order: 1 - y / ph + rnd() * 0.22 });
    }
    typeset();
    const E = (x) => ({ x: x * pw / 100, y: 21 * ph / 118, r: 2.1 * pw / 100 }); eyes = [E(43.4), E(56.6)];
    cells.byOrder = cells.slice().sort((a, b) => a.order - b.order);

    back = layer(W * D, H * D); const b = back.getContext('2d'); b.scale(D, D);
    let q = b.createLinearGradient(0, 0, 0, horizon);
    q.addColorStop(0, '#050a1a'); q.addColorStop(0.55, '#0a1a33'); q.addColorStop(1, '#15375a'); b.fillStyle = q; b.fillRect(0, 0, W, horizon);
    for (let i = 0, n = W * H / 3600; i < n; i++) { const y = Math.pow(rnd(), 1.5) * horizon * 0.95, r = rnd() < 0.06 ? 1.3 : 0.4 + rnd() * 0.5; b.globalAlpha = 0.25 + rnd() * 0.65; b.fillStyle = rnd() < 0.2 ? '#ffe9c9' : '#dcecff'; b.beginPath(); b.arc(rnd() * W, y, r, 0, 7); b.fill(); }
    // the ice in front, and two far ridges that the aurora passes behind
    ridge = layer(W * D, H * D); const r = ridge.getContext('2d'); r.scale(D, D);
    const range = (top, f, col, foot) => { const q = r.createLinearGradient(0, horizon - top, 0, horizon); q.addColorStop(0, col); q.addColorStop(1, foot); r.fillStyle = q; r.beginPath(); r.moveTo(-9, horizon + 1);
      const ph = rnd() * 9; for (let x = -9; x <= W + 9; x += 5) { const u = x / Math.max(W, 900) * f + ph, tri = (v) => Math.abs((v % 2 + 2) % 2 - 1); r.lineTo(x, horizon - top * (0.18 + 0.44 * tri(u) + 0.24 * tri(u * 2.7 + 1) + 0.1 * tri(u * 7.3) + 0.04 * tri(u * 19))); }
      r.lineTo(W + 9, horizon + 1); r.fill(); };
    range(H * 0.13, 5, '#1c4568', '#28587c');
    q = r.createLinearGradient(0, horizon, 0, H); q.addColorStop(0, '#2a5a7c'); q.addColorStop(0.05, '#1b4160'); q.addColorStop(0.5, '#0c1f36'); q.addColorStop(1, '#060d1c');
    r.fillStyle = q; r.fillRect(0, horizon, W, H - horizon);

    body = layer((pw + ch * 2) * D, (ph + ch * 2) * D); ghost = layer(body.width, body.height);
    for (const l of [body, ghost]) { const c = l.getContext('2d'); c.scale(D, D); c.translate(ch, ch); c.font = font(); c.textAlign = 'center'; c.textBaseline = 'middle'; }
    const gc = ghost.getContext('2d'); for (const c of cells) letter(gc, c, c.x, c.y, 0.13);
    const bc = body.getContext('2d'); for (let i = 0; i < landed && i < cells.length; i++) { const c = cells.byOrder[i]; letter(bc, c, c.x, c.y, 1); }
    landed = Math.min(landed, cells.length); flying = [];
  }

  // The aurora: three curtains of thin rays on a small canvas, stretched over the sky (that is what makes them soft).
  const sky = layer(200, 110), sc = sky.getContext('2d');
  const ray = (stops) => { const c = layer(1, 64), k = c.getContext('2d'), q = k.createLinearGradient(0, 0, 0, 64); stops.forEach(([at, col]) => q.addColorStop(at, col)); k.fillStyle = q; k.fillRect(0, 0, 1, 64); return c; };
  const RAYS = [ray([[0, 'rgba(120,80,255,0)'], [0.35, 'rgba(120,90,255,.45)'], [0.75, 'rgba(50,225,170,.95)'], [0.93, 'rgba(160,255,215,1)'], [1, 'rgba(60,230,180,0)']]),
    ray([[0, 'rgba(230,80,190,0)'], [0.4, 'rgba(150,90,255,.5)'], [0.85, 'rgba(60,200,230,.85)'], [1, 'rgba(60,200,230,0)']])];
  function aurora(t) {
    sc.globalCompositeOperation = 'source-over'; sc.clearRect(0, 0, 200, 110); sc.globalCompositeOperation = 'lighter';
    const power = 0.5 + 0.5 * shown;   // it brightens as the penguin fills
    for (let c = 0; c < 3; c++) for (let x = 0; x < 200; x++) {
      const u = x / 200, a = t * (0.05 + c * 0.018) + c * 2.1;
      const fold = u + 0.05 * Math.sin(u * 9 + a * 3) + 0.02 * Math.sin(u * 23 - a * 4);
      const y = 110 * (0.5 + c * 0.13 + 0.13 * Math.sin(fold * 5.2 + a) + 0.05 * Math.sin(fold * 12 - a * 1.7));
      const v = Math.max(0, 0.55 + 0.45 * Math.sin(fold * 7 - a * 2 + c)) * (0.62 + 0.38 * Math.sin(fold * 95 + a * 5) * Math.sin(fold * 41 - a * 3));
      const h = 110 * (0.24 + 0.24 * (0.5 + 0.5 * Math.sin(fold * 15 + a * 2.3)));
      sc.globalAlpha = Math.max(0, Math.min(1, v * (0.62 - c * 0.13) * power)); sc.drawImage(RAYS[c & 1], x, y - h, 1, h);
    }
  }

  const snow = Array.from({ length: 46 }, () => ({ x: Math.random(), y: Math.random(), v: 0.012 + Math.random() * 0.03, r: 0.6 + Math.random() * 1.2 }));
  function frame(now) {
    if (!on) return;
    requestAnimationFrame(frame);
    const dt = Math.min(100, now - last); if (dt < (goal > 0.76 ? 60 : 30)) return; last = now;   // the download is over: the processor is the kernel's
    const t = still ? 40 : now / 1000 + 40;
    shown = Math.min(goal, shown + dt / 1000 * 0.45);
    if (tick++ % 3 === 0) aurora(t);   // it moves slowly
    g.setTransform(D, 0, 0, D, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.drawImage(back, 0, 0, W, H);
    g.globalCompositeOperation = 'lighter'; g.drawImage(sky, 0, 0, W, horizon);
    g.globalCompositeOperation = 'source-over'; g.drawImage(ridge, 0, 0, W, H);
    g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.2; g.translate(0, horizon * 1.36); g.scale(1, -0.36); g.beginPath(); g.rect(0, 0, W, horizon); g.clip(); g.drawImage(sky, 0, 0, W, horizon); g.restore();

    // letters whose turn has come leave the sky for their place
    const due = Math.floor(shown * cells.length + 0.001), bc = body.getContext('2d');
    while (landed + flying.length < due) { const c = cells.byOrder[landed + flying.length]; flying.push({ c, t: now + Math.random() * 260, dx: (Math.random() - 0.5) * W * 0.5, dy: -box.h * (0.35 + Math.random() * 0.8) }); }
    const X = box.x - box.ch, Y = box.y - box.ch, bw = box.w + box.ch * 2, bh = box.h + box.ch * 2, foot = Y + bh - box.ch * 1.2;
    g.save(); g.globalAlpha = 0.13; g.translate(0, foot * 1.2); g.scale(1, -0.2); g.drawImage(body, X, Y, bw, bh); g.restore();   // its reflection in the ice
    g.globalAlpha = 1; g.drawImage(ghost, X, Y, bw, bh); g.drawImage(body, X, Y, bw, bh);
    g.font = font(); g.textAlign = 'center'; g.textBaseline = 'middle';
    while (flying.length) { const f = flying[0]; if (!still && now - f.t < 900) break; letter(bc, f.c, f.c.x, f.c.y, 1); flying.shift(); landed++; }
    if (!still) for (const f of flying) { const k = Math.max(0, Math.min(1, (now - f.t) / 900)); if (!k) continue; const e = Math.pow(1 - k, 3); letter(g, f.c, box.x + f.c.x + f.dx * e, box.y + f.c.y + f.dy * e, Math.min(1, k * 1.6)); }

    // the eyes open once the head is there, blink, and follow the pointer (as xeyes does)
    if (landed > cells.length * 0.9) {
      const shut = !still && now > blinkAt; if (now > blinkAt + 140) blinkAt = now + 2200 + Math.random() * 3800;
      for (const e of eyes) {
        const x = box.x + e.x, y = box.y + e.y; g.globalAlpha = 1;
        g.fillStyle = shut ? '#466d9f' : INK.w; g.beginPath(); g.ellipse(x + (e === eyes[0] ? -1 : 1) * e.r * 0.45, y - e.r * 0.4, e.r * 1.95, e.r * 2.7, 0, 0, 7); g.fill();
        if (shut) continue;
        let dx = 0, dy = 0; if (pointer) { dx = pointer.x - x; dy = pointer.y - y; const d = Math.hypot(dx, dy) || 1, m = Math.min(1, d / 200) * e.r * 0.8; dx = dx / d * m; dy = dy / d * m; }
        g.fillStyle = '#081222'; g.beginPath(); g.arc(x + dx, y + dy, e.r, 0, 7); g.fill();
        g.fillStyle = '#fff'; g.beginPath(); g.arc(x + dx + e.r * 0.3, y + dy - e.r * 0.35, e.r * 0.3, 0, 7); g.fill();
      }
    }
    if (!still) { g.fillStyle = '#e8f3ff'; for (const f of snow) { f.y += f.v * dt / 1000; f.x += Math.sin(t * 0.6 + f.r * 9) * 0.00025; if (f.y > 1) { f.y = -0.02; f.x = Math.random(); } g.globalAlpha = 0.5; g.beginPath(); g.arc(f.x * W, f.y * H, f.r, 0, 7); g.fill(); } }
    g.globalAlpha = 1;
  }

  const move = (e) => { pointer = { x: e.clientX, y: e.clientY }; };
  addEventListener('resize', layout); addEventListener('pointermove', move);
  layout(); requestAnimationFrame(frame);
  return {
    progress(f) { goal = Math.max(goal, Math.min(1, f)); },
    words(list) { if (list.length) { words = list; layout(); } },
    stop() { on = false; removeEventListener('resize', layout); removeEventListener('pointermove', move); },
  };
};
