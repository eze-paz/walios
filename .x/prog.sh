# prog.sh [browser:]<case>: the program in Chromium, 144 and each variant in turns, req.json's rounds
P=${1#*:}; BR=${1%%:*}; [ "$BR" = "$1" ] && BR=chromium; export X86_BROWSER=$BR
grep -m1 'model name' /proc/cpuinfo; q() { node -p "const r=require('./.x/req.json');$1"; }
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps $BR) >/dev/null 2>&1 &
mkdir -p o dl/rt dl/kernel; bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)")
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/
node tests/x86/real/plan.mjs --only "$P" --out "$RUNNER_TEMP/real" | grep vtime; wait
export X86_FRESH=1 X86_MS=420000 X86_RAW=1
R="node tests/x86/run.mjs --cases $RUNNER_TEMP/real --rt dl/rt --kernel dl/kernel"
t() { cp o/$2.wasm dl/rt/blink.wasm; (while sleep 0.5; do ps -eo rss,args | awk '/type=renderer/&&!/awk/{r+=$1} END{print int(r/1024)}'; done >mem.txt) & S=$!; t1 "$@"; kill $S; echo "out $1 renderer max MB $(sort -n mem.txt | tail -1)"; }
t1() { X86_ENV="$3" X86_TAG=$1 $R > raw.txt 2>&1; grep -E "^vtime|^vprof|^coi.*[0-9]s" raw.txt | cut -c1-2500 | uniq; grep -qE "^coi.* (trap|fail|timeout|empty) " raw.txt && tail -c 14000 raw.txt | cut -c1-3000 | sed 's/^/@ /'; true; }
node -e "const r=require('./.x/req.json'),v=[{tag:'144',build:'144'},...(r.variants||[])];for(let i=0;i<(r.rounds||2);i++)for(const x of i%2?[...v].reverse():v)console.log([x.tag,x.build,JSON.stringify(x.env||{})].join('\t'))" > order
while IFS=$'\t' read -r a b c; do t "$a" "$b" "$c" </dev/null; done < order
p=$(q "r.profile||''"); [ -z "$p" ] || X86_PROF=1 t prof $p '{"PROF_WAIT":"1"}'
