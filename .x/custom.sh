# where the five programs' time goes, by guest function: natively (perf) and in Blink (host.js sampler)
grep -m1 'model name' /proc/cpuinfo
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 kernel.perf_event_max_sample_rate=20000 >/dev/null
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
mkdir -p W; python3 - <<'P'
s=open('.x/patch.py').read(); i=s.index('W={'); exec(s[i:s.index("\n}\n",i)+3])
for k,(pk,imp,work) in W.items():
    open('W/w_%s.py'%k,'w').write('import time,sys,os; t0=time.time()\n'+('import tempfile; tempfile.tempdir="/tmp"\n' if k=='torch' else '')+imp+'\nt1=time.time(); c1=time.process_time()\n'+work+'''
t2=time.time(); c2=time.process_time(); print("T import %.2f work %.2f cpu %.2f cpuimport %.2f"%(t1-t0,t2-t1,c2,c1),file=sys.stderr,flush=True)
if os.environ.get("MAPS"):
    import ctypes as C
    class I(C.Structure): _fields_=[("a",C.c_uint64),("n",C.c_char_p)]
    L=[]
    def f(p,s,d): L.append("%d %s"%(p[0].a,(p[0].n or b"").decode() or os.path.realpath(sys.executable))); return 0
    C.CDLL(None).dl_iterate_phdr(C.CFUNCTYPE(C.c_int,C.POINTER(I),C.c_size_t,C.c_void_p)(f),None)
    open(os.environ["MAPS"],"w").write("%r %r %r\\n"%(t0,t1,t2)+"\\n".join(L)); time.sleep(1.5)
''')
P
cat > W/Dockerfile <<'D'
FROM python:3.13-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libstdc++6 libc6-dbg binutils >/dev/null && pip install -q --no-cache-dir scikit-learn pandas scipy && pip install -q --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu
D
docker build -q -t w W >/dev/null; N=$(readlink -f "$(which node)")
D="docker run --rm -v $PWD:/w -w /w -e OPENBLAS_NUM_THREADS=1 -e OMP_NUM_THREADS=1 -v $N:/usr/bin/node"
H="node --experimental-wasm-branch-hinting tests/host/host.js"
mkdir -p out/r
# kernels: our own wasm, native, Blink as it is and saying Haswell
(sudo apt-get install -y -qq clang lld) >/dev/null 2>&1; clang --target=wasm32 -O3 -nostdlib -ffreestanding -msimd128 -mrelaxed-simd -Wl,--no-entry -Wl,--export=init -Wl,--export=res -Wl,--export=dgemv -Wl,--export=dgemm -Wl,--export=sgemm -o k.wasm .x/kern.c && node .x/kern.mjs k.wasm
gcc -O2 -fPIC -shared -ftls-model=global-dynamic -o libtl.so .x/tlib.c; gcc -O2 -fno-builtin -o tls .x/tls.c -L. -ltl -Wl,-rpath,/w
$D w sh -c 'objdump -d --no-show-raw-insn /lib64/ld-linux-x86-64.so.2 | grep -A28 "<__tls_get_addr" | head -40' | sed 's/^/out asm /'
E1="-e WALIENV_OPENBLAS_NUM_THREADS=1 -e WALIENV_OMP_NUM_THREADS=1 -e WALIENV_MKL_NUM_THREADS=1"
echo "out kern native $($D w python .x/kern.py 40 t | tail -1)"; echo "out kern native-Haswell $($D -e OPENBLAS_CORETYPE=Haswell w python .x/kern.py 40 t | tail -1)"; echo "out kern native-Nehalem $($D -e OPENBLAS_CORETYPE=Nehalem w python .x/kern.py 40 | tail -1)"; echo "out tls native $($D w ./tls)"
for i in 1 2; do for v in "X=1" "BLINK_CPU=1"; do echo "out kern blink $v $($D $E1 -e WALIENV_$v w $H o/cpu.wasm /usr/local/bin/python3 .x/kern.py 12 t 2>&1 | grep -a '^us' | tail -1)"; done; echo "out tls blink $($D w $H o/cpu.wasm ./tls 2>&1 | tail -1)"; done
g() { $D $E1 -e WALIENV_$3 -e WALIENV_MAPS=/w/out/r/$1.e$2.maps -e WALI_GPROF=/w/out/r/$1.e$2.txt w $H o/prof.wasm /usr/local/bin/python3 W/w_$1.py 2>&1 | grep -a -v '^$' | tail -2 | sed "s/^/out $1 prof $3 /"; }
g torch 1 X=1
$D w python .x/who.py torch | grep " emu " | sed 's/^out/out westmere/'; rm -f out/r/*.e1.*
for p in torch scipy sklearn; do g $p 1 BLINK_CPU=1; done
$D w python .x/who.py torch scipy sklearn | grep " emu "| sed 's/^out/out haswell/'
sudo chown -R $(id -u) out; gzip -9 out/r/*.txt
