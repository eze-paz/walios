import fs from 'node:fs'; import {read_wasm_memories} from './vendor/low/static/jz182cmb6mi0ghsyrz6dcl0s59c500d8/dist/wasm_binary.js';
for(const f of process.argv.slice(2))console.log(f,JSON.stringify(read_wasm_memories(fs.readFileSync(f)),(k,v)=>typeof v==='bigint'?Number(v):v));
