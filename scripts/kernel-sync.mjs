#!/usr/bin/env node
// kernel-sync.mjs — walios kernel/ is the single source of truth.
//   check            byte-compare kernel/ vs sandpie-server:walios and sandpie:walios (git blob SHAs)
//   push server      PUT every kernel/ file into eze-paz/sandpie-server walios/
//   push client      PUT the core kernel files into eze-paz/sandpie walios/ (leaves client dev extras alone)
// Needs GITHUB_TOKEN (repo contents read/write for both sandpie repos).
const TOKEN = process.env.GITHUB_TOKEN;
const CORE = new Set(['wali-worker.js','wali-proc-worker.js','walios-sync.js','wisp-worker.js','opfs-worker.js']);
const HDR = { Authorization: `Bearer ${TOKEN}`, 'User-Agent': 'walios-kernel-sync', Accept: 'application/vnd.github+json' };
const REPOS = { server: { repo: 'eze-paz/sandpie-server', dir: 'walios', files: null },
                client: { repo: 'eze-paz/sandpie', dir: 'walios', files: CORE } };
const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { ...HDR, ...(opt.headers || {}) } });
  if (!r.ok) throw new Error(`${r.status} ${url} ${await r.text()}`);
  return r.json();
};
const ghBlobSha = async (buf) => {
  const crypto = await import('crypto');
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest('hex');
};
const localFiles = async (sub = '') => {
  const fs = await import('fs'), path = await import('path');
  const dir = path.join('kernel', sub), out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await localFiles(rel)); else out.push(rel);
  }
  return out;
};
const remoteTree = async (repo, dir) => {
  const j = await api(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
  const map = {}; for (const t of j.tree) if (t.type === 'blob' && t.path.startsWith(dir + '/')) map[t.path.slice(dir.length + 1)] = t.sha; return map;
};
const mode = process.argv[2], target = process.argv[3];
if (!mode || (mode === 'push' && !target)) { console.error('usage: kernel-sync.mjs check | push server | push client'); process.exit(2); }
const fs = await import('fs');
const local = {}; for (const f of await localFiles()) local[f] = await ghBlobSha(fs.readFileSync(`kernel/${f}`));
console.log(`kernel/: ${Object.keys(local).length} files`);
if (mode === 'check') {
  let fail = 0;
  for (const [name, { repo, dir, files }] of Object.entries(REPOS)) {
    const remote = await remoteTree(repo, dir);
    for (const [f, sha] of Object.entries(local)) {
  if (f === 'README.md') continue;
      if (files && !files.has(f)) continue;
      if (remote[f] === sha) console.log(`  OK   ${name}/${f}`);
      else { console.log(`  DIFF ${name}/${f}  kernel=${sha.slice(0,10)} remote=${(remote[f] || 'missing').slice(0,10)}`); fail++; }
    }
    const extra = Object.keys(remote).filter(f => !local[f] && !f.includes('/'));
    if (extra.length && name === 'client') console.log(`  (client-only extras, ignored: ${extra.join(', ')})`);
  }
  console.log(fail ? `DRIFT: ${fail} file(s) differ` : 'ALL MATCH');
  process.exit(fail ? 1 : 0);
}
const { repo, dir, files } = REPOS[target];
for (const [f, sha] of Object.entries(local)) {
  if (f === 'README.md') continue;
  if (files && !files.has(f)) continue;
  const buf = fs.readFileSync(`kernel/${f}`);
  let existing = null; try { existing = (await api(`https://api.github.com/repos/${repo}/contents/${dir}/${f}`)).sha; } catch {}
  await api(`https://api.github.com/repos/${repo}/contents/${dir}/${f}`, { method: 'PUT', body: JSON.stringify({ message: `kernel-sync: ${f} from eze-paz/walios kernel/ (${sha.slice(0,10)})`, content: buf.toString('base64'), sha: existing }) });
  console.log(`  pushed ${target}/${f}`);
}
