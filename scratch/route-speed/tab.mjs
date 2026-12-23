import { readFileSync, readdirSync } from 'node:fs';
const by={};for(const f of readdirSync('scratch/route-speed').filter(f=>/^(wasm|native|parallel)-\d\.json$/.test(f))){const j=JSON.parse(readFileSync('scratch/route-speed/'+f));const e=f.split('-')[0];if((e==='wasm')!==j.wasm)console.log('ENGINE MISMATCH',f);for(const r of j.rows)((by[r.part+' / '+r.op]??={})[e]??=[]).push(r)}
const f=a=>(a?.map(r=>r.ms?.toFixed(1)??'ERR').join(',')??'-').padEnd(17);const m=a=>a.reduce((s,r)=>s+r.ms,0)/a.length;
console.log('op'.padEnd(42),'wasm'.padEnd(17),'native'.padEnd(17),'parallel'.padEnd(17),'n-x','p-x');
for(const[k,v]of Object.entries(by)){const w=String(v.wasm[0].check);console.log(k.padEnd(42),f(v.wasm),f(v.native),f(v.parallel),(m(v.wasm)/m(v.native)).toFixed(2),(m(v.wasm)/m(v.parallel)).toFixed(2),['native','parallel'].map(e=>String(v[e][0].check)===w?'same':'DIFF '+v[e][0].check+' <> '+w).join(' | '))}
