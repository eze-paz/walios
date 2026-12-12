  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await ph('page', 3000);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  await ph('boot1', 4000);
  { const r = await RIG.run('k', 'echo a | grep a | wc -l; (exit 3); echo $?; x=$(sh -c "echo sub"); echo $x; git --version; python3 -c "print(6*7)"; ls / | head -3', 100000); await note('smoke: ' + r.out.trim().replace(/\n/g, ' ') + ' ' + (r.err || '').slice(0, 200)); }
  await ph('ran', 4000);
  await stat(); await ph('idle', 3000);
  await ph('idleend', 1500);
  await RIG.terminate('k'); await ph('gone', 4000);
