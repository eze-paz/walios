# syscall(n, ...) for every number the walios kernel serves.
#
# WALI musl's dispatcher (arch/wasm32/syscall_var.h) maps only 140 of the 357 x86-64 syscall
# numbers; any other n answered ENOSYS before the kernel ever saw it -- although the kernel
# implements many of them (timerfd_*, tgkill, getresuid, xattrs, fallocate, preadv,
# copy_file_range, membarrier, ...). Code that calls syscall() directly (Rust's std, Go's
# x/sys, libuv, glibc-style libraries, Chromium's base) got ENOSYS for working syscalls.
#
# For each entry below this script (run by build.sh on the musl tree):
#   - replaces WALI's declaration in syscall_arch.h (often an empty parameter list) with a
#     typed import wali.SYS_<name>
#   - adds a case to BOTH switches in syscall_var.h: __syscall_vargs (syscall()'s varargs, read
#     with the types an ILP32 caller passes) and __syscall_var (musl's internal __syscallN,
#     arguments pre-converted to long)
# Numbers not listed stay a silent ENOSYS in libc: a program probing an optional syscall
# (landlock, io_uring, ...) must not trigger the kernel's "unimplemented syscall" warning.
#
# Types: i = int-sized (int, unsigned, pid_t, size_t, pointer-free scalars) -> i32
#        p = pointer -> i32;  L = 64-bit (loff_t, off_t) -> i64
#        W = a kernel `long` the caller passes as a C long (32-bit here), widened to i64
#   python3 syscalls-extra.py <musl dir>
import sys, re

T = {
    # already implemented by the kernel, missing from the dispatcher
    'close_range': 'iii', 'copy_file_range': 'ipipii', 'epoll_create': 'i', 'epoll_wait': 'ipii',
    'fallocate': 'iiLL', 'fgetxattr': 'ippi', 'flistxattr': 'ipi',
    'fremovexattr': 'ip', 'fsetxattr': 'ippii', 'futimesat': 'ipp', 'getitimer': 'ip', 'getpgrp': '',
    'getresgid': 'ppp', 'getresuid': 'ppp', 'getxattr': 'pppi', 'lchown': 'pii', 'lgetxattr': 'pppi',
    'listxattr': 'ppi', 'llistxattr': 'ppi', 'lremovexattr': 'pp', 'lsetxattr': 'pppii',
    'membarrier': 'iii', 'mknod': 'pii', 'mknodat': 'ipii', 'mount': 'pppip', 'pause': '',
    'preadv': 'ipiWW', 'preadv2': 'ipiWWi', 'pwritev': 'ipiWW', 'pwritev2': 'ipiWWi',
    'readahead': 'iLi', 'removexattr': 'pp', 'renameat': 'ipip', 'sendfile': 'iipi',
    'setxattr': 'pppii', 'shmat': 'ipi', 'shmctl': 'iip', 'shmdt': 'p', 'shmget': 'iii',
    'tgkill': 'iii', 'timerfd_create': 'ii', 'timerfd_gettime': 'ip', 'timerfd_settime': 'iipp',
    'times': 'p', 'truncate': 'pL', 'umount2': 'pi', 'utimes': 'pp',
    # added to the kernel on this branch
    'set_robust_list': 'pi', 'get_robust_list': 'ipp', 'sched_getparam': 'ip', 'sched_setparam': 'ip',
    'sched_getscheduler': 'i', 'sched_setscheduler': 'iip', 'sched_get_priority_max': 'i',
    'sched_get_priority_min': 'i', 'sched_rr_get_interval': 'ip', 'sched_setaffinity': 'iip',
    'getpriority': 'ii', 'setpriority': 'iii', 'getcpu': 'ppp', 'sync': '', 'syncfs': 'i',
    'personality': 'i', 'memfd_create': 'pi', 'time': 'p',
}
CT = {'i': 'int', 'p': 'void*', 'L': 'long long', 'W': 'long long'}      # import parameter types
VA = {'i': 'int', 'p': 'void*', 'L': 'long long', 'W': 'long'}           # what an ILP32 caller passes

m = sys.argv[1]
arch, var = m + '/arch/wasm32/syscall_arch.h', m + '/arch/wasm32/syscall_var.h'
a = open(arch).read(); v = open(var).read()
have = set(re.findall(r'CASE_SYSCALL \((\w+),', v))
nrs = open(m + '/arch/wasm32/bits/syscall.h.in').read()
# a case label is a NUMBER: musl's internal syscall.h aliases names (SYS_fadvise -> SYS_fadvise64),
# so an entry whose number is already dispatched under another name would be a duplicate case
num = {k: int(n) for k, n in re.findall(r'#define __NR_(\w+)\s+(\d+)', nrs)}
for x, y in re.findall(r'#define SYS_(\w+) SYS_(\w+)', open(m + '/src/internal/syscall.h').read()):
    if y in num and x not in num: num[x] = num[y]
used = {num[h] for h in have if h in num}
defs, c1, c2 = [], [], []
for name, sig in T.items():
    if not re.search(r'#define __NR_%s\s' % name, nrs): sys.exit('no __NR_' + name)
    if name in have or num[name] in used: sys.exit('already dispatched (same number): ' + name)
    used.add(num[name])
    a = re.sub(r'^WALI_SYSCALL_DEF \(%s,[^\n]*\n' % name, '', a, flags=re.M)
    defs.append('WALI_SYSCALL_DEF (%s, %s);' % (name, ','.join(CT[c] for c in sig)))
    c1.append('\t\tCASE_SYSCALL (%s, %s);' % (name, ','.join('(%s)va_arg(ap, %s)' % (CT[c], VA[c]) for c in sig)))
    c2.append('\t\tCASE_SYSCALL (%s, %s);' % (name, ','.join('(%s)a%d' % (CT[c], i + 1) for i, c in enumerate(sig))))
# the declarations go after the macro definition, before the header's final #endif
i = a.rindex('#endif')
a = a[:i] + '/* walios: typed imports for the syscalls syscalls-extra.py dispatches */\n' + '\n'.join(defs) + '\n\n' + a[i:]
parts = v.split('    default: {')
if len(parts) != 3: sys.exit('syscall_var.h: expected 2 switch defaults, found %d' % (len(parts) - 1))
v = parts[0] + '\n'.join(c1) + '\n    default: {' + parts[1] + '\n'.join(c2) + '\n    default: {' + parts[2]
open(arch, 'w').write(a); open(var, 'w').write(v)
print('syscalls-extra: %d syscalls added to the dispatcher' % len(T))
