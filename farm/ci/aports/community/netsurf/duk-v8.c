/*
 * duk-v8.c -- NetSurf's Duktape API, served by the host's V8 (walios).
 *
 * Replaces content/handlers/javascript/duktape/duktape.c. Every duk_* call NetSurf makes
 * becomes an import from the wasm module "duk"; the walios process worker answers it with
 * browser/duk-v8.js, which keeps Duktape's value stacks as JS arrays and runs page scripts
 * on the worker's own V8. Only C-side work stays here: printf formatting, copying strings
 * into memory C can keep a pointer to, and the heap's memory-function table.
 *
 * Imports pass only int, double and pointers (all i32/f64 in wasm32), so the import
 * signatures do not depend on how wide long or size_t is in this build.
 */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "duktape.h"

#define IMP(n) __attribute__((import_module("duk"), import_name(#n)))

IMP(create)  int  dv_create(void);
IMP(destroy) void dv_destroy(int ctx);
IMP(heapid)  int  dv_heapid(int ctx);
IMP(top)     int  dv_top(int ctx);
IMP(settop)  void dv_settop(int ctx, int idx);
IMP(norm)    int  dv_norm(int ctx, int idx);
IMP(dup)     void dv_dup(int ctx, int idx);
IMP(insert)  void dv_insert(int ctx, int idx);
IMP(replace) void dv_replace(int ctx, int idx);
IMP(remove)  void dv_remove(int ctx, int idx);
IMP(popn)    void dv_popn(int ctx, int n);
IMP(type)    int  dv_type(int ctx, int idx);
IMP(pushprim) void dv_pushprim(int ctx, int what);       /* 0 undefined, 1 null, 2 false, 3 true */
IMP(pushnum) void dv_pushnum(int ctx, double v);
IMP(pushstr) void dv_pushstr(int ctx, const char *p, int len);
IMP(pushptr) void dv_pushptr(int ctx, void *p);
IMP(pushobj) int  dv_pushobj(int ctx, int array);
IMP(pushfn)  int  dv_pushfn(int ctx, int fp, int nargs);
IMP(pushthis) void dv_pushthis(int ctx);
IMP(pushglobal) void dv_pushglobal(int ctx);
IMP(setglobal) void dv_setglobal(int ctx);
IMP(pushthread) int dv_pushthread(int ctx);
IMP(reqctx)  int  dv_reqctx(int ctx, int idx);
IMP(pushbuf) void dv_pushbuf(int ctx, void *p, int size);
IMP(pushbufobj) void dv_pushbufobj(int ctx, int idx, int off, int len, int flags);
IMP(pusherr) int  dv_pusherr(int ctx, int code, const char *msg);
IMP(throwerr) void dv_throwerr(int ctx, int code, const char *msg);
IMP(num)     double dv_num(int ctx, int idx, int mode);    /* see duk-v8.js NUM_* */
IMP(boolv)   int  dv_bool(int ctx, int idx, int mode, int def);
IMP(str)     int  dv_str(int ctx, int idx, int mode);      /* byte length or -1; bytes staged */
IMP(stage)   void dv_stage(char *dst);
IMP(getptr)  void *dv_getptr(int ctx, int idx);
IMP(heapptr) void *dv_heapptr(int ctx, int idx);
IMP(len)     int  dv_len(int ctx, int idx);
IMP(prop)    int  dv_prop(int ctx, int op, int obj, const char *key, int index);
IMP(defprop) void dv_defprop(int ctx, int obj, int flags);
IMP(gstr)    int  dv_gstr(int ctx, int op, const char *key);
IMP(call)    int  dv_call(int ctx, int nargs, int mode);   /* 0 call, 1 pcall, 2 pcall_method */
IMP(safecall) int dv_safecall(int ctx, int fp, void *udata, int nargs, int nrets);
IMP(compile) int  dv_compile(int ctx, const char *src, int len, int flags);
IMP(proto)   void dv_proto(int ctx, int idx);
IMP(getproto) void dv_getproto(int ctx, int idx);
IMP(sequal)  int  dv_sequal(int ctx, int a, int b);
IMP(concat)  void dv_concat(int ctx, int n);
IMP(dump)    void dv_dump(int ctx);

#define CTX(c) ((int)(intptr_t)(c))
#define C2P(n) ((duk_context *)(intptr_t)(n))

