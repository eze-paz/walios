// The real-software list: things people use on Linux x86-64, unmodified, as their makers ship
// them (Docker images, wheels, npm packages, release binaries), nearly all for glibc. Each does
// a little real work and prints a result that does not depend on the CPU, the time or the
// machine. plan.mjs runs it natively for the expected output; ../run.mjs runs it in walios.
// A failure is fixed in Blink or the kernel, never by changing the program.
//   { id, from, run?: shell lines for the image, argv, env?, dockerfile?: instead of from/run }
import fs from 'node:fs';
const py = (id, pkgs, code, x = {}) => ({ id: 'py-' + id, from: 'python:3.13-slim', run: `pip install --no-cache-dir ${pkgs}`,
  argv: ['/usr/local/bin/python3', '-c', code], ...x });
const js = (id, pkgs, code) => ({ id: 'node-' + id, from: 'node:22-slim', run: `mkdir /t && cd /t && npm init -y >/dev/null && ${pkgs ? 'npm i --no-audit --no-fund ' + pkgs : 'true'}`,
  argv: ['/usr/local/bin/node', '-e', `process.chdir("/t");const require2=require("module").createRequire("/t/x.js");(async()=>{${code}})()`] });
const deb = (id, pkgs, argv, more = '') => ({ id, from: 'debian:13-slim', run: `apt-get update -qq && apt-get install -y -qq --no-install-recommends ${pkgs} >/dev/null${more ? ' && ' + more : ''}`, argv });
const rel = (id, url, unpack, argv, setup = 'true') => deb(id, 'curl ca-certificates xz-utils', argv,
  `mkdir -p /t && cd /t && curl -fsSL --retry 5 -o dl '${url}' && ${unpack} && rm -f dl && ${setup}`);
const sh = (s) => ['/bin/sh', '-c', s];
// our own small tests (../../blink/<id>.c), run in walios only when picked by name
const probe = (id, x = {}) => ({ ...deb(id, 'gcc libc6-dev', ['/t/a'], `mkdir /t && cat > /t/a.c <<'EOF_C'\n${fs.readFileSync(new URL(`../../blink/${id}.c`, import.meta.url), 'utf8')}\nEOF_C\ngcc -O1 -mno-red-zone -o /t/a /t/a.c`), probe: true, ...x });
const GH = 'https://github.com/';

