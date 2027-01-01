# the experiment's changes to the test rig
def ed(p,subs):
    s=open(p,encoding='utf8').read()
    for a,b in subs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
ed('tests/x86/run.mjs',[
 ("browser = await chromium.launchPersistentContext(dir, { headless: true });","browser = await chromium.launchPersistentContext(dir, { headless: true, args: process.env.X86_PROF ? ['--remote-debugging-port=9333'] : [] });"),
 ("    let r;\n    try {","    let r, pr; if (process.env.X86_PROF) { const P = await import('../../.x/prof.mjs'); pr = await P.start(9333); pr.rep = P.report; }\n    try {"),
 ("    used++;\n","    used++; if (pr) pr.rep(await pr.stop(), c.t);\n    for (const l of (r.out || '').split('\\n')) if (/^T /.test(l)) console.log('vtime', process.env.X86_TAG || '', c.t, l);\n"),
])
ed('tests/x86/real/plan.mjs',[("  if (n1.rc !== 0) {","  for (const n of [n1, n2]) for (const l of n.err.split('\\n')) if (/^T /.test(l)) console.log('vtime native', c.id, l);\n  if (n1.rc !== 0) {")])
W={
'torch':('torch --index-url https://download.pytorch.org/whl/cpu','import torch; torch.manual_seed(0); torch.set_num_threads(1)',
 'x=torch.randn(512,64); y=(x[:,:1]>0).float(); m=torch.nn.Sequential(torch.nn.Linear(64,128),torch.nn.ReLU(),torch.nn.Linear(128,1)); o=torch.optim.Adam(m.parameters(),1e-2)\nfor _ in range(300):\n  o.zero_grad(); l=((m(x)-y)**2).mean(); l.backward(); o.step()\na=torch.randn(400,400)\nfor _ in range(10): a=(a@a)/400\nprint(l.item()<0.05)'),
'sklearn':('scikit-learn','import numpy as np\nfrom sklearn.ensemble import RandomForestClassifier as R; from sklearn.cluster import KMeans; from sklearn.linear_model import LogisticRegression as L',
 'r=np.random.default_rng(0); X=r.normal(size=(3000,20)); y=(X[:,0]+X[:,1]>0)*1\nprint(R(20,random_state=0).fit(X,y).score(X,y)>.9, L().fit(X,y).score(X,y)>.9, KMeans(5,n_init=3,random_state=0).fit(X).labels_.shape)'),
'pandas':('pandas','import numpy as np, pandas as pd, io',
 'n=150000; r=np.random.default_rng(0); d=pd.DataFrame({"k":r.integers(0,500,n),"v":r.random(n),"s":r.integers(0,99,n).astype(str)})\ng=d.groupby("k").v.agg(["sum","mean","std"]); m=d.merge(g,left_on="k",right_index=True).sort_values("v"); t=m.head(40000).to_csv(index=False); e=pd.read_csv(io.StringIO(t)); q=d.s.str.len().sum(); print(len(g),len(m),len(e),int(q))'),
'scipy':('scipy','import numpy as np; from scipy import optimize,integrate,sparse,fft,linalg,stats; import scipy.sparse.linalg as sl',
 'r=np.random.default_rng(0); A=r.normal(size=(300,300)); w=linalg.eigvalsh(A@A.T); o=optimize.minimize(optimize.rosen,np.zeros(12)); f=sum(abs(fft.fft(r.normal(size=65536))).sum() for _ in range(20)); S=sparse.random(3000,3000,.002,random_state=0)+sparse.eye(3000)*9; x=sl.spsolve(S.tocsc(),np.ones(3000)); s=integrate.solve_ivp(lambda t,y:[y[1],-y[0]],[0,60],[0,1],rtol=1e-8); print(len(w),o.success,len(x),s.success,f>0)'),
'py':('pip','import json,re,collections',open('.x/l.py').read().replace('import json, re, collections\n','')),
}
add=''
for k,(pk,imp,work) in W.items():
    # the last sleep: the process's worker must outlive the profiler's next turn
    code='import time,sys,os; t0=time.time()\n'+imp+'\nt1=time.time()\n'+work+'\nt2=time.time(); print("T import %.2f work %.2f cpu %.2f"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get("PROF_WAIT"): time.sleep(5)'
    import json as J
    add+="  py('w-%s', %s, %s),\n"%(k,J.dumps(pk),J.dumps(code))
ed('tests/x86/real/list.mjs',[("  // ---- Python wheels ----\n","  // ---- Python wheels ----\n"+add)])
