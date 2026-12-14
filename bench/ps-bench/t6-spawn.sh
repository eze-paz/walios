i=0; while [ $i -lt 200 ]; do hostname >/dev/null; i=$((i+1)); done; echo $i
