/* ncrypto.c -- the OpenSSL half of walios-node's internalBinding('crypto').
 *
 * Node's src/crypto/*.cc is C++ over V8 and libuv; walios-node's bindings are JS (crypto-binding.js),
 * so this is a flat C API over OpenSSL 3 that the JS binding calls synchronously: a standalone
 * wasm module (wasm32-wasip1, reactor) with its own memory. Buffers go in and out through
 * nc_alloc/nc_free; strings are NUL-terminated; a function that fails returns 0 / -1 and leaves
 * the OpenSSL error queue for nc_err (the JS side turns it into node's error, code and reason).
 *
 * Handles are opaque pointers (EVP_MD_CTX*, EVP_MAC_CTX*, EVP_CIPHER_CTX*, EVP_PKEY*, X509*). */
/* The RSA/EC_KEY/DH/DSA accessors node's src/crypto uses are deprecated in OpenSSL 3 but present. */
#define OPENSSL_SUPPRESS_DEPRECATED 1
#include <stdint.h>
#include <stdio.h>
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
#include <openssl/pem.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>
#include <openssl/rsa.h>
#include <openssl/dsa.h>
#include <openssl/dh.h>
#include <openssl/asn1.h>
#include <openssl/bio.h>
#include <openssl/buffer.h>
#include <time.h>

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
/* As node's array_push_back: a name counts if its implementation can be fetched -- by the
 * implementation's own name, since EVP_*_fetch does not take aliases (openssl#13832). */
