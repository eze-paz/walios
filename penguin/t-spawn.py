import subprocess, sys
for i in range(int(sys.argv[1])): subprocess.run(['/bin/true']); print('ok   spawn', i + 1, flush=True)
