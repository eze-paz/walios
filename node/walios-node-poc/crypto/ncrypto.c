/* ncrypto.c -- the OpenSSL half of walios-node's internalBinding('crypto').
 *
 * Node's src/crypto/*.cc is C++ over V8 and libuv; walios-node's bindings are JS (crypto-binding.js),
 * so this is a flat C API over OpenSSL 3 that the JS binding calls synchronously: a standalone
 * wasm module (wasm32-wasip1, reactor) with its own memory. Buffers go in and out through
 * nc_alloc/nc_free; strings are NUL-terminated; a function that fails returns 0 / -1 and leaves
 * the OpenSSL error queue for nc_err (the JS side turns it into node's error, code and reason).
 *
 * Handles are opaque pointers (EVP_MD_CTX*, EVP_MAC_CTX*, EVP_CIPHER_CTX*, EVP_PKEY*, X509*). */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/core_names.h>
#include <openssl/params.h>
#include <openssl/kdf.h>
#include <openssl/rand.h>
#include <openssl/crypto.h>
#include <openssl/opensslv.h>
#include <openssl/objects.h>
#include <openssl/bn.h>
#include <openssl/ec.h>

#define EXPORT(name) __attribute__((export_name(#name)))

/* ---- init ------------------------------------------------------------------------------- */
/* Runs from _initialize (reactor constructors). No openssl.cnf: a wasm reactor has no files, and
 * OpenSSL's default init would fopen one (wasi-libc then looks for preopened directories). */
__attribute__((constructor)) static void nc_init(void)
{
	OPENSSL_init_crypto(OPENSSL_INIT_NO_LOAD_CONFIG | OPENSSL_INIT_ADD_ALL_CIPHERS | OPENSSL_INIT_ADD_ALL_DIGESTS, NULL);
}

/* ---- memory + errors ------------------------------------------------------------------- */
EXPORT(nc_alloc) void *nc_alloc(size_t n) { return malloc(n ? n : 1); }
EXPORT(nc_free) void nc_free(void *p) { free(p); }

/* The oldest error on the queue (what node reports): its packed code, and the text in buf. */
EXPORT(nc_err) unsigned long nc_err(char *buf, size_t len)
{
	unsigned long e = ERR_peek_error();
	if (buf && len) { buf[0] = 0; if (e) ERR_error_string_n(e, buf, len); }
	return e;
}
EXPORT(nc_err_lib) const char *nc_err_lib(unsigned long e) { return ERR_lib_error_string(e); }
EXPORT(nc_err_reason) const char *nc_err_reason(unsigned long e) { return ERR_reason_error_string(e); }
EXPORT(nc_err_clear) void nc_err_clear(void) { ERR_clear_error(); }

EXPORT(nc_version) const char *nc_version(void) { return OPENSSL_VERSION_STR; }

/* ---- names ------------------------------------------------------------------------------ */
/* getHashes/getCiphers/getCurves: newline-separated lists written into a malloc'd string. */
struct list { char *s; size_t n, cap; };
static void list_add(struct list *l, const char *name)
{
	size_t k = strlen(name);
	if (l->n + k + 2 > l->cap) { l->cap = (l->n + k + 2) * 2; l->s = realloc(l->s, l->cap); }
	memcpy(l->s + l->n, name, k); l->n += k; l->s[l->n++] = '\n'; l->s[l->n] = 0;
}
static void md_cb(const OBJ_NAME *o, void *arg)
{
	EVP_MD *md = EVP_MD_fetch(NULL, o->name, NULL);
	if (md) { list_add(arg, o->name); EVP_MD_free(md); }
	ERR_clear_error();
}
static void cipher_cb(const OBJ_NAME *o, void *arg)
{
	EVP_CIPHER *c = EVP_CIPHER_fetch(NULL, o->name, NULL);
	if (c) { list_add(arg, o->name); EVP_CIPHER_free(c); }
	ERR_clear_error();
}
EXPORT(nc_list) char *nc_list(int which)  /* 0 hashes, 1 ciphers, 2 curves */
{
	struct list l = { 0 };
	l.s = malloc(1); l.s[0] = 0; l.cap = 1;
	if (which == 0) OBJ_NAME_do_all_sorted(OBJ_NAME_TYPE_MD_METH, md_cb, &l);
	else if (which == 1) OBJ_NAME_do_all_sorted(OBJ_NAME_TYPE_CIPHER_METH, cipher_cb, &l);
	else {
		size_t n = EC_get_builtin_curves(NULL, 0);
		EC_builtin_curve *c = malloc(sizeof *c * (n ? n : 1));
		EC_get_builtin_curves(c, n);
		for (size_t i = 0; i < n; i++) list_add(&l, OBJ_nid2sn(c[i].nid));
		free(c);
	}
	return l.s;
}

