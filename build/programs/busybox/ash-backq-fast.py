#!/usr/bin/env python3
"""walios: run a simple $(...) in the shell itself instead of a forked subshell.

ash forks a subshell for every command substitution, even x=$(basename "$f") or $(echo ...).
On walios a fork is the expensive part of a process start, and FEATURE_SH_NOFORK already runs
busybox's NOFORK applets (basename, dirname, which, uname, ...) as plain calls. So when the
substitution is ONE simple command that cannot change the shell's state, this runs it in the
shell with stdout on an anonymous memfd, then hands the memfd to expbackq as the fd to read.

The caller's expansion state (expdest, argbackq, exparg, the IFS region list) is saved around
the inner command and put back after it.

Also the head of a foreground pipeline when it is echo/printf/pwd/true/false (pipe_head_fast):
its output goes to a memfd that becomes the next element's stdin.

Taken only when ALL hold (anything else: the ordinary fork):
  - the tree is a single NCMD, with no assignments and no redirections;
  - its command word is a plain literal (no expansion) that is not a shell function;
  - if that word is a builtin, it is one that only reads state: echo printf pwd test [ [[
    true false, or `command -v/-V`;
  - no word expands with a side effect or an error exit: ${v=x} ${v:=x} ${v?x} $((...));
  - not `set -u`, no traps set, memfd_create works.
A word naming an external program still forks inside evalcommand, as always -- with its stdout
on the memfd. A NOFORK applet runs in-process, which is what busybox designed them for.

Usage: ash-backq-fast.py path/to/shell/ash.c   (edits in place; fails loudly if an anchor moved)
"""
import sys

path = sys.argv[1]
src = open(path, encoding='latin-1').read()

def sub(old, new, count=1):
    global src
    n = src.count(old)
    if n != count:
        sys.exit(f'ash-backq-fast: anchor found {n} times (want {count}): {old[:70]!r}')
    src = src.replace(old, new)

