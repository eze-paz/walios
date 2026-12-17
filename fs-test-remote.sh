# sh fs-test-remote.sh <chromium|firefox|webkit>: storage behind the general interface (fs-remote.js), a fake HTTP store that is slow and fails on purpose
export BROWSER=$1 HOOK=./fs-hook.mjs STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000 ROOTFILES=t-fs-remote.py=root/remote.py
export FS='[{"kind":"remote","tag":"far","module":"/t-fs-store.js","options":{"url":"/fs-api/"},"timeout":3000,"retryMs":100}]'
export WHEN="async () => { for (const [p, s] of [['docs/came.txt', 'new one'], ['many/1', 'changed there']]) await fetch('/fs-api/elsewhere?p=' + p, { method: 'PUT', body: s }); return 'changed'; }"
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux 'mkdir /r; mount -t virtiofs far /r && python3 /root/remote.py /r; echo "exit $?"; sleep 0.2' 4