/* --- strings handed to C ------------------------------------------------------------
 * Duktape keeps a returned string alive while its value is on the stack. Here each one
 * is a malloc'd copy kept in a ring and freed RING conversions later: NetSurf copies a
 * string before it does anything that could run more script, so that is ample. */
#define RING 16384
static char *ring[RING];
static unsigned ring_at;

static const char *take(int n, duk_size_t *out_len)
{
	char *p;
	if (n < 0) { if (out_len) *out_len = 0; return NULL; }
	p = malloc((size_t)n + 1);
	if (p == NULL) abort();
	dv_stage(p);
	p[n] = 0;
	free(ring[ring_at]);
	ring[ring_at] = p;
	ring_at = (ring_at + 1) % RING;
	if (out_len) *out_len = (duk_size_t)n;
	return p;
}

static char *vfmt(const char *fmt, va_list ap)
{
	va_list aq;
	int n;
	char *s;
	if (fmt == NULL) fmt = "";
	va_copy(aq, ap);
	n = vsnprintf(NULL, 0, fmt, aq);
	va_end(aq);
	if (n < 0) n = 0;
	s = malloc((size_t)n + 1);
	if (s == NULL) abort();
	vsnprintf(s, (size_t)n + 1, fmt, ap);
	return s;
}

/* --- heap ---------------------------------------------------------------------------- */
#define HEAPS 256
static duk_memory_functions heaps[HEAPS];

duk_context *duk_create_heap(duk_alloc_function alloc_func,
                             duk_realloc_function realloc_func,
                             duk_free_function free_func,
                             void *heap_udata,
                             duk_fatal_function fatal_handler)
{
	int c = dv_create();
	duk_memory_functions *m = &heaps[dv_heapid(c) % HEAPS];
	(void)fatal_handler;
	m->alloc_func = alloc_func;
	m->realloc_func = realloc_func;
	m->free_func = free_func;
	m->udata = heap_udata;
	return C2P(c);
}

void duk_destroy_heap(duk_context *ctx) { dv_destroy(CTX(ctx)); }

void duk_get_memory_functions(duk_context *ctx, duk_memory_functions *out_funcs)
{
	*out_funcs = heaps[dv_heapid(CTX(ctx)) % HEAPS];
}

void duk_gc(duk_context *ctx, duk_uint_t flags) { (void)ctx; (void)flags; }

/* --- errors -------------------------------------------------------------------------- */
void duk_error_raw(duk_context *ctx, duk_errcode_t err_code, const char *filename,
                   duk_int_t line, const char *fmt, ...)
{
	va_list ap;
	char *s;
	(void)filename; (void)line;
	va_start(ap, fmt);
	s = vfmt(fmt, ap);
	va_end(ap);
	dv_throwerr(CTX(ctx), (int)err_code, s);   /* throws: does not return */
	__builtin_unreachable();
}

duk_idx_t duk_push_error_object_raw(duk_context *ctx, duk_errcode_t err_code,
                                    const char *filename, duk_int_t line, const char *fmt, ...)
{
	va_list ap;
	char *s;
	int r;
	(void)filename; (void)line;
	va_start(ap, fmt);
	s = vfmt(fmt, ap);
	va_end(ap);
	r = dv_pusherr(CTX(ctx), (int)err_code, s);
	free(s);
	return r;
}

/* --- stack --------------------------------------------------------------------------- */
duk_idx_t duk_get_top(duk_context *ctx) { return dv_top(CTX(ctx)); }
void duk_set_top(duk_context *ctx, duk_idx_t idx) { dv_settop(CTX(ctx), idx); }
duk_idx_t duk_normalize_index(duk_context *ctx, duk_idx_t idx) { return dv_norm(CTX(ctx), idx); }
void duk_dup(duk_context *ctx, duk_idx_t from_idx) { dv_dup(CTX(ctx), from_idx); }
void duk_dup_top(duk_context *ctx) { dv_dup(CTX(ctx), -1); }
void duk_insert(duk_context *ctx, duk_idx_t to_idx) { dv_insert(CTX(ctx), to_idx); }
void duk_replace(duk_context *ctx, duk_idx_t to_idx) { dv_replace(CTX(ctx), to_idx); }
void duk_remove(duk_context *ctx, duk_idx_t idx) { dv_remove(CTX(ctx), idx); }
void duk_pop(duk_context *ctx) { dv_popn(CTX(ctx), 1); }
void duk_pop_2(duk_context *ctx) { dv_popn(CTX(ctx), 2); }
void duk_pop_3(duk_context *ctx) { dv_popn(CTX(ctx), 3); }
void duk_pop_n(duk_context *ctx, duk_idx_t count) { dv_popn(CTX(ctx), count); }

