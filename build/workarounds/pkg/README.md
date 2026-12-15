# Whole packages (index kind `pkg`)

A farm package normally reaches `apk` as ONE program (`<pkg>.wasm`, named by its smoke test):
openssh was only `scp`. build-one.sh also publishes everything the package installs as
`<pkg>.pkg.tar.gz`, index kind `pkg` with a `bins` list (`apk add` mounts it at `/`), on its own when
the package installs helpers it runs itself (anything in `usr/libexec`: git) or more than one
program (poppler: pdftotext, pdftoppm...), and for the packages with a directory here.

- `exclude`  tar --exclude patterns, one per line (`#` comments): files walios cannot use.
  Headers, static libraries, pkg-config files, docs and info pages are always left out.
- `depends`  more runtime packages, one per line (`#` comments): data a statically linked library
  reads, which Alpine pulls through the shared library (poppler: fontconfig's /etc/fonts and a font).
- `root/`    files copied over the install before packing (walios glue, e.g. a wrapper).

Programs (wasm files) are packed 0755. The `exe` smoke test still gates the package.

XFCE: `xfce4-panel` (panel + its 11 built-in plugins' data, default panel layout, and garcon's
applications menu in `root/`), `xfwm4` (window manager + its themes and defaults).
`dbus` (dbus-daemon, dbus-uuidgen, dbus-send + the bus configs) and `xfconf` (xfconfd, xfconf-query and
its D-Bus service file, so the session bus starts xfconfd on demand): the XFCE session's plumbing.

`xfce4-panel/root/usr/share/applications`: the dock launchers (terminal = xterm, file manager = thunar);
in XFCE 4.20 these helpers come from xfce4-settings, which walios does not build yet. The seeded
panel config leaves out the dock web browser launcher (no browser in walios).
`exo` (exo-open: the 4.20 helper launchers run `exo-open --launch TerminalEmulator` etc.).
`xfce4-panel/root/usr/share/desktop-directories`: garcon's menu .directory files (garcon ships only as a
library); without them the settings manager and the Applications menu have no sections.
Apps: `mousepad` (also ships gtksourceview-4's language specs/styles), `ristretto`, `xfce4-taskmanager`,
`atril` (PDF only). GSettings schemas are compiled per package into /usr/share/walios-schemas/<pkg>
(glib-tools.sh walios_schemas); startxfce4-walios lists them in GSETTINGS_SCHEMA_DIR.
