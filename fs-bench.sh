# sh fs-bench.sh <chromium|firefox|webkit> [folders]: times of memory, OPFS and the ext4 disk, then of OPFS and disk again after a reload
export TIMING=1 BROWSER=$1 HOOK=./fs-hook.mjs STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000 BOOTS=${BOOTS:-2} ROOTFILES=t-fs-bench.py=root/fsbench.py
export FS='[{"kind":"opfs","tag":"home","folder":"home","trace":true},{"kind":"disk","file":"penguin.disk"}]'
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "export N=${N:-1000}; D='${2:-/tmp /disk /m}'; "'mkdir /m /disk; mount -t virtiofs home /m; mount -t ext4 /dev/vda /disk; for i in $D; do if [ -d $i/bench ]; then [ -d $i/bench/many ] && { echo "== $i after a reload"; python3 /root/fsbench.py $i cold; }; elif [ ! -e /m/second ]; then echo "== $i"; python3 /root/fsbench.py $i; fi; done; touch /m/second; umount /disk; sleep 0.2' 4
