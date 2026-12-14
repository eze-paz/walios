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
/* walios: see runtimes/busybox/ash-spawn.py */
__attribute__((import_module("wali"), import_name("SYS_posix_spawn")))
long __wali_sys_posix_spawn(const char *path, char *const argv[], char *const envp[], const int *fdmap, int len);
/* pid > 0, or -1: take the fork path */
static int ash_spawn(char **argv, const char *path, int idx)
{
	const char *prog = argv[0];
	char **envp;
	long r;

	envp = listvars(VEXPORT, VUNSET, /*strlist:*/ NULL, /*end:*/ NULL);
	if (strchr(prog, '/') != NULL) {
		r = __wali_sys_posix_spawn(prog, argv, envp, NULL, 0);
		return r > 0 ? (int)r : -1;
	}
#if ENABLE_FEATURE_SH_STANDALONE
	if (find_applet_by_name(prog) >= 0) {
		r = __wali_sys_posix_spawn(bb_busybox_exec_path, argv, envp, NULL, 0);
		return r > 0 ? (int)r : -1;
	}
#endif
	while (padvance(&path, prog) >= 0) {
		char *cmdname = stackblock();
		if (--idx < 0 && pathopt == NULL) {
			r = __wali_sys_posix_spawn(cmdname, argv, envp, NULL, 0);
			if (r > 0)
				return (int)r;
			if (r != -ENOENT && r != -ENOTDIR)
				return -1;
		}
	}
	return -1;
}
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

open(path, 'w', encoding='latin-1').write(src)
print('ash-spawn: applied')
