# Packages on demand, with a writable layer on the ext4 disk; runs once per boot (fs-test-pkg.sh)
mem() { awk '/MemTotal/{t=$2}/MemFree/{f=$2}/^Cached/{c=$2}END{printf "%d MB used, %d MB of it files Linux can drop or that live in memory\n",(t-f)/1024,c/1024}' /proc/meminfo; }
ok() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got '$2', wanted '$3'"; fi; }
mkdir -p /packages /disk /site-packages /py; echo "# start: $(mem)"
mount -t virtiofs packages /packages && mount -t ext4 /dev/vda /disk || echo "FAIL mounts"
mkdir -p /disk/up /disk/work /disk/up2 /disk/work2
ok "both packages are listed" "$(ls /packages | tr '\n' ' ')" "pylib walios-extras walios-numpy "
echo "# nothing used yet: $(mem)"
mount -t overlay overlay -o lowerdir=/packages/walios-extras:/packages/walios-numpy,upperdir=/disk/up,workdir=/disk/work /site-packages || echo "FAIL overlay"
mount -t overlay overlay -o lowerdir=/packages/pylib,upperdir=/disk/up2,workdir=/disk/work2 /py || echo "FAIL overlay"
export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1
echo "@page ready"; python3 -c "import numpy; print('numpy', numpy.__version__, numpy.arange(10).sum())"; echo "@page first"; echo "# numpy imported: $(mem)"
python3 -c "import numpy; print('again')"; echo "@page second"
python3 -c "import zlib, sqlite3, numpy as np; a = np.random.default_rng(1).random((50, 50)); print('algebra', bool(np.allclose(np.linalg.inv(a) @ a, np.eye(50))))"
cd /site-packages; if [ -f /disk/was ]; then
  ok "a changed file is still changed" "$(head -1 numpy/version.py)" "# mine"; ok "a deleted folder is still gone" "$(ls -d numpy/typing 2>&1 | grep -c 'No such')" 1; ok "a replaced folder has only the new file" "$(ls dateutil)" new; ok "an added file is still there" "$(cat added/x)" hi
  echo "# boot 2 done"
else
  A=$(md5sum < /packages/walios-numpy/numpy/version.py); sed -i '1i # mine' numpy/version.py; rm -r numpy/typing dateutil; mkdir dateutil added; echo new > dateutil/new; echo hi > added/x; mv numpy/conftest.py numpy/renamed.py
  ok "changes are seen" "$(head -1 numpy/version.py) $(ls dateutil) $(cat added/x) $(ls numpy/renamed.py)" "# mine new hi numpy/renamed.py"; ok "the package itself is untouched" "$(md5sum < /packages/walios-numpy/numpy/version.py)" "$A"
  ok "the package cannot be written" "$(touch /packages/walios-numpy/x 2>&1 | grep -c 'Read-only')" 1; ok "names not there" "$(ls /packages/nothing 2>&1 | grep -c 'No such')" 1
  echo yes > /disk/was
fi
cd /; echo "# files in the numpy package: $(find /packages/walios-numpy | wc -l)"; umount /site-packages /py /disk /packages; echo "umount $?"; sleep 0.1
