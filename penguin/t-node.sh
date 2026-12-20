# t-node.sh: walios's node on Penguin (node's JavaScript in walios's node-proc-worker.js, its calls served by the adapter).
# CMDFILE=t-node.sh ENGINES=penguin WARM=1 node -r ./pw-159.cjs t-bench.mjs

#: setup
mkdir -p /root/nt && cd /root/nt && printf 'a\nb\n' > in.txt

#: node-e
node -e 'console.log(1 + 2, process.argv.length, typeof require("fs").readFileSync)'

#: node-fs
cd /root/nt && node -e 'const fs = require("fs"); fs.writeFileSync("out.json", JSON.stringify({ n: fs.readFileSync("in.txt", "utf8").split("\n").length, d: fs.readdirSync(".").sort() })); console.log(fs.readFileSync("out.json", "utf8"), fs.statSync("in.txt").size)'

#: node-script
cd /root/nt && printf 'const path = require("path");\nprocess.stdout.write(path.join("a", "b") + " " + process.cwd() + " " + process.env.HOME + "\\n");\n' > s.js && node s.js

#: node-pipe
printf 'x\ny\nz\n' | node -e 'let d = ""; process.stdin.on("data", (c) => d += c).on("end", () => console.log(d.trim().split("\n").length))' | cat

#: node-exit
node -e 'process.exit(3)'; echo "code $?"

#: node-child
node -e 'console.log(require("child_process").execSync("echo hi from sh").toString().trim())'

#: node-error
node -e 'throw new Error("boom")' 2>&1 | head -2; echo "code $?"
