// dumped modules: optimised compile, size of V8's serialized code, time to load it again; wire size gzipped
const fs=require('fs'),z=require('zlib'),d=process.argv[2]; let W=0,G=0,S=0,c=0,ds=0,cpu=0,n=0;
for(const f of fs.readdirSync(d)){ const b=fs.readFileSync(d+'/'+f); W+=b.length; G+=z.gzipSync(b).length; n++;
  let u=process.cpuUsage(),t=performance.now(); const m=new WebAssembly.Module(b); c+=performance.now()-t; u=process.cpuUsage(u); cpu+=(u.user+u.system)/1e3;
  try { const s=%SerializeWasmModule(m); S+=s.byteLength; t=performance.now(); const k=%DeserializeWasmModule(s,new Uint8Array(b)); ds+=performance.now()-t; if(!k) console.log('out deserialize gave nothing'); } catch(e){ console.log('out',String(e)); } }
console.log('out ser',process.argv[3],n,'modules; wasm MB',(W/1e6).toFixed(1),'gzip',(G/1e6).toFixed(1),'compile ms',c|0,'cpu ms',cpu|0,'serialized MB',(S/1e6).toFixed(1),'deserialize ms',ds|0);
