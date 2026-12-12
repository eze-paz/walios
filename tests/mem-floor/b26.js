  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  for (const c of ['timeout 1 sh -c "while :; do :; done"; echo rc=$?; echo after | cat',
    'sleep 30 & p=$!; sleep 0.2; kill $p; wait $p; echo killed=$?; echo x | wc -c',
    'i=0; while [ $i -lt 40 ]; do (exit 3); r=$?; [ $r = 3 ] || echo BAD$r; sh -c "exit 7"; [ $? = 7 ] || echo BAD7; i=$((i+1)); done; echo loopok',
    'yes | head -3 | tr "\\n" " "; echo; seq 1 2000 | sort -rn | head -1; echo $(echo $(echo deep))',
    'cat /nonexistent; echo rc=$?; sh -c "kill -9 \\$\\$"; echo rc9=$?; printf abc | md5sum',
    'python3 -c "import os,subprocess; print(subprocess.run([\'sh\',\'-c\',\'echo sub; exit 4\']).returncode)"; git --version | cat',
    'i=0; while [ $i -lt 30 ]; do echo line$i | grep -c line | tr -d "\\n"; i=$((i+1)); done; echo; grep "dead_mems" /proc/walios-mem | cut -c1-60']) {
    const t = Date.now(); const r = await RIG.run('k', c, 60000); await note((Date.now() - t) + ' ms: ' + r.out.trim().replace(/\n/g, ' | ').slice(0, 200) + ' ## ' + (r.err || '').replace(/\[host\] OPFS lazily mounted at \/root\n?/g, '').replace(/\n/g, ' | ').slice(0, 160)); }
