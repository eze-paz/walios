// The guest's compilers, as a person uses them: cc, make -jN, rustc. Needs the network (package
// mirrors, zlib's source). ~40 s.
//   node tests/e2e/compilers.mjs
import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const { startRig, checker } = await import(pathToFileURL(path.join(here, '..', 'lib', 'lib-kernel-rig.mjs')).href);
const rig = await startRig({ wisp: true }), c = checker();
const run = async (name, sh, re, code = 0) => {
  const t = Date.now(), r = await rig.call('run', 'k', sh, 60000), o = (r.out + '\n' + r.err).trim();
  c.check(`${name} (${Date.now() - t} ms)`, r.code === code && re.test(o), 'code ' + r.code + '\n' + o.slice(-1200));
};
const heredoc = (f, s) => `cat > ${f} <<'XEOF'\n${s}\nXEOF\n`;
await rig.call('boot', 'k', { wisp: true });

// --- signal masks that apply only while a call waits (POSIX pselect; ppoll, epoll_pwait)
await run('pselect/ppoll/epoll_pwait let a blocked SIGCHLD through, then restore the mask', 'cd /tmp\n' + heredoc('sm.c', `#include <stdio.h>
#include <signal.h>
#include <errno.h>
#include <unistd.h>
#include <spawn.h>
#include <poll.h>
#include <sys/select.h>
#include <sys/epoll.h>
#include <sys/wait.h>
extern char **environ; static volatile int got; static void h(int s){got++;}
static int go(int how,const char*secs,int settle){ int p[2]; pipe(p); pid_t pid; char*av[]={"sleep",(char*)secs,0}; got=0;
 posix_spawnp(&pid,"sleep",0,0,av,environ); if(settle)usleep(300000);
 sigset_t none; sigemptyset(&none); struct timespec ts={3,0}; int r,before=got; fd_set f; FD_ZERO(&f); FD_SET(p[0],&f); struct pollfd pf={p[0],POLLIN,0};
 if(how==0)r=pselect(p[0]+1,&f,0,0,&ts,&none); else if(how==1)r=ppoll(&pf,1,&ts,&none);
 else {int e=epoll_create1(0);struct epoll_event ev={.events=EPOLLIN};epoll_ctl(e,EPOLL_CTL_ADD,p[0],&ev);r=epoll_pwait(e,&ev,1,3000,&none);close(e);}
 int e=errno; sigset_t now; sigprocmask(SIG_BLOCK,0,&now); waitpid(pid,0,0); close(p[0]);close(p[1]);
 return before==0&&r==-1&&e==EINTR&&got==1&&sigismember(&now,SIGCHLD); }
int main(void){ struct sigaction a={.sa_handler=h}; sigaction(SIGCHLD,&a,0); sigset_t b; sigemptyset(&b); sigaddset(&b,SIGCHLD); sigprocmask(SIG_BLOCK,&b,0);
 for(int i=0;i<3;i++)printf("%d%d ",go(i,"0.3",0),go(i,"0",1)); puts(""); return 0; }`) + 'cc sm.c -o sm && ./sm', /^11 11 11/);

// --- make -jN
await run('make -j3 with 8 jobs', `mkdir -p /tmp/j && cd /tmp/j && printf 'all: a b c d e f g h\\na b c d e f g h:\\n\\t@sleep 0.1; echo done $@\\n' > Makefile && make -j3 | grep -c done`, /^8$/m);
await run('zlib: make -j4, twice', `cd /tmp && curl -sSL https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz | tar xz && cd zlib-1.3.1 && ./configure --static >c.log 2>&1
for i in 1 2; do make clean >/dev/null 2>&1; make -j4 example minigzip >m.log 2>&1 || { tail -5 m.log; exit 1; }; done; echo hello | ./minigzip | ./minigzip -d`, /^hello$/m);

// --- every form of main(), without a linker warning
await run('main(void), main(), main(argc, argv), main(argc, argv, envp)', `cd /tmp
echo 'int main(void){return 0;}' > m0.c; echo 'int main(){return 0;}' > m1.c; echo 'int main(int c,char**v){return c-3;}' > m2.c; echo 'int main(int c,char**v,char**e){return c-3+!(e&&e[0]);}' > m3.c
for i in 0 1 2 3; do cc m$i.c -o m$i 2>err && ./m$i a b && [ ! -s err ] && echo ok$i || cat err; done`, /ok0\s+ok1\s+ok2\s+ok3/);
await run('system(), popen()', 'cd /tmp\n' + heredoc('y.c', `#include <stdio.h>
#include <stdlib.h>
int main(void){int r=system("exit 3");char b[64]="";FILE*p=popen("echo pop-ok","r");fgets(b,63,p);pclose(p);printf("r=%d %s",r>>8,b);return 0;}`) + 'cc y.c -o y && ./y', /r=3 pop-ok/);

// --- rustc
await run('rustc h.rs && ./h: modules, threads, files, stdin, processes', 'mkdir -p /tmp/r/sub && cd /tmp/r\n' + heredoc('h.rs', `mod util; use std::io::Read; use std::process::Command;
fn main(){ let h=std::thread::spawn(||util::sum(10)); println!("sum {}",h.join().unwrap());
 std::fs::write("w.txt","hi").unwrap(); println!("file {}",std::fs::read_to_string("w.txt").unwrap());
 let mut s=String::new(); std::io::stdin().read_to_string(&mut s).unwrap(); println!("stdin {} args {}",s.trim(),std::env::args().count());
 let o=Command::new("sh").args(["-c","echo child $X; exit 3"]).env("X","7").output().unwrap(); println!("{} {:?}",String::from_utf8_lossy(&o.stdout).trim(),o.status.code()); }`)
  + `echo 'pub fn sum(n:u64)->u64{(1..=n).sum()}' > util.rs; rustc h.rs && echo in | ./h a`, /sum 55\s+file hi\s+stdin in args 2\s+child 7 Some\(3\)/);
await run('rustc: a library and a program using it', `cd /tmp/r && echo 'pub fn hi()->u8{42}' > sub/mylib.rs && rustc --crate-type lib --out-dir sub sub/mylib.rs && echo 'fn main(){println!("{}",mylib::hi());}' > e.rs && rustc --edition=2021 -O -L sub --extern mylib=sub/libmylib.rlib e.rs -o "sub/e x" && "./sub/e x"`, /^42/);
await run('rustc: a compile error is the message alone, exit 1', `cd /tmp/r && echo 'fn main(){let x:i32="a";}' > b.rs && rustc b.rs`, /^error\[E0308\](?![\s\S]*\[host\] trap)[\s\S]* b\.rs:1:21/m, 1);

await rig.close(); console.log(`${c.passed} passed, ${c.failed} failed`); process.exit(c.failed ? 1 : 0);
