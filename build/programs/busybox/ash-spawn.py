#!/usr/bin/env python3
"""walios: ash starts a plain foreground external command with the kernel's posix_spawn.

ash forks for every external command and the child then execs. On walios a fork copies the
shell's whole memory into a new worker (and rewinds it with Asyncify) only for the exec to
throw it away. The walios kernel has a direct spawn (SYS_posix_spawn, the one cpython's
os.posix_spawn and node's child_process use): the child gets a fresh image and a copy of the
shell's fd table without its close-on-exec fds -- exactly what fork+exec would have left.

Taken only for a foreground command (FORK_FG) that is not the shell's last command (that one
is exec'd without a fork already), with no traps set and no job control. The redirections
and the VAR=x prefix are already applied in the shell at that point, so the fd table and
listvars(VEXPORT) are what the child would have seen. Any spawn error (not found, ENOEXEC
script without #!, EACCES, EAGAIN...) falls back to the ordinary fork, which reports it
the usual way.

Pipeline elements too (pipe_spawn): a plain element of a foreground pipeline -- no
assignments, file and fd redirections only (opened here, handed over in the map), not a builtin or function, words whose expansion has no side
effect -- is expanded in the shell and spawned with an fd map that puts the pipe ends on 0
and 1 and closes the extra copies (so `yes | head -1` still gets its SIGPIPE).

Usage: ash-spawn.py path/to/shell/ash.c   (edits in place; fails loudly if an anchor moved)
"""
import sys

path = sys.argv[1]
src = open(path, encoding='latin-1').read()

def sub(old, new, count=1):
    global src
    n = src.count(old)
    if n != count:
        sys.exit(f'ash-spawn: anchor found {n} times (want {count}): {old[:70]!r}')
    src = src.replace(old, new)

HELPER = r'''
#if defined(__wasm__)
/* walios: see build/programs/busybox/ash-spawn.py */
__attribute__((import_module("wali"), import_name("SYS_posix_spawn")))
long __wali_sys_posix_spawn(const char *path, char *const argv[], char *const envp[], const int *fdmap, int len);
/* pid > 0, or -1: take the fork path */
static int ash_spawn_map(char **argv, const char *path, int idx, const int *map, int nmap)
{
	const char *prog = argv[0];
	char **envp;
	long r;

	envp = listvars(VEXPORT, VUNSET, /*strlist:*/ NULL, /*end:*/ NULL);
	if (strchr(prog, '/') != NULL) {
		r = __wali_sys_posix_spawn(prog, argv, envp, map, nmap);
		return r > 0 ? (int)r : -1;
	}
#if ENABLE_FEATURE_SH_STANDALONE
	if (find_applet_by_name(prog) >= 0) {
		r = __wali_sys_posix_spawn(bb_busybox_exec_path, argv, envp, map, nmap);
		return r > 0 ? (int)r : -1;
	}
#endif
	while (padvance(&path, prog) >= 0) {
		char *cmdname = stackblock();
		if (--idx < 0 && pathopt == NULL) {
			r = __wali_sys_posix_spawn(cmdname, argv, envp, map, nmap);
			if (r > 0)
				return (int)r;
			if (r != -ENOENT && r != -ENOTDIR)
				return -1;
		}
	}
	return -1;
}
#define ash_spawn(argv, path, idx) ash_spawn_map(argv, path, idx, NULL, 0)
#endif

static void
printentry(struct tblentry *cmdp)'''

# after shellexec (which defines nothing it needs) and padvance/listvars, before evalcommand
sub('\nstatic void\nprintentry(struct tblentry *cmdp)', HELPER)

sub('''			INT_OFF;
			get_tty_state();
			jp = makejob(/*cmd,*/ 1);
			if (forkshell(jp, cmd, FORK_FG) != 0) {
				/* parent */
				break;
			}''', '''			INT_OFF;
			get_tty_state();
			jp = makejob(/*cmd,*/ 1);
#if defined(__wasm__)
			if (!may_have_traps && !doing_jobctl) {
				int spid = ash_spawn(argv, path, cmdentry.u.index);
				if (spid > 0) {
					forkparent(jp, cmd, FORK_FG, spid);
					break;
				}
			}
#endif
			if (forkshell(jp, cmd, FORK_FG) != 0) {
				/* parent */
				break;
			}''')

