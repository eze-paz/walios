import time,sys,numpy as np
def b(f,r):
    m=1e9
    for _ in range(r): t=time.perf_counter(); f(); m=min(m,time.perf_counter()-t)
    return '%.0f'%(m*1e6)
r=np.random.default_rng(0); A=np.asfortranarray(r.random((300,300))); x=r.random(300); D=r.random((400,400)); S=D.astype('f'); s=S[:128,:128].copy(); n=int(sys.argv[1])
def gv():
    for _ in range(100): A@x
def g1():
    for _ in range(100): s@s
o=['numpy dgemv300 x100',b(gv,n),'dgemm400',b(lambda:D@D,n),'sgemm400',b(lambda:S@S,n),'sgemm128 x100',b(g1,n)]
if len(sys.argv)>2:
    import torch; torch.set_num_threads(1); T=torch.tensor(S); t=torch.tensor(s)
    def g2():
        for _ in range(100): t@t
    o+=['torch sgemm400',b(lambda:T@T,n),'sgemm128 x100',b(g2,n)]
print('us',*o)
