#!/bin/sh
# session.sh SID [SETUP]: a conversation's own view of the machine, printed as the pid of the process that holds it.
# An overlay over the base (/run/pg/base, the shared files: busybox, packages) with the conversation's changes in
# /run/pg/s/SID/up, in a mount namespace of its own, so /root, /tmp, /usr/local, /opt and its own mounts are its own.
# SETUP: shell lines run inside the new namespace before the holder settles, with $M = the conversation's root
# (the files plug mounts the conversation's /root there). Again for a live session: its pid, nothing else.
# The conversation's root is also /run/pg/s/SID/m in the base namespace (without the conversation's own mounts).
d=/run/pg/s/$1
if [ -s $d/pid ] && kill -0 "$(cat $d/pid)" 2>/dev/null; then cat $d/pid; exit 0; fi
mkdir -p $d/up $d/wk $d/m || exit 1
rm -f $d/pid $d/pid.new
printf '%s\n' "$2" > $d/setup
# the overlay is mounted in the base namespace too, so helpers there (packages) can write into a conversation's root at $d/m
grep -q " $d/m " /proc/mounts || mount -t overlay pg -o lowerdir=/run/pg/base,upperdir=$d/up,workdir=$d/wk $d/m || exit 1
# the packages' writable folders (pkg-lazy.js) are mounts on the root, also later ones: shared here, a slave in the namespace
mount --make-shared $d/m; grep -qxF $d/m /run/pg/lz.roots 2>/dev/null || echo $d/m >> /run/pg/lz.roots
[ -f /run/pg/lz/mnt.sh ] && sh /run/pg/lz/mnt.sh root $d/m
unshare -m --propagation slave sh -c '
  d=$1; M=$d/m
  for x in proc sys dev .walios; do [ -d /$x ] && mkdir -p $M/$x && mount --rbind /$x $M/$x; done
  mkdir -p $M/root $M/tmp $M/run && chmod 1777 $M/tmp
  . $d/setup
  echo $$ > $d/pid.new && mv $d/pid.new $d/pid
  exec chroot $M sleep 2147483647
' - $d </dev/null >/dev/null 2>$d/log &
h=$!
while [ ! -s $d/pid ]; do kill -0 $h 2>/dev/null || { cat $d/log >&2; exit 1; }; sleep 0.002; done
cat $d/pid
