# sh hib/hosts.sh: host-hib/ (hibernation on, for run-chrome.mjs: HOSTDIR=host-hib) and host-stk/ (stacks of blocked tasks on the page's
# console, no hibernation: HOSTDIR=host-stk VERBOSE=1), copies of host/ made after node patch-host.mjs. HIBMS=<ms> for host-hib.
rm -rf host-hib host-stk; cp -r host host-hib; cp -r host host-stk
o=true; [ -n "$HIBMS" ] && o="{ ms: $HIBMS }"
{ echo "globalThis.PENGUIN_HIBERNATE ??= $o;"; cat host/dist/index.js; } > host-hib/dist/index.js
{ echo "globalThis.PENGUIN_HIBERNATE ??= { ms: 4000, stacks: 'log', keep: true };"; cat host/dist/index.js; } > host-stk/dist/index.js
cp hib.js host-stk/dist/hib.js