static void md_cb(const OBJ_NAME *o, void *arg)
{
	const EVP_MD *real = EVP_get_digestbyname(o->name);
	if (real) {
		EVP_MD *md = EVP_MD_fetch(NULL, EVP_MD_get0_name(real), NULL);
		if (md) { list_add(arg, o->name); EVP_MD_free(md); }
	}
	ERR_clear_error();
}
static void cipher_cb(const OBJ_NAME *o, void *arg)
{
	const EVP_CIPHER *real = EVP_get_cipherbyname(o->name);
	if (real) {
		EVP_CIPHER *c = EVP_CIPHER_fetch(NULL, EVP_CIPHER_get0_name(real), NULL);
		if (c) { list_add(arg, o->name); EVP_CIPHER_free(c); }
	}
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

/* ========================================================================================
 * Milestone 2: asymmetric keys, sign/verify, RSA ciphers, ECDH/DH, X509, SPKAC.
 * Follows node v22's deps/ncrypto/ncrypto.cc and src/crypto/*.cc. Variable-size outputs are
 * malloc'd buffers the caller frees with nc_free; their length goes to *len. 0 = failure (the
 * OpenSSL error queue says why, unless noted).
 * ======================================================================================== */

/* every OpenSSL error on the queue, oldest first, as "code\ttext\n" lines; the queue is emptied.
 * Returns the number of errors (the text is cut if cap is too small). */
EXPORT(nc_err_all) int nc_err_all(char *buf, size_t cap)
{
	size_t n = 0; int count = 0;
	if (cap) buf[0] = 0;
	unsigned long e;
	while ((e = ERR_get_error()) != 0) {
		char line[300], text[256];
		ERR_error_string_n(e, text, sizeof text);
		int k = snprintf(line, sizeof line, "%lu\t%s\n", e, text);
		if (k > 0 && n + (size_t)k + 1 < cap) { memcpy(buf + n, line, k); n += k; buf[n] = 0; }
		count++;
	}
	return count;
}
EXPORT(nc_err_string) void nc_err_string(unsigned long e, char *buf, size_t len) { ERR_error_string_n(e, buf, len); }
/* errors node pushes itself before ThrowCryptoError */
EXPORT(nc_raise) void nc_raise(int which)
{
	switch (which) {
	case 0: ERR_raise(ERR_LIB_DH, DH_R_MODULUS_TOO_SMALL); break;
	case 1: ERR_raise(ERR_LIB_DH, DH_R_BAD_GENERATOR); break;
	}
}

static unsigned char *dup_out(const void *p, size_t n, size_t *len)
{
	unsigned char *o = malloc(n ? n : 1);
	if (!o) return 0;
	if (n) memcpy(o, p, n);
	*len = n;
	return o;
}
/* the memory BIO's contents as a malloc'd buffer; frees the BIO */
static unsigned char *bio_take(BIO *bio, size_t *len)
{
	if (!bio) return 0;
	BUF_MEM *m = NULL;
	BIO_get_mem_ptr(bio, &m);
	unsigned char *o = m ? dup_out(m->data, m->length, len) : 0;
	BIO_free_all(bio);
	return o;
}
static unsigned char *bn_out(const BIGNUM *bn, int pad, size_t *len)
{
	if (!bn) return 0;
	int n = BN_num_bytes(bn);
	if (pad > n) n = pad;
	unsigned char *o = malloc(n ? n : 1);
	if (!o) return 0;
	if (BN_bn2binpad(bn, o, n) < 0) { free(o); return 0; }
	*len = n;
	return o;
}
EXPORT(nc_nid2sn) const char *nc_nid2sn(int nid) { return OBJ_nid2sn(nid); }
EXPORT(nc_nid2ln) const char *nc_nid2ln(int nid) { return OBJ_nid2ln(nid); }
EXPORT(nc_sn2nid) int nc_sn2nid(const char *sn) { return OBJ_sn2nid(sn); }
EXPORT(nc_txt2nid) int nc_txt2nid(const char *t) { return OBJ_txt2nid(t); }
/* node's GetCurveFromName: a NIST name first, then a short name */
EXPORT(nc_curve_nid) int nc_curve_nid(const char *name)
{
	int nid = EC_curve_nist2nid(name);
	if (nid == NID_undef) nid = OBJ_sn2nid(name);
	return nid;
}
EXPORT(nc_curve_nist) const char *nc_curve_nist(int nid) { return EC_curve_nid2nist(nid); }

/* ---- key parsing (ncrypto EVPKeyPointer::TryParse*) -------------------------------------- */
struct pass { const char *data; size_t len; };
static int pass_cb(char *buf, int size, int rwflag, void *u)
{
	(void)rwflag;
	const struct pass *p = u;
	if (!p) return -1;
	if ((size_t)size < p->len) return -1;
	memcpy(buf, p->data, p->len);
	return (int)p->len;
}
static int no_pass_cb(char *buf, int size, int rwflag, void *u) { (void)buf; (void)size; (void)rwflag; (void)u; return 0; }

enum { PK_OK = 0, PK_NOT_RECOGNIZED = 1, PK_FAILED = 2, PK_NEED_PASSPHRASE = 3 };
enum { FMT_DER = 0, FMT_PEM = 1, FMT_JWK = 2 };
enum { ENC_PKCS1 = 0, ENC_PKCS8 = 1, ENC_SPKI = 2, ENC_SEC1 = 3 };

static EVP_PKEY *parse_pub_inner(BIO *bp, const char *name, int kind, int *status)
{
	unsigned char *der = NULL; long derlen = 0;
	BIO_reset(bp);
	ERR_set_mark();
	int r = PEM_bytes_read_bio(&der, &derlen, NULL, name, bp, NULL, NULL);
	ERR_pop_to_mark();
	if (r != 1) { *status = PK_NOT_RECOGNIZED; return NULL; }
	const unsigned char *p = der;
	EVP_PKEY *pk = NULL;
	if (kind == 0) pk = d2i_PUBKEY(NULL, &p, derlen);
	else if (kind == 1) pk = d2i_PublicKey(EVP_PKEY_RSA, NULL, &p, derlen);
	else { X509 *x = d2i_X509(NULL, &p, derlen); if (x) { pk = X509_get_pubkey(x); X509_free(x); } }
	OPENSSL_free(der);
	*status = pk ? PK_OK : PK_FAILED;
	return pk;
}
EXPORT(nc_pk_parse_public_pem) EVP_PKEY *nc_pk_parse_public_pem(const void *d, size_t n, int *status)
{
	BIO *bp = BIO_new_mem_buf(d, (int)n);
	if (!bp) { *status = PK_FAILED; return NULL; }
	EVP_PKEY *pk = NULL;
	static const char *names[3] = { "PUBLIC KEY", "RSA PUBLIC KEY", "CERTIFICATE" };
	for (int i = 0; i < 3; i++) {
		pk = parse_pub_inner(bp, names[i], i, status);
		if (*status != PK_NOT_RECOGNIZED) break;
	}
	BIO_free(bp);
	return pk;
}
EXPORT(nc_pk_parse_public_der) EVP_PKEY *nc_pk_parse_public_der(const void *d, size_t n, int type)
{
	const unsigned char *p = d;
	if (type == ENC_PKCS1) return d2i_PublicKey(EVP_PKEY_RSA, NULL, &p, (long)n);
	if (type == ENC_SPKI) return d2i_PUBKEY(NULL, &p, (long)n);
	return NULL;
}
static int asn1_seq(const unsigned char *d, size_t size, size_t *off, size_t *len)
{
	if (size < 2 || d[0] != 0x30) return 0;
	if (d[1] & 0x80) {
		size_t nb = d[1] & ~0x80;
		if (nb + 2 > size || nb > sizeof(size_t)) return 0;
		size_t l = 0;
		for (size_t i = 0; i < nb; i++) l = (l << 8) | d[i + 2];
		*off = 2 + nb; *len = size - 2 - nb < l ? size - 2 - nb : l;
	} else {
		*off = 2; *len = size - 2 < d[1] ? size - 2 : d[1];
	}
	return 1;
}
EXPORT(nc_is_rsa_private_der) int nc_is_rsa_private_der(const unsigned char *d, size_t n)
{
	size_t off, len;
	if (!asn1_seq(d, n, &off, &len)) return 0;
	return len >= 3 && d[off] == 2 && d[off + 1] == 1 && !(d[off + 2] & 0xfe);
}
static int is_encrypted_pkcs8(const unsigned char *d, size_t n)
{
	size_t off, len;
	if (!n || !asn1_seq(d, n, &off, &len)) return 0;
	return len >= 1 && d[off] != 2;
}
static EVP_PKEY *key_or_error(EVP_PKEY *pk, int had_pass, int *status)
{
	unsigned long e = ERR_peek_error();
	if (e) {
		/* node's keyOrError: only the OLDEST error counts (OpenSSL 3 PEM decoders queue
		 * "interrupted or cancelled" first, and node's tests expect that message) */
		int bad_pw = ERR_GET_LIB(e) == ERR_LIB_PEM && ERR_GET_REASON(e) == PEM_R_BAD_PASSWORD_READ;
		if (bad_pw && !had_pass) *status = PK_NEED_PASSPHRASE;
		else *status = PK_FAILED;
		EVP_PKEY_free(pk);
		return NULL;
	}
	*status = pk ? PK_OK : PK_FAILED;
	return pk;
}
EXPORT(nc_pk_parse_private) EVP_PKEY *nc_pk_parse_private(const unsigned char *d, size_t n, int format, int type,
                                                          const char *pass, size_t passlen, int haspass, int *status)
{
	BIO *bio = BIO_new_mem_buf(d, (int)n);
	if (!bio) { *status = PK_FAILED; return NULL; }
	struct pass pw = { pass ? pass : "", passlen };
	EVP_PKEY *pk = NULL;
	if (format == FMT_PEM) {
		pk = PEM_read_bio_PrivateKey(bio, NULL, pass_cb, haspass ? &pw : NULL);
		pk = key_or_error(pk, haspass, status);
	} else if (format != FMT_DER) {
		*status = PK_FAILED;
	} else if (type == ENC_PKCS1 || type == ENC_SEC1) {
		pk = key_or_error(d2i_PrivateKey_bio(bio, NULL), 0, status);
	} else if (type == ENC_PKCS8) {
		if (is_encrypted_pkcs8(d, n)) {
			pk = d2i_PKCS8PrivateKey_bio(bio, NULL, pass_cb, haspass ? &pw : NULL);
			pk = key_or_error(pk, haspass, status);
		} else {
			PKCS8_PRIV_KEY_INFO *p8 = d2i_PKCS8_PRIV_KEY_INFO_bio(bio, NULL);
			if (!p8) *status = PK_FAILED;
			else { pk = key_or_error(EVP_PKCS82PKEY(p8), 0, status); PKCS8_PRIV_KEY_INFO_free(p8); }
		}
	} else {
		*status = PK_FAILED;
	}
	BIO_free(bio);
	return pk;
}

/* ---- key writing (ncrypto writePrivateKey / writePublicKey) ------------------------------ */
EXPORT(nc_pk_write_public) unsigned char *nc_pk_write_public(EVP_PKEY *pk, int format, int type, size_t *len)
{
	BIO *bio = BIO_new(BIO_s_mem());
	if (!bio) return 0;
	int ok;
	if (type == ENC_PKCS1) {
		const RSA *rsa = EVP_PKEY_get0_RSA(pk);
		ok = format == FMT_PEM ? PEM_write_bio_RSAPublicKey(bio, rsa) == 1 : i2d_RSAPublicKey_bio(bio, rsa) == 1;
	} else {
		ok = format == FMT_PEM ? PEM_write_bio_PUBKEY(bio, pk) == 1 : i2d_PUBKEY_bio(bio, pk) == 1;
	}
	if (!ok) { BIO_free_all(bio); return 0; }
	return bio_take(bio, len);
}
/* *status: 0 ok, 1 not permitted for this key (node: Failed to encode private key, no OpenSSL error), 2 OpenSSL error */
EXPORT(nc_pk_write_private) unsigned char *nc_pk_write_private(EVP_PKEY *pk, int format, int type, const char *cipher,
                                                               const char *pass, size_t passlen, int haspass, size_t *len, int *status)
{
	*status = 2;
	const EVP_CIPHER *c = NULL;
	if (cipher) { c = EVP_get_cipherbyname(cipher); if (!c) return 0; }
	char *pdata = haspass ? (char *)(pass ? pass : "") : (c ? (char *)"" : NULL);
	int plen = haspass ? (int)passlen : 0;
	BIO *bio = BIO_new(BIO_s_mem());
	if (!bio) return 0;
	int err = 1;
	if (type == ENC_PKCS1) {
		if (EVP_PKEY_get_id(pk) != EVP_PKEY_RSA) { BIO_free_all(bio); *status = 1; return 0; }
		const RSA *rsa = EVP_PKEY_get0_RSA(pk);
		if (format == FMT_PEM) err = PEM_write_bio_RSAPrivateKey(bio, rsa, c, (unsigned char *)pdata, plen, NULL, NULL) != 1;
		else err = i2d_RSAPrivateKey_bio(bio, rsa) != 1;
	} else if (type == ENC_PKCS8) {
		if (format == FMT_PEM) err = PEM_write_bio_PKCS8PrivateKey(bio, pk, c, pdata, plen, NULL, NULL) != 1;
		else err = i2d_PKCS8PrivateKey_bio(bio, pk, c, pdata, plen, NULL, NULL) != 1;
	} else if (type == ENC_SEC1) {
		if (EVP_PKEY_get_id(pk) != EVP_PKEY_EC) { BIO_free_all(bio); *status = 1; return 0; }
		const EC_KEY *ec = EVP_PKEY_get0_EC_KEY(pk);
		if (format == FMT_PEM) err = PEM_write_bio_ECPrivateKey(bio, ec, c, (unsigned char *)pdata, plen, NULL, NULL) != 1;
		else err = i2d_ECPrivateKey_bio(bio, ec) != 1;
	} else { BIO_free_all(bio); *status = 1; return 0; }
	if (err) { BIO_free_all(bio); *status = ERR_peek_error() ? 2 : 1; return 0; }
	*status = 0;
	return bio_take(bio, len);
}

/* ---- key handles ------------------------------------------------------------------------- */
EXPORT(nc_pk_free) void nc_pk_free(EVP_PKEY *pk) { EVP_PKEY_free(pk); }
EXPORT(nc_pk_ref) EVP_PKEY *nc_pk_ref(EVP_PKEY *pk) { return EVP_PKEY_up_ref(pk) == 1 ? pk : NULL; }
EXPORT(nc_pk_id) int nc_pk_id(EVP_PKEY *pk) { return EVP_PKEY_get_id(pk); }
EXPORT(nc_pk_base_id) int nc_pk_base_id(EVP_PKEY *pk) { return EVP_PKEY_get_base_id(pk); }
EXPORT(nc_pk_bits) int nc_pk_bits(EVP_PKEY *pk) { return EVP_PKEY_get_bits(pk); }
EXPORT(nc_pk_size) int nc_pk_size(EVP_PKEY *pk) { return EVP_PKEY_get_size(pk); }
/* 1 equal, 0 not, -1 different types, -2 unsupported (EVP_PKEY_eq) */
EXPORT(nc_pk_eq) int nc_pk_eq(EVP_PKEY *a, EVP_PKEY *b) { return EVP_PKEY_eq(a, b); }
EXPORT(nc_pk_raw_public) unsigned char *nc_pk_raw_public(EVP_PKEY *pk, size_t *len)
{
	size_t n = 0;
	if (EVP_PKEY_get_raw_public_key(pk, NULL, &n) != 1) return 0;
	unsigned char *o = malloc(n ? n : 1);
	if (o && EVP_PKEY_get_raw_public_key(pk, o, &n) == 1) { *len = n; return o; }
	free(o); return 0;
}
EXPORT(nc_pk_raw_private) unsigned char *nc_pk_raw_private(EVP_PKEY *pk, size_t *len)
{
	size_t n = 0;
	if (EVP_PKEY_get_raw_private_key(pk, NULL, &n) != 1) return 0;
	unsigned char *o = malloc(n ? n : 1);
	if (o && EVP_PKEY_get_raw_private_key(pk, o, &n) == 1) { *len = n; return o; }
	free(o); return 0;
}
EXPORT(nc_pk_new_raw) EVP_PKEY *nc_pk_new_raw(int id, int priv, const unsigned char *d, size_t n)
{
	return priv ? EVP_PKEY_new_raw_private_key(id, NULL, d, n) : EVP_PKEY_new_raw_public_key(id, NULL, d, n);
}
/* checkEcKeyData: EVP_PKEY_check for a private key, the quick public check otherwise */
EXPORT(nc_pk_check) int nc_pk_check(EVP_PKEY *pk, int priv)
{
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(pk, NULL);
	if (!ctx) return 0;
	int r = priv ? EVP_PKEY_check(ctx) : EVP_PKEY_public_check_quick(ctx);
	EVP_PKEY_CTX_free(ctx);
	ERR_clear_error();
	return r == 1;
}
/* DER SPKI / PKCS#8 (webcrypto exports) */
EXPORT(nc_pk_spki_der) unsigned char *nc_pk_spki_der(EVP_PKEY *pk, size_t *len)
{
	BIO *b = BIO_new(BIO_s_mem());
	if (!b || i2d_PUBKEY_bio(b, pk) != 1) { BIO_free_all(b); return 0; }
	return bio_take(b, len);
}
EXPORT(nc_pk_pkcs8_der) unsigned char *nc_pk_pkcs8_der(EVP_PKEY *pk, size_t *len)
{
	BIO *b = BIO_new(BIO_s_mem());
	PKCS8_PRIV_KEY_INFO *p8 = EVP_PKEY2PKCS8(pk);
	if (!b || !p8 || i2d_PKCS8_PRIV_KEY_INFO_bio(b, p8) != 1) { BIO_free_all(b); PKCS8_PRIV_KEY_INFO_free(p8); return 0; }
	PKCS8_PRIV_KEY_INFO_free(p8);
	return bio_take(b, len);
}

/* ---- RSA ------------------------------------------------------------------------------------ */
/* which: 0 n, 1 e, 2 d, 3 p, 4 q, 5 dp, 6 dq, 7 qi */
EXPORT(nc_rsa_param) unsigned char *nc_rsa_param(EVP_PKEY *pk, int which, size_t *len)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	if (!rsa) return 0;
	const BIGNUM *n, *e, *d, *p, *q, *dp, *dq, *qi;
	RSA_get0_key(rsa, &n, &e, &d);
	RSA_get0_factors(rsa, &p, &q);
	RSA_get0_crt_params(rsa, &dp, &dq, &qi);
	const BIGNUM *v[8] = { n, e, d, p, q, dp, dq, qi };
	if (which < 0 || which > 7) return 0;
	return bn_out(v[which], 0, len);
}
EXPORT(nc_rsa_modulus_bits) int nc_rsa_modulus_bits(EVP_PKEY *pk)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	const BIGNUM *n = NULL;
	if (!rsa) return -1;
	RSA_get0_key(rsa, &n, NULL, NULL);
	return BN_num_bits(n);
}
/* BN_print of the modulus (toLegacy's modulus: uppercase hex) */
EXPORT(nc_rsa_modulus_hex) unsigned char *nc_rsa_modulus_hex(EVP_PKEY *pk, size_t *len)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	const BIGNUM *n = NULL;
	if (!rsa) return 0;
	RSA_get0_key(rsa, &n, NULL, NULL);
	BIO *b = BIO_new(BIO_s_mem());
	if (!b || !BN_print(b, n)) { BIO_free_all(b); return 0; }
	return bio_take(b, len);
}
EXPORT(nc_rsa_exponent_word) uint64_t nc_rsa_exponent_word(EVP_PKEY *pk)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	const BIGNUM *e = NULL;
	if (!rsa) return 0;
	RSA_get0_key(rsa, NULL, &e, NULL);
	return (uint64_t)BN_get_word(e);
}
/* i2d_RSA_PUBKEY (toLegacy's pubkey) */
EXPORT(nc_rsa_pubkey_der) unsigned char *nc_rsa_pubkey_der(EVP_PKEY *pk, size_t *len)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	if (!rsa) return 0;
	int n = i2d_RSA_PUBKEY(rsa, NULL);
	if (n < 0) return 0;
	unsigned char *o = malloc(n ? n : 1), *p = o;
	if (!o || i2d_RSA_PUBKEY(rsa, &p) < 0) { free(o); return 0; }
	*len = n;
	return o;
}
/* RSA-PSS parameters: out4 = { present, hash nid, mgf1 hash nid (0 if the mgf is not MGF1), salt length };
 * returns 0 when the key carries none */
