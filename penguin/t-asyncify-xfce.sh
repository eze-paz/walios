# sh t-asyncify-xfce.sh [rounds] [browsers]: t-asyncify-xfce.mjs taking turns, normal then async, <rounds> times (3) in each browser.
# The '@ax' lines go to notes/asyncify-xfce.txt. The first round in Chromium also brings back its screenshots (ax-chromium-<way>[-menu].png).
R=${1:-3}; for b in ${2:-chromium firefox webkit}; do i=1; while [ $i -le $R ]; do for w in normal async; do
  s=; [ $b$i = chromium1 ] && s=1
  SHOT=$s PULL=${s:+ax-$b-$w.png,ax-$b-$w-menu.png} BROWSER=$b node -r ./pw-159.cjs t-asyncify-xfce.mjs $w > ax-$b-$w-$i.log 2>&1
  l=$(grep -a '^@ax' ax-$b-$w-$i.log); echo "${l:-@ax $b $w: no result (ax-$b-$w-$i.log)}" | tee -a notes/asyncify-xfce.txt
done; i=$((i+1)); done; done
