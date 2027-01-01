import fs from 'fs'; const x=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(process.argv[2]))).exports; x.init();
const b=(f,n,r)=>{let m=1e9;for(let i=0;i<r;i++){const t=performance.now();f(n);m=Math.min(m,performance.now()-t);}return (m*1e3).toFixed(0)};
const many=(f,k)=>(n)=>{for(let i=0;i<k;i++)f(n)};
console.log('out kern own-wasm us: dgemv300 x100',b(many(x.dgemv,100),300,300),'dgemm400',b(x.dgemm,400,60),'sgemm400',b(x.sgemm,400,60),'sgemm128x64~128 x100',b(many(x.sgemm,100),128,60),'#',x.res());