EXPORT(nc_rsa_pss_params) int nc_rsa_pss_params(EVP_PKEY *pk, int *out4)
{
	const RSA *rsa = EVP_PKEY_get0_RSA(pk);
	if (!rsa) return 0;
	const RSA_PSS_PARAMS *params = RSA_get0_pss_params(rsa);
	if (!params) { out4[0] = 0; return 0; }
	int hash_nid = NID_sha1, mgf_nid = NID_mgf1, mgf1_hash_nid = NID_sha1;
	int64_t salt = 20;
	if (params->hashAlgorithm) { const ASN1_OBJECT *o; X509_ALGOR_get0(&o, NULL, NULL, params->hashAlgorithm); hash_nid = OBJ_obj2nid(o); }
	if (params->maskGenAlgorithm) {
		const ASN1_OBJECT *o; X509_ALGOR_get0(&o, NULL, NULL, params->maskGenAlgorithm); mgf_nid = OBJ_obj2nid(o);
		if (mgf_nid == NID_mgf1) { const ASN1_OBJECT *h; X509_ALGOR_get0(&h, NULL, NULL, params->maskHash); mgf1_hash_nid = OBJ_obj2nid(h); }
	}
	if (params->saltLength && ASN1_INTEGER_get_int64(&salt, params->saltLength) != 1) return -1;
	out4[0] = 1; out4[1] = hash_nid; out4[2] = mgf_nid == NID_mgf1 ? mgf1_hash_nid : 0; out4[3] = (int)salt;
	return 1;
}
static BIGNUM *bn_in(const unsigned char *d, size_t n) { return BN_bin2bn(d, (int)n, NULL); }
/* ImportJWKRsaKey: 0 = invalid (node: Invalid JWK RSA key) */
EXPORT(nc_rsa_from_jwk) EVP_PKEY *nc_rsa_from_jwk(int priv,
	const unsigned char *n, size_t nl, const unsigned char *e, size_t el, const unsigned char *d, size_t dl,
	const unsigned char *p, size_t pl, const unsigned char *q, size_t ql, const unsigned char *dp, size_t dpl,
	const unsigned char *dq, size_t dql, const unsigned char *qi, size_t qil)
{
	RSA *rsa = RSA_new();
	if (!rsa) return NULL;
	if (!RSA_set0_key(rsa, bn_in(n, nl), bn_in(e, el), NULL)) { RSA_free(rsa); return NULL; }
	if (priv) {
		if (!RSA_set0_key(rsa, NULL, NULL, bn_in(d, dl)) ||
		    !RSA_set0_factors(rsa, bn_in(p, pl), bn_in(q, ql)) ||
		    !RSA_set0_crt_params(rsa, bn_in(dp, dpl), bn_in(dq, dql), bn_in(qi, qil))) { RSA_free(rsa); return NULL; }
	}
	EVP_PKEY *pk = EVP_PKEY_new();
	if (!pk || EVP_PKEY_set1_RSA(pk, rsa) != 1) { EVP_PKEY_free(pk); pk = NULL; }
	RSA_free(rsa);
	return pk;
}

/* ---- EC ----------------------------------------------------------------------------------- */
static const EC_KEY *ec_of(EVP_PKEY *pk) { return EVP_PKEY_get0_EC_KEY(pk); }
EXPORT(nc_ec_curve_nid) int nc_ec_curve_nid(EVP_PKEY *pk) { const EC_KEY *ec = ec_of(pk); return ec ? EC_GROUP_get_curve_name(EC_KEY_get0_group(ec)) : 0; }
EXPORT(nc_ec_degree) int nc_ec_degree(EVP_PKEY *pk) { const EC_KEY *ec = ec_of(pk); return ec ? EC_GROUP_get_degree(EC_KEY_get0_group(ec)) : -1; }
EXPORT(nc_ec_order_bits) int nc_ec_order_bits(EVP_PKEY *pk) { const EC_KEY *ec = ec_of(pk); return ec ? EC_GROUP_order_bits(EC_KEY_get0_group(ec)) : -1; }
EXPORT(nc_ec_conv_form) int nc_ec_conv_form(EVP_PKEY *pk) { const EC_KEY *ec = ec_of(pk); return ec ? (int)EC_KEY_get_conv_form(ec) : -1; }
static unsigned char *point_out(const EC_GROUP *g, const EC_POINT *pt, int form, size_t *len)
{
	size_t n = EC_POINT_point2oct(g, pt, (point_conversion_form_t)form, NULL, 0, NULL);
	if (!n) return 0;
	unsigned char *o = malloc(n);
	if (!o || EC_POINT_point2oct(g, pt, (point_conversion_form_t)form, o, n, NULL) != n) { free(o); return 0; }
	*len = n;
	return o;
}
/* the public point in `form` (POINT_CONVERSION_*) */
EXPORT(nc_ec_point) unsigned char *nc_ec_point(EVP_PKEY *pk, int form, size_t *len)
{
	const EC_KEY *ec = ec_of(pk);
	if (!ec || !EC_KEY_get0_public_key(ec)) return 0;
	return point_out(EC_KEY_get0_group(ec), EC_KEY_get0_public_key(ec), form, len);
}
/* JWK x / y / d, padded to the field size in bytes (which: 0 x, 1 y, 2 d) */
EXPORT(nc_ec_jwk_param) unsigned char *nc_ec_jwk_param(EVP_PKEY *pk, int which, size_t *len)
{
	const EC_KEY *ec = ec_of(pk);
	if (!ec) return 0;
	const EC_GROUP *g = EC_KEY_get0_group(ec);
	int bits = EC_GROUP_get_degree(g);
	int bytes = bits / 8 + (7 + bits % 8) / 8;
	if (which == 2) return bn_out(EC_KEY_get0_private_key(ec), bytes, len);
	BIGNUM *x = BN_new(), *y = BN_new();
	unsigned char *o = 0;
	if (x && y && EC_POINT_get_affine_coordinates(g, EC_KEY_get0_public_key(ec), x, y, NULL))
		o = bn_out(which == 0 ? x : y, bytes, len);
	BN_free(x); BN_free(y);
	return o;
}
static EVP_PKEY *pk_from_ec(EC_KEY *ec)
{
	EVP_PKEY *pk = EVP_PKEY_new();
	if (!pk || EVP_PKEY_set1_EC_KEY(pk, ec) != 1) { EVP_PKEY_free(pk); pk = NULL; }
	EC_KEY_free(ec);
	return pk;
}
/* ImportJWKEcKey: 0 = invalid JWK */
EXPORT(nc_ec_from_jwk) EVP_PKEY *nc_ec_from_jwk(int nid, const unsigned char *x, size_t xl, const unsigned char *y, size_t yl,
                                               int priv, const unsigned char *d, size_t dl)
{
	EC_KEY *ec = EC_KEY_new_by_curve_name(nid);
	if (!ec) return NULL;
	BIGNUM *bx = bn_in(x, xl), *by = bn_in(y, yl);
	int ok = bx && by && EC_KEY_set_public_key_affine_coordinates(ec, bx, by) == 1;
	BN_free(bx); BN_free(by);
	if (ok && priv) { BIGNUM *bd = bn_in(d, dl); ok = bd && EC_KEY_set_private_key(ec, bd) == 1; BN_free(bd); }
	if (!ok) { EC_KEY_free(ec); return NULL; }
	return pk_from_ec(ec);
}
/* initECRaw: a public key from an encoded point */
EXPORT(nc_ec_from_point) EVP_PKEY *nc_ec_from_point(int nid, const unsigned char *d, size_t n)
{
	EC_KEY *ec = EC_KEY_new_by_curve_name(nid);
	if (!ec) return NULL;
	const EC_GROUP *g = EC_KEY_get0_group(ec);
	EC_POINT *pt = EC_POINT_new(g);
	int ok = pt && EC_POINT_oct2point(g, pt, d, n, NULL) == 1 && EC_KEY_set_public_key(ec, pt) == 1;
	EC_POINT_free(pt);
	if (!ok) { EC_KEY_free(ec); return NULL; }
	return pk_from_ec(ec);
}
/* ECKeyExportJob SPKI: re-encoded with an uncompressed point */
EXPORT(nc_ec_spki_uncompressed) unsigned char *nc_ec_spki_uncompressed(EVP_PKEY *pk, size_t *len)
{
	size_t n = 0;
	unsigned char *pt = nc_ec_point(pk, POINT_CONVERSION_UNCOMPRESSED, &n);
	if (!pt) return 0;
	EVP_PKEY *k = nc_ec_from_point(nc_ec_curve_nid(pk), pt, n);
	free(pt);
	if (!k) return 0;
	unsigned char *o = nc_pk_spki_der(k, len);
	EVP_PKEY_free(k);
	return o;
}