PIPE = r"""
#if defined(__wasm__)
/* walios: a plain pipeline element started with posix_spawn (build/programs/busybox/ash-spawn.py).
 * Its words are expanded HERE, in the shell, so only words whose expansion has no side effect
 * qualify: no ${v=x} ${v:=x} ${v?x}, no $((...)), not under set -u or set -x. */
static int pipe_word_ok(const char *p)
{
	for (; *p; p++) {
		unsigned char c = *p;
		if (c == CTLESC) { if (p[1]) p++; continue; }
		if (c == CTLARI || c == CTLBACKQ)
			return 0;
		if (c == CTLVAR) {
			int sub = (unsigned char)p[1] & VSTYPE;
			if (sub == VSASSIGN || sub == VSQUESTION)
				return 0;
		}
	}
	return 1;
}
/* the parent fd a child fd ends up as, scanning the map backwards: -2 closed */
static int map_parent(const int *map, int n, int fd)
{
	int k;
	for (k = n - 2; k >= 0; k -= 2)
		if (map[k] == fd)
			return map[k + 1] < 0 ? -2 : map[k + 1];
	return fd;
}
/* The element's redirections as map pairs, files opened here (close-on-exec: only the map hands
 * them over). 0, or -1: take the fork path -- which then reports any error itself, so nothing is
 * printed here. Here-documents, fd variables, &> and noclobber are left to the fork path. */
static int pipe_redirs(union node *r, int *map, int *n, int maxn, int *opened, int *nopen)
{
	for (; r; r = r->nfile.next) {
		int fd = r->nfile.fd, p, fl;
		if (*n + 2 > maxn)
			return -1;
		switch (r->type) {
		case NTOFD: case NFROMFD:
			if (r->ndup.vname)
				return -1;
			if (r->ndup.dupfd < 0) { map[(*n)++] = fd; map[(*n)++] = -1; break; }
			if (r->ndup.dupfd == fd)
				break;
			p = map_parent(map, *n, r->ndup.dupfd);
			if (p < 0 || fcntl(p, F_GETFD) < 0)
				return -1;
			map[(*n)++] = fd; map[(*n)++] = p;
			break;
		case NTO: case NCLOBBER: case NAPPEND: case NFROM: case NFROMTO: {
			struct arglist fn;
			if (r->type == NTO && Cflag)
				return -1;
			if (!pipe_word_ok(r->nfile.fname->narg.text) || *nopen >= 8)
				return -1;
			fn.list = NULL;
			fn.lastp = &fn.list;
			expandarg(r->nfile.fname, &fn, EXP_TILDE | EXP_REDIR);
			if (!fn.list)
				return -1;
			fl = r->type == NFROM ? O_RDONLY : r->type == NFROMTO ? O_RDWR | O_CREAT
			   : r->type == NAPPEND ? O_WRONLY | O_CREAT | O_APPEND : O_WRONLY | O_CREAT | O_TRUNC;
			p = open(fn.list->text, fl | O_CLOEXEC, 0666);
			if (p < 0)
				return -1;
			opened[(*nopen)++] = p;
			map[(*n)++] = fd; map[(*n)++] = p;
			break; }
		default:
			return -1;
		}
	}
	return 0;
}
static int pipe_spawn(union node *c, int prevfd, int pip[2])
{
	struct arglist arglist;
	struct stackmark smark;
	struct strlist *sp;
	struct cmdentry entry;
	union node *a;
	char **argv, **nargv;
	int argc = 0, pid, map[32], n = 0, opened[8], nopen = 0;

	if (!c || c->type != NCMD || c->ncmd.assign || !c->ncmd.args)
		return -1;
	if (prevfd == 1 || (pip[1] >= 0 && (pip[0] <= 1 || pip[1] <= 1)))
		return -1;	/* the shell's own 0/1 were closed: leave the shuffling to the fork path */
	if (uflag || xflag || may_have_traps || doing_jobctl)
		return -1;
	for (a = c->ncmd.args; a; a = a->narg.next)
		if (a->type != NARG || !pipe_word_ok(a->narg.text))
			return -1;
	setstackmark(&smark);
	arglist.list = NULL;
	arglist.lastp = &arglist.list;
	for (a = c->ncmd.args; a; a = a->narg.next)
		expandarg(a, &arglist, EXP_FULL | EXP_TILDE);
	for (sp = arglist.list; sp; sp = sp->next)
		argc++;
	pid = -1;
	if (argc == 0)
		goto out;
	nargv = argv = stalloc(sizeof(char *) * (argc + 1));
	for (sp = arglist.list; sp; sp = sp->next)
		*nargv++ = sp->text;
	*nargv = NULL;
	find_command(argv[0], &entry, 0, pathval());
	if (entry.cmdtype != CMDNORMAL)
		goto out;
	/* what the forked child would have done: the pipe fds closed, prevfd on 0, pip[1] on 1,
	 * then the element's own redirections (closes first: a later pair may reuse the number) */
	if (prevfd > 0) { map[n++] = prevfd; map[n++] = -1; }
	if (pip[1] >= 0) { map[n++] = pip[0]; map[n++] = -1; map[n++] = pip[1]; map[n++] = -1; }
	if (prevfd > 0) { map[n++] = 0; map[n++] = prevfd; }
	if (pip[1] >= 0) { map[n++] = 1; map[n++] = pip[1]; }
	if (pipe_redirs(c->ncmd.redirect, map, &n, 32, opened, &nopen) == 0)
		pid = ash_spawn_map(argv, pathval(), entry.u.index, map, n / 2);
	while (nopen > 0)
		close(opened[--nopen]);
 out:
	popstackmark(&smark);
	return pid;
}
#endif

static int
evalpipe(union node *n, int flags)
{"""
sub('\nstatic int\nevalpipe(union node *n, int flags)\n{', PIPE)
sub("""		if (forkshell(jp, lp->n, n->npipe.pipe_backgnd) == 0) {
			/* child */""", """#if defined(__wasm__)
		if (n->npipe.pipe_backgnd == 0) {
			int spid = pipe_spawn(lp->n, prevfd, pip);
			if (spid > 0) {
				forkparent(jp, lp->n, FORK_FG, spid);
				goto spawned;
			}
		}
#endif
		if (forkshell(jp, lp->n, n->npipe.pipe_backgnd) == 0) {
			/* child */""")
sub("""		/* parent */
		if (prevfd >= 0)
			close(prevfd);
		prevfd = pip[0];""", """		/* parent */
#if defined(__wasm__)
 spawned:
#endif
		if (prevfd >= 0)
			close(prevfd);
		prevfd = pip[0];""")

open(path, 'w', encoding='latin-1').write(src)
print('ash-spawn: applied')
