  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  const T = async (name, cmd) => { const t = Date.now(); const r = await RIG.run('k', cmd, 100000); await note(name + ' ' + (Date.now() - t) + ' ms ' + r.out.trim().slice(-120).replace(/\n/g, ' | ')); };
  const PY = 'python3 -c "s=0\nfor i in range(3000000): s+=i*i%7\nprint(s)"';
  await T('py1', PY); await T('git1', 'git --version'); await T('py2', PY); await T('git2', 'git --version');
  await sl(1000);
  await T('py3', PY); await T('py-pipe', PY + ' | cat'); await T('git-pipe', 'git --version | cat');
  await sl(14000); await ph('loaded', 4000);
  await T('stat', 'grep "modules\\|pristine" /proc/walios-mem');
