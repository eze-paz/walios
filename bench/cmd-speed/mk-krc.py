import shutil
import sys; src=sys.argv[1]; dst=sys.argv[2]
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p=dst+'/wali-worker.js'
s=open(p,'rb').read().decode()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt,(a[:80],s.count(a)); s=s.replace(a,b)
rep("if (m.t === 'exit') { st.exit = m.code; st.dl = m.dl; st.exitSelf = true; }",
    "if (m.t === 'exit') { st.exit = m.code; st.dl = m.dl; st.exitSelf = true; if (st._exw) st._exw(); }")
# SPIKE: the guest stores DONE, notifies, THEN posts 'exit': the waitAsync wake beats the message, so
# exitSelf was never set and no worker was ever recycled. Give the message a moment to land.
rep("    const code = st.exit !== null ? st.exit : (Atomics.load(i32, 3) | 0);",
    "    if (isMain && !exited && !st.exitSelf && Atomics.load(i32, 0) === KCTL.DONE) { const _x0 = performance.now(); await Promise.race([new Promise((r) => { st._exw = r; }), new Promise((r) => setTimeout(r, 30))]); tpAdd('exitMsgWait', performance.now() - _x0); }\n    const code = st.exit !== null ? st.exit : (Atomics.load(i32, 3) | 0);")
open(p,'wb').write(s.encode()); print('krc')
