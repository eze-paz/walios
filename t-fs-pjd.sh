# pjdfstest (the usual test of POSIX file behaviour) in the folders $DIRS, three test files at a time; a later boot goes on where this one stopped (fs-pjd.sh)
mkdir -p /m /disk /results; mount -t virtiofs home /m; [ -e /dev/vda ] && mount -t ext4 /dev/vda /disk; R=/m/pjd-results; mkdir -p $R
printf 'root:x:0:0::/root:/bin/sh\nnobody:x:65534:65534::/:/bin/sh\n' > /etc/passwd; printf 'root:x:0:\nnogroup:x:65534:\n' > /etc/group
tar xzf /root/pjd.tar.gz -C / ; cp /root/pjdfstest.wasm /pjdfstest/pjdfstest; chmod 755 /pjdfstest/pjdfstest; sed -i "s/openssl md5 | awk '{print \$NF}'/md5sum | awk '{print \$1}'/" /pjdfstest/misc.sh
# the same check with fewer processes (3 instead of 8): starting one costs more here than the file operation itself
cat >> /pjdfstest/misc.sh <<'X'
NL='
'
expect() { e="$1"; shift; r=$(${fstest} $* 2>/dev/null); r=${r##*$NL}; m=1; case "$e" in *[\(\[]*) echo "$r" | grep -Eq "^$e\$" && m=0;; *"|"*) case "|$e|" in *"|$r|"*) m=0;; esac;; "$r") m=0;; esac
  t=""; [ -n "$todomsg" ] && t=" # TODO $todomsg"; if [ $m = 0 ]; then echo "ok $ntest$t"; else echo "not ok $ntest$t - tried '$*', expected $e, got $r"; fi; todomsg=""; ntest=$((ntest+1)); }
X
cd /pjdfstest; ls */[0-9]*.t | grep -E "${TESTS:-.}" > /tests
export R DIRS LIMIT JOBS
# Scripts of their own, not functions: WebKit gives a program little stack, and every level of shell functions and loops takes some
cat > /one <<'X'   # folder, test file
late() { [ $(cut -d. -f1 /proc/uptime) -gt ${LIMIT:-85} ]; }
  f=$(echo $1$2 | tr / _); [ -e $R/$f ] && exit; t0=$(cut -d. -f1 /proc/uptime); w=$1/pjd.$f; mkdir -p $w; chmod 755 $w; (cd $w; timeout $((${LIMIT:-85} + 10 - $(cut -d. -f1 /proc/uptime))) sh /pjdfstest/$2 > /results/$f 2>/dev/null) || { [ $? = 143 ] && { echo "cut off after $(($(cut -d. -f1 /proc/uptime) - t0)) s: $1 $2"; exit; }; }; late && echo "$1 $2 took $(($(cut -d. -f1 /proc/uptime) - t0)) s"; n=$(sed -n 's/^1\.\.\([0-9]*\).*/\1/p' /results/$f | head -1)
  echo "$1 ${n:-0} $(grep -v TODO /results/$f | grep -c '^ok') $(grep -v TODO /results/$f | grep -c '^not ok') $(grep -c TODO /results/$f)" > $R/$f.new; grep '^not ok' /results/$f | grep -v TODO | head -8 | cut -c1-230 | sed "s|^|  $1 $2: |" >> $R/$f.new; mv $R/$f.new $R/$f; rm -rf $w
X
cat > /work <<'X'
late() { [ $(cut -d. -f1 /proc/uptime) -gt ${LIMIT:-85} ]; }
i=0; for d in $DIRS; do while read t; do i=$((i+1)); [ $((i % ${JOBS:-3})) = $1 ] || continue; late && exit; sh /one $d $t; done < /tests; done
X
for k in $(seq 0 $((${JOBS:-3} - 1))); do sh /work $k & done; wait
for d in $DIRS; do echo "# $d: $(cat $R/* | grep "^$d " | awk '{f++;p+=$2;o+=$3;n+=$4;t+=$5}END{printf "%d of '$(grep -c . /tests)' test files, %d checks planned, %d passed, %d failed, %d known as unclear", f,p,o,n,t}')"; done
[ -z "$(for d in $DIRS; do while read t; do [ -e $R/$(echo $d$t | tr / _) ] || echo $t; done < /tests; done)" ] && { for d in $DIRS; do echo "## failures in $d"; cat $R/* | grep "^  $d "; done; echo PJD-COMPLETE; }; umount /disk 2>/dev/null; sleep 0.3
