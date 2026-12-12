  await load('/modules/walios-backend.js'); await load('/__rig.js'); while (!window.RIG) await sl(50);
  await RIG.boot('k', { opfs: true, wisp: true, base: '/k/K/' }); await RIG.run('k', 'true', 60000);
  for (const c of ['python3 -c "print(1)"', 'python3 -c "print(2)"', 'python3 -c "import subprocess; print(subprocess.run([\'sh\',\'-c\',\'exit 4\']).returncode)"', 'python3 -c "import subprocess; print(subprocess.run([\'sh\',\'-c\',\'exit 4\']).returncode)"', 'git --version', 'git --version | cat', 'python3 -c "print(3)" | cat']) {
    const t = Date.now(); const r = await RIG.run('k', c, 60000); await note((Date.now() - t) + ' ms: ' + r.out.trim().replace(/\n/g, ' | ').slice(0, 60)); }