/* ---- hashes ----------------------------------------------------------------------------- */
/* EVP_MD_get_flags (EVP_MD_FLAG_XOF = 0x2), or 0 for an unknown digest */
EXPORT(nc_md_flags) unsigned long nc_md_flags(const char *name)
{
	const EVP_MD *md = EVP_get_digestbyname(name);
	return md ? EVP_MD_get_flags(md) : 0;
}
EXPORT(nc_md_size) int nc_md_size(const char *name)
{
	const EVP_MD *md = EVP_get_digestbyname(name);
	return md ? EVP_MD_get_size(md) : -1;
}
EXPORT(nc_md_new) EVP_MD_CTX *nc_md_new(const char *name)
{
	const EVP_MD *md = EVP_get_digestbyname(name);
	if (!md) return 0;
	EVP_MD_CTX *c = EVP_MD_CTX_new();
	if (!c || EVP_DigestInit_ex(c, md, NULL) != 1) { EVP_MD_CTX_free(c); return 0; }
	return c;
}
EXPORT(nc_md_copy) EVP_MD_CTX *nc_md_copy(EVP_MD_CTX *src)
{
	EVP_MD_CTX *c = EVP_MD_CTX_new();
	if (!c || EVP_MD_CTX_copy_ex(c, src) != 1) { EVP_MD_CTX_free(c); return 0; }
	return c;
}
EXPORT(nc_md_update) int nc_md_update(EVP_MD_CTX *c, const void *p, size_t n) { return EVP_DigestUpdate(c, p, n) == 1; }
/* out must hold max(EVP_MAX_MD_SIZE, xoflen); xoflen > 0 for XOFs (shake*). Returns the length. */
EXPORT(nc_md_final) int nc_md_final(EVP_MD_CTX *c, unsigned char *out, int xoflen)
{
	unsigned int n = 0;
	const EVP_MD *md = EVP_MD_CTX_get0_md(c);
	if (xoflen >= 0 && (EVP_MD_get_flags(md) & EVP_MD_FLAG_XOF)) {
		if (xoflen == 0) return 0;
		return EVP_DigestFinalXOF(c, out, (size_t)xoflen) == 1 ? xoflen : -1;
	}
	return EVP_DigestFinal_ex(c, out, &n) == 1 ? (int)n : -1;
}
EXPORT(nc_md_free) void nc_md_free(EVP_MD_CTX *c) { EVP_MD_CTX_free(c); }

/* ---- HMAC (EVP_MAC) --------------------------------------------------------------------- */
EXPORT(nc_hmac_new) EVP_MAC_CTX *nc_hmac_new(const char *digest, const void *key, size_t klen)
{
	if (!EVP_get_digestbyname(digest)) return 0;
	EVP_MAC *mac = EVP_MAC_fetch(NULL, "HMAC", NULL);
	if (!mac) return 0;
	EVP_MAC_CTX *c = EVP_MAC_CTX_new(mac);
	EVP_MAC_free(mac);
	OSSL_PARAM ps[2] = { OSSL_PARAM_construct_utf8_string(OSSL_MAC_PARAM_DIGEST, (char *)digest, 0), OSSL_PARAM_construct_end() };
	static const unsigned char zero = 0;
	if (!c || EVP_MAC_init(c, klen ? key : &zero, klen, ps) != 1) { EVP_MAC_CTX_free(c); return 0; }
	return c;
}
EXPORT(nc_hmac_update) int nc_hmac_update(EVP_MAC_CTX *c, const void *p, size_t n) { return EVP_MAC_update(c, p, n) == 1; }
EXPORT(nc_hmac_final) int nc_hmac_final(EVP_MAC_CTX *c, unsigned char *out, size_t cap)
{
	size_t n = 0;
	return EVP_MAC_final(c, out, &n, cap) == 1 ? (int)n : -1;
}
EXPORT(nc_hmac_free) void nc_hmac_free(EVP_MAC_CTX *c) { EVP_MAC_CTX_free(c); }

