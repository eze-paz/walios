  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  const T = async (name, body) => { const t = Date.now(); const r = await RIG.run('k', 'i=0; while [ $i -lt 100 ]; do ' + body + '; i=$((i+1)); done; echo ok', 100000); await note(name + ' ' + (Date.now() - t) + ' ms ' + r.out.trim().slice(-20).replace(/\n/g, ' ') + (r.err || '').slice(0, 80)); };
  await T('warm', 'cat /etc/passwd >/dev/null');
  await T('cat', 'cat /etc/passwd >/dev/null');
  await T('grep', 'grep -c root /etc/passwd >/dev/null');
  await T('ls', 'ls / >/dev/null');
  await T('head', 'head -1 /etc/passwd >/dev/null');
  await T('sed', 'sed -n 1p /etc/passwd >/dev/null');
  await T('mkdir', 'mkdir /tmp/x$i');
  await T('pipe', 'echo a$i | grep a | wc -l >/dev/null');
  await T('subsh', 'x=$(basename /a/b$i)');
  await ph('after', 2000);
  { const r2 = await RIG.run('k', 'grep dead_mems /proc/walios-mem', 60000); await note(r2.out.trim()); const ks = await RIG.kstats('k', 10000); await note('hyb ' + JSON.stringify((ks && ks.hyb) || {})); }
