# Alpine's x86-64 Chromium under walios's Blink (blink.wasm) in Penguin. Run (in penguin/):
#   node browser/fetch.mjs penguin-blink-N; NEEDED=1 KEEP=chromium-common,font-dejavu,icu-data-full node browser/apk-x86.mjs bin/x86/chromium.tar.gz chromium
#   FILES=bin/browser/blink.wasm=usr/libexec/blink,bin/x86/chromium.tar.gz=opt/x86_64 node run-node.mjs "$(cat browser/t-chromium.sh)" 4 110
# STEP=version only asks for the version. PAGE=blank (about:blank), simple (default: a script writes its result) or heavy
# (3,000 table rows built by script, 200 CSS rules, JSON, a regexp, sorting, primes below 30,000). BLINKFLAGS='-L /tmp/blink.log' keeps Blink's log.
chmod +x /usr/libexec/blink
X="env CHROME_HEADLESS=1 BLINK_OVERLAYS=/opt/x86_64:/ /usr/libexec/blink ${BLINKFLAGS:-}"
C=/opt/x86_64/usr/lib/chromium/chromium
mkdir -p /tmp/home; export HOME=/tmp/home
s() { cut -d' ' -f1 /proc/uptime; }
t0=$(s); $X $C --version 2>&1 | tail -5; echo "version: $(s) - $t0 s"
[ "${STEP:-}" = version ] && exit 0
cat > /tmp/t.html <<'H'
<html><body><p id=a>static</p><script>
let s = 0; for (let i = 0; i < 100000; i++) s += i;
document.getElementById('a').textContent = 'js ran: ' + s + ' ' + navigator.userAgent.split(' ').pop();
</script></body></html>
H
cat > /tmp/heavy.html <<'H'
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>heavy</title>
<style id="css"></style></head>
<body><h1 id="h">heavy</h1><p id="r">not run</p><table id="t"></table>
<script>
const t0 = performance.now();
let css = '';
for (let i = 0; i < 200; i++) css += `.c${i} { color: rgb(${i}, ${255 - i}, 128); padding: ${i % 7}px; border-bottom: 1px solid #${(i * 4321 % 4096).toString(16).padStart(3, '0')}; }\n`;
document.getElementById('css').textContent = css;
const rows = [];
for (let i = 0; i < 3000; i++) rows.push({ id: i, name: 'item ' + ((i * 7919) % 3000), v: Math.sin(i) * 1000 });
rows.sort((a, b) => a.v - b.v);
const tb = document.getElementById('t');
const frag = document.createDocumentFragment();
for (const r of rows) {
  const tr = document.createElement('tr');
  tr.className = 'c' + (r.id % 200);
  tr.innerHTML = `<td>${r.id}</td><td>${r.name}</td><td>${r.v.toFixed(2)}</td>`;
  frag.appendChild(tr);
}
tb.appendChild(frag);
const json = JSON.stringify(rows);
const back = JSON.parse(json);
const m = json.match(/"name":"item \d+5"/g).length;
let primes = 0;
for (let n = 2; n < 30000; n++) { let p = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) { p = false; break; } if (p) primes++; }
const h = document.body.getBoundingClientRect().height;
document.getElementById('r').textContent =
  `rows ${tb.rows.length} json ${json.length} back ${back.length} match ${m} primes ${primes} layout ${h > 1000} ms ${Math.round(performance.now() - t0)}`;
</script></body></html>
H
case "${PAGE:-simple}" in blank) U=about:blank ;; heavy) U=file:///tmp/heavy.html ;; *) U=file:///tmp/t.html ;; esac
t0=$(s); rm -f /tmp/out /tmp/dom; (while sleep 0.5; do grep -q "</html>" /tmp/out 2>/dev/null && { s > /tmp/dom; break; }; done) &
$X $C --headless --no-sandbox --no-zygote --single-process --disable-gpu --disable-software-rasterizer --js-flags="${JSFLAGS:---jitless --no-freeze-flags-after-init}" \
  --disable-dev-shm-usage --no-first-run --disable-crash-reporter --disable-breakpad --disable-crashpad-for-testing --disable-audio-output --mute-audio --disable-features=Vulkan --user-data-dir=/tmp/home/c --enable-logging=stderr --v=0 --dump-dom $U > /tmp/out 2>&1; rc=$?; grep -vE '^[0-9a-f]{12}-[0-9a-f]{12} ' /tmp/out | grep -v '^$' | tail -40
echo "dump-dom $U: exit $rc, $(s) - $t0 s, DOM printed at $(cat /tmp/dom 2>/dev/null) s"; grep -oE 'js ran: [^<]*|rows [^<]*' /tmp/out