/* ---- KDFs ------------------------------------------------------------------------------- */
EXPORT(nc_pbkdf2) int nc_pbkdf2(const char *digest, const void *pass, size_t plen, const void *salt, size_t slen,
                               int iter, unsigned char *out, size_t olen)
{
	const EVP_MD *md = EVP_get_digestbyname(digest);
	if (!md) return 0;
	return PKCS5_PBKDF2_HMAC(pass, (int)plen, salt, (int)slen, iter, md, (int)olen, out) == 1;
}
EXPORT(nc_scrypt) int nc_scrypt(const void *pass, size_t plen, const void *salt, size_t slen,
                               uint64_t N, uint64_t r, uint64_t p, uint64_t maxmem, unsigned char *out, size_t olen)
{
	return EVP_PBE_scrypt(pass, plen, salt, slen, N, r, p, maxmem, out, olen) == 1;
}
/* scrypt's parameter check alone (node validates before running the job) */
EXPORT(nc_scrypt_check) int nc_scrypt_check(uint64_t N, uint64_t r, uint64_t p, uint64_t maxmem)
{
	return EVP_PBE_scrypt(NULL, 0, NULL, 0, N, r, p, maxmem, NULL, 0) == 1;
}
EXPORT(nc_hkdf) int nc_hkdf(const char *digest, const void *key, size_t klen, const void *salt, size_t slen,
                           const void *info, size_t ilen, unsigned char *out, size_t olen)
{
	EVP_KDF *kdf = EVP_KDF_fetch(NULL, "HKDF", NULL);
	if (!kdf) return 0;
	EVP_KDF_CTX *c = EVP_KDF_CTX_new(kdf);
	EVP_KDF_free(kdf);
	static const unsigned char zero = 0;
	OSSL_PARAM ps[5], *q = ps;
	*q++ = OSSL_PARAM_construct_utf8_string(OSSL_KDF_PARAM_DIGEST, (char *)digest, 0);
	*q++ = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_KEY, (void *)(klen ? key : &zero), klen);
	*q++ = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_SALT, (void *)(slen ? salt : &zero), slen);
	*q++ = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_INFO, (void *)(ilen ? info : &zero), ilen);
	*q = OSSL_PARAM_construct_end();
	int ok = c && EVP_KDF_derive(c, out, olen, ps) == 1;
	EVP_KDF_CTX_free(c);
	return ok;
}

/* ---- ciphers ---------------------------------------------------------------------------- */
/* nc_cipher_info: key length, iv length, block size, mode (EVP_CIPH_*_MODE), nid; -1 if unknown */
EXPORT(nc_cipher_info) int nc_cipher_info(const char *name, int *out5)
{
	const EVP_CIPHER *c = EVP_get_cipherbyname(name);
	if (!c) return -1;
	out5[0] = EVP_CIPHER_get_key_length(c);
	out5[1] = EVP_CIPHER_get_iv_length(c);
	out5[2] = EVP_CIPHER_get_block_size(c);
	out5[3] = EVP_CIPHER_get_mode(c);
	out5[4] = EVP_CIPHER_get_nid(c);
	return 0;
}
EXPORT(nc_cipher_name_by_nid) const char *nc_cipher_name_by_nid(int nid) { const EVP_CIPHER *c = EVP_get_cipherbynid(nid); return c ? EVP_CIPHER_get0_name(c) : 0; }
/* create: name, encrypt flag; key/iv are set by nc_cipher_init (after AEAD length setup) */
EXPORT(nc_cipher_new) EVP_CIPHER_CTX *nc_cipher_new(const char *name, int enc)
{
	const EVP_CIPHER *c = EVP_get_cipherbyname(name);
	if (!c) return 0;
	EVP_CIPHER_CTX *x = EVP_CIPHER_CTX_new();
	if (x && EVP_CIPHER_get_mode(c) == EVP_CIPH_WRAP_MODE) EVP_CIPHER_CTX_set_flags(x, EVP_CIPHER_CTX_FLAG_WRAP_ALLOW);   /* id-aes*-wrap, as node */
	if (!x || EVP_CipherInit_ex(x, c, NULL, NULL, NULL, enc) != 1) { EVP_CIPHER_CTX_free(x); return 0; }
	return x;
}
EXPORT(nc_cipher_set_ivlen) int nc_cipher_set_ivlen(EVP_CIPHER_CTX *x, int ivlen) { return EVP_CIPHER_CTX_ctrl(x, EVP_CTRL_AEAD_SET_IVLEN, ivlen, NULL) == 1; }
EXPORT(nc_cipher_set_taglen) int nc_cipher_set_taglen(EVP_CIPHER_CTX *x, int taglen) { return EVP_CIPHER_CTX_ctrl(x, EVP_CTRL_AEAD_SET_TAG, taglen, NULL) == 1; }
EXPORT(nc_cipher_set_keylen) int nc_cipher_set_keylen(EVP_CIPHER_CTX *x, int keylen) { return EVP_CIPHER_CTX_set_key_length(x, keylen) == 1; }
EXPORT(nc_cipher_init) int nc_cipher_init(EVP_CIPHER_CTX *x, const void *key, const void *iv, int enc)
{
	return EVP_CipherInit_ex(x, NULL, NULL, key, iv, enc) == 1;
}
EXPORT(nc_cipher_keylen) int nc_cipher_keylen(EVP_CIPHER_CTX *x) { return EVP_CIPHER_CTX_get_key_length(x); }
EXPORT(nc_cipher_ivlen) int nc_cipher_ivlen(EVP_CIPHER_CTX *x) { return EVP_CIPHER_CTX_get_iv_length(x); }
EXPORT(nc_cipher_block) int nc_cipher_block(EVP_CIPHER_CTX *x) { return EVP_CIPHER_CTX_get_block_size(x); }
EXPORT(nc_cipher_mode) int nc_cipher_mode(EVP_CIPHER_CTX *x) { return EVP_CIPHER_CTX_get_mode(x); }
EXPORT(nc_cipher_set_padding) int nc_cipher_set_padding(EVP_CIPHER_CTX *x, int pad) { return EVP_CIPHER_CTX_set_padding(x, pad) == 1; }
/* CCM needs the total plaintext length before AAD/data: in = NULL, inlen = length */
EXPORT(nc_cipher_update) int nc_cipher_update(EVP_CIPHER_CTX *x, unsigned char *out, const void *in, int inlen)
{
	int n = 0;
	return EVP_CipherUpdate(x, out, &n, in, inlen) == 1 ? n : -1;
}
EXPORT(nc_cipher_aad) int nc_cipher_aad(EVP_CIPHER_CTX *x, const void *aad, int len)
{
	int n = 0;
	return EVP_CipherUpdate(x, NULL, &n, aad, len) == 1;
}
EXPORT(nc_cipher_final) int nc_cipher_final(EVP_CIPHER_CTX *x, unsigned char *out)
{
	int n = 0;
	return EVP_CipherFinal_ex(x, out, &n) == 1 ? n : -1;
}
EXPORT(nc_cipher_get_tag) int nc_cipher_get_tag(EVP_CIPHER_CTX *x, unsigned char *tag, int len) { return EVP_CIPHER_CTX_ctrl(x, EVP_CTRL_AEAD_GET_TAG, len, tag) == 1; }
EXPORT(nc_cipher_set_tag) int nc_cipher_set_tag(EVP_CIPHER_CTX *x, const unsigned char *tag, int len) { return EVP_CIPHER_CTX_ctrl(x, EVP_CTRL_AEAD_SET_TAG, len, (void *)tag) == 1; }
EXPORT(nc_cipher_free) void nc_cipher_free(EVP_CIPHER_CTX *x) { EVP_CIPHER_CTX_free(x); }

