#!/bin/bash
# guest.sh <wali32-sysroot.tar.gz> <port-kit.tar.gz> <out.tar.gz>: the sysroot walios' own `cc`
# (kernel/bin/cc) compiles against, mounted at /sysroot as wali32-sysroot.tar.gz.
#   <wali32-sysroot.tar.gz>  build.sh's, as released (toolchain.sh's S32TAG): the farm's libc
#   <port-kit.tar.gz>        port-kit/make-kit.sh's, for libwali-farm.a (build/compiler/shim: without
#                            it posix_spawn(), system() and popen() fail in a program cc built),
#                            minus its main3.o: it makes wasm-ld warn on every `int main()`
# Left out: libc++ and its headers (14 MB unpacked; the guest has no c++, `port` brings its own).
# Publish: build/farm/cdn/publish.mjs <dir> wali32-sysroot.tar.gz
set -euo pipefail
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
mkdir "$W/s" "$W/k"
tar xzf "$1" -C "$W/s"
tar xzf "$2" -C "$W/k" --wildcards '*/sysroot/lib/libwali-farm.a'
cp "$(find "$W/k" -name libwali-farm.a)" "$W/s/lib/"
# (`ar d` by hand: GNU ar drops a wasm archive's symbol index, and llvm-ar is rarely installed)
python3 - "$W/s/lib/libwali-farm.a" farm-main3.o <<'PY'
import sys, struct
f, drop = sys.argv[1:]; d = open(f, 'rb').read(); assert d[:8] == b'!<arch>\n'
p, mem, sym = 8, [], None
while p < len(d):
    n = int(d[p+48:p+58]); name = d[p:p+16].decode().strip(); end = p + 60 + n + (n & 1)
    if name == '/': sym = d[p+60:p+60+n]
    else: mem.append((p, name.rstrip('/'), d[p:end]))
    p = end
assert sym and any(m[1] == drop for m in mem), 'no symbol index or no ' + drop
k = struct.unpack('>I', sym[:4])[0]; offs = struct.unpack('>%dI' % k, sym[4:4+4*k]); names = sym[4+4*k:].split(b'\0')[:k]
gone = {m[0] for m in mem if m[1] == drop}; mem = [m for m in mem if m[1] != drop]
keep = [(o, s) for o, s in zip(offs, names) if o not in gone]
size = 4 + 4*len(keep) + sum(len(s) + 1 for _, s in keep); size += size & 1
new, at = {}, 8 + 60 + size
for o, _, b in mem: new[o] = at; at += len(b)
body = (struct.pack('>I', len(keep)) + b''.join(struct.pack('>I', new[o]) for o, _ in keep) + b''.join(s + b'\0' for _, s in keep)).ljust(size, b'\0')
open(f, 'wb').write(b'!<arch>\n' + b'%-16s%-12d%-6d%-6d%-8s%-10d`\n' % (b'/', 0, 0, 0, b'0', size) + body + b''.join(b for _, _, b in mem))
PY
rm -rf "$W"/s/include/c++ "$W"/s/lib/libc++* "$W/s/share"
tar czf "$3" -C "$W/s" .
ls -l "$3"
