mkdir -p /tmp/w/sub; echo old > /tmp/w/keep.txt
inotifywait -m /tmp/w /tmp/w/keep.txt > /tmp/iw.log 2>&1 &
I=$!
gio monitor /tmp/w > /tmp/mon-dir.log 2>&1 &
M1=$!
gio monitor -f /tmp/w/keep.txt > /tmp/mon-file.log 2>&1 &
M2=$!
sleep 4
echo hello > /tmp/w/a.txt; sleep 1
echo more >> /tmp/w/a.txt; sleep 1
mv /tmp/w/a.txt /tmp/w/b.txt; sleep 1
chmod 600 /tmp/w/b.txt; sleep 1
mkdir /tmp/w/newdir; sleep 1
rm /tmp/w/b.txt; sleep 1
echo changed > /tmp/w/keep.txt; sleep 1
rmdir /tmp/w/newdir; sleep 4
kill $I $M1 $M2
echo == inotifywait; cat /tmp/iw.log
echo == gio dir monitor; cat /tmp/mon-dir.log
echo == gio file monitor; cat /tmp/mon-file.log