/* ---- DSA ---------------------------------------------------------------------------------- */
/* which: 0 bits of p (modulusLength), 1 bits of q (divisorLength) */
EXPORT(nc_dsa_bits) int nc_dsa_bits(EVP_PKEY *pk, int which)
{
	const DSA *dsa = EVP_PKEY_get0_DSA(pk);
	const BIGNUM *p, *q;
	if (!dsa) return -1;
	DSA_get0_pqg(dsa, &p, &q, NULL);
	return BN_num_bits(which ? q : p);
}

/* ---- key generation (KeyPairGenTraits::DoKeyGen + each Setup) -------------------------------- */
static EVP_PKEY *keygen_ctx(EVP_PKEY_CTX *ctx)
{
	EVP_PKEY *pk = NULL;
	if (ctx && EVP_PKEY_keygen(ctx, &pk) != 1) pk = NULL;
	EVP_PKEY_CTX_free(ctx);
	return pk;
}
static EVP_PKEY_CTX *ctx_from_params(EVP_PKEY *params)
{
	if (!params) return NULL;
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(params, NULL);
	EVP_PKEY_free(params);
	if (ctx && EVP_PKEY_keygen_init(ctx) <= 0) { EVP_PKEY_CTX_free(ctx); return NULL; }
	return ctx;
}
EXPORT(nc_keygen_rsa) EVP_PKEY *nc_keygen_rsa(int pss, int bits, uint32_t exponent, const char *md, const char *mgf1, int saltlen)
{
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(pss ? EVP_PKEY_RSA_PSS : EVP_PKEY_RSA, NULL);
	if (!ctx || EVP_PKEY_keygen_init(ctx) <= 0 || EVP_PKEY_CTX_set_rsa_keygen_bits(ctx, bits) <= 0) goto fail;
	if (exponent != 0x10001) {
		BIGNUM *bn = BN_new();
		if (!bn || !BN_set_word(bn, exponent) || EVP_PKEY_CTX_set_rsa_keygen_pubexp(ctx, bn) <= 0) { BN_free(bn); goto fail; }
	}
	if (pss) {
		const EVP_MD *m = md ? EVP_get_digestbyname(md) : NULL;
		const EVP_MD *g = mgf1 ? EVP_get_digestbyname(mgf1) : NULL;
		if (m && EVP_PKEY_CTX_set_rsa_pss_keygen_md(ctx, m) <= 0) goto fail;
		if (!g && m) g = m;
		if (g && EVP_PKEY_CTX_set_rsa_pss_keygen_mgf1_md(ctx, g) <= 0) goto fail;
		if (saltlen < 0 && m) saltlen = EVP_MD_get_size(m);
		if (saltlen >= 0 && EVP_PKEY_CTX_set_rsa_pss_keygen_saltlen(ctx, saltlen) <= 0) goto fail;
	}
	return keygen_ctx(ctx);
fail:
	EVP_PKEY_CTX_free(ctx);
	return NULL;
}
EXPORT(nc_keygen_dsa) EVP_PKEY *nc_keygen_dsa(int bits, int qbits)
{
	EVP_PKEY_CTX *pc = EVP_PKEY_CTX_new_id(EVP_PKEY_DSA, NULL);
	EVP_PKEY *params = NULL;
	if (!pc || EVP_PKEY_paramgen_init(pc) <= 0 || EVP_PKEY_CTX_set_dsa_paramgen_bits(pc, bits) <= 0 ||
	    (qbits != -1 && EVP_PKEY_CTX_set_dsa_paramgen_q_bits(pc, qbits) <= 0) || EVP_PKEY_paramgen(pc, &params) <= 0) {
		EVP_PKEY_CTX_free(pc); return NULL;
	}
	EVP_PKEY_CTX_free(pc);
	return keygen_ctx(ctx_from_params(params));
}
EXPORT(nc_keygen_ec) EVP_PKEY *nc_keygen_ec(int nid, int param_encoding)
{
	if (nid == EVP_PKEY_ED25519 || nid == EVP_PKEY_ED448 || nid == EVP_PKEY_X25519 || nid == EVP_PKEY_X448) {
		EVP_PKEY_CTX *c = EVP_PKEY_CTX_new_id(nid, NULL);
		if (c && EVP_PKEY_keygen_init(c) <= 0) { EVP_PKEY_CTX_free(c); c = NULL; }
		return keygen_ctx(c);
	}
	EVP_PKEY_CTX *pc = EVP_PKEY_CTX_new_id(EVP_PKEY_EC, NULL);
	EVP_PKEY *params = NULL;
	if (!pc || EVP_PKEY_paramgen_init(pc) <= 0 || EVP_PKEY_CTX_set_ec_paramgen_curve_nid(pc, nid) <= 0 ||
	    EVP_PKEY_CTX_set_ec_param_enc(pc, param_encoding) <= 0 || EVP_PKEY_paramgen(pc, &params) <= 0) {
		EVP_PKEY_CTX_free(pc); return NULL;
	}
	EVP_PKEY_CTX_free(pc);
	return keygen_ctx(ctx_from_params(params));
}
EXPORT(nc_keygen_nid) EVP_PKEY *nc_keygen_nid(int id)
{
	EVP_PKEY_CTX *c = EVP_PKEY_CTX_new_id(id, NULL);
	if (c && EVP_PKEY_keygen_init(c) <= 0) { EVP_PKEY_CTX_free(c); c = NULL; }
	return keygen_ctx(c);
}
/* the RFC 2409/3526 primes node's DH groups name */
static BIGNUM *dh_group(const char *name)
{
	static const struct { const char *n; BIGNUM *(*f)(BIGNUM *); } g[] = {
		{ "modp1", BN_get_rfc2409_prime_768 }, { "modp2", BN_get_rfc2409_prime_1024 }, { "modp5", BN_get_rfc3526_prime_1536 },
		{ "modp14", BN_get_rfc3526_prime_2048 }, { "modp15", BN_get_rfc3526_prime_3072 }, { "modp16", BN_get_rfc3526_prime_4096 },
		{ "modp17", BN_get_rfc3526_prime_6144 }, { "modp18", BN_get_rfc3526_prime_8192 },
	};
	for (size_t i = 0; i < sizeof g / sizeof g[0]; i++) if (OPENSSL_strcasecmp(name, g[i].n) == 0) return g[i].f(NULL);
	return NULL;
}
EXPORT(nc_dh_group_known) int nc_dh_group_known(const char *name) { BIGNUM *p = dh_group(name); BN_free(p); return p != NULL; }
static DH *dh_from(BIGNUM *p, BIGNUM *g)
{
	if (!p || !g) { BN_free(p); BN_free(g); return NULL; }
	DH *dh = DH_new();
	if (!dh || DH_set0_pqg(dh, p, NULL, g) != 1) { DH_free(dh); BN_free(p); BN_free(g); return NULL; }
	return dh;
}
static BIGNUM *bn_word(unsigned long w) { BIGNUM *b = BN_new(); if (b && !BN_set_word(b, w)) { BN_free(b); b = NULL; } return b; }
/* group != NULL: that group, generator 2; else prime bytes (p, plen) with generator, or a prime of `size` bits */
EXPORT(nc_keygen_dh) EVP_PKEY *nc_keygen_dh(const char *group, const unsigned char *p, int plen, int size, int generator)
{
	EVP_PKEY *params = NULL;
	if (group || p) {
		DH *dh = dh_from(group ? dh_group(group) : bn_in(p, plen), bn_word(group ? 2 : generator));
		if (!dh) return NULL;
		params = EVP_PKEY_new();
		if (!params || EVP_PKEY_assign_DH(params, dh) != 1) { EVP_PKEY_free(params); DH_free(dh); return NULL; }
	} else {
		EVP_PKEY_CTX *pc = EVP_PKEY_CTX_new_id(EVP_PKEY_DH, NULL);
		if (!pc || EVP_PKEY_paramgen_init(pc) <= 0 || EVP_PKEY_CTX_set_dh_paramgen_prime_len(pc, size) <= 0 ||
		    EVP_PKEY_CTX_set_dh_paramgen_generator(pc, generator) <= 0 || EVP_PKEY_paramgen(pc, &params) <= 0) {
			EVP_PKEY_CTX_free(pc); return NULL;
		}
		EVP_PKEY_CTX_free(pc);
	}
	return keygen_ctx(ctx_from_params(params));
}

