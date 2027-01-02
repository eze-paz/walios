# prog.sh <case>: the program in Chromium, a fresh page per pass: 144 and each variant, order reversed every round; req.json's rounds.
# First a pass of req.json's "rec" build writes its hot list, which every pass finds at /hot.list. Case "chromium": chrome.mjs, the launch of Alpine's Chromium in the desktop
grep -m1 'model name' /proc/cpuinfo; q() { node -p "const r=require('./.x/req.json');$1"; }
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium) >/dev/null 2>&1 &
mkdir -p o dl/rt dl/kernel dl/list; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
if [ "$1" = chromium ]; then wait; node .x/chrome.mjs; exit; fi
bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)")
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/
node tests/x86/real/plan.mjs --only "$1" --out "$RUNNER_TEMP/real" | grep vtime; wait
export X86_FRESH=1 X86_MS=600000 X86_RAW=1; L=$RUNNER_TEMP/real/x/list.tar.gz
R="node tests/x86/run.mjs --cases $RUNNER_TEMP/real --rt dl/rt --kernel dl/kernel"
t() { cp o/$2.wasm dl/rt/blink.wasm; X86_ENV="$3" X86_TAG=$1 $R 2>&1 | sed -E "s/^coi +([^ ]+) +exact +pass +([0-9.]+s).*/vtime $1 \1 pass whole \2/" | grep -aE "^vtime|^vprof|^coi.*(fail|trap|timeout)" | grep -v 'T hot tid' | cut -c1-2500 | awk '$0 != p && !(/hot list/ && seen[$0]++) {print} {p=$0}'; }
echo none > dl/list/none; tar czf $L -C dl/list .
rec=$(q "r.rec||''"); [ -z "$rec" ] || { X86_LISTOUT=$PWD/list.gz t rec $rec '{"BLINK_HOTREC":"/hot.rec"}'; gunzip -c list.gz > dl/list/hot.list; ls -l list.gz dl/list/hot.list | sed 's/^/out list /'; tar czf $L -C dl/list .; }
node -e "const r=require('./.x/req.json'),v=[{tag:'144',build:'144'},...(r.variants||[])];for(let i=0;i<(r.rounds||2);i++)for(const x of i%2?[...v].reverse():v)console.log([x.tag,x.build,JSON.stringify(x.env||{})].join('\t'))" > order
while IFS=$'\t' read -r a b c; do t "$a" "$b" "$c" </dev/null; done < order
p=$(q "r.profile||''"); [ -z "$p" ] || X86_PROF=1 t prof $p '{"PROF_WAIT":"1"}'
