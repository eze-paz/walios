# sh fs-start.sh <chromium|firefox|webkit> <memory|packages>: start time and memory with Python and numpy in the initramfs (as until now), or as packages on demand (the second start: already downloaded once)
export TIMING=1 BROWSER=$1 HOOK=./fs-hook.mjs STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000
[ -z "$BLOCKS" ] && unset BLOCKS; P=bin/python_cxx.wasm C=false; [ -n "$BLOCKS" ] && P=bin/python.blk.wasm C=true
export WHEN="() => Math.round(performance.now()) + ' ms since the page opened'"
if [ "$2" = memory ]; then export PKGS=walios-extras,walios-numpy BOOTS=2 FS='[]'; M=:
else export SMALL=1 BOOTS=3 FILES=$P=usr/bin/python3 FS="[{\"kind\":\"packages\",\"tag\":\"packages\",\"base\":\"/bin/\",\"convert\":$C,\"list\":{\"pylib\":\"pylib.tar.gz\",\"walios-extras\":\"walios-extras.tar.gz\",\"walios-numpy\":\"walios-numpy.tar.gz\"}},{\"kind\":\"disk\",\"file\":\"penguin.disk\"}]"
  M='mkdir -p /packages /disk /site-packages /py; mount -t virtiofs packages /packages; mount -t ext4 /dev/vda /disk; mkdir -p /disk/up /disk/work /disk/up2 /disk/work2; mount -t overlay overlay -o lowerdir=/packages/walios-extras:/packages/walios-numpy,upperdir=/disk/up,workdir=/disk/work /site-packages; mount -t overlay overlay -o lowerdir=/packages/pylib,upperdir=/disk/up2,workdir=/disk/work2 /py; export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1'
fi
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "mem() { awk '/MemTotal/{t=\$2}/MemFree/{f=\$2}END{printf \"%d MB\", (t-f)/1024}' /proc/meminfo; }; echo \"# Linux is up: \$(mem) used\"; echo '@page up'; $M; echo '@page mounted'
python3 -c 'import time; t = time.time(); import numpy; print(\"import numpy: %d ms\" % ((time.time() - t) * 1000))'; echo '@page numpy'; echo \"# after it: \$(mem) used\"
for i in 1 2 3; do python3 -c 'import time; t = time.time(); import numpy; print(\"again: %d ms\" % ((time.time() - t) * 1000))'; done; for i in 1 2 3; do PYTHONPYCACHEPREFIX=/none python3 -c 'import time; t = time.time(); import numpy; print(\"again, without compiled .pyc files: %d ms\" % ((time.time() - t) * 1000))'; done; echo 3 > /proc/sys/vm/drop_caches; echo \"# without what Linux can drop: \$(mem)\"; sleep 0.1" 4
