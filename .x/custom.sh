grep -m1 'model name' /proc/cpuinfo
sed -n "/^mkdir -p W; python3/,/^P$/p" .x/custom-who.sh > mk.sh; bash mk.sh; mkdir -p out/r
printf 'FROM python:3.13-slim\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libstdc++6 libc6-dbg binutils >/dev/null\n' > W/Dockerfile
docker build -q -t w W >/dev/null; N=$(readlink -f "$(which node)"); D="docker run --rm -v $PWD:/w -w /w -v $N:/usr/bin/node"; H="node --experimental-wasm-branch-hinting tests/host/host.js"
$D w sh -c 'objdump -d -j .text /usr/local/lib/libpython3.13.so.1.0 > /w/lp.s; objdump -d -j .text /lib64/ld-linux-x86-64.so.2 | grep -A12 "<__tls_get_addr@@GLIBC_2.3>:"'  | sed 's/^/out asm /'
echo "out sites $(grep -c __tls_get_addr lp.s)"; grep -B2 -A1 -m3 __tls_get_addr lp.s | sed 's/^/out asm /'; grep __tls_get_addr lp.s | sed 's/^ *[0-9a-f]*:\t//; s/\t.*call/ call/; s/[0-9a-f][0-9a-f] ff ff/../; s/call.*//' | cut -c1-12 | sort | uniq -c | sed 's/^/out form /' | head
for v in X=1 BLINK_D16=1; do WALI=1; $D -e WALI_JIT_STATS=1 -e WALIENV_$v w $H o/stat.wasm /usr/local/bin/python3 W/w_py.py 2>&1 | grep -aE "^T |walijit" | cut -c1-1200 | sed "s/^/out stat $v /"; done
for v in X=1 BLINK_D16=1 X=1 BLINK_D16=1; do rm -f out/r/*; $D -e WALIENV_$v -e WALIENV_MAPS=/w/out/r/py.e1.maps -e WALI_GPROF=/w/out/r/py.e1.txt w $H o/prof.wasm /usr/local/bin/python3 W/w_py.py 2>&1 | grep -a "^T" | sed "s/^/out $v /"; $D w python .x/who.py py | grep "emu work" | grep -E "TOTAL|LIBS|tls_get" | sed "s/^/out $v /"; done
# how often is it called? a breakpoint-free count: perf uprobes on the image's ld.so
M=$(docker inspect w -f '{{.GraphDriver.Data.MergedDir}}' 2>/dev/null); C=$(docker create w); docker cp $C:/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 ld.so >/dev/null; docker cp $C:/usr/local lpy >/dev/null; docker cp $C:/usr/lib/x86_64-linux-gnu lib64x >/dev/null
sudo apt-get install -y -qq valgrind >/dev/null 2>&1; (sudo apt-get install -y -qq linux-tools-$(uname -r)) >/dev/null 2>&1
sudo perf probe -q -x $PWD/ld.so '__tls_get_addr' 2>&1 | tail -1; sudo perf stat -e 'probe_ld:*' -- ./ld.so --library-path lpy/lib:lib64x lpy/bin/python3.13 W/w_py.py 2>&1 | grep -E "probe|^T" | sed 's/^/out count /'
sudo chown -R $(id -u) out; rm -rf out/r
