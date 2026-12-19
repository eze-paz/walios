#!/usr/bin/env bash
# Boots both kernel packages build.sh made in Penguin, in Node, and runs checks on them (Actions, Linux; on the walios PC use the
# Mac runners instead):   bash penguin/kernel-build/test.sh <build.sh's out dir>     (in the walios checkout)
# Appends to <out>/report.md: t-kernel.sh, t-fork.sh and t-start.sh on each kernel, and boot times, alternating, best of ROUNDS.
set -uo pipefail
out=$(cd "$1" && pwd); rep=$out/report.md; ROUNDS=${ROUNDS:-7}
say() { echo "$*" | tee -a "$rep"; }
src=$(cd "$(dirname "$0")/.." && pwd); export WALIOS=$(cd "$src/.." && pwd)
work=$WALIOS/.kernel-test; rm -rf "$work"; mkdir -p "$work"   # inside the checkout: queue.mjs asks git where its queue is
( cd "$src" && npm ci --prefix tools --silent && node fetch-bin.mjs busybox.wasm pkg:inotify-tools perl.wasm perllib.tar.gz ) >/dev/null || { say "- test: setup failed"; exit 1; }
for v in stock penguin; do
  cp -r "$src" "$work/$v"; cd "$work/$v"
  rm -rf vendor/low/static; mkdir -p vendor/low; tar -xzf "$out/penguin-kernel-$v.tar.gz" -C vendor/low
  node to-block.mjs bin/busybox.wasm bin/busybox.blk.wasm >/dev/null && node patch-host.mjs >/dev/null || say "- $v: patch-host failed"
done
run() { ( cd "$work/$1" && shift && "$@" 2>&1 | tr -d '\r' ); }
say ""
say "## Penguin on these kernels (Node $(node -v), GitHub runner, $(nproc) CPUs, BLOCKS=4095)"
for v in stock penguin; do
  say ""
  say "### $v"
  o=$(run $v env APPS=inotify-tools FILES=bin/perl.wasm=usr/bin/perl,bin/perllib.tar.gz=usr/lib/perl5 node run-node.mjs "$(cat "$src/kernel-build/t-kernel.sh")" 2 90)
  say "- t-kernel.sh: $(echo "$o" | grep -c '^ok ') ok, $(echo "$o" | grep -c '^FAIL ') failed"
  { echo '<details><summary>output</summary>'; echo; echo '```'; echo "$o" | tail -n 40 | cut -c1-300; echo '```'; echo '</details>'; } >> "$rep"
  o=$(run $v node run-node.mjs "$(cat "$src/t-fork.sh")" 4 100)
  say "- t-fork.sh: $(echo "$o" | grep -c '^ok ') ok, $(echo "$o" | grep -c '^FAIL ') failed$(echo "$o" | grep -q 'script finished' || echo ', did not finish')"
  echo "$o" | grep '^FAIL' | sed 's/^/    /' >> "$rep"
  o=$(run $v node run-node.mjs "$(cat "$src/t-start.sh")" 4 110)
  say "- t-start.sh: $(echo "$o" | grep -c '^ok ') ok, $(echo "$o" | grep -c '^FAIL ') failed$(echo "$o" | grep -q 'script finished' || echo ', did not finish')"
  echo "$o" | grep '^FAIL' | sed 's/^/    /' >> "$rep"
done
# Boot: run-node with an empty script (kernel compile + boot + init + power off), and the kernel's own uptime when init starts.
declare -A best up
for i in $(seq "$ROUNDS"); do for v in stock penguin; do
  o=$(run $v node run-node.mjs 'cut -d" " -f1 /proc/uptime' 2 30)
  ms=$(echo "$o" | sed -n 's/^\[\([0-9]*\) ms, script finished\]$/\1/p'); u=$(echo "$o" | grep -E '^[0-9]+\.[0-9]+$' | head -1)
  [ -n "$ms" ] && { [ -z "${best[$v]:-}" ] || [ "$ms" -lt "${best[$v]}" ]; } && { best[$v]=$ms; up[$v]=$u; }
done; done
say ""
say "Boot, best of $ROUNDS alternating rounds: stock ${best[stock]:-?} ms (uptime at init ${up[stock]:-?} s), penguin ${best[penguin]:-?} ms (uptime ${up[penguin]:-?} s)"
rm -rf "$work"
