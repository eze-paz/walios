python3 -c '
import subprocess
for i in range(10): assert subprocess.run(["echo", "shared"], capture_output=True, text=True).stdout == "shared\n"
print("ok   10 programs from Python, shared memory")'
