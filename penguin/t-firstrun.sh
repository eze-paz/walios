# t-firstrun.sh: the first run of programs in a tab (fetch, convert, compile, start), then again.
# CMDFILE=t-firstrun.sh ENGINES=penguin,walios WARM=2 node -r ./pw-159.cjs t-bench.mjs

#: setup
true

#: git
git --version

#: python3
python3 -c pass

#: rg
rg --version | head -1

#: jq
echo '{}' | jq -c .
