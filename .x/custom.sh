grep -m1 'model name' /proc/cpuinfo
sed 's/__thread int x/__thread int x=7/' .x/tlib.c > d.c; for k in 0 1 2 3; do gcc -O2 -fPIC -shared -DK=$k -o libd$k.so d.c; done; gcc -O2 -o tlsd .x/tlsd.c -lpthread -ldl
H="node --experimental-wasm-branch-hinting tests/host/host.js"; ldd --version | head -1 | sed 's/^/out /'
echo "out native $(./tlsd | tail -1)"; for v in BLINK_TLSCALL=0 BLINK_TLSCALL=1; do echo "out blink $v $(env WALIENV_$v timeout 200 $H o/on.wasm ./tlsd 2>&1 | tail -2 | tr '\n' ' ')"; done
