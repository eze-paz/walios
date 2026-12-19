# git clean/smudge filters (APPS=git): git forks its filter commands; with tombl's kernel a threaded process could not fork
t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
export HOME=/tmp/h; mkdir -p $HOME /tmp/r; cd /tmp/r; git init -q . && git config user.email t@t && git config user.name t
git config filter.up.clean 'tr a-z A-Z'; git config filter.up.smudge 'tr A-Z a-z'; echo '*.txt filter=up' > .gitattributes
i=0; while [ $i -lt 20 ]; do echo "hello $i" > f$i.txt; i=$((i+1)); done
timeout -s KILL 60 git add . ; t add $? 0
t clean-filter "$(git show :f3.txt)" "HELLO 3"
timeout -s KILL 60 git commit -qm x; t commit $? 0
rm f*.txt; timeout -s KILL 60 git checkout -- . ; t checkout $? 0
t smudge-filter "$(cat f7.txt)" "hello 7"
