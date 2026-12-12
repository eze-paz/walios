  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  const CMD = 'echo a | grep a | wc -l; x=$(sh -c "echo sub"); echo $x; git --version; python3 -c "print(6*7)"; ls / | head -3';
  for (const id of ['k', 'k2']) {
    await RIG.boot(id, { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run(id, 'true', 60000);
    await ph('boot-' + id, 3000);
    await ph('run-' + id, 0);
    const t = Date.now(); const r = await RIG.run(id, CMD, 100000); await note(id + ' ' + (Date.now() - t) + ' ms: ' + r.out.trim().replace(/\n/g, ' | ') + ' ' + (r.err || '').slice(0, 200));
    await ph('ran-' + id, id === 'k' ? 24000 : 6000);
    { const r2 = await RIG.run(id, 'cat /proc/walios-mem', 60000); await note(r2.out.trim().split(String.fromCharCode(10)).filter((x) => /disk_tars|^files|modules /.test(x)).join(' | ')); }
    await RIG.terminate(id); await ph('gone-' + id, 5000);
  }
