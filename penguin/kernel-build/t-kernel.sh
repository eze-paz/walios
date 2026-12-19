# The kernel options penguin.config turns on, with walios's own programs (in penguin/):
#   node fetch-bin.mjs pkg:inotify-tools perl.wasm perllib.tar.gz
#   APPS=inotify-tools FILES=bin/perl.wasm=usr/bin/perl,bin/perllib.tar.gz=usr/lib/perl5 node run-node.mjs "$(cat kernel-build/t-kernel.sh)" 2 60
# On low.land's kernel inotify and System V answer ENOSYS ("Function not implemented").
t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
grep -q -- -penguin /proc/version && echo "kernel $(cut -d' ' -f3 /proc/version)" || echo "kernel $(cut -d' ' -f3 /proc/version) (not Penguin's build)"
mkdir -p /tmp/w
inotifywait -q -m -e create,moved_to,delete --format '%e %f' /tmp/w > /tmp/ev 2>&1 & p=$!
sleep 1; touch /tmp/w/a; mv /tmp/w/a /tmp/w/b; rm /tmp/w/b; sleep 1; kill $p; wait $p 2>/dev/null
t inotifywait "$(cat /tmp/ev | tr '\n' ' ')" "CREATE a MOVED_TO b DELETE b "
o=$(inotifywait -q -t 3 -e modify --format '%e %w' /tmp/w/../ev 2>&1 & sleep 1; echo x >> /tmp/ev; wait)
t "inotifywait -t" "$o" "MODIFY /tmp/w/../ev"
echo "ipc: $(cat /proc/sysvipc/sem 2>&1 | head -1)"
t semaphores "$(timeout -s KILL 20 perl -e 'use IPC::SysV qw(IPC_PRIVATE IPC_CREAT S_IRWXU IPC_NOWAIT); use IPC::Semaphore;
  my $s = IPC::Semaphore->new(IPC_PRIVATE, 2, S_IRWXU | IPC_CREAT) or die "semget: $!\n"; $s->setall(3, 0);
  $s->op(0, -1, 0) or die "semop: $!\n"; my $busy = $s->op(1, -1, IPC_NOWAIT) ? "took" : "busy";
  if (!fork) { $s->op(1, 1, 0); exit 0 } $s->op(1, -1, 0); wait;
  print join(",", $s->getall), " $busy"; $s->remove' 2>&1)" "2,0 busy"
t messages "$(timeout -s KILL 20 perl -e 'use IPC::SysV qw(IPC_PRIVATE IPC_CREAT S_IRWXU); use IPC::Msg;
  my $q = IPC::Msg->new(IPC_PRIVATE, S_IRWXU | IPC_CREAT) or die "msgget: $!\n";
  if (!fork) { $q->snd(2, "from child") or die "msgsnd: $!\n"; exit 0 } wait;
  my $b; $q->rcv($b, 64, 2) or die "msgrcv: $!\n"; print "$b ", $q->stat->qnum; $q->remove' 2>&1)" "from child 0"
t ipcs "$(ipcs -s 2>&1 | grep -c 'Semaphore Arrays')" 1