/* ---- signatures ----------------------------------------------------------------------------- */
static int apply_rsa_options(EVP_PKEY *pk, EVP_PKEY_CTX *ctx, int padding, int has_salt, int salt)
{
	int id = EVP_PKEY_get_id(pk);
	if (id == EVP_PKEY_RSA || id == EVP_PKEY_RSA2 || id == EVP_PKEY_RSA_PSS) {
		if (EVP_PKEY_CTX_set_rsa_padding(ctx, padding) <= 0) return 0;
		if (padding == RSA_PKCS1_PSS_PADDING && has_salt && EVP_PKEY_CTX_set_rsa_pss_saltlen(ctx, salt) <= 0) return 0;
	}
	return 1;
}
/* Sign.sign: finishes the digest in mdctx and signs it (Node_SignFinal) */
EXPORT(nc_sign_digest) unsigned char *nc_sign_digest(EVP_PKEY *pk, EVP_MD_CTX *mdctx, int padding, int has_salt, int salt, size_t *len)
{
	unsigned char m[EVP_MAX_MD_SIZE]; unsigned int mlen;
	if (!EVP_DigestFinal_ex(mdctx, m, &mlen)) return 0;
	size_t siglen = EVP_PKEY_get_size(pk);
	unsigned char *sig = malloc(siglen ? siglen : 1);
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(pk, NULL);
	if (sig && ctx && EVP_PKEY_sign_init(ctx) > 0 && apply_rsa_options(pk, ctx, padding, has_salt, salt) &&
	    EVP_PKEY_CTX_set_signature_md(ctx, EVP_MD_CTX_get0_md(mdctx)) > 0 &&
	    EVP_PKEY_sign(ctx, sig, &siglen, m, mlen) > 0) {
		EVP_PKEY_CTX_free(ctx);
		*len = siglen;
		return sig;
	}
	EVP_PKEY_CTX_free(ctx); free(sig);
	return 0;
}
/* Verify.verify: 1 valid, 0 invalid, -1 kSignPublicKey (digest or init error) */
EXPORT(nc_verify_digest) int nc_verify_digest(EVP_PKEY *pk, EVP_MD_CTX *mdctx, int padding, int has_salt, int salt,
                                             const unsigned char *sig, size_t siglen)
{
	unsigned char m[EVP_MAX_MD_SIZE]; unsigned int mlen;
	if (!EVP_DigestFinal_ex(mdctx, m, &mlen)) return -1;
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(pk, NULL);
	int result = 0;
	if (ctx) {
		int init = EVP_PKEY_verify_init(ctx);
		if (init == -2) { EVP_PKEY_CTX_free(ctx); return -1; }
		if (init > 0 && apply_rsa_options(pk, ctx, padding, has_salt, salt) &&
		    EVP_PKEY_CTX_set_signature_md(ctx, EVP_MD_CTX_get0_md(mdctx)) > 0)
			result = EVP_PKEY_verify(ctx, sig, siglen, m, mlen) == 1;
	}
	EVP_PKEY_CTX_free(ctx);
	return result;
}
/* SignJob (EVP_DigestSign*). md may be NULL. *status: 0 ok, 1 init failed (kSignInit), 2 options/sign failed (kSignPrivateKey) */
EXPORT(nc_sign_oneshot) unsigned char *nc_sign_oneshot(EVP_PKEY *pk, const char *md, int padding, int has_salt, int salt,
                                                       const unsigned char *data, size_t n, size_t *len, int *status)
{
	EVP_MD_CTX *c = EVP_MD_CTX_new();
	EVP_PKEY_CTX *ctx = NULL;
	const EVP_MD *m = md ? EVP_get_digestbyname(md) : NULL;
	unsigned char *out = 0;
	*status = 1;
	if (!c || !EVP_DigestSignInit(c, &ctx, m, NULL, pk)) goto done;
	*status = 2;
	if (!apply_rsa_options(pk, ctx, padding, has_salt, salt)) goto done;
	int id = EVP_PKEY_get_id(pk);
	size_t siglen = 0;
	if (id == EVP_PKEY_ED25519 || id == EVP_PKEY_ED448) {
		if (!EVP_DigestSign(c, NULL, &siglen, data, n)) goto done;
		out = malloc(siglen ? siglen : 1);
		if (!out || !EVP_DigestSign(c, out, &siglen, data, n)) { free(out); out = 0; goto done; }
	} else {
		if (!EVP_DigestSignUpdate(c, data, n) || !EVP_DigestSignFinal(c, NULL, &siglen)) goto done;
		out = malloc(siglen ? siglen : 1);
		if (!out || !EVP_DigestSignFinal(c, out, &siglen)) { free(out); out = 0; goto done; }
	}
	*len = siglen; *status = 0;
done:
	EVP_MD_CTX_free(c);
	return out;
}
/* 1 valid, 0 invalid, -1 init failed, -2 options failed */
EXPORT(nc_verify_oneshot) int nc_verify_oneshot(EVP_PKEY *pk, const char *md, int padding, int has_salt, int salt,
                                               const unsigned char *sig, size_t siglen, const unsigned char *data, size_t n)
{
	EVP_MD_CTX *c = EVP_MD_CTX_new();
	EVP_PKEY_CTX *ctx = NULL;
	const EVP_MD *m = md ? EVP_get_digestbyname(md) : NULL;
	int r;
	if (!c || !EVP_DigestVerifyInit(c, &ctx, m, NULL, pk)) r = -1;
	else if (!apply_rsa_options(pk, ctx, padding, has_salt, salt)) r = -2;
	else r = EVP_DigestVerify(c, sig, siglen, data, n) == 1;
	EVP_MD_CTX_free(c);
	return r;
}
/* GetBytesOfRS: the size of r and s in an IEEE-P1363 (DSA/ECDSA) signature, 0 for other keys */
EXPORT(nc_sig_rs_bytes) int nc_sig_rs_bytes(EVP_PKEY *pk)
{
	int bits, base = EVP_PKEY_get_base_id(pk);
	if (base == EVP_PKEY_DSA) bits = BN_num_bits(DSA_get0_q(EVP_PKEY_get0_DSA(pk)));
	else if (base == EVP_PKEY_EC) bits = EC_GROUP_order_bits(EC_KEY_get0_group(EVP_PKEY_get0_EC_KEY(pk)));
	else return 0;
	return (bits + 7) / 8;
}
/* DER (r, s) -> r || s, each n bytes; 0 if the DER does not parse */
EXPORT(nc_sig_der_to_p1363) int nc_sig_der_to_p1363(const unsigned char *der, size_t len, int n, unsigned char *out)
{
	const unsigned char *p = der;
	ECDSA_SIG *s = d2i_ECDSA_SIG(NULL, &p, (long)len);
	if (!s) return 0;
	const BIGNUM *r, *ss;
	ECDSA_SIG_get0(s, &r, &ss);
	int ok = BN_bn2binpad(r, out, n) > 0 && BN_bn2binpad(ss, out + n, n) > 0;
	ECDSA_SIG_free(s);
	return ok;
}
EXPORT(nc_sig_p1363_to_der) unsigned char *nc_sig_p1363_to_der(const unsigned char *sig, int n, size_t *len)
{
	ECDSA_SIG *s = ECDSA_SIG_new();
	BIGNUM *r = BN_bin2bn(sig, n, NULL), *ss = BN_bin2bn(sig + n, n, NULL);
	if (!s || !r || !ss || ECDSA_SIG_set0(s, r, ss) != 1) { ECDSA_SIG_free(s); BN_free(r); BN_free(ss); return 0; }
	unsigned char *der = NULL;
	int k = i2d_ECDSA_SIG(s, &der);
	ECDSA_SIG_free(s);
	if (k <= 0) return 0;
	unsigned char *o = dup_out(der, k, len);
	OPENSSL_free(der);
	return o;
}

/* ---- RSA encryption (PublicKeyCipher, RSA_Cipher) --------------------------------------------- */
/* op: 0 encrypt, 1 decrypt, 2 sign (privateEncrypt), 3 verify_recover (publicDecrypt).
 * md (may be NULL) is the OAEP hash; mgf1 != 0 also sets it as the MGF1 hash (webcrypto). */
EXPORT(nc_pk_cipher) unsigned char *nc_pk_cipher(int op, EVP_PKEY *pk, int padding, const char *md, int mgf1,
                                                 const unsigned char *label, size_t labellen,
                                                 const unsigned char *data, size_t n, size_t *len)
{
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(pk, NULL);
	unsigned char *out = 0;
	size_t outlen = 0;
	int (*init)(EVP_PKEY_CTX *) = op == 0 ? EVP_PKEY_encrypt_init : op == 1 ? EVP_PKEY_decrypt_init : op == 2 ? EVP_PKEY_sign_init : EVP_PKEY_verify_recover_init;
	int (*run)(EVP_PKEY_CTX *, unsigned char *, size_t *, const unsigned char *, size_t) =
		op == 0 ? EVP_PKEY_encrypt : op == 1 ? EVP_PKEY_decrypt : op == 2 ? EVP_PKEY_sign : EVP_PKEY_verify_recover;
	if (!ctx || init(ctx) <= 0 || EVP_PKEY_CTX_set_rsa_padding(ctx, padding) <= 0) goto done;
	if (md) {
		const EVP_MD *m = EVP_get_digestbyname(md);
		if (!m || EVP_PKEY_CTX_set_rsa_oaep_md(ctx, m) <= 0) goto done;
		if (mgf1 && EVP_PKEY_CTX_set_rsa_mgf1_md(ctx, m) <= 0) goto done;
	}
	if (labellen) {
		unsigned char *l = OPENSSL_memdup(label, labellen);
		if (!l || EVP_PKEY_CTX_set0_rsa_oaep_label(ctx, l, (int)labellen) <= 0) { OPENSSL_free(l); goto done; }
	}
	if (run(ctx, NULL, &outlen, data, n) <= 0) goto done;
	out = malloc(outlen ? outlen : 1);
	if (!out || run(ctx, out, &outlen, data, n) <= 0) { free(out); out = 0; goto done; }
	*len = outlen;
done:
	EVP_PKEY_CTX_free(ctx);
	return out;
}
/* privateDecrypt with RSA_PKCS1_PADDING needs implicit rejection (OpenSSL 3.2+): -1 decrypt init failed, 0 unsupported, 1 ok */
EXPORT(nc_rsa_implicit_rejection) int nc_rsa_implicit_rejection(EVP_PKEY *pk)
{
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(pk, NULL);
	int r;
	if (!ctx || EVP_PKEY_decrypt_init(ctx) <= 0) r = -1;
	else r = EVP_PKEY_CTX_ctrl_str(ctx, "rsa_pkcs1_implicit_rejection", "1") > 0;
	EVP_PKEY_CTX_free(ctx);
	return r;
}

