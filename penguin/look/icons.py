#!/usr/bin/env python3
# Icon themes for Penguin: copies a freedesktop icon theme keeping only fixed-size folders of 16, 24, 32 and 48 px (no @2x, no symbolic),
# PNGs as they are and SVGs rendered to PNG (walios's gdk-pixbuf has no SVG loader), links kept as links to the .png. A scalable (non-symbolic)
# folder is rendered at 16 and 48 px when the theme has no fixed folder of that context and size. Application icons are kept only for names
# matching APPS (the programs Penguin has or may run); index.theme lists only what was made and inherits Adwaita and hicolor last.
#   python3 icons.py <src theme dir> <dst theme dir> [apps regex]
import configparser, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
src, dst = sys.argv[1], sys.argv[2]
APPS = re.compile(r'^(' + (sys.argv[3] if len(sys.argv) > 3 else '.') + ')')
SIZES = {16, 24, 32, 48}
ini = configparser.ConfigParser(interpolation=None, strict=False); ini.optionxform = str
ini.read(os.path.join(src, 'index.theme'), encoding='utf-8')
it = ini['Icon Theme']; dirs = [d.strip() for d in (it.get('Directories', '') + ',' + it.get('ScaledDirectories', '')).split(',') if d.strip()]
out, jobs, links = {}, [], []          # out: dst dir -> (size, context)
def ctx_of(d, s): return s.get('Context', '') or d.split('/')[0]
fixed = {(ctx_of(d, ini[d]), int(ini[d].get('Size', 0))) for d in dirs if d in ini and ini[d].get('Type', 'Threshold') == 'Fixed' and int(ini[d].get('Scale', 1)) == 1}
def want(ctx, name):
    if ctx.lower().startswith('application') or ctx == 'apps': return APPS.match(name)
    return True
for d in dirs:
    if d not in ini or 'symbolic' in d.lower() or '@' in d: continue
    s = ini[d]; size = int(s.get('Size', 0)); typ = s.get('Type', 'Threshold'); ctx = ctx_of(d, s)
    if int(s.get('Scale', 1)) != 1 or not os.path.isdir(os.path.join(src, d)): continue
    if typ == 'Scalable':
        targets = [(px, d + '/' + str(px) + 'r') for px in (16, 48) if (ctx, px) not in fixed]
    elif size in SIZES: targets = [(size, d)]
    else: continue
    for px, od in targets:
        made = False
        for f in sorted(os.listdir(os.path.join(src, d))):
            base, ext = os.path.splitext(f); p = os.path.join(src, d, f)
            if ext not in ('.png', '.svg') or base.endswith('-symbolic') or not want(ctx, base): continue
            q = os.path.join(dst, od, base + '.png'); made = True
            if os.path.islink(p): links.append((os.path.splitext(os.readlink(p))[0] + '.png', q))
            elif ext == '.png' and typ != 'Scalable': jobs.append(('cp', p, q, px))
            else: jobs.append(('svg', p, q, px))
        if made: out[od] = (px, ctx)
for od in out: os.makedirs(os.path.join(dst, od), exist_ok=True)
def run(j):
    k, p, q, px = j
    if k == 'cp': subprocess.run(['cp', p, q], check=True)
    elif p.endswith('.png'):   # a PNG in a scalable folder: resized
        from PIL import Image
        Image.open(p).convert('RGBA').resize((px, px), Image.LANCZOS).save(q)
    elif subprocess.run(['rsvg-convert', '-w', str(px), '-h', str(px), p, '-o', q]).returncode: print('skip ' + p, file=sys.stderr)
with ThreadPoolExecutor(os.cpu_count() * 2) as ex: list(ex.map(run, jobs))
for t, q in links:
    if not os.path.lexists(q): os.symlink(t, q)
inh = [x.strip() for x in it.get('Inherits', '').split(',') if x.strip()]
inh += [x for x in ('Adwaita', 'hicolor') if x not in inh]
with open(os.path.join(dst, 'index.theme'), 'w') as f:
    f.write('[Icon Theme]\nName=%s\nComment=%s (PNG renders for Penguin)\nInherits=%s\nDirectories=%s\n' % (it.get('Name', os.path.basename(src)), it.get('Comment', ''), ','.join(inh), ','.join(sorted(out))))
    for od in sorted(out): f.write('\n[%s]\nSize=%d\nType=Fixed\nContext=%s\n' % (od, out[od][0], out[od][1]))
print('%s: %d files, %d links, %d folders' % (os.path.basename(src), len(jobs), len(links), len(out)), file=sys.stderr)