/* --- types --------------------------------------------------------------------------- */
duk_int_t duk_get_type(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx); }
duk_bool_t duk_check_type(duk_context *ctx, duk_idx_t idx, duk_int_t type) { return dv_type(CTX(ctx), idx) == type; }
duk_bool_t duk_is_undefined(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx) == DUK_TYPE_UNDEFINED; }
duk_bool_t duk_is_null(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx) == DUK_TYPE_NULL; }
duk_bool_t duk_is_boolean(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx) == DUK_TYPE_BOOLEAN; }
duk_bool_t duk_is_number(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx) == DUK_TYPE_NUMBER; }
duk_bool_t duk_is_string(duk_context *ctx, duk_idx_t idx) { return dv_type(CTX(ctx), idx) == DUK_TYPE_STRING; }

/* --- push ---------------------------------------------------------------------------- */
void duk_push_undefined(duk_context *ctx) { dv_pushprim(CTX(ctx), 0); }
void duk_push_null(duk_context *ctx) { dv_pushprim(CTX(ctx), 1); }
void duk_push_boolean(duk_context *ctx, duk_bool_t val) { dv_pushprim(CTX(ctx), val ? 3 : 2); }
void duk_push_number(duk_context *ctx, duk_double_t val) { dv_pushnum(CTX(ctx), val); }
void duk_push_int(duk_context *ctx, duk_int_t val) { dv_pushnum(CTX(ctx), (double)val); }
void duk_push_uint(duk_context *ctx, duk_uint_t val) { dv_pushnum(CTX(ctx), (double)val); }
void duk_push_pointer(duk_context *ctx, void *p) { dv_pushptr(CTX(ctx), p); }
void duk_push_this(duk_context *ctx) { dv_pushthis(CTX(ctx)); }
void duk_push_global_object(duk_context *ctx) { dv_pushglobal(CTX(ctx)); }
duk_idx_t duk_push_object(duk_context *ctx) { return dv_pushobj(CTX(ctx), 0); }
duk_idx_t duk_push_array(duk_context *ctx) { return dv_pushobj(CTX(ctx), 1); }

const char *duk_push_lstring(duk_context *ctx, const char *str, duk_size_t len)
{
	dv_pushstr(CTX(ctx), str, str ? (int)len : 0);
	return str;
}

const char *duk_push_string(duk_context *ctx, const char *str)
{
	if (str == NULL) { dv_pushprim(CTX(ctx), 1); return NULL; }
	dv_pushstr(CTX(ctx), str, (int)strlen(str));
	return str;
}

const char *duk_push_sprintf(duk_context *ctx, const char *fmt, ...)
{
	va_list ap;
	char *s;
	int n;
	va_start(ap, fmt);
	s = vfmt(fmt, ap);
	va_end(ap);
	n = (int)strlen(s);
	dv_pushstr(CTX(ctx), s, n);
	free(s);
	return take(dv_str(CTX(ctx), -1, 0), NULL);
}

duk_idx_t duk_push_c_function(duk_context *ctx, duk_c_function func, duk_idx_t nargs)
{
	return dv_pushfn(CTX(ctx), (int)(intptr_t)func, nargs);
}

duk_idx_t duk_push_thread_raw(duk_context *ctx, duk_uint_t flags)
{
	(void)flags;
	return dv_pushthread(CTX(ctx));
}

duk_context *duk_require_context(duk_context *ctx, duk_idx_t idx) { return C2P(dv_reqctx(CTX(ctx), idx)); }

void *duk_push_buffer_raw(duk_context *ctx, duk_size_t size, duk_small_uint_t flags)
{
	/* the data lives in linear memory so C can write it (ImageData); never freed */
	void *p = calloc(1, size ? size : 1);
	(void)flags;
	if (p == NULL) abort();
	dv_pushbuf(CTX(ctx), p, (int)size);
	return p;
}

