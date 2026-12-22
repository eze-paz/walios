// Penguin's window frames: an xfwm4 theme drawn here (PNG pieces + themerc), made for Penguin (MIT like walios), in the colours of adw-gtk3-dark.
// A dark title bar with rounded top corners (xfwm4 shapes the frame from the PNG's alpha), round buttons on the right, a thin border.
//   xfwm4Theme(scale = 1) -> [{ path: 'usr/share/themes/Penguin[-xhdpi]/xfwm4/<file>', data }]
import zlib from 'node:zlib';

const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
export function png(w, h, px) {   // px: Float32Array w*h*4, 0..1, straight alpha
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 4; x++) raw[y * (w * 4 + 1) + 1 + x] = Math.round(Math.max(0, Math.min(1, px[y * w * 4 + x])) * 255);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
// a picture: fill(f) with f(x, y) -> [r, g, b, a] at the pixel's centre, 4x4 supersampled for smooth edges
function pic(w, h, f) { const px = new Float32Array(w * h * 4), S = 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) { const c = f(x + (i + 0.5) / S, y + (j + 0.5) / S); r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]; }
    const k = (y * w + x) * 4; if (a) { px[k] = r / a; px[k + 1] = g / a; px[k + 2] = b / a; } px[k + 3] = a / (S * S); }
  return png(w, h, px); }
const over = (top, bot) => { const a = top[3] + bot[3] * (1 - top[3]); if (!a) return [0, 0, 0, 0]; return [0, 1, 2].map((i) => (top[i] * top[3] + bot[i] * bot[3] * (1 - top[3])) / a).concat(a); };
const segDist = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };

export const DARK = { active: '#2e2e33', inactive: '#242428', topActive: '#3a3a40', topInactive: '#2e2e33', border: '#151518', text: '#f2f2f5', textOff: '#8e8e96',
  btn: '#3e3e45', btnHi: '#4c4c55', btnDown: '#5a5a64', btnOff: '#333338', close: '#e5484d', closeDown: '#c23a3f' };

export function xfwm4Theme(scale = 1, name = 'Penguin', C = DARK) {
  const s = (n) => Math.round(n * scale), H = s(36), R = s(9), B = Math.max(1, s(1)), BW = s(30), D = s(18);
  const dir = 'usr/share/themes/' + name + (scale > 1 ? '-xhdpi' : '') + '/xfwm4/', out = [], put = (n, d) => out.push({ path: dir + n, data: d });
  for (const st of ['active', 'inactive']) {
    const bg = [...hex(C[st]), 1], bd = [...hex(C.border), 1], top = [...hex(st === 'active' ? C.topActive : C.topInactive), 1];
    const title = (x, y) => (y < B ? top : bg);   // a one-pixel light line on top
    // corners: rounded (outside the arc is transparent, xfwm4 cuts it out), the border on the outer edge
    const corner = (left) => pic(R, H, (x, y) => { const cx = left ? R : 0, d = y < R ? Math.hypot((left ? R - x : x) , R - y) : (left ? R - x : x);
      if (y < R && d > R) return [0, 0, 0, 0]; if ((y < R && d > R - B) || (y >= R && (left ? x < B : x > R - B))) return bd; return title(x, y); });
    put(`top-left-${st}.png`, corner(true)); put(`top-right-${st}.png`, corner(false));
    for (let i = 1; i <= 5; i++) put(`title-${i}-${st}.png`, pic(1, H, title));
    put(`left-${st}.png`, pic(B, 1, () => bd)); put(`right-${st}.png`, pic(B, 1, () => bd)); put(`bottom-${st}.png`, pic(1, B, () => bd));
    put(`bottom-left-${st}.png`, pic(B, B, () => bd)); put(`bottom-right-${st}.png`, pic(B, B, () => bd));
    // buttons: a round disc with a glyph; close turns red under the pointer
    const glyphs = {
      close: (x, y, c) => Math.min(segDist(x, y, c - s(4), c - s(4), c + s(4), c + s(4)), segDist(x, y, c - s(4), c + s(4), c + s(4), c - s(4))),
      hide: (x, y, c) => segDist(x, y, c - s(4.5), c + s(0.5), c + s(4.5), c + s(0.5)),
      maximize: (x, y, c) => Math.abs(Math.max(Math.abs(x - c), Math.abs(y - c)) - s(4)),
      'maximize-toggled': (x, y, c) => Math.min(Math.abs(Math.max(Math.abs(x - c + s(1.2)), Math.abs(y - c - s(1.2))) - s(3.2)), Math.max(Math.abs(Math.max(Math.abs(x - c - s(1.2)), Math.abs(y - c + s(1.2))) - s(3.2)), (x < c + s(2) && y > c - s(2)) ? 9 : 0)),
      menu: (x, y, c) => Math.min(...[-4, 0, 4].map((o) => segDist(x, y, c - s(4), c + s(o), c + s(4), c + s(o)))),
      shade: (x, y, c) => Math.min(segDist(x, y, c - s(4), c + s(2), c, c - s(2)), segDist(x, y, c, c - s(2), c + s(4), c + s(2))),
      'shade-toggled': (x, y, c) => Math.min(segDist(x, y, c - s(4), c - s(2), c, c + s(2)), segDist(x, y, c, c + s(2), c + s(4), c - s(2))),
      stick: (x, y, c) => Math.abs(Math.hypot(x - c, y - c) - s(3.5)),
      'stick-toggled': (x, y, c) => Math.max(0, Math.hypot(x - c, y - c) - s(3.5)),
    };
    for (const [name, g] of Object.entries(glyphs)) for (const k of ['active', 'inactive', 'prelight', 'pressed']) {
      if (st === 'inactive' && k !== 'active') continue;   // xfwm4 uses <name>-inactive for an inactive window; prelight/pressed only when active
      const file = `${name}-${k === 'active' ? st : k}.png`, isClose = name === 'close';
      const disc = st === 'inactive' ? C.btnOff : k === 'pressed' ? (isClose ? C.closeDown : C.btnDown) : k === 'prelight' ? (isClose ? C.close : C.btnHi) : isClose && C.closeIdle ? C.closeIdle : C.btn;
      const ink = st === 'inactive' ? C.textOff : isClose && C.closeInk ? C.closeInk : C.text, c = BW / 2, cy = H / 2;
      put(file, pic(BW, H, (x, y) => { let p = title(x, y); const dd = Math.hypot(x - c, y - cy);
        if (dd < D / 2) p = over([...hex(disc), 1], p);
        const gd = g(x, y - cy + c, c); if (gd < Math.max(0.75, s(0.75))) p = over([...hex(ink), 1], p); return p; }));
    }
  }
  put('themerc', [
    '# Penguin (penguin/look/xfwm4-theme.mjs)', 'full_width_title=true', 'title_vertical_offset_active=0', 'title_vertical_offset_inactive=0',
    `button_offset=${s(6)}`, `button_spacing=${s(2)}`, 'title_shadow_active=false', 'title_shadow_inactive=false', 'active_text_color=' + C.text,
    'inactive_text_color=' + C.textOff, 'title_horizontal_offset=0', 'show_app_icon=false', `maximized_offset=0`, `shadow_delta_height=${s(10)}`, `shadow_delta_width=${s(10)}`,
    `shadow_delta_x=${-s(5)}`, `shadow_delta_y=${-s(1)}`, 'shadow_opacity=80', ''].join('\n'));
  return out;
}
