# pjdfstest (the usual test of POSIX file behaviour) in the folders $DIRS, four test files at a time; a later boot goes on where this one stopped (fs-pjd.sh)
mkdir -p /m /disk /results; mount -t virtiofs home /m; [ -e /dev/vda ] && mount -t ext4 /dev/vda /disk; R=/m/pjd-results; mkdir -p $R
printf 'root:x:0:0::/root:/bin/sh\nnobody:x:65534:65534::/:/bin/sh\n' > /etc/passwd; printf 'root:x:0:\nnogroup:x:65534:\n' > /etc/group
tar xzf /root/pjd.tar.gz -C / ; cp /root/pjdfstest.wasm /pjdfstest/pjdfstest; chmod 755 /pjdfstest/pjdfstest; sed -i "s/openssl md5 | awk '{print \$NF}'/md5sum | awk '{print \$1}'/" /pjdfstest/misc.sh
cd /pjdfstest; ls */[0-9]*.t > /tests; one() { # folder, test file
  f=$(echo $1$2 | tr / _); [ -e $R/$f ] && return; w=$1/pjd.$f; mkdir -p $w; chmod 755 $w; (cd $w; sh /pjdfstest/$2 > /results/$f 2>/dev/null); n=$(sed -n 's/^1\.\.\([0-9]*\).*/\1/p' /results/$f | head -1)
  echo "$1 ${n:-0} $(grep -v TODO /results/$f | grep -c '^ok') $(grep -v TODO /results/$f | grep -c '^not ok') $(grep -c TODO /results/$f)" > $R/$f.new; grep '^not ok' /results/$f | grep -v TODO | head -8 | cut -c1-230 | sed "s|^|  $1 $2: |" >> $R/$f.new; mv $R/$f.new $R/$f; rm -rf $w; }
late() { [ $(cut -d. -f1 /proc/uptime) -gt ${LIMIT:-85} ]; }
work() { i=0; for d in $DIRS; do while read t; do i=$((i+1)); [ $((i % 4)) = $1 ] || continue; late && return; one $d $t; done < /tests; done; }
for k in 0 1 2 3; do work $k & done; wait
for d in $DIRS; do echo "# $d: $(cat $R/* | grep "^$d " | awk '{f++;p+=$2;o+=$3;n+=$4;t+=$5}END{printf "%d of '$(grep -c . /tests)' test files, %d checks planned, %d passed, %d failed, %d known as unclear", f,p,o,n,t}')"; done
late || { for d in $DIRS; do echo "## failures in $d"; cat $R/* | grep "^  $d "; done; echo PJD-COMPLETE; }; umount /disk 2>/dev/null; sleep 0.3
