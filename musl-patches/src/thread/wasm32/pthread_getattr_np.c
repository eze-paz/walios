/* walios: pthread_getattr_np, as musl's src/thread/pthread_getattr_np.c, except for the main
 * thread's stack.
 *
 * musl finds the main thread's stack by probing: the initial stack holds argv/envp/auxv, so it
 * starts at the page of libc.auxv and grows the size while mremap() of the page below answers
 * ENOMEM (mapped, cannot grow). On WebAssembly the C stack is not there at all: it is the
 * linker's "shadow stack" region in linear memory, [__stack_low, __stack_high), which wasm-ld
 * defines (LLVM 16+) and the walios link gives -z stack-size=8388608. The probe measured
 * unrelated memory (on walios' old mremap, address -8192 even "succeeded"), and every program
 * that checks its own stack bounds -- JavaScriptCore (VM::setLastStackTop release assert),
 * conservative GCs (Boehm: guile, w3m), Ruby, Rust's stack guard -- got nonsense.
 *
 * Threads that pthread_create made carry their own stack (t->stack): unchanged. musl stores
 * the HIGH end in _a_stackaddr; pthread_attr_getstack returns _a_stackaddr - _a_stacksize.
 */
#define _GNU_SOURCE
#include "pthread_impl.h"
#include "libc.h"

extern char __stack_low[];
extern char __stack_high[];

int pthread_getattr_np(pthread_t t, pthread_attr_t *a)
{
	*a = (pthread_attr_t){0};
	a->_a_detach = t->detach_state>=DT_DETACHED;
	a->_a_guardsize = t->guard_size;
	if (t->stack) {
		a->_a_stackaddr = (uintptr_t)t->stack;
		a->_a_stacksize = t->stack_size;
	} else {
		a->_a_stackaddr = (uintptr_t)__stack_high;
		a->_a_stacksize = (uintptr_t)__stack_high - (uintptr_t)__stack_low;
	}
	return 0;
}
