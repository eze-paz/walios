# Two conversations of one Linux on walios's files (fs-walios-tab-test.sh): each has /root (the image, its own prefix) and /root/app
# (the bridge, its own scope) under /c1 and /c2, mounted by the lines fs-walios.js gives (initLines, beforeRun), read from the bridge.
mkdir -p /etc; echo root:x:0:0::/root:/bin/sh > /etc/passwd; echo root:x:0: > /etc/group
ok=0; bad=0; c() { if [ "$2" = "$3" ]; then ok=$((ok+1)); echo "ok   $1"; else bad=$((bad+1)); echo "FAIL $1: got '$2', wanted '$3'"; fi; }
mkdir -p /tmp/lb && mount -t virtiofs wbridge /tmp/lb && cp /tmp/lb/c1/.wf-lines.sh /tmp/l.sh && umount /tmp/lb || echo "FAIL reading the lines"
sh -e /tmp/l.sh || echo "FAIL the lines: $?"
c "both conversations' folders" "$(ls /run/pg/wf/b | tr '\n' ' ')" "c1 c2 "
c "c1 /files link" "$(readlink /c1/files)" /root
if [ ! -e /c1/root/x ]; then
  echo "== boot 1"
  echo one > /c1/root/x; echo two > /c2/root/x; echo a > /c1/root/app/f; echo b > /c2/root/app/g
  c "c1's image file" "$(cat /c1/root/x)" one
  c "c2's image file" "$(cat /c2/root/x)" two
  c "c1's bridge file not in c2" "$([ -e /c2/root/app/f ] && echo there || echo no)" no
  c "c2's bridge file" "$(cat /c2/root/app/g)" b
  sync; echo "@page b1"
  i=0; while [ -e /run/pg/wf/b/c2 ] && [ $i -lt 50 ]; do sleep 0.2; i=$((i+1)); done
  c "c2 ended: its folder is gone" "$(ls /run/pg/wf/b | tr '\n' ' ')" "c1 "
  c "c2's files cannot be reached after its end" "$(cat /c2/root/app/g 2>&1 >/dev/null | grep -c -i 'stale\|no such')" 1
  c "c1 still works" "$(cat /c1/root/x)" one
else
  echo "== boot 2"
  c "c1's image file after a restart" "$(cat /c1/root/x)" one
  c "c2's image file after a restart" "$(cat /c2/root/x)" two
  c "c1's bridge file after a restart" "$(cat /c1/root/app/f)" a
  c "c2's bridge file after a restart" "$(cat /c2/root/app/g)" b
  echo "@page b2"; sleep 2
fi
echo "result: $ok ok, $bad failed"; cd /; sync; sleep 0.2
