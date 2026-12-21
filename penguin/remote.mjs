// Runs a test on the Mac mini instead of this PC: queue.mjs calls it first, so run-node.mjs and run-chrome.mjs need nothing special.
// Only changed files are copied (bin/ and host/ included, vendor/ not). Each run gets its own copy there, so editing here cannot disturb it.
// MACNAME=<name>: the Mac's copy is ~/penguin/wt/<name> instead of one named after this folder (two branches in one folder, or a copy somebody else uses). HERE=1 runs on this PC; WebKit does so by itself while nobody is logged in on the Mac's screen. PULL=a.json,b.txt brings files the run wrote back; TRACE=<file> comes back by itself.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
const SSH = 'C:/Windows/System32/OpenSSH/ssh.exe', TAR = 'C:/Windows/System32/tar.exe', OPT = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', 'macmini'], NODE = '$HOME/.local/node/bin/node';
const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function runRemote() {
  const root = process.cwd().replace(/\\/g, '/'), name = process.env.MACNAME || (path.basename(root) === 'penguin' ? path.basename(path.dirname(root)) + '-penguin' : path.basename(root)), man = process.env.MACNAME ? '.mac-sync.' + process.env.MACNAME + '.json' : '.mac-sync.json', id = name + '-' + process.pid + '-' + Date.now().toString(36);
  const lock = '.mac-sync.lock'; for (;;) { try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch { let p = 0; try { p = +fs.readFileSync(lock, 'utf8'); } catch { /* just released */ } if (p && !alive(p)) fs.rmSync(lock, { force: true }); await sleep(200); } }
  const unlock = () => fs.rmSync(lock, { force: true }); process.on('exit', () => { try { if (+fs.readFileSync(lock, 'utf8') === process.pid) unlock(); } catch { /* not ours */ } });
  let old = {}, first = false; try { old = JSON.parse(fs.readFileSync(man, 'utf8')); } catch { first = true;
    const r = spawnSync(SSH, [...OPT, 'cat ~/penguin/base.json 2>/dev/null || true'], { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error('Mac not reachable: ' + r.stderr.trim() + ' (HERE=1 runs on this PC)'); try { for (const [f, h] of Object.entries(JSON.parse(r.stdout))) old[f] = [0, 0, h]; } catch { /* no base yet */ } }
  const now = {}, send = []; const walk = (d) => { for (const e of fs.readdirSync(d || '.', { withFileTypes: true })) { const p = d ? d + '/' + e.name : e.name;
    if (/^(\.git|\.claude|vendor|tools|bin\/blk|node_modules)$/.test(p) || e.name === 'node_modules' || /\.log$|^\.mac-|^\.run-/.test(e.name)) continue;
    if (e.isDirectory()) { walk(p); continue; } const s = fs.statSync(p), o = old[p]; if (o && o[0] === s.mtimeMs && o[1] === s.size) { now[p] = o; continue; }
    const h = createHash('sha1').update(fs.readFileSync(p)).digest('hex'); now[p] = [s.mtimeMs, s.size, h]; if (!o || o[2] !== h) send.push(p); } }; walk('');
  const gone = Object.keys(old).filter((f) => !now[f]);
  // every variable that some file here reads is passed on
  const vars = new Set(['TIMING']); for (const f of fs.readdirSync('.')) if (/\.(mjs|cjs|js|sh|py)$/.test(f)) for (const m of fs.readFileSync(f, 'utf8').matchAll(/process\.env\.(\w+)/g)) vars.add(m[1]);
  const env = {}; for (const v of vars) if (process.env[v] !== undefined && !['HERE', 'WALIOS', 'PATH', 'HOME', 'TEMP'].includes(v)) env[v] = process.env[v];
  const job = '.run-' + id + '.json'; fs.writeFileSync(job, JSON.stringify({ env, exec: process.execArgv, script: path.relative('.', process.argv[1]).replace(/\\/g, '/'), args: process.argv.slice(2), gone }));
  const tar = spawnSync(TAR, ['-czf', '-', '-T', '-'], { input: [job, ...(send.includes('run-remote.mjs') ? [] : ['run-remote.mjs']), ...send].join('\n') + '\n', maxBuffer: 1 << 30 }); fs.rmSync(job, { force: true }); if (tar.status !== 0) throw new Error('tar: ' + tar.stderr);
  if (send.length > 20) console.log('[mac] copying ' + send.length + ' files, ' + (tar.stdout.length / 1e6).toFixed(1) + ' MB');
  const D = '$HOME/penguin/wt/' + name, cmd = `mkdir -p $HOME/penguin/wt; [ -d ${D} ] ${first ? '&& rm -rf ' + D + '; ' : '|| '}${first ? '{ [ -d $HOME/penguin/base ] && cp -cR $HOME/penguin/base ' + D + '; }; ' : '{ echo "[mac] copy missing: delete .mac-sync.json and run again"; exit 9; }; '}mkdir -p ${D} && cd ${D} && head -c ${tar.stdout.length} | tar -xzf - && exec ${NODE} run-remote.mjs ${job}`;
  const p = spawn(SSH, [...OPT, cmd], { stdio: ['pipe', 'pipe', 'inherit'] }); p.stdin.on('error', () => {}); p.stdin.write(tar.stdout); let head = '', synced = false;
  p.stdout.on('data', (b) => { if (synced) return process.stdout.write(b); head += b.toString(); const i = head.indexOf('[mac] synced\n'); if (i < 0) return; synced = true; fs.writeFileSync(man, JSON.stringify(now)); unlock(); process.stdout.write(head.slice(0, i) + head.slice(i + 13)); });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { p.kill(); process.exit(130); });
  const code = await new Promise((r) => p.on('close', r)); if (!synced) process.stdout.write(head);
  const pull = [...(process.env.PULL || '').split(','), process.argv[1].includes('run-') && process.env.TRACE && /\./.test(process.env.TRACE) ? process.env.TRACE : ''].filter(Boolean);
  for (const f of pull) { const r = spawnSync(SSH, [...OPT, `cat ~/penguin/out/${id}/${path.basename(f)}`], { maxBuffer: 1 << 30 }); if (r.status === 0) fs.writeFileSync(f, r.stdout); else console.log('[mac] no file ' + f); }
  if (pull.length) spawnSync(SSH, [...OPT, 'rm -rf ~/penguin/out/' + id]);
  return code ?? 1;
}
