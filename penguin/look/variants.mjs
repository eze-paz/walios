// The distribution looks of the comparison (notes/look.md): settings for each, written as the files of look/config would be.
// Only the distributions' themes, icons and fonts (from look/build-distro.sh's packs); no logos (the menu button uses a neutral grid icon),
// no distribution names in what users see, one neutral wallpaper for all.
//   variantConfig(name) -> rootfs entries; VARIANTS lists the names.
const X = 'root/.config/xfce4/xfconf/xfce-perchannel-xml/';
const P = (name, type, value) => `<property name="${name}" type="${type}" value="${value}"/>`;
export const VARIANTS = {
  // Linux Mint Xfce: one panel at the bottom, menu at the left, quick launchers, window buttons, tray, clock
  mint: { gtk: 'Mint-Y', icons: 'Mint-Y', wm: 'Mint-Y', font: 'Ubuntu', size: 10, mono: 'Ubuntu Sans Mono', monoSize: 10,
    panels: [{ position: 'p=8;x=0;y=0', length: 100, size: 34, icon: 22, plugins: [['applicationsmenu', { 'button-title': 'Menu', 'show-button-title': 'bool:true', 'button-icon': 'view-app-grid-symbolic' }],
      ['separator', { style: 'uint:0' }], ['launcher', { items: 'thunar.desktop' }], ['launcher', { items: 'xfce4-terminal.desktop' }], ['separator', { style: 'uint:0' }],
      ['tasklist', { 'flat-buttons': 'bool:true', 'show-handle': 'bool:false' }], ['separator', { expand: 'bool:true', style: 'uint:0' }], ['systray', {}],
      ['clock', { mode: 'uint:2', 'digital-layout': 'uint:3', 'digital-time-format': '%H:%M' }], ['showdesktop', {}]] }] },
  // Xubuntu: a dark panel at the top: menu, window buttons, tray, clock
  xubuntu: { css: 'XfdesktopIconView.view, XfdesktopIconView.view:active { background: transparent; color: #ffffff; text-shadow: 0 1px 2px alpha(black, 0.9); }\n', gtk: 'Greybird', icons: 'elementary-xfce-dark', wm: 'Greybird', font: 'Noto Sans', size: 9, mono: 'DejaVu Sans Mono', monoSize: 10,
    panels: [{ position: 'p=6;x=0;y=0', length: 100, size: 28, icon: 16, plugins: [['applicationsmenu', { 'show-button-title': 'bool:false', 'button-icon': 'view-app-grid-symbolic' }],
      ['tasklist', { 'flat-buttons': 'bool:true', 'show-handle': 'bool:false' }], ['separator', { expand: 'bool:true', style: 'uint:0' }], ['systray', {}],
      ['clock', { mode: 'uint:2', 'digital-layout': 'uint:3', 'digital-time-format': '%a %d %b, %H:%M' }]] }] },
  // Ubuntu (Yaru, with its own xfwm4 theme): a top bar with the clock in the middle, a dock on the left; Ubuntu Sans, as Ubuntu 24.04
  yaru: { css: '.xfce4-panel.background, .xfce4-panel.background button, .xfce4-panel.background label { color: #ffffff; }\n', gtk: 'Yaru', icons: 'Yaru', wm: 'Yaru', font: 'Ubuntu Sans', size: 11, mono: 'Ubuntu Sans Mono', monoSize: 11, rgba: [0.09, 0.09, 0.09, 1],
    panels: [{ position: 'p=6;x=0;y=0', length: 100, size: 30, icon: 16, rgba: [0.09, 0.09, 0.09, 1], plugins: [['applicationsmenu', { 'button-title': 'Activities', 'show-button-title': 'bool:true', 'button-icon': 'view-app-grid-symbolic' }],
      ['separator', { expand: 'bool:true', style: 'uint:0' }], ['clock', { mode: 'uint:2', 'digital-layout': 'uint:3', 'digital-time-format': '%b %-d  %H:%M' }],
      ['separator', { expand: 'bool:true', style: 'uint:0' }], ['systray', {}]] },
    { position: 'p=7;x=0;y=0', length: 1, adjust: true, size: 56, icon: 40, mode: 1, rgba: [0.13, 0.13, 0.13, 1], plugins: [['launcher', { items: 'thunar.desktop' }], ['launcher', { items: 'xfce4-terminal.desktop' }],
      ['launcher', { items: 'xfce-settings-manager.desktop' }]] }] },
  // the second round (look2): vinceliuice's themes with their own xfwm4 themes and icons, a photo wallpaper, the compositor on, a slim top bar
  // and a dock at the bottom centre, the session as user "penguin"
  whitesur: { ...look2(), gtk: 'WhiteSur-Light', icons: 'WhiteSur', wm: 'WhiteSur-Light', font: 'Inter', size: 10, mono: 'DejaVu Sans Mono', monoSize: 10 },
  orchis: { ...look2(), gtk: 'Orchis-Dark', icons: 'Tela-dark', wm: 'Orchis-Dark', font: 'Roboto', size: 10, mono: 'DejaVu Sans Mono', monoSize: 10 },
  fluent: { ...look2(), gtk: 'Fluent-Light', icons: 'Fluent', wm: 'Fluent-Light', font: 'Noto Sans', size: 10, mono: 'DejaVu Sans Mono', monoSize: 10 },
};
function look2() { return { conf: 'COMPOSITOR=1\nUSER_SESSION=1\n', css: '#XfcePanelWindow, .xfce4-panel.background { border-radius: 0; }\n',
  panels: [{ position: 'p=6;x=0;y=0', length: 100, size: 28, icon: 16, plugins: [['applicationsmenu', { 'button-title': 'Applications', 'show-button-title': 'bool:true', 'button-icon': 'view-app-grid-symbolic' }],
      ['separator', { expand: 'bool:true', style: 'uint:0' }], ['systray', { 'icon-size': 'int:16' }], ['clock', { mode: 'uint:2', 'digital-layout': 'uint:3', 'digital-time-format': '%a %b %-d  %H:%M' }]] },
    { position: 'p=10;x=0;y=0', length: 1, adjust: true, size: 64, icon: 48, plugins: [['launcher', { items: 'thunar.desktop' }], ['launcher', { items: 'xfce4-terminal.desktop' }],
      ['launcher', { items: 'xfce-settings-manager.desktop' }], ['separator', { style: 'uint:1' }], ['tasklist', { 'show-labels': 'bool:false', 'flat-buttons': 'bool:true', 'show-handle': 'bool:false' }]] }] }; }

