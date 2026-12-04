# KFSM = KST2 + a change journal of everything this kernel changes under the OPFS mount,
# readable at /proc/walios-changes ("<boot> <seq>" then "<seq>\t<rel path>" lines). SPIKE.
import shutil, sys
src=sys.argv[1] if len(sys.argv)>1 else 'C:/w/bench-ri/KST2'; dst=sys.argv[2] if len(sys.argv)>2 else 'C:/w/bench-ri/KFSM'
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p=dst+'/wali-worker.js'; s=open(p,'rb').read().decode()
def rep(a,b):
    global s
    assert s.count(a)==1,(a[:70],s.count(a)); s=s.replace(a,b)
rep("function initOpfs() {", r"""const JRN = { boot: Math.random().toString(36).slice(2, 10), seq: 0, list: [], ids: new Map() };
const JRN_MAX = 20000;
function jrnAdd(rel) { JRN.list.push([++JRN.seq, rel]); if (JRN.list.length > JRN_MAX) JRN.list.splice(0, JRN.list.length - JRN_MAX); }
const JRN_PATH_OPS = new Set([OFS.UNLINK, OFS.MKDIR, OFS.RMDIR, OFS.RENAME, OFS.RENAMEDIR, OFS.SYMLINK, OFS.LINK, OFS.SETMODE, OFS.SETMTIME, OFS.SETOWNER]);
function initOpfs() { const b = initOpfs0(); if (b && !b._jw) { const c = b.call; b._jw = true;
  b.call = (op, a0, a1, a2, bytes) => {
    let rel = null;
    if ((op === OFS.OPEN || JRN_PATH_OPS.has(op)) && bytes) rel = new TextDecoder().decode(bytes.subarray(0, op === OFS.OPEN ? a0 : bytes.length));
    if (JRN_PATH_OPS.has(op) && rel) for (const x of rel.split('\0')) if (x && !x.startsWith('/')) jrnAdd(x.replace(/^\/+/, ''));
    if ((op === OFS.WRITE || op === OFS.TRUNC) && JRN.ids.has(a0)) jrnAdd(JRN.ids.get(a0));
    const r = c(op, a0, a1, a2, bytes);
    if (op === OFS.OPEN && rel && r.res > 0) { rel = rel.replace(/^\/+/, ''); JRN.ids.set(r.res, rel); if (a1 & 1) jrnAdd(rel); }
    return r; }; }
  return b; }
function initOpfs0() {""")
rep("const PROC_FILES = ['cpuinfo',", "const PROC_FILES = ['walios-changes', 'cpuinfo',")
rep("function procGlobalText(name) {", r"function procGlobalText(name) { if (name === 'walios-changes') { let t = JRN.boot + ' ' + JRN.seq + ' ' + (JRN.list.length ? JRN.list[0][0] : JRN.seq + 1) + '\n'; for (const [q, r] of JRN.list) t += q + '\t' + r + '\n'; return t; }")
# v2: the query in the kernel. Latest change per path (Map keeps insertion order: delete+set),
# /proc/walios-fsmonitor/<token> answers the fsmonitor v2 hook output for the READER's cwd
# (the hook is `exec cat /proc/walios-fsmonitor/"$2"`).
rep("function jrnAdd(rel) {", r"""const JRN_LAST = new Map();   // rel -> seq of its latest change
function fsmText(S, tok) {
  const [b, q] = String(tok).split(':'), since = +q, cur = JRN.boot + ':' + JRN.seq + '\0';
  const oldest = JRN.list.length ? JRN.list[0][0] : JRN.seq + 1;
  if (b !== JRN.boot || !(since + 1 >= oldest)) return cur + '/\0';
  const cwd = ((S.cwd && S.cwd.p) || '/').replace(/\/+$/, '');
  if (!cwd.startsWith('/root/')) return cur + '/\0';
  const pre = cwd.slice(6) + '/'; let out = cur;
  for (const [rel, sq] of JRN_LAST) if (sq > since && rel.startsWith(pre)) { const r = rel.slice(pre.length); if (!r.startsWith('.git/')) out += r + '\0'; }
  return out;
}
function jrnAdd(rel) { JRN_LAST.delete(rel); JRN_LAST.set(rel, JRN.seq + 1);""")
rep("""  if (segs[1] === 'self' || segs[1] === 'thread-self') {
    const target = '/proc/' + S.pid;""", """  if (segs[1] === 'walios-fsmonitor' && segs.length === 3) return { kind: 'file', path: p, text: fsmText(S, segs[2]), uid: 0 };
  if (segs[1] === 'self' || segs[1] === 'thread-self') {
    const target = '/proc/' + S.pid;""")
open(p,'wb').write(s.encode()); print('kfsm')
