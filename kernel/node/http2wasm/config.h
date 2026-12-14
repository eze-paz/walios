/* nghttp2's config.h for wasm32-wasip1 (wasi-libc): what build.sh's nghttp2 sources ask for */
#include <stdint.h>
#include <sys/types.h>
#define NGHTTP2_NORETURN __attribute__((noreturn))
#define SIZEOF_INT_P 4
#define SIZEOF_TIME_T 8
#define HAVE_ARPA_INET_H 1
#define HAVE_NETINET_IN_H 1
#define HAVE_STDDEF_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_UNISTD_H 1
#define HAVE_TIME_H 1
#define HAVE_CLOCK_GETTIME 1
#define HAVE_DECL_CLOCK_MONOTONIC 1
