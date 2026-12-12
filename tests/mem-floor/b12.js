  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  for (let n = 0; n < 3; n++) { const t = Date.now(); const r = await RIG.run('k', 'i=0; s=0; while [ $i -lt 150 ]; do s=$((s+$(sh -c "echo $i"))); i=$((i+1)); done; echo sum $s; i=0; n=0; while [ $i -lt 30 ]; do n=$((n+$(echo a$i | grep a | wc -l))); i=$((i+1)); done; echo pipes $n', 100000); await note('t ' + (Date.now() - t) + ' ms ' + r.out.trim().replace(/\n/g, ' ')); }
