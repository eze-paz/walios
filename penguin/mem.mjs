import fs from 'node:fs'; const {read_wasm_memories} = await import('./vendor/low/static/' + fs.readdirSync(new URL('vendor/low/static', import.meta.url))[0] + '/dist/wasm_binary.js');
for(const f of process.argv.slice(2))console.log(f,JSON.stringify(read_wasm_memories(fs.readFileSync(f)),(k,v)=>typeof v==='bigint'?Number(v):v));