export default [
  probe('sigfd'), probe('flagcall'), probe('sysvshm'), probe('splice'), probe('mremap'), probe('sigeintr'), probe('segtrap'), probe('scmeof'), probe('shmlive'), probe('shmops'), probe('tgkill'),
  probe('swap', { argv: ['/t/a', '300', '8'], env: { BLINK_SWAP_AT: '64' } }),   // as if a program could have 64 MB
  // ---- Python wheels ----
  py('w-torch', "torch --index-url https://download.pytorch.org/whl/cpu", "import time,sys,os; t0=time.time()\nimport torch; torch.manual_seed(0); torch.set_num_threads(1)\nt1=time.time()\nx=torch.randn(512,64); y=(x[:,:1]>0).float(); m=torch.nn.Sequential(torch.nn.Linear(64,128),torch.nn.ReLU(),torch.nn.Linear(128,1)); o=torch.optim.Adam(m.parameters(),1e-2)\nfor _ in range(300):\n  o.zero_grad(); l=((m(x)-y)**2).mean(); l.backward(); o.step()\na=torch.randn(400,400)\nfor _ in range(10): a=(a@a)/400\nprint(l.item()<0.05)\nt2=time.time(); print(\"T import %.2f work %.2f cpu %.2f\"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get(\"PROF_WAIT\"): time.sleep(5)"),
  py('w-sklearn', "scikit-learn", "import time,sys,os; t0=time.time()\nimport numpy as np\nfrom sklearn.ensemble import RandomForestClassifier as R; from sklearn.cluster import KMeans; from sklearn.linear_model import LogisticRegression as L\nt1=time.time()\nr=np.random.default_rng(0); X=r.normal(size=(3000,20)); y=(X[:,0]+X[:,1]>0)*1\nprint(R(20,random_state=0).fit(X,y).score(X,y)>.9, L().fit(X,y).score(X,y)>.9, KMeans(5,n_init=3,random_state=0).fit(X).labels_.shape)\nt2=time.time(); print(\"T import %.2f work %.2f cpu %.2f\"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get(\"PROF_WAIT\"): time.sleep(5)"),
  py('w-pandas', "pandas", "import time,sys,os; t0=time.time()\nimport numpy as np, pandas as pd, io\nt1=time.time()\nn=150000; r=np.random.default_rng(0); d=pd.DataFrame({\"k\":r.integers(0,500,n),\"v\":r.random(n),\"s\":r.integers(0,99,n).astype(str)})\ng=d.groupby(\"k\").v.agg([\"sum\",\"mean\",\"std\"]); m=d.merge(g,left_on=\"k\",right_index=True).sort_values(\"v\"); t=m.head(40000).to_csv(index=False); e=pd.read_csv(io.StringIO(t)); q=d.s.str.len().sum(); print(len(g),len(m),len(e),int(q))\nt2=time.time(); print(\"T import %.2f work %.2f cpu %.2f\"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get(\"PROF_WAIT\"): time.sleep(5)"),
  py('w-scipy', "scipy", "import time,sys,os; t0=time.time()\nimport numpy as np; from scipy import optimize,integrate,sparse,fft,linalg,stats; import scipy.sparse.linalg as sl\nt1=time.time()\nr=np.random.default_rng(0); A=r.normal(size=(300,300)); w=linalg.eigvalsh(A@A.T); o=optimize.minimize(optimize.rosen,np.zeros(12)); f=sum(abs(fft.fft(r.normal(size=65536))).sum() for _ in range(20)); S=sparse.random(3000,3000,.002,random_state=0)+sparse.eye(3000)*9; x=sl.spsolve(S.tocsc(),np.ones(3000)); s=integrate.solve_ivp(lambda t,y:[y[1],-y[0]],[0,60],[0,1],rtol=1e-8); print(len(w),o.success,len(x),s.success,f>0)\nt2=time.time(); print(\"T import %.2f work %.2f cpu %.2f\"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get(\"PROF_WAIT\"): time.sleep(5)"),
  py('w-py', "pip", "import time,sys,os; t0=time.time()\nimport json,re,collections\nt1=time.time()\nfor _ in range(12):\n    d = [{\"id\": i, \"name\": \"n%d\" % (i * 7 % 1000), \"v\": [i, i / 3, str(i)]} for i in range(6000)]\n    s = json.dumps(d); e = json.loads(s); c = collections.Counter(x[\"name\"] for x in e)\n    r = (len(s), len(re.findall(r'\"n(\\d+)\"', s)), sum(c.values()), sum(hash(k) & 1 for k in map(str, range(50000))) > 0, sorted(e, key=lambda x: x[\"name\"])[5][\"id\"])\nprint(r)\n\nt2=time.time(); print(\"T import %.2f work %.2f cpu %.2f\"%(t1-t0,t2-t1,time.process_time()),file=sys.stderr,flush=True)\nif os.environ.get(\"PROF_WAIT\"): time.sleep(5)"),
  py('plain', 'pip', 'import json,re,hashlib,sqlite3; c=sqlite3.connect(":memory:"); print(c.execute("select 6*7").fetchone(), hashlib.sha256(b"x").hexdigest()[:16], re.findall(r"\\d+", "a1b22"), json.dumps({"a":[1,2.5]}))'),
  py('numpy', 'numpy', 'import numpy as np; a=np.arange(3600.).reshape(60,60)%7; print((a@a.T).trace(), np.sort(a.ravel())[-3:], np.round(np.linalg.solve(np.eye(4)*3+1,[1,2,3,4]),6), np.round(abs(np.fft.fft(np.arange(8.))),6))'),
  py('pandas', 'pandas', 'import pandas as pd; d=pd.DataFrame({"k":list("abcab"),"v":[1,2,3,4,5]}); print(d.groupby("k").v.agg(["sum","mean"])); print(d.to_csv(index=False))'),
  py('scipy', 'scipy', 'from scipy import optimize,integrate,sparse; import numpy as np; print(round(optimize.brentq(lambda x:x**3-2,0,2),9), round(integrate.quad(np.sin,0,np.pi)[0],9), sparse.eye(5).tocsr().sum())'),
  py('sklearn', 'scikit-learn', 'from sklearn.datasets import load_iris; from sklearn.tree import DecisionTreeClassifier as T; X,y=load_iris(return_X_y=True); print(T(max_depth=3,random_state=0).fit(X,y).score(X,y))'),
  py('matplotlib', 'matplotlib', 'import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as p; p.plot([1,3,2]); p.savefig("/tmp/a.png"); from PIL import Image; print(Image.open("/tmp/a.png").size)', { env: { MPLCONFIGDIR: '/tmp' } }),
  py('polars', 'polars', 'import polars as pl; print(pl.DataFrame({"k":["a","b","a"],"v":[1,2,3]}).group_by("k").agg(pl.col("v").sum()).sort("k").rows())'),
  py('pyarrow', 'pyarrow', 'import pyarrow as pa, pyarrow.parquet as q, pyarrow.compute as c; q.write_table(pa.table({"a":[3,1,2]}),"/tmp/a.pq"); t=q.read_table("/tmp/a.pq"); print(t.to_pydict(), c.sum(t["a"]))'),
  py('duckdb', 'duckdb', 'import duckdb; print(duckdb.sql("select count(*), sum(i*2) from range(100000) t(i)").fetchall())'),
  py('pillow', 'pillow', 'from PIL import Image,ImageFilter; i=Image.linear_gradient("L").resize((64,64)).filter(ImageFilter.BLUR); i.save("/tmp/a.webp",lossless=True); print(Image.open("/tmp/a.webp").convert("L").getpixel((30,40)))'),
  py('opencv', 'opencv-python-headless', 'import cv2,numpy as np; a=np.zeros((80,80),np.uint8); cv2.circle(a,(40,40),20,255,-1); print(len(cv2.findContours(a,0,1)[0]), int(cv2.GaussianBlur(a,(5,5),0)[40,40]))'),
  py('cryptography', 'cryptography', 'from cryptography.hazmat.primitives.ciphers.aead import AESGCM as G; from cryptography.fernet import Fernet; print(G(b"k"*16).encrypt(b"n"*12,b"hello",None).hex()); k=Fernet(Fernet.generate_key()); print(k.decrypt(k.encrypt(b"ok")))'),
  py('pydantic', 'pydantic', 'from pydantic import BaseModel\nclass M(BaseModel):\n  a:int; b:list[float]\nprint(M(a="3",b=[1,"2.5"]).model_dump_json())'),
  py('orjson-lxml', 'orjson lxml', 'import orjson; from lxml import etree; print(orjson.dumps(orjson.loads(b"{\\"a\\":[1,2,{\\"b\\":null}]}")), etree.fromstring("<r><a x=\\"1\\">t</a></r>").xpath("string(//a/@x)"))'),
  py('tokenizers', 'tokenizers==0.21.0', 'from tokenizers import Tokenizer,models,pre_tokenizers as p; t=Tokenizer(models.WordLevel({"low":0,"lowest":1,"?":2},unk_token="?")); t.pre_tokenizer=p.Whitespace(); print(t.encode("lowest low, x").ids)', { env: { TOKENIZERS_PARALLELISM: 'false' } }),
  py('grpc-psycopg', 'grpcio psycopg[binary]', 'import grpc, psycopg; from psycopg import sql; print(grpc.StatusCode.OK.value, sql.SQL("select {}").format(sql.Literal(5)).as_string(None), psycopg.pq.__impl__)'),
  py('onnxruntime', 'onnxruntime', 'import onnxruntime as o; print(o.get_available_providers())'),
  py('torch', 'torch --index-url https://download.pytorch.org/whl/cpu', 'import torch; torch.manual_seed(0); a=torch.arange(6.).reshape(2,3).requires_grad_(); (a*a).sum().backward(); print(a.grad.tolist())', { env: { PYTHONWARNINGS: 'ignore' } }),
  py('ruff-uv', 'ruff uv', 'import subprocess as s; open("/tmp/a.py","w").write("import os\\nx=1\\n"); print(s.run(["/usr/local/bin/ruff","check","--no-cache","--output-format=concise","/tmp/a.py"],capture_output=True,text=True).stdout, s.run(["/usr/local/bin/uv","--version"],capture_output=True,text=True).stdout)'),
  // ---- node and its native modules, other JS engines ----
  js('plain', '', 'let s=0;for(let i=0;i<3e6;i++)s=(s*31+i)|0;console.log(s,require("crypto").createHash("sha256").update("x").digest("hex").slice(0,16),require("zlib").gzipSync("a".repeat(999)).length)'),
  js('sharp', 'sharp', 'const m=await require2("sharp")({create:{width:40,height:30,channels:3,background:"red"}}).resize(20).png().toBuffer({resolveWithObject:true});console.log(m.info.width,m.info.height)'),
  js('better-sqlite3', 'better-sqlite3', 'const d=new (require2("better-sqlite3"))(":memory:");console.log(d.prepare("select 6*7 as x").get())'),
  js('esbuild', 'esbuild', 'console.log(require2("esbuild").transformSync("let a:number = 1+2; export {a}",{loader:"ts",minify:true}).code)'),
  js('swc', '@swc/core', 'console.log(require2("@swc/core").transformSync("const f=(a:number)=>a??1",{jsc:{parser:{syntax:"typescript"},target:"es2015"}}).code)'),
  { id: 'bun', from: 'oven/bun:1-slim', argv: ['/usr/local/bin/bun', '-e', 'console.log([3,1,2].sort().join(), Bun.hash.crc32("x"))'] },
  { id: 'deno', from: 'denoland/deno:debian', argv: ['/usr/bin/deno', 'eval', 'console.log([3,1,2].sort().join(), Deno.build.arch)'], env: { DENO_NO_UPDATE_CHECK: '1' } },
  // ---- language runtimes and compilers ----
  { id: 'java', from: 'eclipse-temurin:21-jdk', run: `mkdir /t && printf 'import java.util.stream.*;public class H{public static void main(String[] a){System.out.println(IntStream.range(0,100000).filter(i->i%%7==0).asLongStream().sum()+" "+"x".repeat(3));}}' > /t/H.java && cd /t && javac H.java`, argv: ['/opt/java/openjdk/bin/java', '-cp', '/t', 'H'] },
  { id: 'dotnet', dockerfile: `FROM mcr.microsoft.com/dotnet/sdk:8.0 AS b
RUN dotnet new console -o /t/a >/dev/null && echo 'Console.WriteLine(Enumerable.Range(1,1000).Where(i=>i%7==0).Sum());' > /t/a/Program.cs && dotnet publish -c Release -o /t/out /t/a >/dev/null
FROM mcr.microsoft.com/dotnet/runtime:8.0
COPY --from=b /t/out /t/out`, argv: ['/usr/bin/dotnet', '/t/out/a.dll'] },
  { id: 'ruby', from: 'ruby:3.4-slim', argv: ['/usr/local/bin/ruby', '-rjson', '-rdigest', '-e', 'puts (1..1000).select{|i|i%7==0}.sum, JSON.dump({a: [1,nil]}), Digest::SHA256.hexdigest("x")[0,16]'] },
  { id: 'php', from: 'php:8.4-cli', argv: ['/usr/local/bin/php', '-r', 'echo array_sum(range(1,1000)), " ", json_encode(["a"=>[1,null]]), " ", hash("sha256","x"), "\\n";'] },
  { id: 'r', from: 'r-base:4.4.2', argv: ['/usr/bin/Rscript', '-e', 'print(coef(lm(mpg~wt,mtcars))); print(sum(1:1000))'] },
  { id: 'julia', from: 'julia:1.11', argv: ['/usr/local/julia/bin/julia', '--startup-file=no', '-e', 'println(sum(i for i in 1:1000 if i%7==0), " ", round(sqrt(2.0),digits=6))'] },
  { id: 'erlang', from: 'erlang:27-slim', argv: ['/usr/local/bin/erl', '-noshell', '-eval', 'io:format("~p~n",[lists:sum(lists:seq(1,1000))]), halt().'] },
  { id: 'go-build', from: 'golang:1.23-alpine', run: `mkdir /t && cd /t && printf 'package main\\nimport "fmt"\\nfunc main(){s:=0;for i:=0;i<1000;i++{s+=i};fmt.Println(s)}\\n' > a.go`, argv: ['/usr/local/go/bin/go', 'run', '/t/a.go'], env: { GOFLAGS: '-mod=mod', GOCACHE: '/tmp/gc', CGO_ENABLED: '0' } },
  { id: 'rustc', from: 'rust:1.83-slim', run: `mkdir /t && echo 'fn main(){println!("{}",(1..=1000u64).filter(|i|i%7==0).sum::<u64>())}' > /t/a.rs`, argv: sh('cd /tmp && rustc -O /t/a.rs && ./a'), env: { RUSTUP_HOME: '/usr/local/rustup', CARGO_HOME: '/usr/local/cargo', PATH: '/usr/local/cargo/bin:/usr/bin:/bin' } },
  deb('gcc', 'gcc libc6-dev', sh('cd /tmp && gcc -O2 /t/a.c -o a -lm && ./a'), `mkdir /t && printf '#include <stdio.h>\\n#include <math.h>\\nint main(){double s=0;for(int i=1;i<1000;i++)s+=sqrt(i);printf("%%.6f\\\\n",s);}\\n' > /t/a.c`),
  // ---- databases ----
  { id: 'postgres', from: 'postgres:17', run: 'mkdir /t && chown postgres /t && su postgres -c "/usr/lib/postgresql/17/bin/initdb -D /t/pg >/dev/null"', argv: sh('echo "select count(*), sum(i) from generate_series(1,1000) i" | setpriv --reuid=postgres --regid=postgres --clear-groups /usr/lib/postgresql/17/bin/postgres --single -D /t/pg postgres | grep -o "= .*"') },
  { id: 'redis', from: 'redis:7', argv: sh('redis-server --save "" --logfile /dev/null & for i in 1 2 3 4 5 6 7 8 9; do sleep 1; redis-cli ping 2>/dev/null | grep -q PONG && break; done; redis-cli set a 5; redis-cli incrby a 37; redis-cli shutdown nosave') },
  // ---- programs from a distribution and from release pages ----
  deb('ffmpeg', 'ffmpeg', ['/usr/bin/ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=5:duration=1', '-pix_fmt', 'rgb24', '-f', 'framecrc', '-']),
  deb('imagemagick', 'imagemagick', sh('convert -size 40x30 xc:red -resize 50% /tmp/a.png && identify -format "%wx%h %m\\n" /tmp/a.png')),
  deb('git', 'git', sh('cd /tmp && git init -q r && cd r && echo a > f && git add f && git -c user.name=t -c user.email=t@example.com commit -qm m && git rev-parse HEAD^{tree} && git status --short | wc -l')),
  rel('ripgrep', GH + 'BurntSushi/ripgrep/releases/download/14.1.1/ripgrep-14.1.1-x86_64-unknown-linux-musl.tar.gz', 'tar xzf dl --strip 1', ['/t/rg', '-c', 'root', '/etc/passwd']),
  rel('jq', GH + 'jqlang/jq/releases/download/jq-1.7.1/jq-linux-amd64', 'mv dl jq && chmod +x jq', ['/t/jq', '-n', '-c', '[range(5)]|map(.*2)|{a:add}']),
  rel('gh', GH + 'cli/cli/releases/download/v2.62.0/gh_2.62.0_linux_amd64.tar.gz', 'tar xzf dl --strip 1', ['/t/bin/gh', '--version']),
  rel('kubectl', 'https://dl.k8s.io/release/v1.31.0/bin/linux/amd64/kubectl', 'mv dl kubectl && chmod +x kubectl', ['/t/kubectl', 'create', 'configmap', 'a', '--from-literal=x=1', '--dry-run=client', '-o', 'yaml']),
  rel('hugo', GH + 'gohugoio/hugo/releases/download/v0.139.0/hugo_0.139.0_linux-amd64.tar.gz', 'tar xzf dl', ['/t/hugo', 'version']),
  rel('pandoc', GH + 'jgm/pandoc/releases/download/3.5/pandoc-3.5-linux-amd64.tar.gz', 'tar xzf dl --strip 1 && printf "# Hi\\n\\n*a* b\\n" > a.md', ['/t/bin/pandoc', '/t/a.md', '-t', 'html']),
  // ---- more memory than wasm32 can address ----
  deb('mem-5gb', 'gcc libc6-dev', ['/t/a'], `mkdir /t && printf '#include <stdio.h>\\n#include <stdlib.h>\\nint main(){size_t n=5ull<<30;char*p=malloc(n);if(!p){puts("no memory");return 1;}for(size_t i=0;i<n;i+=4096)p[i]=i>>12;long s=0;for(size_t i=0;i<n;i+=4096)s+=p[i];printf("%%ld\\\\n",s);}\\n' > /t/a.c && gcc -O1 /t/a.c -o /t/a`),
  py('numpy-3gb', 'numpy', 'import numpy as np; a=np.ones(400_000_000); a[::1000]=3; b=np.random.default_rng(1).integers(0,a.size,200000); print(a.sum(), a[b].sum())'),
];