FAST = r'''
#if defined(__wasm__)
/* walios: see build/programs/busybox/ash-backq-fast.py */
#include <sys/mman.h>
static int backq_word_ok(const char *p, int literal)
{
	for (; *p; p++) {
		unsigned char c = *p;
		if (literal && (c == CTLESC || c == CTLVAR || c == CTLENDVAR || c == CTLBACKQ
		 || c == CTLARI || c == CTLENDARI || c == CTLQUOTEMARK))
			return 0;
		if (c == CTLESC) { if (p[1]) p++; continue; }
		if (c == CTLARI)
			return 0;
		if (c == CTLVAR) {
			int sub = (unsigned char)p[1] & VSTYPE;
			if (sub == VSASSIGN || sub == VSQUESTION)
				return 0;
		}
	}
	return 1;
}
static int backq_fast_ok(union node *n)
{
	static const char safe[] ALIGN1 =
		"echo\0" "printf\0" "pwd\0" "test\0" "[\0" "[[\0" "true\0" "false\0" "command\0";
	union node *a;
	const char *name;
	struct tblentry *cmdp;
	if (!n || n->type != NCMD || n->ncmd.assign || n->ncmd.redirect || !n->ncmd.args)
		return 0;
	if (uflag || may_have_traps)
		return 0;
	a = n->ncmd.args;
	name = a->narg.text;
	if (a->type != NARG || !backq_word_ok(name, 1) || !*name)
		return 0;
	for (a = a->narg.next; a; a = a->narg.next)
		if (a->type != NARG || !backq_word_ok(a->narg.text, 0))
			return 0;
	cmdp = cmdlookup(name, 0);
	if (cmdp && cmdp->cmdtype == CMDFUNCTION)
		return 0;
	if (find_builtin(name)) {
		if (index_in_strings(safe, name) < 0)
			return 0;
		if (strcmp(name, "command") == 0) {
			const char *o = n->ncmd.args->narg.next ? n->ncmd.args->narg.next->narg.text : "";
			if (strcmp(o, "-v") != 0 && strcmp(o, "-V") != 0)
				return 0;
		}
	}
	return 1;
}
/* 1: done, result->fd is the memfd holding the output; 0: take the fork path */
static int backq_fast(union node *n, struct backcmd *result)
{
	struct jmploc jmploc;
	struct jmploc *volatile savehandler;
	volatile int fd, save1, sveflag;
	int ex;
	/* The caller is in the middle of expanding a word (expbackq): the inner command's own
	 * expansion reuses these globals and frees the IFS region list, so keep the outer's. */
	char *sv_expdest;
	struct nodelist *sv_argbackq;
	struct ifsregion sv_ifsfirst, *sv_ifslastp;
	struct arglist sv_exparg;

	if (!backq_fast_ok(n))
		return 0;
	fd = memfd_create("ash-backq", MFD_CLOEXEC);
	if (fd < 0)
		return 0;
	fflush_all();
	save1 = fcntl(1, F_DUPFD_CLOEXEC, 10);
	if (save1 < 0 || dup2(fd, 1) < 0) {
		if (save1 >= 0) close(save1);
		close(fd);
		return 0;
	}
	sveflag = eflag;
	sv_expdest = expdest; sv_argbackq = argbackq; sv_exparg = exparg;
	sv_ifsfirst = ifsfirst; sv_ifslastp = ifslastp;
	ifsfirst.next = NULL; ifslastp = NULL;
	savehandler = exception_handler;
	ex = setjmp(jmploc.loc);
	if (!ex) {
		exception_handler = &jmploc;
		eflag = 0;	/* as the subshell does (see evalbackcmd) */
		evaltree(n, 0);
	}
	exception_handler = savehandler;
	eflag = sveflag;
	ifsfree();	/* the inner command's regions, if an error left any */
	expdest = sv_expdest; argbackq = sv_argbackq; exparg = sv_exparg;
	ifsfirst = sv_ifsfirst; ifslastp = sv_ifslastp;
	fflush_all();
	dup2(save1, 1);
	close(save1);
	if (ex) {
		close(fd);
		longjmp(exception_handler->loc, 1);
	}
	lseek(fd, 0, SEEK_SET);
	result->fd = fd;
	result->jp = NULL;	/* expbackq: waitforjob(NULL) -> exitstatus */
	return 1;
}
/* The head of a pipeline, when it is a builtin that only prints (echo x | ..., printf ... | ...):
 * run here, its output on a memfd that becomes the next element's stdin -- instead of forking
 * a subshell to write into a pipe. Builtins only: an external command would have to run to
 * completion first (yes | head). Not under pipefail, where its status would count.
 * Returns the memfd, rewound, or -1: take the fork path. */
static int pipe_head_fast(union node *n)
{
	static const char only[] ALIGN1 = "echo\0" "printf\0" "pwd\0" "true\0" "false\0";
	struct backcmd r;
	if (pipefail || !n || n->type != NCMD || !n->ncmd.args || n->ncmd.args->type != NARG)
		return -1;
	if (!backq_word_ok(n->ncmd.args->narg.text, 1) || index_in_strings(only, n->ncmd.args->narg.text) < 0)
		return -1;
	{ struct tblentry *cmdp = cmdlookup(n->ncmd.args->narg.text, 0);
	  if (cmdp && cmdp->cmdtype == CMDFUNCTION) return -1; }
	if (!backq_fast(n, &r))
		return -1;
	return r.fd;
}
#endif
'''

# the helpers use cmdlookup/find_builtin/struct tblentry, all defined after evalbackcmd:
# declare backq_fast before evalbackcmd, define it just before evalcommand
sub('\nstatic void FAST_FUNC\nevalbackcmd(union node *n, struct backcmd *result',
    '\n#if defined(__wasm__)\nstatic int backq_fast(union node *n, struct backcmd *result);\nstatic int pipe_head_fast(union node *n);\n#endif\n'
    '\nstatic void FAST_FUNC\nevalbackcmd(union node *n, struct backcmd *result')
sub('\nstatic int\nevalcommand(union node *cmd, int flags)\n{', FAST + '\nstatic int\nevalcommand(union node *cmd, int flags)\n{')

sub('''	if (n == NULL) {
		goto out;
	}

	if (pipe(pip) < 0)
		ash_msg_and_raise_perror("can't create pipe");''', '''	if (n == NULL) {
		goto out;
	}
#if defined(__wasm__)
	if (ctl == CTLBACKQ && backq_fast(n, result))
		goto out;
#endif

	if (pipe(pip) < 0)
		ash_msg_and_raise_perror("can't create pipe");''')

sub('''	for (lp = n->npipe.cmdlist; lp; lp = lp->next) {
		prehash(lp->n);
		pip[1] = -1;''', '''	for (lp = n->npipe.cmdlist; lp; lp = lp->next) {
#if defined(__wasm__)
		if (lp == n->npipe.cmdlist && lp->next && n->npipe.pipe_backgnd == 0) {
			int mfd = pipe_head_fast(lp->n);
			if (mfd >= 0) {	/* ran here: its output is the next element's stdin */
				prevfd = mfd;
				continue;
			}
		}
#endif
		prehash(lp->n);
		pip[1] = -1;''')

open(path, 'w', encoding='latin-1').write(src)
print('ash-backq-fast: applied')
