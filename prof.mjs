import fs from 'node:fs'; const g = {};
for (const l of fs.readFileSync('prof.log', 'utf8').split('\n')) { const m = l.match(/PROF (\w+) (.*)/); if (!m) continue; for (const x of m[2].match(/[a-z\->]+(?: inst)? [\d.-]+/g)) { const i = x.lastIndexOf(' '); ((g[m[1]] ||= {})[x.slice(0, i)] ||= []).push(+x.slice(i + 1)); } }
for (const k in g) { const o = {}; for (const f in g[k]) { const a = g[k][f].sort((x, y) => x - y); o[f] = a[a.length >> 1]; } console.log(k, 'n=' + Object.values(g[k])[0].length, 'median ms', JSON.stringify(o)); }
