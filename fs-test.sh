# FAKE=- puts a stand-in for OPFS in memory behind it (one boot), for a browser that has none: FAKE=- sh fs-test.sh webkit 1
# sh fs-test.sh <chromium|firefox|webkit> [boots]: the file checks (t-fs.py) on browser storage, the page reloaded between boots
export BROWSER=$1 HOOK=./fs-hook.mjs BOOTS=${2:-2} STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000
[ -z "$BLOCKS" ] && unset BLOCKS
P=bin/python_cxx.wasm; [ -n "$BLOCKS" ] && P=bin/python.blk.wasm
export PKGS=walios-extras ONLY='site-packages/(_shims|[^/]*$)' FS="[{\"kind\":\"opfs\",\"tag\":\"home\",\"folder\":\"home\"${FAKE:+,\"before\":\"/t-fs-fake.js\"}}]" ROOTFILES=t-fs.py=root/fs.py
export WHEN="async (n) => { const top = await (await navigator.storage.getDirectory()).getDirectoryHandle('home'), d = await top.getDirectoryHandle('w'), rd = async (f) => (await (await d.getFileHandle(f)).getFile()).text(); let a; for (let i = 0; i < 100; i++) { try { a = [await rd('linux.txt'), await rd('both.txt')]; if (a[0] && a[1]) break; } catch {} await new Promise((r) => setTimeout(r, 100)); } for (const [f, s] of [['page.txt', 'from the page'], ['both.txt', 'the page wrote over it']]) { for (let i = 0; ; i++) try { const w = await (await d.getFileHandle(f, { create: true })).createWritable(); await w.write(s); await w.close(); break; } catch (e) { if (i > 50 || !/NoModificationAllowed|InvalidState/.test(e.name)) throw e; await new Promise((r) => setTimeout(r, 100)); } } return a; }"
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "PAGE=${FAKE:---page}; $(cat t-fs.sh)" 4
