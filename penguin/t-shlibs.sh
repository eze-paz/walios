# sh t-shlibs.sh [node|chromium|firefox|webkit] [plain|fpcast]: the load-time linking test (shlibs/test/, built on Actions into
# shlibs/out-test/) in Penguin: main.wasm needs libb.so, which needs liba.so; prints "ok N" per check, then "N/16 ok" and "exit 0".
# Run twice in a row in one Linux, so the second start finds both libraries compiled (ld-cache.js).
B=${1:-node}; V=${2:-fpcast}; D=shlibs/out-test/$V
FILES="$D/main.wasm=usr/bin/ldmain,$D/liba.so=usr/lib/liba.so,$D/libb.so=usr/lib/libb.so"
S='t=$(date +%s%N); ldmain; echo "exit $?"; u=$(date +%s%N); ldmain | tail -1; echo "exit $?"; v=$(date +%s%N); echo "@t first $(( (u - t) / 1000000 )) ms, second $(( (v - u) / 1000000 )) ms"'
if [ "$B" = node ]; then FILES=$FILES node run-node.mjs "$S" 2 60
else FILES=$FILES TMO=60 BROWSER=$B node -r ./pw-159.cjs run-chrome.mjs linux "$S"; fi
