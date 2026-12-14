#!/bin/sh
# A (walios main + stats), B60 (diet, production idle limits), B15 (diet, 15 s limits = evicts every round here)
T=${TEMP:-/tmp}; cd "$(dirname "$0")/../.."
for rep in 1 2; do for k in kA kB60 kB15; do
  timeout 300 node tests/bench/mem-diet/ab.mjs "$T/$k" "$k" 3 22000 > "$T/memdiet-$k-$rep.log" 2>&1
done; done
echo done
