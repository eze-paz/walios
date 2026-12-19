# Linux's part of t-x11.sh
sh /sbin/penguin-autostart </dev/null >/dev/null 2>&1 &
( while nc -l -p 6099 </dev/null >/dev/null; do echo 6000 >/run/autostart; done ) &   # the page's request (in walios's kernel worker: kickCommand)
now() { cut -d' ' -f1 /proc/uptime; }
sleep 0.3
if [ "$FIRST" = guest ]; then a=$(now); r=$(xdpyinfo -display :0 2>&1 | grep -o 'dimensions: *[0-9x]* pixels'); echo "@x a program in Linux started X: [$r] $a to $(now) s"; fi
echo "$FIRST" | nc -l -p 6097 >/dev/null      # tells the page who went first
nc -l -p 6098 </dev/null >/dev/null          # the page has its picture
echo "@x after the page: $(xdpyinfo -display :0 2>&1 | grep -o 'dimensions: *[0-9x]* pixels')"
DISPLAY=:0 xeyes -geometry 200x150+100+100 >/tmp/xeyes.log 2>&1 &
nc -l -p 8099 </dev/null; echo "page is done"; for f in /tmp/walios-x11.log /tmp/xeyes.log; do grep -v inet6 $f | tail -12 | sed "s|^|@x $f: |"; done