const val = (v) => { const m = /^(bool|uint|int|double):(.*)$/.exec(v); return m ? [m[1], m[2]] : ['string', v]; };
function panelXml(panels) {
  let id = 0; const plug = [], pan = panels.map((p, i) => { const ids = p.plugins.map(([kind, props]) => { id++;
      const inner = Object.entries(props).map(([k, v]) => k === 'items' ? `<property name="items" type="array"><value type="string" value="${v}"/></property>` : P(k, ...val(v))).join('');
      plug.push(`<property name="plugin-${id}" type="string" value="${kind}">${inner}</property>`); return id; });
    const rgba = p.rgba ? `${P('background-style', 'uint', 1)}<property name="background-rgba" type="array">${p.rgba.map((c) => `<value type="double" value="${c}"/>`).join('')}</property>` : '';
    return `<property name="panel-${i + 1}" type="empty">${P('position', 'string', p.position)}${P('length', 'double', p.length)}${P('position-locked', 'bool', 'true')}${P('size', 'uint', p.size)}${P('icon-size', 'uint', p.icon)}${p.mode ? P('mode', 'uint', p.mode) : ''}${p.adjust ? P('length-adjust', 'bool', 'true') : ''}${rgba}<property name="plugin-ids" type="array">${ids.map((n) => `<value type="int" value="${n}"/>`).join('')}</property></property>`; });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<channel name="xfce4-panel" version="1.0">${P('configver', 'int', 2)}<property name="panels" type="array">${panels.map((_, i) => `<value type="int" value="${i + 1}"/>`).join('')}${pan.join('')}</property><property name="plugins" type="empty">${plug.join('')}</property></channel>\n`;
}
export function variantConfig(name) {
  const v = VARIANTS[name]; if (!v) throw new Error('no look variant ' + name + ' (' + Object.keys(VARIANTS).join(', ') + ')');
  const xs = `<?xml version="1.0" encoding="UTF-8"?>\n<channel name="xsettings" version="1.0"><property name="Net" type="empty">${P('ThemeName', 'string', v.gtk)}${P('IconThemeName', 'string', v.icons)}${P('EnableEventSounds', 'bool', 'false')}</property>`
    + `<property name="Xft" type="empty">${P('DPI', 'int', 96)}${P('Antialias', 'int', 1)}${P('Hinting', 'int', 1)}${P('HintStyle', 'string', 'hintslight')}${P('RGBA', 'string', 'none')}</property>`
    + `<property name="Gtk" type="empty">${P('FontName', 'string', v.font + ' ' + v.size)}${P('MonospaceFontName', 'string', v.mono + ' ' + v.monoSize)}${P('CursorThemeName', 'string', 'Adwaita')}${P('CursorThemeSize', 'int', 24)}${P('DecorationLayout', 'string', 'menu:minimize,maximize,close')}${P('DialogsUseHeader', 'bool', 'false')}</property>`
    + `<property name="Gdk" type="empty">${P('WindowScalingFactor', 'int', 1)}</property></channel>\n`;
  const wm = `<?xml version="1.0" encoding="UTF-8"?>\n<channel name="xfwm4" version="1.0"><property name="general" type="empty">${P('theme', 'string', v.wm)}${P('title_font', 'string', v.font + ' Bold ' + v.size)}${P('placement_mode', 'string', 'center')}${P('placement_ratio', 'int', 100)}${P('workspace_count', 'int', 1)}${P('show_frame_shadow', 'bool', 'true')}${P('show_popup_shadow', 'bool', 'true')}${P('box_resize', 'bool', 'false')}</property></channel>\n`;
  const ws = `<property name="workspace0" type="empty">${P('color-style', 'int', 0)}${P('image-style', 'int', 5)}${P('last-image', 'string', '/usr/share/backgrounds/penguin/wallpaper.jpg')}</property>`;
  const desk = `<?xml version="1.0" encoding="UTF-8"?>\n<channel name="xfce4-desktop" version="1.0"><property name="backdrop" type="empty"><property name="screen0" type="empty"><property name="monitorscreen" type="empty">${ws}</property><property name="monitor0" type="empty">${ws}</property></property></property>`
    + `<property name="desktop-icons" type="empty">${P('icon-size', 'uint', 48)}<property name="file-icons" type="empty">${P('show-filesystem', 'bool', 'false')}${P('show-trash', 'bool', 'false')}${P('show-removable', 'bool', 'false')}</property></property></channel>\n`;
  const fam = (f) => `<family>${f}</family>`, al = (n, f) => `<alias binding="same"><family>${n}</family><prefer>${fam(f)}${fam(/Mono/.test(f) ? 'DejaVu Sans Mono' : 'DejaVu Sans')}</prefer></alias>`;
  const fc = `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fontconfig</cachedir>${['Sans', 'sans', 'sans-serif', 'system-ui'].map((n) => al(n, v.font)).join('')}${['Monospace', 'monospace', 'mono'].map((n) => al(n, v.mono)).join('')}`
    + `<alias binding="same"><family>serif</family><prefer>${fam('DejaVu Serif')}</prefer></alias><match target="font"><edit name="antialias" mode="assign"><bool>true</bool></edit><edit name="hinting" mode="assign"><bool>true</bool></edit><edit name="hintstyle" mode="assign"><const>hintslight</const></edit><edit name="rgba" mode="assign"><const>none</const></edit></match></fontconfig>\n`;
  return [[X + 'xsettings.xml', xs], [X + 'xfwm4.xml', wm], [X + 'xfce4-desktop.xml', desk], [X + 'xfce4-panel.xml', panelXml(v.panels)], ['etc/fonts/penguin.conf', fc], ...(v.css ? [['root/.config/gtk-3.0/gtk.css', v.css]] : []), ...(v.conf ? [['etc/penguin-look.conf', v.conf]] : [])].map(([path, data]) => ({ path, data }));
}