/* ---- random ----------------------------------------------------------------------------- */
EXPORT(nc_rand) int nc_rand(unsigned char *out, int n) { return RAND_bytes(out, n) == 1; }

/* ---- primes ----------------------------------------------------------------------------- */
/* bits, safe, add/rem (big-endian, may be empty) -> big-endian prime in out (cap bytes); returns length */
EXPORT(nc_prime_gen) int nc_prime_gen(int bits, int safe, const void *add, int addlen, const void *rem, int remlen, unsigned char *out, int cap)
{
	BIGNUM *p = BN_new(), *a = addlen ? BN_bin2bn(add, addlen, NULL) : NULL, *r = remlen ? BN_bin2bn(rem, remlen, NULL) : NULL;
	int n = -1;
	if (p && BN_generate_prime_ex(p, bits, safe, a, r, NULL) == 1 && BN_num_bytes(p) <= cap) n = BN_bn2bin(p, out);
	BN_free(p); BN_free(a); BN_free(r);
	return n;
}
EXPORT(nc_prime_check) int nc_prime_check(const void *cand, int len, int checks)
{
	BIGNUM *p = BN_bin2bn(cand, len, NULL);
	BN_CTX *ctx = BN_CTX_new();
	int r = p && ctx ? BN_check_prime(p, ctx, NULL) : -1;
	(void)checks;
	BN_free(p); BN_CTX_free(ctx);
	return r;
}

/* OpenSSL's own "bignum too long" on the error queue, for a candidate the JS side measured as too
 * big for BN_bin2bn (> INT_MAX/(4*BN_BITS2) words): node throws it at job construction */
EXPORT(nc_raise_bn_too_long) void nc_raise_bn_too_long(void) { ERR_raise(ERR_LIB_BN, BN_R_BIGNUM_TOO_LONG); }

/* EVP_BytesToKey with MD5, count 1: crypto.createCipher(name, password)'s key and iv */
EXPORT(nc_bytes_to_key) int nc_bytes_to_key(const char *cipher, const void *pass, int plen, unsigned char *key, unsigned char *iv)
{
	const EVP_CIPHER *c = EVP_get_cipherbyname(cipher);
	if (!c) return 0;
	return EVP_BytesToKey(c, EVP_md5(), NULL, pass, plen, 1, key, iv) > 0;
}

/* ---- constant-time compare -------------------------------------------------------------- */
EXPORT(nc_memcmp) int nc_memcmp(const void *a, const void *b, size_t n) { return CRYPTO_memcmp(a, b, n); }
