# JavaScriptCore's shell in Penguin. Run (in penguin/):
#   FILES=bin/browser/jsc.wasm=usr/bin/jsc node run-node.mjs "$(cat browser/t-jsc.sh)" 2 100
cat > /tmp/t.js <<'JS'
let t0 = Date.now(), s = 0; for (let i = 0; i < 1e6; i++) s += i;
print('ok   loop ' + s + ' in ' + (Date.now() - t0) + ' ms');
print('ok   ' + [3, 1, 2].sort().join(',') + ' ' + JSON.stringify({ a: [1, 'x'] }) + ' ' + new Intl.NumberFormat('de-DE').format(1234567.5));
class A { #x = 1; get x() { return this.#x; } } print('ok   class ' + new A().x + ' ' + typeof Promise + ' ' + typeof WeakRef);
let a = []; for (let i = 0; i < 200000; i++) a.push({ i, s: 'v' + i }); gc();
let bad = 0; for (let i = 0; i < a.length; i++) if (a[i].s !== 'v' + i) bad++; print((bad ? 'FAIL ' : 'ok   ') + 'gc, ' + bad + ' objects wrong');
let r = []; Promise.resolve(1).then((v) => r.push(v)); drainMicrotasks(); print((r[0] === 1 ? 'ok   ' : 'FAIL ') + 'promise');
print('ok   regexp ' + 'a1b22c333'.replace(/\d+/g, (m) => m.length));
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } t0 = Date.now(); print('ok   fib(25)=' + fib(25) + ' in ' + (Date.now() - t0) + ' ms');
JS
cd /tmp && time jsc t.js; echo "exit $?"
jsc -e 'print("ok   -e " + (6 * 7))'
echo __DONE__
