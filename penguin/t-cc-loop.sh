# Reproducer for clang / llvm-strip "null function" (pg-two-bugs): node -r ./pw-159.cjs t-shrun.mjs "N=300; $(cat t-cc-loop.sh)"
# N times: clang-22 compiles a small file, then the strip wrapper strips a copy; prints each failure and ok=/bad= counts.
cd /tmp && printf 'static int f(int x){return x*3;}\nint main(int c, char **v){return f(c);}\n' > a.c
ok=0; bad=0; i=0; s=$(date +%s)
while [ $i -lt ${N:-30} ]; do i=$((i+1))
  if ! clang-22 -c /tmp/a.c -o /tmp/a.o 2>/tmp/err; then bad=$((bad+1)); echo "run $i: clang $(tail -1 /tmp/err)"; continue; fi
  cp /tmp/a.o /tmp/b.o
  if ! strip /tmp/b.o 2>/tmp/err; then bad=$((bad+1)); echo "run $i: strip $(tail -1 /tmp/err)"; continue; fi
  ok=$((ok+1))
done
echo "ok=$ok bad=$bad in $(( $(date +%s) - s )) s"; [ $bad = 0 ]
