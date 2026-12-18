# sh fs-walios-pjd.sh <chromium|firefox|webkit> [boots] [folders]: pjdfstest (t-fs-pjd.sh) on walios's OPFS bridge (/m, walios's own opfs-worker.js)
# and walios's disk image (/d). No app folder here (pjdfstest deletes everything it makes). PJD: where its two files are.
cp ../kernel/opfs-worker.js bin/walios-opfs-worker.js || exit 1
PJD=${PJD:-../../../../pjd-e2e/fuse-walios-8}; export BROWSER=$1 HOOK=./fs-walios-hook.mjs BOOTS=${2:-4} STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=60000 SMALL=1
mkdir -p bin/pjd; cp $PJD/pjdfstest.wasm $PJD/pjdfstest-tests.tar.gz bin/pjd/ 2>/dev/null; PJD=bin/pjd; W=$PJD/pjdfstest.wasm; [ -z "$BLOCKS" ] && unset BLOCKS   # rootfs() converts it for BLOCKS itself
export FILES=$W=root/pjdfstest.wasm,$PJD/pjdfstest-tests.tar.gz=root/pjd.tar.gz WSCOPE=pjd WCFG='{"t":"host-cfg","appDir":"nothing-here"}' WRUN='{"disk":"/d","diskStore":".walios-image-pjd","opfs":"/m"}'
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "DIRS='${3:-/m /d}' TESTS='$TESTS'; $(sed 's|mount -t virtiofs home /m;|mount -t virtiofs wbridge /m \&\& mkdir -p /d \&\& mount -t virtiofs wimage /d \|\| echo "FAIL mount";|' t-fs-pjd.sh)
for f in \$R/*; do read d n o b t < \$f; [ \"\${b:-0}\" -gt 0 ] && echo \"### \$d \${f##*/} planned \$n passed \$o failed \$b\"; done; true" 4
