# t-unpack.sh: unpacking the bench project (5.4 MB tar, 633 files) into /root, timed again and again.
# CMDFILE=t-unpack.sh ENGINES=penguin,walios WARM=3 node -r ./pw-159.cjs t-bench.mjs (cold = the first pass, after setup's own unpack)

#: setup
rm -rf /root/proj && mkdir -p /root/proj && tar -xf /tmp/proj.tar -C /root/proj && ls /root/proj/src | wc -l

#: rm
rm -rf /root/proj

#: unpack
mkdir -p /root/proj && tar -xf /tmp/proj.tar -C /root/proj && find /root/proj -type f | wc -l

#: sed-i
sed -i 's/walios/WALIOS/' /root/proj/src/a/README.md
