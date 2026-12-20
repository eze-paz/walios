# /tmp against /root for small writes (pg-two-bugs): KIND=terminal TIMING=1 node -r ./pw-159.cjs t-shrun.mjs "$(cat t-tmpwrite.sh)"
# awk writes 50,000 lines (294,450 bytes), one write() each, into /tmp and into /root (the disk image), taking turns 3 times; also appending
# to a file that is already larger than 256 KB. Prints each time in seconds and checks that both copies hold the same bytes.
seq 1 50000 > /tmp/in
t() { b=$(cat /proc/uptime); eval "$2"; e=$(cat /proc/uptime); echo "$1 $(echo "$b $e" | awk '{printf "%.2f", $3-$1}') s"; }
for k in 1 2 3; do for d in /tmp /root; do
  t "$d new" "awk '{print \$1*2}' /tmp/in > $d/x"
  head -c 300000 /dev/zero > $d/y; t "$d append" "awk '{print \$1*2}' /tmp/in >> $d/y"
done; done
cmp /tmp/x /root/x && cmp /tmp/y /root/y && echo same-bytes $(wc -c < /tmp/x) $(wc -c < /tmp/y)
sync; cmp /tmp/x /root/x && echo same-after-sync; rm -f /tmp/x /tmp/y /root/x /root/y
