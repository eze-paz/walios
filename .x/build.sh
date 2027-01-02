# build.sh <name> <blink commit> [extra flags]: o/<name>.wasm
echo "N=$1" >> $GITHUB_ENV; export BLINK_XCFLAGS="${*:3}"; sed -i "s/^BLINK_REF=.*/BLINK_REF=$2/" build/os/blink/build.sh
# broken on purpose, to see that the tests notice: bad1 keeps the translator's page table when mappings change, bad2 does not look at the TLS generation
case $1 in
  bad1) X='s|^  if (m->bcache) JitResetTlb(m->bcache);.*|;|'; F=blink/reset.c;;
  bad2) X='s|^  AT(Get(e, L_Y)), AT(I64(e, gen)), Op(e, 0x51);|  I32(e, 1);|'; F=blink/wasmjit.c;;
  # the package without one of its parts
  notlb) X='s|^  if (!atomic_load_explicit(.g_swapon, memory_order_relaxed)) {|  if (0) {|'; F=blink/reset.c;;
  nohandlers) X='s|!= kOpPrecious;|> 99;|'; F=blink/machine.c;;
  chk) X='s|^  unassert(rg->sites);|  unassert(rg->sites); u32 n1 = rg->nsites;|; s|^  e.c = c;|  unassert(rg->nsites <= n1); e.c = c;|'; F=blink/wasmjit.c;;   # both passes found as many exits
  small) X='s|^  if (!atomic_load_explicit(.g_swapon, memory_order_relaxed)) {|  if (0) {|; s|!= kOpPrecious;|> 99;|'; F="blink/reset.c blink/machine.c";;   # only the calls of __tls_get_addr, 66 rex.w and the hint fix
  notls) X='s|^      TlsCall(e, e->next + e->disp);||'; F=blink/wasmjit.c;;
  nowide) X='s|^  return Osz(rde) \&\& Rexw(rde);|  return false;|'; F=blink/wasmjit.c;;
esac
[ -z "$X" ] || { sed -i "s#^git reset -q --hard.*#&; sed -i '$X' $F; git diff --stat; git diff --quiet \&\& exit 9 || true#" build/os/blink/build.sh; grep -n "git reset" build/os/blink/build.sh; }
(sudo apt-get update -qq && sudo apt-get install -y -qq libbsd-dev libxml2) >/dev/null; bash build/compiler/toolchain.sh "$RUNNER_TEMP/tc" >/dev/null; bash build/compiler/libc-envpatch.sh "$RUNNER_TEMP/tc"
printf '#!/bin/sh\nWALI_HOST_ENV=1 exec timeout -k 5 120 node %s "$@"\n' "$PWD/tests/host/host.js" | sudo tee /usr/local/bin/wali-run >/dev/null; sudo chmod +x /usr/local/bin/wali-run
[ -e /proc/sys/fs/binfmt_misc/register ] || sudo mount -t binfmt_misc binfmt_misc /proc/sys/fs/binfmt_misc
echo ':wasm:M::\x00asm::/usr/local/bin/wali-run:' | sudo tee /proc/sys/fs/binfmt_misc/register >/dev/null || true
WALI_TC="$RUNNER_TEMP/tc" bash build/os/blink/build.sh "$RUNNER_TEMP/out" 2>&1 | tail -30; mkdir -p o; cp "$RUNNER_TEMP/out/blink.wasm" o/$1.wasm
