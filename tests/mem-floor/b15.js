  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  const CMD = 'python3 -c "import json,re,os,hashlib,decimal,email,http.client,unittest,csv,sqlite3; print(len(dir(unittest)), json.dumps([1,2]))" 2>&1 | tail -2; git --version; D=$(dirname $(python3 -c "import os; print(os.__file__)")); find $D /py -type f 2>/dev/null | sort | wc -l; find $D /py -type f 2>/dev/null | sort | xargs cat | md5sum; ls -la /py/lib | md5sum; grep -i "disk_tars\|^files" /proc/walios-mem';
  for (const id of ['k', 'k2']) {
    await RIG.boot(id, { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run(id, 'true', 60000);
    await ph('boot-' + id, 2500);
    const t = Date.now(); const r = await RIG.run(id, CMD, 100000); await note(id + ' ' + (Date.now() - t) + ' ms: ' + r.out.trim().replace(/\n/g, ' | ') + ' ' + (r.err || '').slice(0, 200));
    await ph('ran-' + id, 3000);
    await RIG.terminate(id); await ph('gone-' + id, 3000);
  }
