# sh t-tmp-pjd.sh <chromium|firefox|webkit> [boots]: pjdfstest (t-fs-pjd.sh) on the machine's scratch folder, where each conversation's /tmp is
# (pg-mem-caps): the images device's '.tmp' folder (t-tmp-pjd-hook.mjs), mounted as Linux mounts it, at /m. PJD: where its two files are.
PJD=${PJD:-../../pjd-e2e/fuse-walios-8}; export BROWSER=$1 HOOK=./t-tmp-pjd-hook.mjs BOOTS=${2:-4} STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=60000 SMALL=1
mkdir -p bin/pjd; cp $PJD/pjdfstest.wasm $PJD/pjdfstest-tests.tar.gz bin/pjd/ 2>/dev/null; PJD=bin/pjd; W=$PJD/pjdfstest.wasm; [ -z "$BLOCKS" ] && unset BLOCKS   # rootfs() converts it for BLOCKS itself
export FILES=$W=root/pjdfstest.wasm,$PJD/pjdfstest-tests.tar.gz=root/pjd.tar.gz
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "DIRS='/m' TESTS='$TESTS'; $(sed 's|mount -t virtiofs home /m;|mkdir -p /w \&\& mount -t virtiofs wimage /w \&\& mkdir -p /w/.tmp/m \&\& mount --bind /w/.tmp/m /m \|\| echo "FAIL mount";|' t-fs-pjd.sh)
for f in \$R/*; do read d n o b t < \$f; [ \"\${b:-0}\" -gt 0 ] && echo \"### \$d \${f##*/} planned \$n passed \$o failed \$b\"; done; true" 4
