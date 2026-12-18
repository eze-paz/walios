t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
f() { if [ $1 -gt 0 ]; then (f $(($1-1))); else echo bottom; fi; }
g() { if [ $1 -gt 0 ]; then g $(($1-1)); else echo bottom; fi; }
h() { if [ $1 -gt 0 ]; then h $(($1-1)); else (echo bottom); fi; }
n=1; while [ $n -le 40 ] && [ "$(f $n)" = bottom ]; do n=$((n+1)); done; echo "INFO nested subshells: $((n-1)) deep"
n=8; while [ $n -le 20000 ] && [ "$(g $n)" = bottom ]; do n=$((n*5/4)); done; echo "INFO shell function calling itself: works at $((n*4/5)), not at $n"
n=2; while [ $n -le 5000 ] && [ "$(h $n)" = bottom ]; do n=$((n+n/4+1)); done; echo "INFO the same, then a subshell: not at $n"
sh -c 'g() { g; }; g'; s=$?; echo "INFO endless recursion: status $s"
t alive "$(echo yes)" yes
