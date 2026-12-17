# sh fs-pjd.sh <chromium|firefox|webkit> [boots] [folders]: pjdfstest on /m (browser storage), /disk (ext4 in browser storage) and /tmp (memory). PJD: where its two files are
PJD=${PJD:-../../../../pjd-e2e/fuse-walios-8}; export BROWSER=$1 HOOK=./fs-hook.mjs BOOTS=${2:-4} STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=60000 SMALL=1
mkdir -p bin/pjd; cp $PJD/pjdfstest.wasm $PJD/pjdfstest-tests.tar.gz bin/pjd/ 2>/dev/null; PJD=bin/pjd; W=$PJD/pjdfstest.wasm; if [ -z "$BLOCKS" ]; then unset BLOCKS; else W=bin/pjdfstest.blk.wasm; [ -e $W ] || node to-block.mjs $PJD/pjdfstest.wasm $W; fi
export FILES=$W=root/pjdfstest.wasm,$PJD/pjdfstest-tests.tar.gz=root/pjd.tar.gz FS='[{"kind":"opfs","tag":"home","folder":"home"},{"kind":"disk","file":"penguin.disk"}]'
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "DIRS='${3:-/m /tmp}' TESTS='$TESTS'; $(cat t-fs-pjd.sh)" 4
