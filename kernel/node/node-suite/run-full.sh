#!/bin/sh
# Node's test/parallel inside walios, one shard (node-suite.yml): as run-nt.sh, plus a status per
# test -- pass (exit 0), skip (exit 0 and node's "1..0 # Skipped" line: the test decided it cannot
# run here, e.g. no inspector), timeout (exit 124), fail -- and the skip reason.
#   NT|<file>|<status>|<exit code>|<seconds>|<flags>|<first error line or skip reason>
J=${J:-4}; T=${T:-30}
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz || { echo "NT-FATAL untar"; exit 1; }
echo "NT-START $(wc -l < list.txt) $(date +%s)"
one() {
  f=$1; o=/tmp/o.$2
  flags=$(sed -n 's|^// Flags: ||p' "$f" | head -1)
  t0=$(date +%s)
  # TEST_SERIAL_ID: each lane its own test/.tmp.<lane> (node's tools/test.py does the same for
  # parallel jobs); with one shared .tmp.0, a test that refreshed it deleted another lane's files
  TEST_SERIAL_ID=$2 timeout -k 5 $T node $flags "$f" > $o 2>&1 < /dev/null
  rc=$?
  if [ $rc -eq 0 ] && grep -q '^1\.\.0 # Skipped' $o; then
    st=skip; why=$(grep -m1 '^1\.\.0 # Skipped' $o | cut -c1-200 | tr '|' '/')
  elif [ $rc -eq 0 ]; then st=pass; why=
  elif [ $rc -eq 124 ] || [ $rc -eq 143 ]; then st=timeout; why=$(tail -c 300 $o | tr '\n|' ' /' | cut -c1-200)
  else
    st=fail
    why=$(grep -m1 -E 'Error|error|bad option|not supported|not implemented|Cannot|ENOSYS|undefined|Assertion' $o | cut -c1-220 | tr '|' '/')
    [ -n "$why" ] || why=$(tail -c 200 $o | tr '\n|' ' /')
  fi
  echo "NT|$f|$st|$rc|$(( $(date +%s) - t0 ))|$flags|$why"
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