/* ---- key agreement ---------------------------------------------------------------------------- */
/* DHPointer::stateless / X25519 / X448: EVP_PKEY_derive, left-padded to the size derive reported */
EXPORT(nc_pk_derive) unsigned char *nc_pk_derive(EVP_PKEY *ours, EVP_PKEY *theirs, size_t *len)
{
	EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(ours, NULL);
	size_t n = 0;
	unsigned char *out = 0;
	if (!ctx || EVP_PKEY_derive_init(ctx) <= 0 || EVP_PKEY_derive_set_peer(ctx, theirs) <= 0 || EVP_PKEY_derive(ctx, NULL, &n) <= 0 || !n) goto done;
	size_t cap = n;
	out = malloc(cap);
	if (!out || EVP_PKEY_derive(ctx, out, &n) <= 0) { free(out); out = 0; goto done; }
	if (n < cap) { memmove(out + (cap - n), out, n); memset(out, 0, cap - n); }
	*len = cap;
done:
	EVP_PKEY_CTX_free(ctx);
	return out;
}
/* ECDHBitsJob for EC keys: ECDH_compute_key over the field size */
EXPORT(nc_ecdh_bits) unsigned char *nc_ecdh_bits(EVP_PKEY *priv, EVP_PKEY *pub, size_t *len)
{
	const EC_KEY *a = EVP_PKEY_get0_EC_KEY(priv), *b = EVP_PKEY_get0_EC_KEY(pub);
	if (!a || !b) return 0;
	const EC_GROUP *g = EC_KEY_get0_group(a);
	if (!g || EC_KEY_check_key(a) != 1 || EC_KEY_check_key(b) != 1) return 0;
	size_t n = (EC_GROUP_get_degree(g) + 7) / 8;
	unsigned char *out = malloc(n ? n : 1);
	if (!out || ECDH_compute_key(out, n, EC_KEY_get0_public_key(b), a, NULL) <= 0) { free(out); return 0; }
	*len = n;
	return out;
}

/* ---- the ECDH class (crypto.createECDH) -------------------------------------------------------- */
EXPORT(nc_ecdh_new) EC_KEY *nc_ecdh_new(int nid) { return EC_KEY_new_by_curve_name(nid); }
EXPORT(nc_ecdh_free) void nc_ecdh_free(EC_KEY *k) { EC_KEY_free(k); }
EXPORT(nc_ecdh_generate) int nc_ecdh_generate(EC_KEY *k) { return EC_KEY_generate_key(k) == 1; }
static EC_POINT *to_point(const EC_GROUP *g, const unsigned char *d, size_t n)
{
	EC_POINT *pt = EC_POINT_new(g);
	if (pt && EC_POINT_oct2point(g, pt, d, n, NULL) != 1) { EC_POINT_free(pt); pt = NULL; }
	return pt;
}
/* *status: 0 ok, 1 invalid key pair, 2 invalid public key (ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY), 3 compute failed */
EXPORT(nc_ecdh_compute) unsigned char *nc_ecdh_compute(EC_KEY *k, const unsigned char *d, size_t n, size_t *len, int *status)
{
	if (EC_KEY_check_key(k) != 1) { *status = 1; return 0; }
	const EC_GROUP *g = EC_KEY_get0_group(k);
	EC_POINT *pt = to_point(g, d, n);
	if (!pt) { *status = 2; return 0; }
	size_t outlen = (EC_GROUP_get_degree(g) + 7) / 8;
	unsigned char *out = malloc(outlen ? outlen : 1);
	if (!out || !ECDH_compute_key(out, outlen, pt, k, NULL)) { free(out); EC_POINT_free(pt); *status = 3; return 0; }
	EC_POINT_free(pt);
	*status = 0; *len = outlen;
	return out;
}
EXPORT(nc_ecdh_get_public) unsigned char *nc_ecdh_get_public(EC_KEY *k, int form, size_t *len)
{
	const EC_POINT *pt = EC_KEY_get0_public_key(k);
	if (!pt) return 0;
	return point_out(EC_KEY_get0_group(k), pt, form, len);
}
EXPORT(nc_ecdh_get_private) unsigned char *nc_ecdh_get_private(EC_KEY *k, size_t *len) { return bn_out(EC_KEY_get0_private_key(k), 0, len); }
/* setPrivateKey: 0 ok, 1 BN conversion failed, 2 not valid for the curve, 3 set failed, 4 public generation failed, 5 set public failed.
 * On success *k is replaced (the old key freed). */
EXPORT(nc_ecdh_set_private) int nc_ecdh_set_private(EC_KEY **k, const unsigned char *d, size_t n)
{
	BIGNUM *priv = BN_bin2bn(d, (int)n, NULL);
	if (!priv) return 1;
	const EC_GROUP *g = EC_KEY_get0_group(*k);
	BIGNUM *order = BN_new();
	int valid = order && EC_GROUP_get_order(g, order, NULL) && BN_cmp(priv, BN_value_one()) >= 0 && BN_cmp(priv, order) < 0;
	BN_free(order);
	if (!valid) { BN_free(priv); return 2; }
	EC_KEY *nk = EC_KEY_dup(*k);
	if (!nk) { BN_free(priv); return 3; }
	int ok = EC_KEY_set_private_key(nk, priv) == 1;
	BN_free(priv);
	if (!ok) { EC_KEY_free(nk); return 3; }
	const EC_GROUP *ng = EC_KEY_get0_group(nk);
	EC_POINT *pub = EC_POINT_new(ng);
	if (!pub || !EC_POINT_mul(ng, pub, EC_KEY_get0_private_key(nk), NULL, NULL, NULL)) { EC_POINT_free(pub); EC_KEY_free(nk); ERR_clear_error(); return 4; }
	if (EC_KEY_set_public_key(nk, pub) != 1) { EC_POINT_free(pub); EC_KEY_free(nk); ERR_clear_error(); return 5; }
	EC_POINT_free(pub);
	EC_KEY_free(*k); *k = nk;
	ERR_clear_error();
	return 0;
}
/* setPublicKey: 0 ok, 1 not a point, 2 set failed */
EXPORT(nc_ecdh_set_public) int nc_ecdh_set_public(EC_KEY *k, const unsigned char *d, size_t n)
{
	EC_POINT *pt = to_point(EC_KEY_get0_group(k), d, n);
	int r = !pt ? 1 : EC_KEY_set_public_key(k, pt) == 1 ? 0 : 2;
	EC_POINT_free(pt);
	ERR_clear_error();
	return r;
}
/* ECDH.convertKey: *status 0 ok, 1 group failed, 2 not a point, 3 encode failed */
EXPORT(nc_ecdh_convert) unsigned char *nc_ecdh_convert(int nid, const unsigned char *d, size_t n, int form, size_t *len, int *status)
{
	EC_GROUP *g = EC_GROUP_new_by_curve_name(nid);
	if (!g) { *status = 1; return 0; }
	EC_POINT *pt = to_point(g, d, n);
	unsigned char *o = 0;
	if (!pt) *status = 2;
	else { o = point_out(g, pt, form, len); *status = o ? 0 : 3; }
	EC_POINT_free(pt); EC_GROUP_free(g);
	ERR_clear_error();
	return o;
}

/* ---- the DiffieHellman class ------------------------------------------------------------------- */
EXPORT(nc_dh_new_size) DH *nc_dh_new_size(int bits, int generator)
{
	DH *dh = DH_new();
	if (dh && DH_generate_parameters_ex(dh, bits, generator, NULL) != 1) { DH_free(dh); dh = NULL; }
	return dh;
}
/* g == NULL: generator `gword` */
EXPORT(nc_dh_new_pg) DH *nc_dh_new_pg(const unsigned char *p, size_t pl, const unsigned char *g, size_t gl, int gword)
{
	return dh_from(bn_in(p, pl), g ? bn_in(g, gl) : bn_word(gword));
}
/* generator bytes (big-endian) as a word, for node's "generator < 2" check; -1 if they do not parse */
EXPORT(nc_bn_word) int64_t nc_bn_word(const unsigned char *d, size_t n)
{
	BIGNUM *b = BN_bin2bn(d, (int)n, NULL);
	if (!b) return -1;
	BN_ULONG w = BN_get_word(b);
	BN_free(b);
	return w > 0x7fffffff ? 0x7fffffff : (int64_t)w;
}
EXPORT(nc_dh_new_group) DH *nc_dh_new_group(const char *name) { BIGNUM *p = dh_group(name); return p ? dh_from(p, bn_word(2)) : NULL; }
EXPORT(nc_dh_free) void nc_dh_free(DH *dh) { DH_free(dh); }
EXPORT(nc_dh_generate) int nc_dh_generate(DH *dh) { int r = DH_generate_key(dh) == 1; ERR_clear_error(); return r; }
/* which: 0 p, 1 g, 2 public, 3 private */
EXPORT(nc_dh_get) unsigned char *nc_dh_get(DH *dh, int which, size_t *len)
{
	const BIGNUM *p, *g, *pub, *priv;
	DH_get0_pqg(dh, &p, NULL, &g);
	DH_get0_key(dh, &pub, &priv);
	const BIGNUM *v[4] = { p, g, pub, priv };
	return bn_out(v[which & 3], 0, len);
}
/* verifyError: DH_check codes, -1 if the check itself failed */
EXPORT(nc_dh_check) int nc_dh_check(DH *dh) { int codes = 0; int r = DH_check(dh, &codes) == 1 ? codes : -1; ERR_clear_error(); return r; }
/* checkPublicKey: 0 none, 1 invalid, 2 check failed, 3 too small, 4 too large */
EXPORT(nc_dh_check_pub) int nc_dh_check_pub(DH *dh, const unsigned char *d, size_t n)
{
	BIGNUM *k = BN_bin2bn(d, (int)n, NULL);
	int codes = 0, r;
	if (!k) r = 2;
	else if (DH_check_pub_key(dh, k, &codes) != 1) r = 2;
	else if (codes & DH_CHECK_PUBKEY_TOO_SMALL) r = 3;
	else if (codes & DH_CHECK_PUBKEY_TOO_LARGE) r = 4;
	else r = codes ? 1 : 0;
	BN_free(k);
	ERR_clear_error();
	return r;
}
/* computeSecret, left-padded to DH_size */
EXPORT(nc_dh_compute) unsigned char *nc_dh_compute(DH *dh, const unsigned char *d, size_t n, size_t *len)
{
	BIGNUM *k = BN_bin2bn(d, (int)n, NULL);
	int size = DH_size(dh);
	unsigned char *out = size > 0 ? malloc(size) : NULL;
	int got = (k && out) ? DH_compute_key(out, k, dh) : -1;
	BN_free(k);
	ERR_clear_error();
	if (got < 0) { free(out); return 0; }
	if (got < size) { memmove(out + (size - got), out, got); memset(out, 0, size - got); }
	*len = size;
	return out;
}
/* which: 0 public, 1 private */
EXPORT(nc_dh_set) int nc_dh_set(DH *dh, int which, const unsigned char *d, size_t n)
{
	BIGNUM *k = BN_bin2bn(d, (int)n, NULL);
	if (!k) return 0;
	int r = which == 0 ? DH_set0_key(dh, k, NULL) : DH_set0_key(dh, NULL, k);
	if (r != 1) BN_free(k);
	return r == 1;
}

