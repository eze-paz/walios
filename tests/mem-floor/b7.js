  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  await ph('boot1', 4000);
  await ph('loop', 0);
  { const t = Date.now(); const r = await RIG.run('k', 'i=0; s=0; while [ $i -lt 300 ]; do s=$((s+$(sh -c "echo $i"))); i=$((i+1)); done; echo sum $s; i=0; n=0; while [ $i -lt 60 ]; do n=$((n+$(echo a$i | grep a | wc -l))); i=$((i+1)); done; echo pipes $n', 100000); await note('loop ' + (Date.now() - t) + ' ms ' + r.out.trim().replace(/\n/g, ' ')); const ks = await RIG.kstats('k', 10000); await note('hyb ' + JSON.stringify((ks && ks.hyb) || ks)); }
  await stat(); await ph('afterloop', 3000);
  await ph('idle', 25000);
  await ph('idleend', 1500);
  await RIG.terminate('k'); await ph('gone', 5000);
