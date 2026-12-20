# t-modes.sh: file modes through a git checkout, in /root (walios's OPFS bridge) and /tmp (Linux's RAM), as an agent does it.
# Sections like bench-commands.sh; run: CMDFILE=t-modes.sh ENGINES=penguin WARM=0 node -r ./pw-159.cjs t-bench.mjs
# Prints "FAIL <name>: got ..., wanted ..." per failed check, then "N ok".

#: setup
true

#: modes
ok=0; c() { if [ "$2" = "$3" ]; then ok=$((ok+1)); else echo "FAIL $1: got '$2', wanted '$3'"; fi; }
G="git -c user.name=t -c user.email=t@example.invalid -c init.defaultBranch=main"
rm -rf /root/mrepo /root/mclone /tmp/mclone; mkdir -p /root/mrepo && cd /root/mrepo && $G init -q
printf 'echo a\n' > a.sh; printf 'echo b\n' > b.sh; chmod 755 b.sh; echo t > t.txt; printf 'echo x\n' > x; chmod 755 x
c "new a.sh" "$(stat -c %a a.sh)" 644
$G add -A && $G commit -qm one
c "git ls-files modes" "$(git ls-files -s | cut -c1-6 | tr '\n' ' ')" "100644 100755 100644 100755 "
for d in /root/mclone /tmp/mclone; do
  $G clone -q /root/mrepo $d
  c "$d: a.sh" "$(stat -c %a $d/a.sh)" 644
  c "$d: b.sh" "$(stat -c %a $d/b.sh)" 755
  c "$d: x" "$(stat -c %a $d/x)" 755
  c "$d: git status" "$(git -C $d status --short | wc -l)" 0
done
echo r > /root/r.tmp; mv /root/r.tmp /root/r.sh; c "rename to r.sh" "$(stat -c %a /root/r.sh)" 644
rm -rf /root/mrepo /root/mclone /tmp/mclone /root/r.sh
echo "$ok ok"
