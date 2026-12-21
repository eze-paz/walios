# walios's files on Penguin (fs-walios-test.sh): /root is walios's disk image, /root/app walios's OPFS bridge (its own opfs-worker.js).
# The first boot writes, the second (the page reloaded, a new Linux) finds it all again. "@page <name>" lines ask the page for its checks (WHEN).
mkdir -p /etc; echo root:x:0:0::/root:/bin/sh > /etc/passwd; echo root:x:0: > /etc/group
ok=0; bad=0; c() { if [ "$2" = "$3" ]; then ok=$((ok+1)); echo "ok   $1"; else bad=$((bad+1)); echo "FAIL $1: got '$2', wanted '$3'"; fi; }
up() { cut -d' ' -f1 /proc/uptime; }
ms() { awk -v a=$1 -v b=$2 'BEGIN{printf "%d", (b-a)*1000}'; }
mkdir -p /root && mount -t virtiofs wimage /root && mkdir -p /root/app && mount -t virtiofs wbridge /root/app || { echo "FAIL mount"; exit 1; }
cd /root
if [ ! -e /root/a.txt ]; then
  echo "== boot 1"
  echo hello > a.txt; mkdir -p d/e; echo deep > d/e/f; ln -s a.txt l; ln a.txt h; chmod 640 a.txt; mkfifo p
  c "image hard link" "$(stat -c '%h %i' h)" "$(stat -c '%h %i' a.txt)"
  c "image fifo (this kernel only)" "$(stat -c %F p)" fifo
  echo br > app/b.txt; mkdir app/secrets; echo k > app/secrets/id; printf '#!/bin/sh\necho hi\n' > app/s.sh; echo x > app/x; chmod 700 app/x
  c "privateDirs 0600" "$(stat -c %a app/secrets/id)" 600
  c "a new *.sh keeps the 0644 it was made with (git checkout)" "$(stat -c %a app/s.sh)" 644
  echo r > app/r.tmp; mv app/r.tmp app/r.sh; c "a rename to *.sh keeps 0644" "$(stat -c %a app/r.sh)" 644
  chmod 755 app/s.sh
  c "bridge chmod" "$(stat -c %a app/x)" 700
  c "bridge script runs" "$(sh app/s.sh)" hi
  rm app/b.txt 2>/dev/null; c "app folder protected" "$(cat app/b.txt)" br
  touch .allow-app-delete; rm app/x; c "override file beside the mount" "$([ -e app/x ] && echo there || echo gone)" gone; rm .allow-app-delete
  echo x > app/x; chmod 700 app/x
  mv app/s.sh app/t.sh; c "bridge rename keeps the mode" "$(stat -c %a app/t.sh)" 755
  mkdir app/.mnt; c "opfsHidden" "$(ls -a app | grep -c '^.mnt$')" 0
  ln -s b.txt app/lnk; c "bridge symlink" "$(cat app/lnk)" br
  # sizes: 16 MB through each, written then read back (the read is a new open: the page cache is dropped first)
  t0=$(up); dd if=/dev/zero of=big bs=1M count=16 2>/dev/null; sync; t1=$(up); echo 3 2>/dev/null > /proc/sys/vm/drop_caches; t2=$(up); cat big | md5sum > /tmp/m1; t3=$(up)
  echo "time image: write 16 MB + sync $(ms $t0 $t1) ms, read $(ms $t2 $t3) ms"
  t0=$(up); dd if=/dev/zero of=app/big bs=1M count=16 2>/dev/null; sync; t1=$(up); echo 3 2>/dev/null > /proc/sys/vm/drop_caches; t2=$(up); cat app/big | md5sum > /tmp/m2; t3=$(up)
  echo "time bridge: write 16 MB + sync $(ms $t0 $t1) ms, read $(ms $t2 $t3) ms"
  c "16 MB the same" "$(cut -c1-32 /tmp/m1)" "$(cut -c1-32 /tmp/m2)"
  t0=$(up); i=0; while [ $i -lt 200 ]; do echo $i > d/n$i; i=$((i+1)); done; sync; t1=$(up); echo "time image: 200 small files $(ms $t0 $t1) ms"
  t0=$(up); mkdir app/many; i=0; while [ $i -lt 200 ]; do echo $i > app/many/n$i; i=$((i+1)); done; t1=$(up); echo "time bridge: 200 small files $(ms $t0 $t1) ms"
  sync
  echo "@page b1"
  i=0; while [ ! -e app/page.sh ] && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); ls app > /dev/null; done
  c "a file the page put in OPFS" "$(cat app/page.txt)" "from the page"
  c "a script the page put in OPFS (no mode kept: *.sh guessed 0755)" "$(stat -c %a app/page.sh)" 755
  i=0; while [ ! -e from-fsop.txt ] && [ $i -lt 50 ]; do sleep 0.2; i=$((i+1)); done
  c "a file the page wrote by fsop" "$(cat from-fsop.txt)" "fsop wrote this"
else
  echo "== boot 2"
  c "image file" "$(cat a.txt)" hello
  c "image mode" "$(stat -c %a a.txt)" 640
  c "image deep" "$(cat d/e/f)" deep
  c "image symlink" "$(readlink l)" a.txt
  c "image hard link after a restart" "$(stat -c '%h %i' h)" "$(stat -c '%h %i' a.txt)"
  c "image hard link count" "$(stat -c %h a.txt)" 2
  c "image fifo not kept (walios: the same)" "$([ -e p ] && echo there || echo gone)" gone
  c "image 200 files" "$(ls d | grep -c '^n')" 200
  c "fsop file" "$(cat from-fsop.txt)" "fsop wrote this"
  c "bridge file" "$(cat app/b.txt)" br
  c "bridge private mode" "$(stat -c %a app/secrets/id)" 600
  c "bridge chmod kept" "$(stat -c %a app/x)" 700
  c "bridge renamed script" "$(stat -c %a app/t.sh)" 755
  c "bridge 0644 *.sh kept" "$(stat -c %a app/r.sh)" 644
  c "bridge symlink kept" "$(readlink app/lnk)" b.txt
  c "bridge 200 files" "$(ls app/many | wc -l)" 200
  t0=$(up); cat big | md5sum > /tmp/m1; t1=$(up); echo "time image: read 16 MB after a restart $(ms $t0 $t1) ms"
  t0=$(up); cat app/big | md5sum > /tmp/m2; t1=$(up); echo "time bridge: read 16 MB after a restart $(ms $t0 $t1) ms"
  c "16 MB after a restart" "$(cut -c1-32 /tmp/m1)" "$(cut -c1-32 /tmp/m2)"
  rm -rf d; c "image rm -rf" "$([ -e d ] && echo there || echo gone)" gone
  echo "@page b2"; sleep 3
fi
echo "result: $ok ok, $bad failed"; cd /; sync; umount /root/app; umount /root; sleep 0.2
