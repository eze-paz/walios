# bench-git.sh: git clone of a repository over HTTP and git status in the clone. REPO=<url> (a smart HTTP server), DIR=<folder for the clones> (t-bench.mjs: /root); t-bench.mjs times
# each section "#: <name>" as its own run. Run by hand: REPO=http://host/repo.git sh bench-git.sh.

#: clean
rm -rf $DIR/clone1 $DIR/clone

#: git-load
git --version

#: clone-depth1
git clone -q --depth 1 "$REPO" $DIR/clone1 && git -C $DIR/clone1 rev-list --count HEAD

#: status-depth1
cd $DIR/clone1 && git status --short | head -5; git status --short | wc -l

#: status-depth1-again
cd $DIR/clone1 && git status --short | wc -l

#: clone-full
git clone -q "$REPO" $DIR/clone && git -C $DIR/clone rev-list --count HEAD

#: status-full
cd $DIR/clone && git status --short | head -5; git status --short | wc -l

#: log-full
cd $DIR/clone && git log --oneline | wc -l