/* ---- X509 ------------------------------------------------------------------------------------ */
static const int kFlagsRFC2253WithinUtf8JSON = XN_FLAG_RFC2253 & ~ASN1_STRFLGS_ESC_MSB & ~ASN1_STRFLGS_ESC_CTRL;
static const int kFlagsMultiline = ASN1_STRFLGS_ESC_2253 | ASN1_STRFLGS_ESC_CTRL | ASN1_STRFLGS_UTF8_CONVERT | XN_FLAG_SEP_MULTILINE | XN_FLAG_FN_SN;

static int safe_alt_name(const char *name, size_t length, int utf8)
{
	for (size_t i = 0; i < length; i++) {
		char c = name[i];
		switch (c) {
		case '"': case '\\': case ',': case '\'': return 0;
		default:
			if (utf8) { if ((unsigned char)c < ' ' || c == '\x7f') return 0; }
			else if (c < ' ' || c > '~') return 0;
		}
	}
	return 1;
}
static void print_alt_name(BIO *out, const char *name, size_t length, int utf8, const char *safe_prefix)
{
	if (safe_alt_name(name, length, utf8)) {
		if (safe_prefix) BIO_printf(out, "%s:", safe_prefix);
		BIO_write(out, name, (int)length);
		return;
	}
	BIO_write(out, "\"", 1);
	if (safe_prefix) BIO_printf(out, "%s:", safe_prefix);
	for (size_t j = 0; j < length; j++) {
		char c = name[j];
		if (c == '\\') BIO_write(out, "\\\\", 2);
		else if (c == '"') BIO_write(out, "\\\"", 2);
		else if ((c >= ' ' && c != ',' && c <= '~') || (utf8 && (c & 0x80))) BIO_write(out, &c, 1);
		else {
			static const char hex[] = "0123456789abcdef";
			char u[] = { '\\', 'u', '0', '0', hex[(c & 0xf0) >> 4], hex[c & 0x0f] };
			BIO_write(out, u, sizeof u);
		}
	}
	BIO_write(out, "\"", 1);
}
static int print_general_name(BIO *out, const GENERAL_NAME *gen)
{
	if (gen->type == GEN_DNS) {
		BIO_write(out, "DNS:", 4);
		print_alt_name(out, (const char *)gen->d.dNSName->data, gen->d.dNSName->length, 0, NULL);
	} else if (gen->type == GEN_EMAIL) {
		BIO_write(out, "email:", 6);
		print_alt_name(out, (const char *)gen->d.rfc822Name->data, gen->d.rfc822Name->length, 0, NULL);
	} else if (gen->type == GEN_URI) {
		BIO_write(out, "URI:", 4);
		print_alt_name(out, (const char *)gen->d.uniformResourceIdentifier->data, gen->d.uniformResourceIdentifier->length, 0, NULL);
	} else if (gen->type == GEN_DIRNAME) {
		BIO_printf(out, "DirName:");
		BIO *tmp = BIO_new(BIO_s_mem());
		if (!tmp || X509_NAME_print_ex(tmp, gen->d.dirn, 0, kFlagsRFC2253WithinUtf8JSON) < 0) { BIO_free(tmp); return 0; }
		char *oline = NULL;
		long nb = BIO_get_mem_data(tmp, &oline);
		print_alt_name(out, oline, nb > 0 ? (size_t)nb : 0, 1, NULL);
		BIO_free(tmp);
	} else if (gen->type == GEN_IPADD) {
		BIO_printf(out, "IP Address:");
		const ASN1_OCTET_STRING *ip = gen->d.ip;
		const unsigned char *b = ip->data;
		if (ip->length == 4) BIO_printf(out, "%d.%d.%d.%d", b[0], b[1], b[2], b[3]);
		else if (ip->length == 16) {
			for (unsigned j = 0; j < 8; j++) BIO_printf(out, j == 0 ? "%X" : ":%X", (unsigned)((b[2 * j] << 8) | b[2 * j + 1]));
		} else BIO_printf(out, "<invalid length=%d>", ip->length);
	} else if (gen->type == GEN_RID) {
		char oline[256];
		OBJ_obj2txt(oline, sizeof oline, gen->d.rid, 1);
		BIO_printf(out, "Registered ID:%s", oline);
	} else if (gen->type == GEN_OTHERNAME) {
		int unicode = 1;
		const char *prefix = NULL;
		switch (OBJ_obj2nid(gen->d.otherName->type_id)) {
		case NID_id_on_SmtpUTF8Mailbox: prefix = "SmtpUTF8Mailbox"; break;
		case NID_XmppAddr: prefix = "XmppAddr"; break;
		case NID_SRVName: prefix = "SRVName"; unicode = 0; break;
		case NID_ms_upn: prefix = "UPN"; break;
		case NID_NAIRealm: prefix = "NAIRealm"; break;
		}
		int vt = gen->d.otherName->value->type;
		if (!prefix || (unicode && vt != V_ASN1_UTF8STRING) || (!unicode && vt != V_ASN1_IA5STRING)) BIO_printf(out, "othername:<unsupported>");
		else {
			BIO_printf(out, "othername:");
			const ASN1_STRING *s = unicode ? (const ASN1_STRING *)gen->d.otherName->value->value.utf8string : (const ASN1_STRING *)gen->d.otherName->value->value.ia5string;
			print_alt_name(out, (const char *)s->data, s->length, unicode, prefix);
		}
	} else if (gen->type == GEN_X400) {
		BIO_printf(out, "X400Name:<unsupported>");
	} else if (gen->type == GEN_EDIPARTY) {
		BIO_printf(out, "EdiPartyName:<unsupported>");
	} else return 0;
	return 1;
}
static int print_san(BIO *out, X509_EXTENSION *ext)
{
	GENERAL_NAMES *names = X509V3_EXT_d2i(ext);
	if (!names) return 0;
	int ok = 1;
	for (int i = 0; i < sk_GENERAL_NAME_num(names); i++) {
		if (i) BIO_write(out, ", ", 2);
		if (!(ok = print_general_name(out, sk_GENERAL_NAME_value(names, i)))) break;
	}
	sk_GENERAL_NAME_pop_free(names, GENERAL_NAME_free);
	return ok;
}
static int print_info_access(BIO *out, X509_EXTENSION *ext)
{
	AUTHORITY_INFO_ACCESS *descs = X509V3_EXT_d2i(ext);
	if (!descs) return 0;
	int ok = 1;
	for (int i = 0; i < sk_ACCESS_DESCRIPTION_num(descs); i++) {
		ACCESS_DESCRIPTION *desc = sk_ACCESS_DESCRIPTION_value(descs, i);
		if (i) BIO_write(out, "\n", 1);
		char objtmp[80];
		i2t_ASN1_OBJECT(objtmp, sizeof objtmp, desc->method);
		BIO_printf(out, "%s - ", objtmp);
		if (!(ok = print_general_name(out, desc->location))) break;
	}
	sk_ACCESS_DESCRIPTION_pop_free(descs, ACCESS_DESCRIPTION_free);
	return ok;
}
/* *err: the OpenSSL error code when parsing fails (node throws from it) */
EXPORT(nc_x509_parse) X509 *nc_x509_parse(const unsigned char *d, size_t n, unsigned long *err)
{
	ERR_clear_error();
	BIO *bio = BIO_new_mem_buf(d, (int)n);
	X509 *x = NULL;
	if (bio) {
		x = PEM_read_bio_X509_AUX(bio, NULL, no_pass_cb, NULL);
		if (!x) { BIO_reset(bio); x = d2i_X509_bio(bio, NULL); }
	}
	*err = x ? 0 : ERR_get_error();
	BIO_free(bio);
	ERR_clear_error();
	return x;
}
EXPORT(nc_x509_free) void nc_x509_free(X509 *x) { X509_free(x); }
EXPORT(nc_x509_ref) X509 *nc_x509_ref(X509 *x) { return X509_up_ref(x) == 1 ? x : NULL; }
/* which: 0 subject, 1 issuer, 2 subjectAltName, 3 infoAccess, 4 validFrom, 5 validTo, 6 serial (hex), 7 PEM, 8 DER.
 * 0 = undefined (node returns undefined for these when absent) */
