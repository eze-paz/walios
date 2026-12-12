  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  const LOOP = 'i=0; while [ $i -lt 120 ]; do echo a$i | grep a | wc -l >/dev/null; cat /etc/passwd >/dev/null; x=$(basename /a/b$i); i=$((i+1)); done; echo ok';
  await RIG.run('k', 'i=0; while [ $i -lt 10 ]; do echo a$i | grep a | wc -l >/dev/null; i=$((i+1)); done', 60000);
  await ph('measure', 500);
  const t = Date.now(); const r = await RIG.run('k', LOOP, 100000); await note('loop ' + (Date.now() - t) + ' ms ' + r.out.trim().slice(-10));
