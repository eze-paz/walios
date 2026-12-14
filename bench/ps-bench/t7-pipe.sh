seq 1 200000 | sed 's/7/x/g' | sort | uniq | wc -l
