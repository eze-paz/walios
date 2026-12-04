import shutil
import sys; src=sys.argv[1]; dst=sys.argv[2]
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p=dst+'/wali-worker.js'
s=open(p,'rb').read().decode()
a="    const recw = this.sharedMem ? null : takeRecycled(this.modKey);"
assert s.count(a)==1
# SPIKE: a fork child copies the parent over its memory; a reused worker's memory is dirty (and
# often grown), so the copy must clear it: 10 ms instead of 1.3. Forks take fresh spares; execs reuse.
s=s.replace(a,"    const recw = (this.sharedMem || (opts && opts.forkFrom)) ? null : takeRecycled(this.modKey);")
open(p,'wb').write(s.encode()); print('krc2')
