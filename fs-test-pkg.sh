# sh fs-test-pkg.sh <chromium|firefox|webkit>: packages downloaded when first used, a writable ext4 layer on top, two boots
export BROWSER=$1 HOOK=./fs-hook.mjs STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000 SMALL=1 BOOTS=2
F=; [ -n "$FAKE" ] && F=',"before":"/t-fs-fake.js"' BOOTS=1   # as in fs-test.sh
[ -z "$BLOCKS" ] && unset BLOCKS; P=bin/python_cxx.wasm C=false; [ -n "$BLOCKS" ] && P=bin/python.blk.wasm C=true; export FILES=$P=usr/bin/python3
export FS="[{\"kind\":\"packages\"$F,\"tag\":\"packages\",\"base\":\"/bin/\",\"convert\":$C,\"list\":{\"pylib\":\"pylib.tar.gz\",\"walios-extras\":\"walios-extras.tar.gz\",\"walios-numpy\":\"walios-numpy.tar.gz\"}},{\"kind\":\"disk\"$F,\"file\":\"penguin.disk\"}]"
export WHEN="() => Math.round(performance.now()) + ' ms since the page opened'"
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "$(cat t-fs-pkg.sh)" 4