EXPORT(nc_x509_text) unsigned char *nc_x509_text(X509 *x, int which, size_t *len)
{
	ERR_clear_error();
	BIO *b = BIO_new(BIO_s_mem());
	int ok = b != NULL;
	if (ok) switch (which) {
	case 0: ok = X509_NAME_print_ex(b, X509_get_subject_name(x), 0, kFlagsMultiline) > 0; break;
	case 1: ok = X509_NAME_print_ex(b, X509_get_issuer_name(x), 0, kFlagsMultiline) > 0; break;
	case 2: { int i = X509_get_ext_by_NID(x, NID_subject_alt_name, -1); ok = i >= 0 && print_san(b, X509_get_ext(x, i)); break; }
	case 3: { int i = X509_get_ext_by_NID(x, NID_info_access, -1); ok = i >= 0 && print_info_access(b, X509_get_ext(x, i)); break; }
	case 4: ASN1_TIME_print(b, X509_get_notBefore(x)); break;
	case 5: ASN1_TIME_print(b, X509_get_notAfter(x)); break;
	case 6: {
		ASN1_INTEGER *sn = X509_get_serialNumber(x);
		BIGNUM *bn = sn ? ASN1_INTEGER_to_BN(sn, NULL) : NULL;
		char *hex = bn ? BN_bn2hex(bn) : NULL;
		ok = hex != NULL;
		if (ok) BIO_puts(b, hex);
		OPENSSL_free(hex); BN_free(bn);
		break;
	}
	case 7: ok = PEM_write_bio_X509(b, x) > 0; break;
	case 8: ok = i2d_X509_bio(b, x) > 0; break;
	default: ok = 0;
	}
	ERR_clear_error();
	if (!ok) { BIO_free_all(b); return 0; }
	return bio_take(b, len);
}
static int64_t days_from_epoch(int64_t y, unsigned m, unsigned d)
{
	y -= m <= 2;
	const int64_t era = (y >= 0 ? y : y - 399) / 400;
	const unsigned yoe = (unsigned)(y - era * 400);
	const unsigned doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
	const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
	return era * 146097 + (int64_t)doe - 719468;
}
/* validFromDate / validToDate: seconds since the epoch (which 0 notBefore, 1 notAfter) */
EXPORT(nc_x509_time) int64_t nc_x509_time(X509 *x, int which)
{
	struct tm t;
	memset(&t, 0, sizeof t);
	ASN1_TIME_to_tm(which ? X509_get0_notAfter(x) : X509_get0_notBefore(x), &t);
	int64_t year = t.tm_year + 1900;
	int month = t.tm_mon;
	if (month > 11) { year += month / 12; month %= 12; }
	else if (month < 0) { int yd = (11 - month) / 12; year -= yd; month += 12 * yd; }
	int64_t days = days_from_epoch(year, month + 1, t.tm_mday);
	return 60 * (60 * (24 * days + t.tm_hour) + t.tm_min) + t.tm_sec;
}
/* "AB:CD:..." with md (sha1/sha256/sha512); 0 = undefined */
EXPORT(nc_x509_fingerprint) unsigned char *nc_x509_fingerprint(X509 *x, const char *md, size_t *len)
{
	const EVP_MD *m = EVP_get_digestbyname(md);
	unsigned char d[EVP_MAX_MD_SIZE]; unsigned int n = 0;
	if (!m || !X509_digest(x, m, d, &n) || !n) return 0;
	static const char hex[] = "0123456789ABCDEF";
	unsigned char *o = malloc(n * 3);
	if (!o) return 0;
	for (unsigned i = 0; i < n; i++) { o[3 * i] = hex[d[i] >> 4]; o[3 * i + 1] = hex[d[i] & 15]; if (i + 1 < n) o[3 * i + 2] = ':'; }
	*len = n * 3 - 1;
	return o;
}
/* ext_key_usage OIDs, newline-separated; 0 = undefined (no extension) */
EXPORT(nc_x509_keyusage) unsigned char *nc_x509_keyusage(X509 *x, size_t *len)
{
	STACK_OF(ASN1_OBJECT) *eku = X509_get_ext_d2i(x, NID_ext_key_usage, NULL, NULL);
	ERR_clear_error();
	if (!eku) return 0;
	BIO *b = BIO_new(BIO_s_mem());
	for (int i = 0; b && i < sk_ASN1_OBJECT_num(eku); i++) {
		char buf[256];
		if (OBJ_obj2txt(buf, sizeof buf, sk_ASN1_OBJECT_value(eku, i), 1) >= 0) { BIO_puts(b, buf); BIO_write(b, "\n", 1); }
	}
	sk_ASN1_OBJECT_pop_free(eku, ASN1_OBJECT_free);
	return bio_take(b, len);
}
/* *err: OpenSSL error code on failure */
EXPORT(nc_x509_pubkey) EVP_PKEY *nc_x509_pubkey(X509 *x, unsigned long *err)
{
	ERR_clear_error();
	EVP_PKEY *pk = X509_get_pubkey(x);
	*err = pk ? 0 : ERR_get_error();
	ERR_clear_error();
	return pk;
}
EXPORT(nc_x509_is_ca) int nc_x509_is_ca(X509 *x) { int r = X509_check_ca(x) == 1; ERR_clear_error(); return r; }
EXPORT(nc_x509_issued_by) int nc_x509_issued_by(X509 *x, X509 *issuer) { int r = X509_check_issued(issuer, x) == X509_V_OK; ERR_clear_error(); return r; }
EXPORT(nc_x509_check_private) int nc_x509_check_private(X509 *x, EVP_PKEY *pk) { int r = X509_check_private_key(x, pk) == 1; ERR_clear_error(); return r; }
EXPORT(nc_x509_verify) int nc_x509_verify(X509 *x, EVP_PKEY *pk) { int r = X509_verify(x, pk) == 1; ERR_clear_error(); return r; }
/* checkHost / checkEmail / checkIP: X509_check_* results (1 match, 0 no match, -2 invalid name, else failed).
 * checkHost's matched name (if any) is a malloc'd string in *peer. */
EXPORT(nc_x509_check_host) int nc_x509_check_host(X509 *x, const char *name, size_t n, unsigned flags, char **peer)
{
	char *p = NULL;
	int r = X509_check_host(x, name, n, flags, &p);
	*peer = NULL;
	if (r == 1 && p) { size_t k = strlen(p); *peer = malloc(k + 1); if (*peer) memcpy(*peer, p, k + 1); }
	OPENSSL_free(p);
	ERR_clear_error();
	return r;
}
EXPORT(nc_x509_check_email) int nc_x509_check_email(X509 *x, const char *name, size_t n, unsigned flags) { int r = X509_check_email(x, name, n, flags); ERR_clear_error(); return r; }
EXPORT(nc_x509_check_ip) int nc_x509_check_ip(X509 *x, const char *ip, unsigned flags) { int r = X509_check_ip_asc(x, ip, flags); ERR_clear_error(); return r; }
/* toLegacy's subject/issuer objects: entries as [u32 klen][key][u32 vlen][value]...; vlen 0xffffffff = undefined */
EXPORT(nc_x509_name_entries) unsigned char *nc_x509_name_entries(X509 *x, int which, size_t *len)
{
	X509_NAME *name = which ? X509_get_issuer_name(x) : X509_get_subject_name(x);
	BIO *b = BIO_new(BIO_s_mem());
	int cnt = X509_NAME_entry_count(name);
	for (int i = 0; b && i < cnt; i++) {
		X509_NAME_ENTRY *e = X509_NAME_get_entry(name, i);
		const ASN1_OBJECT *obj = X509_NAME_ENTRY_get_object(e);
		char buf[80];
		const char *key;
		int nid = OBJ_obj2nid(obj);
		if (nid != NID_undef) key = OBJ_nid2sn(nid);
		else { OBJ_obj2txt(buf, sizeof buf, obj, 1); key = buf; }
		uint32_t kl = (uint32_t)strlen(key);
		BIO_write(b, &kl, 4); BIO_write(b, key, (int)kl);
		unsigned char *v = NULL;
		int vl = ASN1_STRING_to_UTF8(&v, X509_NAME_ENTRY_get_data(e));
		uint32_t vlen = vl < 0 ? 0xffffffffu : (uint32_t)vl;
		BIO_write(b, &vlen, 4);
		if (vl > 0) BIO_write(b, v, vl);
		OPENSSL_free(v);
	}
	ERR_clear_error();
	return bio_take(b, len);
}

/* ---- SPKAC (crypto.Certificate) -------------------------------------------------------------- */
EXPORT(nc_spkac_verify) int nc_spkac_verify(const char *d, size_t n)
{
	NETSCAPE_SPKI *spki = NETSCAPE_SPKI_b64_decode(d, (int)n);
	int r = 0;
	if (spki) {
		EVP_PKEY *pk = X509_PUBKEY_get(spki->spkac->pubkey);
		r = pk ? NETSCAPE_SPKI_verify(spki, pk) > 0 : 0;
		EVP_PKEY_free(pk);
		NETSCAPE_SPKI_free(spki);
	}
	ERR_clear_error();
	return r;
}
EXPORT(nc_spkac_pubkey) unsigned char *nc_spkac_pubkey(const char *d, size_t n, size_t *len)
{
	NETSCAPE_SPKI *spki = NETSCAPE_SPKI_b64_decode(d, (int)n);
	unsigned char *o = 0;
	if (spki) {
		EVP_PKEY *pk = NETSCAPE_SPKI_get_pubkey(spki);
		BIO *b = BIO_new(BIO_s_mem());
		if (pk && b && PEM_write_bio_PUBKEY(b, pk) > 0) { o = bio_take(b, len); b = NULL; }
		BIO_free_all(b); EVP_PKEY_free(pk); NETSCAPE_SPKI_free(spki);
	}
	ERR_clear_error();
	return o;
}
EXPORT(nc_spkac_challenge) unsigned char *nc_spkac_challenge(const char *d, size_t n, size_t *len)
{
	NETSCAPE_SPKI *sp = NETSCAPE_SPKI_b64_decode(d, (int)n);
	unsigned char *o = 0;
	if (sp) {
		unsigned char *buf = NULL;
		int k = ASN1_STRING_to_UTF8(&buf, sp->spkac->challenge);
		if (k >= 0) o = dup_out(buf, k, len);
		OPENSSL_free(buf);
		NETSCAPE_SPKI_free(sp);
	}
	ERR_clear_error();
	return o;
}

/* ---- Sign/Verify (crypto.createSign) digest contexts: "dss1" is SHA1, as node's SignBase::Init */
EXPORT(nc_sign_md_new) EVP_MD_CTX *nc_sign_md_new(const char *name, int *status)
{
	if (OPENSSL_strcasecmp(name, "dss1") == 0) name = "SHA1";
	const EVP_MD *md = EVP_get_digestbyname(name);
	if (!md) { *status = 1; return NULL; }   /* kSignUnknownDigest */
	EVP_MD_CTX *c = EVP_MD_CTX_new();
	if (!c || !EVP_DigestInit_ex(c, md, NULL)) { EVP_MD_CTX_free(c); *status = 2; return NULL; }   /* kSignInit */
	*status = 0;
	return c;
}
