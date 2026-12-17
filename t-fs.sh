mkdir -p /m /etc; echo root:x:0:0::/root:/bin/sh > /etc/passwd; echo root:x:0: > /etc/group; mount -t virtiofs home /m && python3 /root/fs.py /m --page; echo "exit $?"; sleep 0.2
