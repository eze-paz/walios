#!/bin/bash
# core_pattern handler: what a crashed browser process looked like, and its registers and stack (the core itself is only read as far as the notes and the stacks go)
P=$1 S=$2 N=$3 T=$4; O=/tmp/cores/$P-$S; mkdir -p /tmp/cores
{ echo "CRASH pid $P tid $T sig $S $N $(date +%T)"; tr '\0' ' ' < /proc/$P/cmdline | grep -oE -- '--type=[a-z-]+' ; grep -E 'VmPeak|VmSize|VmRSS|RssShmem|VmData|Threads' /proc/$P/status; echo "maps $(wc -l < /proc/$P/maps) of $(cat /proc/sys/vm/max_map_count)"; free -m | sed -n 2p; cat /proc/$P/task/$T/comm; } > $O.txt 2>&1
cp /proc/$P/maps $O.maps; head -c 300000000 > $O.core; chmod -R a+rwX /tmp/cores
