# where the five programs' time goes, by guest function: natively (perf) and in Blink (host.js sampler)
grep -m1 'model name' /proc/cpuinfo
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 kernel.perf_event_max_sample_rate=20000 >/dev/null
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
mkdir -p W; python3 - <<'P'
s=open('.x/patch.py').read(); i=s.index('W={'); exec(s[i:s.index("\n}\n",i)+3])
for k,(pk,imp,work) in W.items():
    open('W/w_%s.py'%k,'w').write('import time,sys,os; t0=time.time()\n'+imp+'\nt1=time.time(); c1=time.process_time()\n'+work+'''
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
for p in ${PROGS:-sklearn scipy pandas torch}; do
  $D w python W/w_$p.py >/dev/null 2>&1
  for i in 1 2 3; do echo "out $p native $($D w python W/w_$p.py 2>&1 | grep ^T)"; done
  for i in 1 2 3; do sudo perf record -q -a -k realtime -e cpu-clock -F 4000 -o /tmp/p.data -- $D -e MAPS=/w/out/r/$p.n$i.maps w python W/w_$p.py >/dev/null 2>&1
    sudo perf script -i /tmp/p.data -F comm,time,ip 2>/dev/null | awk '$1 ~ /^python/{sub(":","",$2); printf "%.2f %s\n",$2*1000,$3}' > out/r/$p.n$i.txt; done
  $D -e WALIENV_OPENBLAS_NUM_THREADS=1 -e WALIENV_OMP_NUM_THREADS=1 w $H o/144.wasm /usr/local/bin/python3 W/w_$p.py 2>&1 | grep -a -v '^$' | tail -2 | sed "s/^/out $p 144 /"
  $D -e WALIENV_OPENBLAS_NUM_THREADS=1 -e WALIENV_OMP_NUM_THREADS=1 -e WALIENV_MAPS=/w/out/r/$p.e1.maps -e WALI_GPROF=/w/out/r/$p.e1.txt w $H o/prof.wasm /usr/local/bin/python3 W/w_$p.py 2>&1 | grep -a -v '^$' | tail -2 | sed "s/^/out $p prof /"
done
$D w python .x/who.py ${PROGS:-sklearn scipy pandas torch} | tee out/who.txt
sudo chown -R $(id -u) out; gzip -9 out/r/*.txt
