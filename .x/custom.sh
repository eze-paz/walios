grep -m1 'model name' /proc/cpuinfo
sed -n "/^mkdir -p W; python3/,/^P$/p" .x/custom-who.sh > mk.sh; bash mk.sh; mkdir -p out/r
printf 'FROM python:3.13-slim\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libstdc++6 libc6-dbg binutils >/dev/null\n' > W/Dockerfile
docker build -q -t w W >/dev/null; N=$(readlink -f "$(which node)"); D="docker run --rm -v $PWD:/w -w /w -v $N:/usr/bin/node"; H="node --experimental-wasm-branch-hinting tests/host/host.js"
gcc -O2 -fPIC -shared -ftls-model=global-dynamic -o libtl.so .x/tlib.c; gcc -O2 -fno-builtin -o tls .x/tls.c -L. -ltl -Wl,-rpath,/w
for v in X=1 BLINK_D16=1 BLINK_TLSCALL=1; do echo "out tls $v $($D -e WALIENV_BLINK_D16=1 -e WALIENV_$v w $H o/cpu.wasm ./tls 2>&1 | tail -1)"; done
for v in X=1 BLINK_TLSCALL=1 X=1 BLINK_TLSCALL=1; do rm -f out/r/*; $D -e WALIENV_$v -e WALIENV_MAPS=/w/out/r/py.e1.maps -e WALI_GPROF=/w/out/r/py.e1.txt w $H o/prof.wasm /usr/local/bin/python3 W/w_py.py 2>&1 | grep -a "^T" | sed "s/^/out $v /"; $D w python .x/who.py py | grep "emu work" | grep -E "TOTAL|LIBS|tls_get" | sed "s/^/out $v /"; done
sudo rm -rf out/r