void duk_push_buffer_object(duk_context *ctx, duk_idx_t idx_buffer, duk_size_t byte_offset,
                            duk_size_t byte_length, duk_uint_t flags)
{
	dv_pushbufobj(CTX(ctx), idx_buffer, (int)byte_offset, (int)byte_length, (int)flags);
}

void duk_push_context_dump(duk_context *ctx) { dv_dump(CTX(ctx)); }

void duk_concat(duk_context *ctx, duk_idx_t count) { dv_concat(CTX(ctx), count); }

/* --- get / to / require ---------------------------------------------------------------
 * num modes: 0 get_number, 1 get_int, 2 get_uint, 3 to_int, 4 to_uint, 5 to_uint32,
 * 6 require_number, 7 require_int (to_* replace the value in place) */
duk_int_t duk_get_int(duk_context *ctx, duk_idx_t idx) { return (duk_int_t)dv_num(CTX(ctx), idx, 1); }
duk_uint_t duk_get_uint(duk_context *ctx, duk_idx_t idx) { return (duk_uint_t)dv_num(CTX(ctx), idx, 2); }
duk_int_t duk_to_int(duk_context *ctx, duk_idx_t idx) { return (duk_int_t)dv_num(CTX(ctx), idx, 3); }
duk_uint_t duk_to_uint(duk_context *ctx, duk_idx_t idx) { return (duk_uint_t)dv_num(CTX(ctx), idx, 4); }
duk_uint32_t duk_to_uint32(duk_context *ctx, duk_idx_t idx) { return (duk_uint32_t)dv_num(CTX(ctx), idx, 5); }
duk_double_t duk_require_number(duk_context *ctx, duk_idx_t idx) { return dv_num(CTX(ctx), idx, 6); }
duk_int_t duk_require_int(duk_context *ctx, duk_idx_t idx) { return (duk_int_t)dv_num(CTX(ctx), idx, 7); }

/* bool modes: 0 get, 1 to (in place), 2 require, 3 opt */
duk_bool_t duk_get_boolean(duk_context *ctx, duk_idx_t idx) { return dv_bool(CTX(ctx), idx, 0, 0); }
duk_bool_t duk_to_boolean(duk_context *ctx, duk_idx_t idx) { return dv_bool(CTX(ctx), idx, 1, 0); }
duk_bool_t duk_require_boolean(duk_context *ctx, duk_idx_t idx) { return dv_bool(CTX(ctx), idx, 2, 0); }
duk_bool_t duk_opt_boolean(duk_context *ctx, duk_idx_t idx, duk_bool_t def_value) { return dv_bool(CTX(ctx), idx, 3, def_value); }

/* str modes: 0 get, 1 to (in place), 2 require, 3 safe_to (in place), 4 safe_to_stacktrace (in place) */
const char *duk_get_string(duk_context *ctx, duk_idx_t idx) { return take(dv_str(CTX(ctx), idx, 0), NULL); }
const char *duk_to_string(duk_context *ctx, duk_idx_t idx) { return take(dv_str(CTX(ctx), idx, 1), NULL); }
const char *duk_to_lstring(duk_context *ctx, duk_idx_t idx, duk_size_t *out_len) { return take(dv_str(CTX(ctx), idx, 1), out_len); }
const char *duk_require_string(duk_context *ctx, duk_idx_t idx) { return take(dv_str(CTX(ctx), idx, 2), NULL); }
const char *duk_require_lstring(duk_context *ctx, duk_idx_t idx, duk_size_t *out_len) { return take(dv_str(CTX(ctx), idx, 2), out_len); }
const char *duk_safe_to_lstring(duk_context *ctx, duk_idx_t idx, duk_size_t *out_len) { return take(dv_str(CTX(ctx), idx, 3), out_len); }
const char *duk_safe_to_stacktrace(duk_context *ctx, duk_idx_t idx) { return take(dv_str(CTX(ctx), idx, 4), NULL); }

void *duk_get_pointer(duk_context *ctx, duk_idx_t idx) { return dv_getptr(CTX(ctx), idx); }
void *duk_get_heapptr(duk_context *ctx, duk_idx_t idx) { return dv_heapptr(CTX(ctx), idx); }
duk_size_t duk_get_length(duk_context *ctx, duk_idx_t idx) { return (duk_size_t)dv_len(CTX(ctx), idx); }
duk_bool_t duk_strict_equals(duk_context *ctx, duk_idx_t idx1, duk_idx_t idx2) { return dv_sequal(CTX(ctx), idx1, idx2); }

