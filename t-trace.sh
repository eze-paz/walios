(true); /bin/true; sleep 1
i=0; while [ $i -lt 100 ]; do (true); i=$((i+1)); done
i=0; while [ $i -lt 100 ]; do /bin/true; i=$((i+1)); done
