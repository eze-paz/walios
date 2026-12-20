# bench-commands.sh: the kinds of shell command an AI agent sends to walios most often (counted from a real agent's log of 23,562
# commands: head, grep, cat, ls, python3 scripts, sed, curl, tail, heredoc file writes, find, printf, chmod, git log/status/diff,
# cp, wc, python3 -c, mkdir, rm, base64, sort, cut, rg, diff, sha256sum, awk, tar, apk add, node).
# rg is not piped into head here: on walios's JS kernel `rg ... | head` does not end when head exits (see notes/bench.md).
# Each section "#: <name>" is one command, sent as its own run (busybox sh -c), as an agent's tool sends it. t-bench.mjs times each.
# "#: setup" runs once first and is not timed: it unpacks the project (a git repo of text files) that /tmp/proj.tar holds.
# Run by hand: sh bench-commands.sh (the #: lines are comments).

#: setup
rm -rf /root/proj && mkdir -p /root/proj && tar -xf /tmp/proj.tar -C /root/proj && ls /root/proj/src | wc -l

#: ls
ls -la /root/proj/src/a/kernel

#: cat
cat /root/proj/src/a/README.md

#: head
head -n 60 /root/proj/src/a/net-relay.mjs

#: tail
tail -n 40 /root/proj/src/a/notes/speed.md

#: sed-n
sed -n '20,80p' /root/proj/src/a/t-core.mjs

#: grep-r
grep -rn "postMessage" /root/proj/src | head -40

#: grep-c
grep -c "const" /root/proj/src/a/t-core.mjs

#: rg
rg -n -m 3 "Worker\(" /root/proj/src

#: find
find /root/proj/src -name "*.mjs" | wc -l

#: wc
wc -l /root/proj/src/a/*.mjs | tail -1

#: pipeline
cat /root/proj/src/*/*.mjs | tr -cs 'A-Za-z' '\n' | sort | uniq -c | sort -rn | head -10

#: awk
awk '/function/ { n++ } END { print n }' /root/proj/src/a/*.js

#: cut-sort
cut -d' ' -f1 /root/proj/src/a/notes/speed.md | sort | uniq | wc -l

#: write
cat > /root/proj/notes.md <<'EOF'
# Notes
- The run message carries the script, the files and the environment.
- Each command is its own run; stdout and stderr come back apart.
- A conversation keeps its files between runs.
| step | what | time |
|---|---|---|
| 1 | read the files | 10 ms |
| 2 | change one line | 5 ms |
| 3 | run the tests | 900 ms |
EOF
wc -c /root/proj/notes.md

#: sed-i
sed -i "1s/.*/# title $RANDOM/" /root/proj/src/c/README.md && head -1 /root/proj/src/c/README.md

#: diff
diff /root/proj/src/a/README.md /root/proj/src/c/README.md | head -5

#: cp-rm
cp -r /root/proj/src/b /root/proj/copy && du -s /root/proj/copy | cut -f1 && rm -rf /root/proj/copy

#: mkdir
mkdir -p /root/proj/out/a/b/c && touch /root/proj/out/a/b/c/x && ls -R /root/proj/out | wc -l

#: script
printf '#!/bin/sh\nfor f in "$@"; do echo "$f: $(wc -l < "$f")"; done\n' > /tmp/count.sh && chmod +x /tmp/count.sh && /tmp/count.sh /root/proj/src/a/*.sh | tail -3

#: sha-b64
sha256sum /root/proj/src/a/*.js | head -3 && base64 /root/proj/src/a/README.md | head -c 200 | wc -c

#: tar
tar -cf /tmp/src.tar -C /root/proj/src a && wc -c < /tmp/src.tar

#: py-c
python3 -c "import json; print(json.dumps({'ok': True, 'n': sum(range(1000))}))"

#: py-script
python3 - <<'EOF'
import os, re, collections
count, words = collections.Counter(), collections.Counter()
for root, dirs, files in os.walk('/root/proj/src/a'):
    for f in files:
        p = os.path.join(root, f)
        try: text = open(p, encoding='utf-8').read()
        except Exception: continue
        count[os.path.splitext(f)[1]] += text.count('\n')
        words.update(re.findall(r'[A-Za-z_]{6,}', text))
print(dict(count.most_common(5)))
print(words.most_common(5))
EOF

#: git-status
cd /root/proj && git status --short | head -10

#: git-log
cd /root/proj && git log --oneline -10

#: git-diff
cd /root/proj && git diff --stat && git diff | head -40

#: git-commit
cd /root/proj && git add -A && git commit -qm "bench change" && git log -1 --format=%s

#: curl
curl -s http://web.test/hello

#: apk-add
apk add tree >/dev/null 2>&1; tree -L 1 /root/proj/src/a | tail -1

#: node
node -e "console.log(JSON.stringify({ sum: [1, 2, 3].reduce((a, b) => a + b) }))"
