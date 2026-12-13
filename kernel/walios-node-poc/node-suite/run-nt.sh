#!/bin/sh
# Node's own test/parallel inside walios: each test as tools/test.py runs it -- from the source
# root, with the file's "// Flags:" line -- one result line per test. $J lanes run at once
# (walios runs processes concurrently), each working through every J-th test, so one slow
# test holds up only its own lane; a test gets $T seconds.
J=${J:-4}; T=${T:-15}
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz || { echo "NT-FATAL untar"; exit 1; }
echo "NT-START $(wc -l < list.txt) $(date +%s)"
one() {
  f=$1; o=/tmp/o.$2
  flags=$(sed -n 's|^// Flags: ||p' "$f" | head -1)
  t0=$(date +%s)
  timeout $T node $flags "$f" > $o 2>&1 < /dev/null
  rc=$?
  why=$(grep -m1 -E 'Error|error|bad option|not supported|not implemented|Cannot|ENOSYS|undefined' $o | cut -c1-220 | tr '|' '/')
  echo "NT|$f|$rc|$(( $(date +%s) - t0 ))|$flags|$why"
}
lane() {
  i=0
  for f in $(cat list.txt); do
    if [ $((i % J)) -eq $1 ]; then one "$f" "$1"; fi
    i=$((i + 1))
  done
}
l=0
while [ $l -lt $J ]; do lane $l & l=$((l + 1)); done
wait
echo "NT-END $(date +%s)"
