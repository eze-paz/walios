# diag: programs under node's host (tests/host/host.js), with their system calls
mkdir -p d; cd d; npm init -y >/dev/null; npm i --no-save @esbuild/linux-x64 >/dev/null 2>&1; ES=$(find . -path '*bin/esbuild' | head -1); ls -l $ES; H=../tests/host/host.js
readelf -lW $ES | head -30 | sed 's/^/out /'
B=$(ls -d ../o/*.wasm | head -1); echo "out $B"
for f in 0 1; do echo 'let a:number=1; export {a}' | WALIENV_BLINK_FLAT=$f timeout 120 node $H $B $ES --loader=ts >r$f.txt 2>&1; echo "out flat=$f rc=$?"; tail -c 600 r$f.txt | sed 's/^/out /'; done
echo 'let a:number=1; export {a}' | timeout 120 node $H $B -s $ES --loader=ts >s.txt 2>&1; wc -l s.txt | sed 's/^/out /'; grep -aE "mmap|munmap|mprotect|madvise|SIG|fault" s.txt | grep -v "PROT_NONE.*0xc0" | tail -60 | cut -c1-230 | sed 's/^/out /'
