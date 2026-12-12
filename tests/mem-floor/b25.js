  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  const st = async (n) => { const r = await RIG.run('k', 'grep "dead_mems\\|^spares\\|recycled" /proc/walios-mem', 60000); const ks = await RIG.kstats('k', 10000); await note(n + ' ' + r.out.trim().replace(/\n/g, ' | ') + ' hyb ' + JSON.stringify((ks && ks.hyb) || {})); };
  await ph('A', 0); await RIG.run('k', 'i=0; s=0; while [ $i -lt 200 ]; do s=$((s+$(sh -c "echo $i"))); i=$((i+1)); done; echo sum $s', 100000); await st('A');
  await ph('B', 0); await RIG.run('k', 'i=0; n=0; while [ $i -lt 60 ]; do n=$((n+$(echo a$i | grep a | wc -l))); i=$((i+1)); done; echo $n', 100000); await st('B');
  await ph('C', 0); await RIG.run('k', 'i=0; while [ $i -lt 150 ]; do cat /etc/passwd >/dev/null; ls / >/dev/null; i=$((i+1)); done', 100000); await st('C');
  await ph('z', 0);
