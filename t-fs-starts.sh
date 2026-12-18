# How many programs can one page start? BLOCKS=4095 BROWSER=webkit node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-fs-starts.sh)" 4
# Files only in memory. $MANY: a pipe in a $( ) as in shell tests (3 processes a time), else one plain program a time.
i=0; bad=0; first=; while [ $i -lt ${N:-6000} ] && [ $(cut -d. -f1 /proc/uptime) -lt 80 ]; do i=$((i+1)); if [ -n "$MANY" ]; then r=$(echo a | sed s/a/b/); else r=$(/bin/busybox echo b); fi; [ "$r" = b ] || { bad=$((bad+1)); first=${first:-$i}; [ $bad -ge 20 ] && break; }; done 2>/tmp/err
echo "# $i starts, $bad failed, the first at number ${first:-none}, $(cut -d' ' -f1 /proc/uptime) s; $(sort /tmp/err | uniq -c | head -3 | tr '\n' ';')"
