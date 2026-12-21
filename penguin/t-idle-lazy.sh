# Lazy rootfs: busybox + the python binary in the initramfs, stdlib and numpy fetched when first used.
mem() { awk '/MemTotal/{t=$2}/MemFree/{f=$2}END{printf "%d MB used",(t-f)/1024}' /proc/meminfo; }
mkdir -p /packages /disk /site-packages /py
mount -t virtiofs packages /packages || echo "FAIL packages"; mount -t ext4 /dev/vda /disk || echo "FAIL disk"
mkdir -p /disk/up /disk/work /disk/up2 /disk/work2
mount -t overlay overlay -o lowerdir=/packages/pylib,upperdir=/disk/up,workdir=/disk/work /py || echo "FAIL py"
mount -t overlay overlay -o lowerdir=/packages/walios-extras:/packages/walios-numpy,upperdir=/disk/up2,workdir=/disk/work2 /site-packages || echo "FAIL numpy"
echo "guest before python: $(mem)"
export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1
python3 -c "import numpy; a = numpy.arange(10**6).sum(); print('numpy', numpy.__version__, a)"
echo "guest after python: $(mem)"
echo @MEM idle-after-python; sleep 10
sleep 25; echo @MEM idle-40s; sleep 5
