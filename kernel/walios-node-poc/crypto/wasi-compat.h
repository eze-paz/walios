/* wasi-compat.h: force-included (-include) into every OpenSSL file of crypto.wasm's build.
 * POSIX calls OpenSSL's portable unix code makes that wasi-libc does not have. A WASI reactor
 * has no users or set-uid bits: OPENSSL_issetugid() is false, as for any ordinary process. */
#ifndef WALIOS_WASI_COMPAT_H
#define WALIOS_WASI_COMPAT_H
#include <sys/types.h>
static inline uid_t getuid(void) { return 0; }
static inline uid_t geteuid(void) { return 0; }
static inline gid_t getgid(void) { return 0; }
static inline gid_t getegid(void) { return 0; }
#endif