/* --- properties: op 0 get, 1 put, 2 del, 3 has; key NULL = key on the stack,
 * key (char*)-1 = numeric index --------------------------------------------------------- */
#define KIDX ((const char *)-1)
duk_bool_t duk_get_prop(duk_context *ctx, duk_idx_t o) { return dv_prop(CTX(ctx), 0, o, NULL, 0); }
duk_bool_t duk_put_prop(duk_context *ctx, duk_idx_t o) { return dv_prop(CTX(ctx), 1, o, NULL, 0); }
duk_bool_t duk_del_prop(duk_context *ctx, duk_idx_t o) { return dv_prop(CTX(ctx), 2, o, NULL, 0); }
duk_bool_t duk_has_prop(duk_context *ctx, duk_idx_t o) { return dv_prop(CTX(ctx), 3, o, NULL, 0); }
duk_bool_t duk_get_prop_string(duk_context *ctx, duk_idx_t o, const char *key) { return dv_prop(CTX(ctx), 0, o, key, 0); }
duk_bool_t duk_put_prop_string(duk_context *ctx, duk_idx_t o, const char *key) { return dv_prop(CTX(ctx), 1, o, key, 0); }
duk_bool_t duk_del_prop_string(duk_context *ctx, duk_idx_t o, const char *key) { return dv_prop(CTX(ctx), 2, o, key, 0); }
duk_bool_t duk_get_prop_index(duk_context *ctx, duk_idx_t o, duk_uarridx_t i) { return dv_prop(CTX(ctx), 0, o, KIDX, (int)i); }
duk_bool_t duk_put_prop_index(duk_context *ctx, duk_idx_t o, duk_uarridx_t i) { return dv_prop(CTX(ctx), 1, o, KIDX, (int)i); }
duk_bool_t duk_del_prop_index(duk_context *ctx, duk_idx_t o, duk_uarridx_t i) { return dv_prop(CTX(ctx), 2, o, KIDX, (int)i); }
void duk_def_prop(duk_context *ctx, duk_idx_t obj_idx, duk_uint_t flags) { dv_defprop(CTX(ctx), obj_idx, (int)flags); }
duk_bool_t duk_get_global_string(duk_context *ctx, const char *key) { return dv_gstr(CTX(ctx), 0, key); }
duk_bool_t duk_put_global_string(duk_context *ctx, const char *key) { return dv_gstr(CTX(ctx), 1, key); }
void duk_set_prototype(duk_context *ctx, duk_idx_t idx) { dv_proto(CTX(ctx), idx); }
void duk_get_prototype(duk_context *ctx, duk_idx_t idx) { dv_getproto(CTX(ctx), idx); }
/* V8 objects are garbage collected by V8: no finalizers (the node refs they would drop leak) */
void duk_set_finalizer(duk_context *ctx, duk_idx_t idx) { (void)idx; dv_popn(CTX(ctx), 1); }
void duk_set_global_object(duk_context *ctx) { dv_setglobal(CTX(ctx)); }

/* --- calls --------------------------------------------------------------------------- */
void duk_call(duk_context *ctx, duk_idx_t nargs) { (void)dv_call(CTX(ctx), nargs, 0); }
duk_int_t duk_pcall(duk_context *ctx, duk_idx_t nargs) { return dv_call(CTX(ctx), nargs, 1); }
duk_int_t duk_pcall_method(duk_context *ctx, duk_idx_t nargs) { return dv_call(CTX(ctx), nargs, 2); }
duk_int_t duk_safe_call(duk_context *ctx, duk_safe_call_function func, void *udata,
                        duk_idx_t nargs, duk_idx_t nrets)
{
	return dv_safecall(CTX(ctx), (int)(intptr_t)func, udata, nargs, nrets);
}

duk_int_t duk_compile_raw(duk_context *ctx, const char *src_buffer, duk_size_t src_length, duk_uint_t flags)
{
	int len = 0;
	if (src_buffer != NULL)
		len = (flags & DUK_COMPILE_STRLEN) ? (int)strlen(src_buffer) : (int)src_length;
	return dv_compile(CTX(ctx), src_buffer, len, (int)flags);
}
