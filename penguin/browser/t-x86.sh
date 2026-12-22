# x86-64 programs under walios's Blink (blink.wasm) in Penguin. Run (in penguin/):
#   node browser/apk-x86.mjs bin/x86/hello.tar.gz busybox-static file
#   FILES=bin/blink.wasm=usr/libexec/blink,bin/x86/hello.tar.gz=opt/x86_64 node run-node.mjs "$(cat browser/t-x86.sh)" 2 100
# /usr/libexec/x86run: the binfmt_misc interpreter, a script (the kernel runs the shell, which runs blink.wasm)
printf '#!/bin/sh\nBLINK_OVERLAYS=/opt/x86_64:/ exec /usr/libexec/blink "$@"\n' > /usr/libexec/x86run; chmod +x /usr/libexec/x86run /usr/libexec/blink
B="env BLINK_OVERLAYS=/opt/x86_64:/ /usr/libexec/blink"
t0=$(date +%s)
$B /opt/x86_64/bin/busybox.static echo "ok   static x86-64 busybox says hello" || echo "FAIL static, exit $?"
$B /opt/x86_64/bin/busybox.static sh -c 'echo "ok   x86 sh: $((6*7)) $(uname -m)"' || echo "FAIL x86 sh, exit $?"
$B /opt/x86_64/usr/bin/file /opt/x86_64/bin/busybox.static || echo "FAIL dynamic file, exit $?"
echo "time: $(( $(date +%s) - t0 )) s"
# binfmt_misc: x86-64 ELF executables run through x86run (no P flag: blink gets the full path as its program)
if [ ! -e /proc/sys/fs/binfmt_misc/register ]; then mount -t binfmt_misc none /proc/sys/fs/binfmt_misc 2>&1 || echo "no binfmt_misc in this kernel"; fi
if [ -e /proc/sys/fs/binfmt_misc/register ]; then
  echo ':x86_64:M::\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x3e\x00:\xff\xff\xff\xff\xff\xfe\xfe\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/usr/libexec/x86run:' > /proc/sys/fs/binfmt_misc/register && echo "ok   binfmt registered"
  echo ':x86_64d:M::\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\x00\x3e\x00:\xff\xff\xff\xff\xff\xfe\xfe\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/usr/libexec/x86run:' > /proc/sys/fs/binfmt_misc/register
  /opt/x86_64/bin/busybox.static echo "ok   x86-64 busybox run directly, through binfmt_misc" || echo "FAIL binfmt, exit $?"
  /opt/x86_64/usr/bin/file /opt/x86_64/bin/busybox.static | grep -q "ELF 64-bit" && echo "ok   dynamic x86-64 file run directly, through binfmt_misc" || echo "FAIL binfmt dynamic"
fi
