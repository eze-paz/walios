/* nctls.c -- the libssl half of walios-node's TLS: node's SecureContext (src/crypto/crypto_context.cc)
 * and TLSWrap's OpenSSL side (src/crypto/crypto_tls.cc, crypto_common.cc) as a flat C API.
 *
 * TLS runs over two memory BIOs, as node's NodeBIO pair: tls-wrap.js writes what the socket read
 * into enc_in and moves what OpenSSL produced in enc_out to the socket. Everything else is node's
 * C++ ported line for line; where node calls into JS from inside OpenSSL (info, cert, session,
 * keylog, ALPN, OCSP, SNI, PSK and ticket-key callbacks) this calls the one import tls_cb, which
 * crypto-binding.js answers synchronously, as node's MakeCallback does. */
#define OPENSSL_SUPPRESS_DEPRECATED 1
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <openssl/ssl.h>
#include <openssl/err.h>
#include <openssl/pem.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>
#include <openssl/pkcs12.h>
#include <openssl/rand.h>
#include <openssl/hmac.h>
#include <openssl/dh.h>
#include <openssl/ec.h>
#include <openssl/bio.h>
#include <openssl/buffer.h>

#define EXPORT(name) __attribute__((export_name(#name)))

/* JS: tls_cb(id, kind, a, b, c, d, e). For a TLSWrap id is its registry id; for kind TICKET it is the
 * SecureContext's. */
__attribute__((import_module("walios"), import_name("tls_cb")))
extern int js_tls_cb(int id, int kind, int a, int b, int c, int d, int e);

enum { CB_HS_START = 1, CB_HS_DONE, CB_CERT, CB_NEW_SESSION, CB_KEYLOG, CB_ALPN, CB_OCSP_CLIENT,
       CB_OCSP_SERVER, CB_SNI, CB_PSK_SERVER, CB_PSK_CLIENT, CB_TICKET };

__attribute__((constructor)) static void nctls_init(void)
{
	OPENSSL_init_ssl(OPENSSL_INIT_NO_LOAD_CONFIG | OPENSSL_INIT_LOAD_SSL_STRINGS | OPENSSL_INIT_LOAD_CRYPTO_STRINGS, NULL);
}

static unsigned char *dup_bytes(const void *p, size_t n, size_t *len)
{
	unsigned char *o = malloc(n ? n : 1);
	if (!o) return NULL;
	if (n) memcpy(o, p, n);
	*len = n;
	return o;
}
static unsigned char *bio_out(BIO *bio, size_t *len)
{
	BUF_MEM *m = NULL;
	BIO_get_mem_ptr(bio, &m);
	unsigned char *o = m ? dup_bytes(m->data, m->length, len) : NULL;
	BIO_free_all(bio);
	return o;
}
static BIO *mem_bio(const void *d, size_t n)
{
	BIO *b = BIO_new(BIO_s_mem());
	if (b && n && BIO_write(b, d, (int)n) != (int)n) { BIO_free_all(b); return NULL; }
	return b;
}
static int no_password_cb(char *buf, int size, int rwflag, void *u) { (void)buf; (void)size; (void)rwflag; (void)u; return 0; }
struct pass { const char *p; size_t n; int has; };
/* node's PasswordCallback: the passphrase if there is one (truncated to the buffer), else -1 */
static int password_cb(char *buf, int size, int rwflag, void *u)
{
	(void)rwflag;
	const struct pass *pw = u;
	if (!pw || !pw->has) return -1;
	size_t n = pw->n;
	if (n > (size_t)size) n = (size_t)size;
	memcpy(buf, pw->p, n);
	return (int)n;
}

/* ==== root certificates (node's src/node_root_certs.h, its bundled Mozilla store) ============ */
#define NODE_WANT_INTERNALS 1
static const char *const root_certs[] = {
#include "node_root_certs.h"
};
#undef NODE_WANT_INTERNALS
#define N_ROOT_CERTS (sizeof(root_certs) / sizeof(root_certs[0]))

EXPORT(nc_root_cert_count) int nc_root_cert_count(void) { return (int)N_ROOT_CERTS; }
EXPORT(nc_root_cert) const char *nc_root_cert(int i) { return i >= 0 && (size_t)i < N_ROOT_CERTS ? root_certs[i] : NULL; }

static X509 **bundled;           /* parsed once (InitializeBundledRootCertificates) */
static int n_bundled;
static X509 **user_roots;        /* tls.setDefaultCACertificates() (root_certs_from_users) */
static int n_user_roots = -1;    /* -1: never set */
static X509_STORE *root_store;   /* GetOrCreateRootCertStore */

static void load_bundled(void)
{
	if (bundled) return;
	bundled = calloc(N_ROOT_CERTS, sizeof(X509 *));
	for (size_t i = 0; i < N_ROOT_CERTS; i++) {
		BIO *b = BIO_new_mem_buf(root_certs[i], -1);
		X509 *x = b ? PEM_read_bio_X509(b, NULL, NULL, NULL) : NULL;
		BIO_free(b);
		if (x) bundled[n_bundled++] = x;
	}
	ERR_clear_error();
}
static X509_STORE *new_root_store(void)
{
	X509_STORE *s = X509_STORE_new();
	if (n_user_roots >= 0) {
		for (int i = 0; i < n_user_roots; i++) X509_STORE_add_cert(s, user_roots[i]);
		return s;
	}
	load_bundled();
	for (int i = 0; i < n_bundled; i++) X509_STORE_add_cert(s, bundled[i]);
	return s;
}
static X509_STORE *get_root_store(void)
{
	if (!root_store) root_store = new_root_store();
	return root_store;
}
/* resetRootCertStore(pems): records [u32 len][pem]...; n == 0 clears to an empty user set.
 * Returns the number of certificates now in the user set, or -1 if the list had none parsable. */
EXPORT(nc_reset_root_store) int nc_reset_root_store(const unsigned char *d, size_t n)
{
	X509 **xs = NULL;
	int nx = 0;
	for (size_t off = 0; off + 4 <= n;) {
		uint32_t l; memcpy(&l, d + off, 4); off += 4;
		if (off + l > n) break;
		BIO *b = BIO_new_mem_buf(d + off, (int)l);
		off += l;
		X509 *x = b ? PEM_read_bio_X509_AUX(b, NULL, no_password_cb, NULL) : NULL;
		BIO_free(b);
		if (!x) continue;
		int dup = 0;
		for (int i = 0; i < nx; i++) if (X509_cmp(xs[i], x) == 0) { dup = 1; break; }
		if (dup) { X509_free(x); continue; }
		xs = realloc(xs, (nx + 1) * sizeof(X509 *));
		xs[nx++] = x;
	}
	ERR_clear_error();
	if (n && !nx) { free(xs); return -1; }
	for (int i = 0; i < n_user_roots; i++) X509_free(user_roots[i]);
	free(user_roots);
	user_roots = xs; n_user_roots = nx;
	if (root_store) X509_STORE_free(root_store);
	root_store = n ? new_root_store() : NULL;
	return nx;
}
/* getUserRootCertificates(): PEMs joined, each ending in its END line + newline */
EXPORT(nc_user_roots_pem) unsigned char *nc_user_roots_pem(size_t *len)
{
	BIO *b = BIO_new(BIO_s_mem());
	for (int i = 0; i < n_user_roots; i++) PEM_write_bio_X509(b, user_roots[i]);
	return bio_out(b, len);
}
EXPORT(nc_user_roots_set) int nc_user_roots_set(void) { return n_user_roots >= 0; }

/* ==== SecureContext ======================================================================= */
typedef struct nc_sc {
	SSL_CTX *ctx;
	X509 *cert, *issuer;
	X509_STORE *own_store;
	int id;
	unsigned char ticket_name[16], ticket_hmac[16], ticket_aes[16];
} nc_sc;

static nc_sc *sc_of(const SSL_CTX *ctx) { return SSL_CTX_get_app_data(ctx); }

static int ticket_compat_cb(SSL *ssl, unsigned char *name, unsigned char *iv, EVP_CIPHER_CTX *ectx, HMAC_CTX *hctx, int enc)
{
	nc_sc *sc = sc_of(SSL_get_SSL_CTX(ssl));
	if (enc) {
		memcpy(name, sc->ticket_name, 16);
		if (RAND_bytes(iv, 16) != 1 ||
		    EVP_EncryptInit_ex(ectx, EVP_aes_128_cbc(), NULL, sc->ticket_aes, iv) <= 0 ||
		    HMAC_Init_ex(hctx, sc->ticket_hmac, 16, EVP_sha256(), NULL) <= 0)
			return -1;
		return 1;
	}
	if (memcmp(name, sc->ticket_name, 16) != 0) return 0;
	if (EVP_DecryptInit_ex(ectx, EVP_aes_128_cbc(), NULL, sc->ticket_aes, iv) <= 0 ||
	    HMAC_Init_ex(hctx, sc->ticket_hmac, 16, EVP_sha256(), NULL) <= 0)
		return -1;
	return 1;
}
/* SecureContext::TicketKeyCallback: JS fills io: [i32 r][i32 hmac_len][hmac 64][aes 16][name 16][iv 16] */
struct ticket_io { int32_t r, hmac_len; unsigned char hmac[64], aes[16], name[16], iv[16]; };
static int ticket_js_cb(SSL *ssl, unsigned char *name, unsigned char *iv, EVP_CIPHER_CTX *ectx, HMAC_CTX *hctx, int enc)
{
	nc_sc *sc = sc_of(SSL_get_SSL_CTX(ssl));
	struct ticket_io io;
	memset(&io, 0, sizeof io);
	memcpy(io.name, name, 16);
	memcpy(io.iv, iv, 16);
	int ok = js_tls_cb(sc->id, CB_TICKET, (int)(intptr_t)&io, enc != 0, 0, 0, 0);
	if (!ok) return -1;
	if (io.r < 0) return io.r;
	if (enc) { memcpy(name, io.name, 16); memcpy(iv, io.iv, 16); }
	HMAC_Init_ex(hctx, io.hmac, io.hmac_len, EVP_sha256(), NULL);
	if (enc) EVP_EncryptInit_ex(ectx, EVP_aes_128_cbc(), NULL, io.aes, iv);
	else EVP_DecryptInit_ex(ectx, EVP_aes_128_cbc(), NULL, io.aes, iv);
	return io.r;
}

static int tls_status_cb(SSL *s, void *arg);

#define TLS1_3_MAX TLS1_3_VERSION
/* SecureContext::Init. status: 0 ok, 1 "SSLv2 methods disabled", 2 "SSLv3 methods disabled",
 * 3 unknown method, 4 SSL_CTX_new failed, 5 ticket keys */
EXPORT(nc_sc_new) nc_sc *nc_sc_new(const char *method_name, int min_version, int max_version, int id, int *status)
{
	const SSL_METHOD *method = TLS_method();
	if (max_version == 0) max_version = TLS1_3_MAX;
	*status = 0;
	if (method_name) {
		const char *m = method_name;
#define IS(x) (strcmp(m, x) == 0)
		if (IS("SSLv2_method") || IS("SSLv2_server_method") || IS("SSLv2_client_method")) { *status = 1; return NULL; }
		else if (IS("SSLv3_method") || IS("SSLv3_server_method") || IS("SSLv3_client_method")) { *status = 2; return NULL; }
		else if (IS("SSLv23_method")) max_version = TLS1_2_VERSION;
		else if (IS("SSLv23_server_method")) { max_version = TLS1_2_VERSION; method = TLS_server_method(); }
		else if (IS("SSLv23_client_method")) { max_version = TLS1_2_VERSION; method = TLS_client_method(); }
		else if (IS("TLS_method")) { min_version = 0; max_version = TLS1_3_MAX; }
		else if (IS("TLS_server_method")) { min_version = 0; max_version = TLS1_3_MAX; method = TLS_server_method(); }
		else if (IS("TLS_client_method")) { min_version = 0; max_version = TLS1_3_MAX; method = TLS_client_method(); }
		else if (IS("TLSv1_method")) { min_version = max_version = TLS1_VERSION; }
		else if (IS("TLSv1_server_method")) { min_version = max_version = TLS1_VERSION; method = TLS_server_method(); }
		else if (IS("TLSv1_client_method")) { min_version = max_version = TLS1_VERSION; method = TLS_client_method(); }
		else if (IS("TLSv1_1_method")) { min_version = max_version = TLS1_1_VERSION; }
		else if (IS("TLSv1_1_server_method")) { min_version = max_version = TLS1_1_VERSION; method = TLS_server_method(); }
		else if (IS("TLSv1_1_client_method")) { min_version = max_version = TLS1_1_VERSION; method = TLS_client_method(); }
		else if (IS("TLSv1_2_method")) { min_version = max_version = TLS1_2_VERSION; }
		else if (IS("TLSv1_2_server_method")) { min_version = max_version = TLS1_2_VERSION; method = TLS_server_method(); }
		else if (IS("TLSv1_2_client_method")) { min_version = max_version = TLS1_2_VERSION; method = TLS_client_method(); }
		else { *status = 3; return NULL; }
#undef IS
	}
	SSL_CTX *ctx = SSL_CTX_new(method);
	if (!ctx) { *status = 4; return NULL; }
	nc_sc *sc = calloc(1, sizeof *sc);
	sc->ctx = ctx; sc->id = id;
	SSL_CTX_set_app_data(ctx, sc);
	SSL_CTX_set_options(ctx, SSL_OP_NO_SSLv2);
	SSL_CTX_set_options(ctx, SSL_OP_NO_SSLv3);
	SSL_CTX_set_options(ctx, SSL_OP_ALLOW_CLIENT_RENEGOTIATION);
	SSL_CTX_clear_mode(ctx, SSL_MODE_NO_AUTO_CHAIN);
	SSL_CTX_set_session_cache_mode(ctx, SSL_SESS_CACHE_CLIENT | SSL_SESS_CACHE_SERVER |
	                                    SSL_SESS_CACHE_NO_INTERNAL | SSL_SESS_CACHE_NO_AUTO_CLEAR);
	SSL_CTX_set_min_proto_version(ctx, min_version);
	SSL_CTX_set_max_proto_version(ctx, max_version);
	if (RAND_bytes(sc->ticket_name, 16) != 1 || RAND_bytes(sc->ticket_hmac, 16) != 1 || RAND_bytes(sc->ticket_aes, 16) != 1) {
		*status = 5;
		SSL_CTX_free(ctx); free(sc);
		return NULL;
	}
	SSL_CTX_set_tlsext_ticket_key_cb(ctx, ticket_compat_cb);
	/* ConfigureSecureContext: OCSP stapling */
	SSL_CTX_set_tlsext_status_cb(ctx, tls_status_cb);
	return sc;
}
/* SecureContext::Reset (close()) -- the SSL_CTX lives on while connections hold it */
EXPORT(nc_sc_reset) void nc_sc_reset(nc_sc *sc)
{
	if (!sc || !sc->ctx) return;
	SSL_CTX_set_app_data(sc->ctx, NULL);
	SSL_CTX_free(sc->ctx);
	sc->ctx = NULL;
	X509_free(sc->cert); sc->cert = NULL;
	X509_free(sc->issuer); sc->issuer = NULL;
}
EXPORT(nc_sc_free) void nc_sc_free(nc_sc *sc) { if (sc) { nc_sc_reset(sc); free(sc); } }
EXPORT(nc_sc_live) int nc_sc_live(nc_sc *sc) { return sc && sc->ctx; }

/* SetKey: 1 ok; 0 with the error queue set. *step: 1 PEM_read_bio_PrivateKey, 2 SSL_CTX_use_PrivateKey */
EXPORT(nc_sc_set_key) int nc_sc_set_key(nc_sc *sc, const void *d, size_t n, const char *pass, size_t plen, int has_pass, int *step)
{
	BIO *b = mem_bio(d, n);
	if (!b) return 0;
	struct pass pw = { pass, plen, has_pass };
	EVP_PKEY *k = PEM_read_bio_PrivateKey(b, NULL, password_cb, &pw);
	BIO_free_all(b);
	if (!k) { *step = 1; return 0; }
	int ok = SSL_CTX_use_PrivateKey(sc->ctx, k);
	EVP_PKEY_free(k);
	if (!ok) { *step = 2; return 0; }
	return 1;
}

static int use_certificate_chain_x(SSL_CTX *ctx, X509 *x, STACK_OF(X509) *extra, X509 **cert, X509 **issuer_out)
{
	X509 *issuer = NULL;
	int ret = SSL_CTX_use_certificate(ctx, x);
	if (ret) {
		SSL_CTX_clear_extra_chain_certs(ctx);
		for (int i = 0; i < sk_X509_num(extra); i++) {
			X509 *ca = sk_X509_value(extra, i);
			if (!SSL_CTX_add1_chain_cert(ctx, ca)) { ret = 0; issuer = NULL; break; }
			if (issuer != NULL || X509_check_issued(ca, x) != X509_V_OK) continue;
			issuer = ca;
		}
	}
	if (ret) {
		if (issuer == NULL) {
			/* X509Pointer::IssuerFrom(ctx, x) */
			X509_STORE *store = SSL_CTX_get_cert_store(ctx);
			X509_STORE_CTX *sctx = X509_STORE_CTX_new();
			X509 *iss = NULL;
			if (sctx && X509_STORE_CTX_init(sctx, store, NULL, NULL) == 1 &&
			    X509_STORE_CTX_get1_issuer(&iss, sctx, x) == 1)
				*issuer_out = iss;
			X509_STORE_CTX_free(sctx);
		} else {
			*issuer_out = X509_dup(issuer);
			if (!*issuer_out) ret = 0;
		}
	}
	if (ret && x) {
		*cert = X509_dup(x);
		if (!*cert) ret = 0;
	}
	return ret;
}
/* SetCert (AddCert + SSL_CTX_use_certificate_chain from a PEM BIO). 1 ok, 0 error queue set */
EXPORT(nc_sc_set_cert) int nc_sc_set_cert(nc_sc *sc, const void *d, size_t n)
{
	ERR_clear_error();
	X509_free(sc->cert); sc->cert = NULL;
	X509_free(sc->issuer); sc->issuer = NULL;
	BIO *in = mem_bio(d, n);
	if (!in) return 0;
	X509 *x = PEM_read_bio_X509_AUX(in, NULL, no_password_cb, NULL);
	if (!x) { BIO_free_all(in); return 0; }
	STACK_OF(X509) *extra = sk_X509_new_null();
	X509 *e;
	while ((e = PEM_read_bio_X509(in, NULL, no_password_cb, NULL))) sk_X509_push(extra, e);
	unsigned long err = ERR_peek_last_error();
	int ret = 0;
	if (ERR_GET_LIB(err) == ERR_LIB_PEM && ERR_GET_REASON(err) == PEM_R_NO_START_LINE) {
		ERR_clear_error();
		ret = use_certificate_chain_x(sc->ctx, x, extra, &sc->cert, &sc->issuer);
	}
	sk_X509_pop_free(extra, X509_free);
	X509_free(x);
	BIO_free_all(in);
	return ret;
}

static X509_STORE *own_store(nc_sc *sc)
{
	if (sc->own_store) return sc->own_store;
	X509_STORE *s = SSL_CTX_get_cert_store(sc->ctx);
	if (s == get_root_store()) {
		s = new_root_store();
		SSL_CTX_set_cert_store(sc->ctx, s);
	}
	return sc->own_store = s;
}
EXPORT(nc_sc_partial_chain) void nc_sc_partial_chain(nc_sc *sc) { X509_STORE_set_flags(own_store(sc), X509_V_FLAG_PARTIAL_CHAIN); }
EXPORT(nc_sc_add_ca) void nc_sc_add_ca(nc_sc *sc, const void *d, size_t n)
{
	BIO *b = mem_bio(d, n);
	if (!b) return;
	X509 *x;
	while ((x = PEM_read_bio_X509_AUX(b, NULL, no_password_cb, NULL))) {
		X509_STORE_add_cert(own_store(sc), x);
		SSL_CTX_add_client_CA(sc->ctx, x);
		X509_free(x);
	}
	BIO_free_all(b);
	ERR_clear_error();
}
/* AddCRL: 1 ok, 0 "Failed to parse CRL" */
EXPORT(nc_sc_add_crl) int nc_sc_add_crl(nc_sc *sc, const void *d, size_t n)
{
	BIO *b = mem_bio(d, n);
	if (!b) return 1;
	X509_CRL *crl = PEM_read_bio_X509_CRL(b, NULL, no_password_cb, NULL);
	BIO_free_all(b);
	ERR_clear_error();
	if (!crl) return 0;
	X509_STORE *s = own_store(sc);
	X509_STORE_add_crl(s, crl);
	X509_STORE_set_flags(s, X509_V_FLAG_CRL_CHECK | X509_V_FLAG_CRL_CHECK_ALL);
	X509_CRL_free(crl);
	return 1;
}
EXPORT(nc_sc_add_root_certs) void nc_sc_add_root_certs(nc_sc *sc)
{
	X509_STORE *s = get_root_store();
	X509_STORE_up_ref(s);
	SSL_CTX_set_cert_store(sc->ctx, s);
	ERR_clear_error();
}
EXPORT(nc_sc_set_ciphersuites) int nc_sc_set_ciphersuites(nc_sc *sc, const char *s) { return SSL_CTX_set_ciphersuites(sc->ctx, s); }
/* SetCiphers: 1 ok, 0 error (queue set), 2 ok: TLS1.2 list deliberately emptied */
EXPORT(nc_sc_set_ciphers) int nc_sc_set_ciphers(nc_sc *sc, const char *s)
{
	if (SSL_CTX_set_cipher_list(sc->ctx, s)) return 1;
	unsigned long err = ERR_peek_error();
	if (strlen(s) == 0 && ERR_GET_REASON(err) == SSL_R_NO_CIPHER_MATCH) { ERR_clear_error(); return 2; }
	return 0;
}
EXPORT(nc_sc_set_sigalgs) int nc_sc_set_sigalgs(nc_sc *sc, const char *s) { return (int)SSL_CTX_set1_sigalgs_list(sc->ctx, s); }
EXPORT(nc_sc_set_curves) int nc_sc_set_curves(nc_sc *sc, const char *s) { return (int)SSL_CTX_set1_curves_list(sc->ctx, s); }
/* SetDHParam: 0 ignored (unparsable), 1 ok, 2 ok but < 2048 bits, -1 < 1024 bits, -2 set failed */
EXPORT(nc_sc_set_dh) int nc_sc_set_dh(nc_sc *sc, int is_auto, const void *d, size_t n)
{
	if (is_auto) { SSL_CTX_set_dh_auto(sc->ctx, 1); return 1; }
	BIO *b = mem_bio(d, n);
	if (!b) return 0;
	DH *dh = PEM_read_bio_DHparams(b, NULL, NULL, NULL);
	BIO_free_all(b);
	ERR_clear_error();
	if (!dh) return 0;
	const BIGNUM *p;
	DH_get0_pqg(dh, &p, NULL, NULL);
	int size = BN_num_bits(p), r = 1;
	if (size < 1024) r = -1;
	else if (size < 2048) r = 2;
	if (r != -1 && !SSL_CTX_set_tmp_dh(sc->ctx, dh)) r = -2;
	DH_free(dh);
	ERR_clear_error();
	return r;
}
EXPORT(nc_sc_set_min_proto) int nc_sc_set_min_proto(nc_sc *sc, int v) { return (int)SSL_CTX_set_min_proto_version(sc->ctx, v); }
EXPORT(nc_sc_set_max_proto) int nc_sc_set_max_proto(nc_sc *sc, int v) { return (int)SSL_CTX_set_max_proto_version(sc->ctx, v); }
EXPORT(nc_sc_get_min_proto) int nc_sc_get_min_proto(nc_sc *sc) { return (int)SSL_CTX_get_min_proto_version(sc->ctx); }
EXPORT(nc_sc_get_max_proto) int nc_sc_get_max_proto(nc_sc *sc) { return (int)SSL_CTX_get_max_proto_version(sc->ctx); }
EXPORT(nc_sc_set_options) void nc_sc_set_options(nc_sc *sc, int64_t v) { SSL_CTX_set_options(sc->ctx, (long)v); }
/* SetSessionIdContext: 1 ok; else 0 and *msg = ERR_print_errors text */
EXPORT(nc_sc_set_sid_ctx) int nc_sc_set_sid_ctx(nc_sc *sc, const unsigned char *d, size_t n, unsigned char **msg, size_t *mlen)
{
	if (SSL_CTX_set_session_id_context(sc->ctx, d, (unsigned)n) == 1) return 1;
	BIO *b = BIO_new(BIO_s_mem());
	ERR_print_errors(b);
	*msg = bio_out(b, mlen);
	return 0;
}
EXPORT(nc_sc_set_timeout) void nc_sc_set_timeout(nc_sc *sc, int t) { SSL_CTX_set_timeout(sc->ctx, t); }
/* LoadPKCS12: 0 ok; 1 "Unable to load private key from PFX data"; 2 "Unable to load certificate from
 * PFX data"; 3 "Unsupported PKCS12 PFX data"; 4 error: *reason = ERR_reason_error_string or NULL */
EXPORT(nc_sc_load_pkcs12) int nc_sc_load_pkcs12(nc_sc *sc, const void *d, size_t n, const char *pass, const char **reason)
{
	int ret = 0;
	X509_free(sc->issuer); sc->issuer = NULL;
	X509_free(sc->cert); sc->cert = NULL;
	BIO *in = mem_bio(d, n);
	PKCS12 *p12 = NULL;
	EVP_PKEY *pkey = NULL;
	X509 *cert = NULL;
	STACK_OF(X509) *extra = NULL;
	if (!in || !d2i_PKCS12_bio(in, &p12)) goto done;
	if (!PKCS12_parse(p12, pass ? pass : "", &pkey, &cert, &extra)) goto done;
	if (!pkey) { ret = 1; goto out; }
	if (!cert) { ret = 2; goto out; }
	if (!use_certificate_chain_x(sc->ctx, cert, extra, &sc->cert, &sc->issuer)) goto done;
	if (!SSL_CTX_use_PrivateKey(sc->ctx, pkey)) goto done;
	for (int i = 0; i < sk_X509_num(extra); i++) {
		X509 *ca = sk_X509_value(extra, i);
		X509_STORE_add_cert(own_store(sc), ca);
		SSL_CTX_add_client_CA(sc->ctx, ca);
	}
	goto out;
done: {
		unsigned long err = ERR_get_error();
		if (ERR_GET_REASON(err) == ERR_R_UNSUPPORTED) ret = 3;
		else { ret = 4; *reason = ERR_reason_error_string(err); }
	}
out:
	EVP_PKEY_free(pkey);
	X509_free(cert);
	sk_X509_pop_free(extra, X509_free);
	PKCS12_free(p12);
	BIO_free_all(in);
	ERR_clear_error();
	return ret;
}
EXPORT(nc_sc_ticket_keys) unsigned char *nc_sc_ticket_keys(nc_sc *sc) { return sc->ticket_name; } /* name|hmac|aes, 48 bytes */
EXPORT(nc_sc_enable_ticket_cb) void nc_sc_enable_ticket_cb(nc_sc *sc) { SSL_CTX_set_tlsext_ticket_key_cb(sc->ctx, ticket_js_cb); }
EXPORT(nc_sc_cert) X509 *nc_sc_cert(nc_sc *sc, int issuer) { X509 *x = issuer ? sc->issuer : sc->cert; return x && X509_up_ref(x) == 1 ? x : NULL; }
EXPORT(nc_sc_ctx) SSL_CTX *nc_sc_ctx(nc_sc *sc) { return sc->ctx; }

/* getSSLCiphers: SSL_CTX(TLS_method) + SSL, its cipher names, then node's five TLS 1.3 names; "\n"-joined */
EXPORT(nc_ssl_ciphers) unsigned char *nc_ssl_ciphers(size_t *len)
{
	static const char *const tls13[] = { "tls_aes_256_gcm_sha384", "tls_chacha20_poly1305_sha256",
		"tls_aes_128_gcm_sha256", "tls_aes_128_ccm_8_sha256", "tls_aes_128_ccm_sha256" };
	SSL_CTX *ctx = SSL_CTX_new(TLS_method());
	SSL *ssl = ctx ? SSL_new(ctx) : NULL;
	if (!ssl) { SSL_CTX_free(ctx); return NULL; }
	BIO *b = BIO_new(BIO_s_mem());
	STACK_OF(SSL_CIPHER) *cs = SSL_get_ciphers(ssl);
	for (int i = 0; i < sk_SSL_CIPHER_num(cs); i++) BIO_printf(b, "%s\n", SSL_CIPHER_get_name(sk_SSL_CIPHER_value(cs, i)));
	for (int i = 0; i < 5; i++) BIO_printf(b, "%s\n", tls13[i]);
	SSL_free(ssl); SSL_CTX_free(ctx);
	return bio_out(b, len);
}

/* ==== TLSWrap ============================================================================= */
typedef struct nc_tls {
	SSL *ssl;
	BIO *enc_in, *enc_out;
	int id, server;
	unsigned char *alpn; size_t alpn_len;    /* server's protocols (alpn_protos_) */
	SSL_SESSION *next_sess;                  /* loadSession() */
} nc_tls;

static nc_tls *tls_of(const SSL *s) { return SSL_get_app_data(s); }

static int verify_cb(int ok, X509_STORE_CTX *ctx) { (void)ok; (void)ctx; return 1; }

static SSL_SESSION *get_session_cb(SSL *s, const unsigned char *key, int len, int *copy)
{
	(void)key; (void)len;
	nc_tls *t = tls_of(s);
	*copy = 0;
	SSL_SESSION *r = t->next_sess;
	t->next_sess = NULL;
	return r;
}
static int new_session_cb(SSL *s, SSL_SESSION *sess)
{
	nc_tls *t = tls_of(s);
	if (!t) return 0;
	js_tls_cb(t->id, CB_NEW_SESSION, (int)(intptr_t)sess, 0, 0, 0, 0);
	return 0;
}
static void keylog_cb(const SSL *s, const char *line)
{
	nc_tls *t = tls_of(s);
	if (t) js_tls_cb(t->id, CB_KEYLOG, (int)(intptr_t)line, (int)strlen(line), 0, 0, 0);
}
static void info_cb(const SSL *s, int where, int ret)
{
	(void)ret;
	if (!(where & (SSL_CB_HANDSHAKE_START | SSL_CB_HANDSHAKE_DONE))) return;
	nc_tls *t = tls_of(s);
	if (!t) return;
	if (where & SSL_CB_HANDSHAKE_START) js_tls_cb(t->id, CB_HS_START, 0, 0, 0, 0, 0);
	if ((where & SSL_CB_HANDSHAKE_DONE) && !SSL_renegotiate_pending((SSL *)s)) js_tls_cb(t->id, CB_HS_DONE, 0, 0, 0, 0, 0);
}
static int cert_cb(SSL *s, void *arg)
{
	(void)arg;
	nc_tls *t = tls_of(s);
	if (!t) return 1;
	return js_tls_cb(t->id, CB_CERT, 0, 0, 0, 0, 0);
}
static int alpn_select_cb(SSL *s, const unsigned char **out, unsigned char *outlen, const unsigned char *in, unsigned inlen, void *arg)
{
	(void)arg;
	nc_tls *t = tls_of(s);
	if (!t) return SSL_TLSEXT_ERR_NOACK;
	int r = js_tls_cb(t->id, CB_ALPN, (int)(intptr_t)in, (int)inlen, 0, 0, 0);
	if (r >= 0) {                         /* the JS ALPNCallback's offset into `in` */
		*outlen = in[r];
		*out = in + r + 1;
		return SSL_TLSEXT_ERR_OK;
	}
	if (r != -100) return SSL_TLSEXT_ERR_ALERT_FATAL;
	if (!t->alpn_len) return SSL_TLSEXT_ERR_NOACK;
	int status = SSL_select_next_proto((unsigned char **)out, outlen, t->alpn, (unsigned)t->alpn_len, in, inlen);
	return status == OPENSSL_NPN_NEGOTIATED ? SSL_TLSEXT_ERR_OK : SSL_TLSEXT_ERR_ALERT_FATAL;
}
static int tls_status_cb(SSL *s, void *arg)
{
	(void)arg;
	nc_tls *t = tls_of(s);
	if (!t) return 1;
	if (!t->server) { js_tls_cb(t->id, CB_OCSP_CLIENT, 0, 0, 0, 0, 0); return 1; }
	return js_tls_cb(t->id, CB_OCSP_SERVER, 0, 0, 0, 0, 0);
}
static int sni_cb(SSL *s, int *ad, void *arg)
{
	(void)ad; (void)arg;
	nc_tls *t = tls_of(s);
	if (!t || !SSL_get_servername(s, TLSEXT_NAMETYPE_host_name)) return SSL_TLSEXT_ERR_NOACK;
	return js_tls_cb(t->id, CB_SNI, 0, 0, 0, 0, 0);
}
static unsigned int psk_server_cb(SSL *s, const char *identity, unsigned char *psk, unsigned int max_psk_len)
{
	nc_tls *t = tls_of(s);
	if (!t) return 0;
	int r = js_tls_cb(t->id, CB_PSK_SERVER, (int)(intptr_t)identity, (int)(intptr_t)psk, (int)max_psk_len, 0, 0);
	return r > 0 ? (unsigned)r : 0;
}
static unsigned int psk_client_cb(SSL *s, const char *hint, char *identity, unsigned int max_identity_len,
                                  unsigned char *psk, unsigned int max_psk_len)
{
	nc_tls *t = tls_of(s);
	if (!t) return 0;
	int r = js_tls_cb(t->id, CB_PSK_CLIENT, (int)(intptr_t)hint, (int)(intptr_t)identity, (int)max_identity_len,
	                  (int)(intptr_t)psk, (int)max_psk_len);
	return r > 0 ? (unsigned)r : 0;
}

/* TLSWrap::TLSWrap + InitSSL */
EXPORT(nc_tls_new) nc_tls *nc_tls_new(nc_sc *sc, int server, int id)
{
	if (!sc || !sc->ctx) return NULL;
	SSL *ssl = SSL_new(sc->ctx);
	if (!ssl) return NULL;
	nc_tls *t = calloc(1, sizeof *t);
	t->ssl = ssl; t->id = id; t->server = server;
	SSL_CTX_sess_set_get_cb(sc->ctx, get_session_cb);
	SSL_CTX_sess_set_new_cb(sc->ctx, new_session_cb);
	t->enc_in = BIO_new(BIO_s_mem());
	t->enc_out = BIO_new(BIO_s_mem());
	BIO_set_mem_eof_return(t->enc_in, -1);
	BIO_set_mem_eof_return(t->enc_out, -1);
	SSL_set_bio(ssl, t->enc_in, t->enc_out);
	SSL_set_verify(ssl, SSL_VERIFY_NONE, verify_cb);
	SSL_set_mode(ssl, SSL_MODE_RELEASE_BUFFERS);
	SSL_set_mode(ssl, SSL_MODE_AUTO_RETRY);
	SSL_set_app_data(ssl, t);
	SSL_set_info_callback(ssl, info_cb);
	if (server) {
		SSL_CTX_set_tlsext_servername_callback(sc->ctx, sni_cb);
		SSL_CTX_set_tlsext_servername_arg(sc->ctx, NULL);
	}
	SSL_CTX_set_tlsext_status_cb(sc->ctx, tls_status_cb);
	SSL_set_cert_cb(ssl, cert_cb, NULL);
	if (server) SSL_set_accept_state(ssl);
	else SSL_set_connect_state(ssl);
	return t;
}
/* TLSWrap::Destroy's SSL half */
EXPORT(nc_tls_free) void nc_tls_free(nc_tls *t)
{
	if (!t) return;
	if (t->ssl) { SSL_set_app_data(t->ssl, NULL); SSL_free(t->ssl); }
	SSL_SESSION_free(t->next_sess);
	free(t->alpn);
	free(t);
}

/* ---- the byte pumps ---- */
EXPORT(nc_tls_enc_in) int nc_tls_enc_in(nc_tls *t, const void *d, int n) { return BIO_write(t->enc_in, d, n); }
EXPORT(nc_tls_enc_in_pending) int nc_tls_enc_in_pending(nc_tls *t) { return (int)BIO_pending(t->enc_in); }
EXPORT(nc_tls_enc_in_peek) int nc_tls_enc_in_peek(nc_tls *t, const unsigned char **p)
{
	char *d = NULL;
	long n = BIO_get_mem_data(t->enc_in, &d);
	*p = (const unsigned char *)d;
	return (int)n;
}
EXPORT(nc_tls_enc_out_pending) int nc_tls_enc_out_pending(nc_tls *t) { return t && t->enc_out ? (int)BIO_pending(t->enc_out) : 0; }
EXPORT(nc_tls_enc_out) int nc_tls_enc_out(nc_tls *t, void *d, int n) { int r = BIO_read(t->enc_out, d, n); return r < 0 ? 0 : r; }
/* SSL_read / SSL_write: >0 bytes, else -(SSL_get_error), taken before anything else can touch the queue */
EXPORT(nc_tls_read) int nc_tls_read(nc_tls *t, void *d, int n)
{
	int r = SSL_read(t->ssl, d, n);
	return r > 0 ? r : -SSL_get_error(t->ssl, r);
}
EXPORT(nc_tls_write) int nc_tls_write(nc_tls *t, const void *d, int n)
{
	int r = SSL_write(t->ssl, d, n);
	return r > 0 ? r : -SSL_get_error(t->ssl, r);
}
EXPORT(nc_tls_shutdown) void nc_tls_shutdown(nc_tls *t) { if (t && t->ssl && SSL_shutdown(t->ssl) == 0) SSL_shutdown(t->ssl); }
EXPORT(nc_err_mark) void nc_err_mark(void) { ERR_set_mark(); }
EXPORT(nc_err_pop_mark) void nc_err_pop_mark(void) { ERR_pop_to_mark(); }

/* GetBIOError: what ERR_print_errors_cb last printed (the newest error's line), queue emptied */
static int bio_err_cb(const char *str, size_t len, void *u)
{
	BUF_MEM **m = u;
	if (!*m) *m = BUF_MEM_new();
	BUF_MEM_grow(*m, len);
	memcpy((*m)->data, str, len);
	(*m)->length = len;
	return 0;
}
EXPORT(nc_tls_bio_error) unsigned char *nc_tls_bio_error(size_t *len)
{
	BUF_MEM *m = NULL;
	ERR_print_errors_cb(bio_err_cb, &m);
	unsigned char *o = m ? dup_bytes(m->data, m->length, len) : dup_bytes("", 0, len);
	BUF_MEM_free(m);
	return o;
}

/* ---- settings ---- */
EXPORT(nc_tls_set_verify) void nc_tls_set_verify(nc_tls *t, int mode) { SSL_set_verify(t->ssl, mode, verify_cb); }
EXPORT(nc_tls_enable_keylog) void nc_tls_enable_keylog(nc_tls *t) { SSL_CTX_set_keylog_callback(SSL_get_SSL_CTX(t->ssl), keylog_cb); }
EXPORT(nc_tls_enable_alpn_cb) void nc_tls_enable_alpn_cb(nc_tls *t) { SSL_CTX_set_alpn_select_cb(SSL_get_SSL_CTX(t->ssl), alpn_select_cb, NULL); }
EXPORT(nc_tls_set_alpn) int nc_tls_set_alpn(nc_tls *t, const unsigned char *d, size_t n)
{
	if (!t->server) return SSL_set_alpn_protos(t->ssl, d, (unsigned)n) == 0;
	free(t->alpn);
	t->alpn = dup_bytes(d, n, &t->alpn_len);
	SSL_CTX_set_alpn_select_cb(SSL_get_SSL_CTX(t->ssl), alpn_select_cb, NULL);
	return 1;
}
EXPORT(nc_tls_servername) const char *nc_tls_servername(nc_tls *t) { return t && t->ssl ? SSL_get_servername(t->ssl, TLSEXT_NAMETYPE_host_name) : NULL; }
EXPORT(nc_tls_set_servername) void nc_tls_set_servername(nc_tls *t, const char *s) { SSL_set_tlsext_host_name(t->ssl, s); }
EXPORT(nc_tls_status_type_ocsp) int nc_tls_status_type_ocsp(nc_tls *t) { return SSL_get_tlsext_status_type(t->ssl) == TLSEXT_STATUSTYPE_ocsp; }
EXPORT(nc_tls_request_ocsp) void nc_tls_request_ocsp(nc_tls *t) { SSL_set_tlsext_status_type(t->ssl, TLSEXT_STATUSTYPE_ocsp); }
/* the client's received OCSP response; NULL when none */
EXPORT(nc_tls_ocsp_resp) unsigned char *nc_tls_ocsp_resp(nc_tls *t, size_t *len)
{
	const unsigned char *r = NULL;
	long n = SSL_get_tlsext_status_ocsp_resp(t->ssl, &r);
	return r ? dup_bytes(r, (size_t)n, len) : NULL;
}
EXPORT(nc_tls_set_ocsp_resp) int nc_tls_set_ocsp_resp(nc_tls *t, const void *d, size_t n)
{
	unsigned char *p = OPENSSL_malloc(n ? n : 1);
	if (!p) return 0;
	memcpy(p, d, n);
	if (!SSL_set_tlsext_status_ocsp_resp(t->ssl, p, (long)n)) { OPENSSL_free(p); return 0; }
	return 1;
}
/* UseSNIContext + SetCACerts: 1 ok, 0 UseSNIContext failed, -1 SetCACerts failed (error queue set) */
EXPORT(nc_tls_use_ctx) int nc_tls_use_ctx(nc_tls *t, nc_sc *sc)
{
	SSL_CTX *ctx = sc->ctx;
	if (!ctx) return 0;
	X509 *x = SSL_CTX_get0_certificate(ctx);
	if (!x) return 0;
	EVP_PKEY *pkey = SSL_CTX_get0_privatekey(ctx);
	STACK_OF(X509) *chain;
	int err = SSL_CTX_get0_chain_certs(ctx, &chain);
	if (err == 1) err = SSL_use_certificate(t->ssl, x);
	if (err == 1) err = SSL_use_PrivateKey(t->ssl, pkey);
	if (err == 1 && chain != NULL) err = SSL_set1_chain(t->ssl, chain);
	if (err != 1) return 0;
	if (SSL_set1_verify_cert_store(t->ssl, SSL_CTX_get_cert_store(ctx)) != 1) return -1;
	SSL_set_client_CA_list(t->ssl, SSL_dup_CA_list(SSL_CTX_get_client_CA_list(ctx)));
	return 1;
}
/* SelectSNIContextCallback's switch: SSL_set_SSL_CTX + SetCACerts */
EXPORT(nc_tls_switch_ctx) int nc_tls_switch_ctx(nc_tls *t, nc_sc *sc)
{
	SSL_CTX_set_tlsext_status_cb(sc->ctx, tls_status_cb);
	if (SSL_set_SSL_CTX(t->ssl, sc->ctx) != sc->ctx) return 0;
	if (SSL_set1_verify_cert_store(t->ssl, SSL_CTX_get_cert_store(sc->ctx)) != 1) return 0;
	SSL_set_client_CA_list(t->ssl, SSL_dup_CA_list(SSL_CTX_get_client_CA_list(sc->ctx)));
	return 1;
}
EXPORT(nc_tls_psk_hint) int nc_tls_psk_hint(nc_tls *t, const char *h) { return SSL_use_psk_identity_hint(t->ssl, h); }
EXPORT(nc_tls_enable_psk) void nc_tls_enable_psk(nc_tls *t)
{
	SSL_set_psk_server_callback(t->ssl, psk_server_cb);
	SSL_set_psk_client_callback(t->ssl, psk_client_cb);
}
EXPORT(nc_tls_max_fragment) int nc_tls_max_fragment(nc_tls *t, int v) { return (int)SSL_set_max_send_fragment(t->ssl, v); }
EXPORT(nc_tls_renegotiate) int nc_tls_renegotiate(nc_tls *t) { return SSL_renegotiate(t->ssl); }

/* ---- sessions ---- */
EXPORT(nc_sess_der) unsigned char *nc_sess_der(SSL_SESSION *s, size_t *len)
{
	int n = s ? i2d_SSL_SESSION(s, NULL) : 0;
	if (n <= 0) return NULL;
	unsigned char *o = malloc(n), *p = o;
	i2d_SSL_SESSION(s, &p);
	*len = (size_t)n;
	return o;
}
EXPORT(nc_sess_id) unsigned char *nc_sess_id(SSL_SESSION *s, size_t *len)
{
	unsigned int n = 0;
	const unsigned char *id = SSL_SESSION_get_id(s, &n);
	return dup_bytes(id, n, len);
}
EXPORT(nc_tls_session) unsigned char *nc_tls_session(nc_tls *t, size_t *len) { return nc_sess_der(SSL_get_session(t->ssl), len); }
/* SetSession: 1 ok, 0 unparsable (ignored), -1 SSL_set_session error */
EXPORT(nc_tls_set_session) int nc_tls_set_session(nc_tls *t, const unsigned char *d, size_t n)
{
	SSL_SESSION *s = d2i_SSL_SESSION(NULL, &d, (long)n);
	if (!s) return 0;
	int ok = SSL_set_session(t->ssl, s) == 1;
	SSL_SESSION_free(s);
	return ok ? 1 : -1;
}
EXPORT(nc_tls_load_session) void nc_tls_load_session(nc_tls *t, const unsigned char *d, size_t n)
{
	SSL_SESSION *s = d2i_SSL_SESSION(NULL, &d, (long)n);
	SSL_SESSION_free(t->next_sess);
	t->next_sess = s;
}
EXPORT(nc_tls_reused) int nc_tls_reused(nc_tls *t) { return SSL_session_reused(t->ssl); }
EXPORT(nc_tls_ticket) unsigned char *nc_tls_ticket(nc_tls *t, size_t *len)
{
	SSL_SESSION *s = SSL_get_session(t->ssl);
	if (!s) return NULL;
	const unsigned char *tk = NULL;
	size_t n = 0;
	SSL_SESSION_get0_ticket(s, &tk, &n);
	return tk ? dup_bytes(tk, n, len) : NULL;
}

/* ---- connection info ---- */
EXPORT(nc_tls_version) const char *nc_tls_version(nc_tls *t) { return SSL_get_version(t->ssl); }
/* 0 name, 1 standard name, 2 version; NULL when no cipher */
EXPORT(nc_tls_cipher) const char *nc_tls_cipher(nc_tls *t, int which)
{
	const SSL_CIPHER *c = SSL_get_current_cipher(t->ssl);
	if (!c) return NULL;
	return which == 0 ? SSL_CIPHER_get_name(c) : which == 1 ? SSL_CIPHER_standard_name(c) : SSL_CIPHER_get_version(c);
}
EXPORT(nc_tls_finished) unsigned char *nc_tls_finished(nc_tls *t, int peer, size_t *len)
{
	char dummy[1];
	size_t n = peer ? SSL_get_peer_finished(t->ssl, dummy, 1) : SSL_get_finished(t->ssl, dummy, 1);
	if (!n) return NULL;
	unsigned char *o = malloc(n);
	if (peer) SSL_get_peer_finished(t->ssl, o, n); else SSL_get_finished(t->ssl, o, n);
	*len = n;
	return o;
}
EXPORT(nc_tls_alpn_selected) unsigned char *nc_tls_alpn_selected(nc_tls *t, size_t *len)
{
	const unsigned char *p = NULL;
	unsigned n = 0;
	SSL_get0_alpn_selected(t->ssl, &p, &n);
	return n ? dup_bytes(p, n, len) : NULL;
}
/* GetSharedSigalgs: "\n"-joined */
EXPORT(nc_tls_shared_sigalgs) unsigned char *nc_tls_shared_sigalgs(nc_tls *t, size_t *len)
{
	BIO *b = BIO_new(BIO_s_mem());
	int nsig = SSL_get_shared_sigalgs(t->ssl, 0, NULL, NULL, NULL, NULL, NULL);
	for (int i = 0; i < nsig; i++) {
		int hash_nid = 0, sign_nid = 0;
		SSL_get_shared_sigalgs(t->ssl, i, &sign_nid, &hash_nid, NULL, NULL, NULL);
		const char *s;
		switch (sign_nid) {
		case EVP_PKEY_RSA: s = "RSA+"; break;
		case EVP_PKEY_RSA_PSS: s = "RSA-PSS+"; break;
		case EVP_PKEY_DSA: s = "DSA+"; break;
		case EVP_PKEY_EC: s = "ECDSA+"; break;
		case NID_ED25519: s = "Ed25519+"; break;
		case NID_ED448: s = "Ed448+"; break;
		case NID_id_GostR3410_2001: s = "gost2001+"; break;
		case NID_id_GostR3410_2012_256: s = "gost2012_256+"; break;
		case NID_id_GostR3410_2012_512: s = "gost2012_512+"; break;
		default: s = NULL;
		}
		if (s) BIO_puts(b, s);
		else { const char *sn = OBJ_nid2sn(sign_nid); BIO_printf(b, "%s+", sn ? sn : "UNDEF"); }
		const char *hn = OBJ_nid2sn(hash_nid);
		BIO_printf(b, "%s\n", hn ? hn : "UNDEF");
	}
	return bio_out(b, len);
}
/* GetEphemeralKey (client): out[0] kind 0 none / 1 DH / 2 ECDH, out[1] bits; returns the curve name */
EXPORT(nc_tls_ephemeral) const char *nc_tls_ephemeral(nc_tls *t, int *out)
{
	out[0] = 0; out[1] = 0;
	EVP_PKEY *k = NULL;
	if (!SSL_get_peer_tmp_key(t->ssl, &k)) return NULL;
	int kid = EVP_PKEY_id(k);
	const char *name = NULL;
	if (kid == EVP_PKEY_DH) { out[0] = 1; out[1] = EVP_PKEY_bits(k); }
	else if (kid == EVP_PKEY_EC || kid == EVP_PKEY_X25519 || kid == EVP_PKEY_X448) {
		out[0] = 2; out[1] = EVP_PKEY_bits(k);
		if (kid == EVP_PKEY_EC) {
			const EC_KEY *ec = EVP_PKEY_get0_EC_KEY(k);
			name = OBJ_nid2sn(EC_GROUP_get_curve_name(EC_KEY_get0_group(ec)));
		} else name = OBJ_nid2sn(kid);
	}
	EVP_PKEY_free(k);
	return name;
}
EXPORT(nc_tls_export_km) int nc_tls_export_km(nc_tls *t, unsigned char *out, size_t olen, const char *label, size_t llen,
                                              const unsigned char *ctx, size_t clen, int use_ctx)
{
	return SSL_export_keying_material(t->ssl, out, olen, label, llen, ctx, clen, use_ctx);
}
/* VerifyPeerCertificate(ssl, X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT) */
EXPORT(nc_tls_verify_result) int nc_tls_verify_result(nc_tls *t)
{
	X509 *peer = SSL_get_peer_certificate(t->ssl);
	if (peer) { X509_free(peer); return (int)SSL_get_verify_result(t->ssl); }
	const SSL_CIPHER *c = SSL_get_current_cipher(t->ssl);
	const SSL_SESSION *s = SSL_get_session(t->ssl);
	if ((c && SSL_CIPHER_get_auth_nid(c) == NID_auth_psk) ||
	    (s && SSL_SESSION_get_protocol_version(s) == TLS1_3_VERSION && SSL_session_reused(t->ssl)))
		return X509_V_OK;
	return X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT;
}
EXPORT(nc_x509_verify_error_string) const char *nc_x509_verify_error_string(int e) { return X509_verify_cert_error_string(e); }
EXPORT(nc_tls_own_cert) X509 *nc_tls_own_cert(nc_tls *t)
{
	X509 *x = SSL_get_certificate(t->ssl);
	ERR_clear_error();
	return x && X509_up_ref(x) == 1 ? x : NULL;
}
/* X509Certificate::GetPeerCert: the peer's leaf (server side: SSL_get_peer_certificate, else the chain's first) */
EXPORT(nc_tls_peer_x509) X509 *nc_tls_peer_x509(nc_tls *t)
{
	X509 *x = SSL_get_peer_certificate(t->ssl);
	if (x) return x;
	STACK_OF(X509) *ch = SSL_get_peer_cert_chain(t->ssl);
	if (!ch || !sk_X509_num(ch)) return NULL;
	x = sk_X509_value(ch, 0);
	return X509_up_ref(x) == 1 ? x : NULL;
}
/* GetPeerCert's chain walk (AddIssuerChainToObject + GetLastIssuedCert): fills out[] with up-ref'd X509*
 * in issuerCertificate order, leaf first. *self = 1 when the last one is self-issued (it is its own
 * issuerCertificate). Returns the count; 0 = no peer certificate. abbreviated: just the leaf. */
EXPORT(nc_tls_peer_chain) int nc_tls_peer_chain(nc_tls *t, int abbreviated, X509 **out, int max, int *self)
{
	*self = 0;
	X509 *cert = t->server ? SSL_get_peer_certificate(t->ssl) : NULL;
	STACK_OF(X509) *ssl_certs = SSL_get_peer_cert_chain(t->ssl);
	if (!cert && (!ssl_certs || !sk_X509_num(ssl_certs))) { ERR_clear_error(); return 0; }
	if (abbreviated) {
		if (!cert) { cert = sk_X509_value(ssl_certs, 0); X509_up_ref(cert); }
		out[0] = cert;
		ERR_clear_error();
		return 1;
	}
	STACK_OF(X509) *peer = sk_X509_new_null();
	if (cert) sk_X509_push(peer, cert);
	for (int i = 0; i < sk_X509_num(ssl_certs); i++) sk_X509_push(peer, X509_dup(sk_X509_value(ssl_certs, i)));
	int n = 0;
	/* first and main certificate */
	X509 *cur = sk_X509_delete(peer, 0);
	X509_up_ref(cur);
	out[n++] = cur;
	for (;;) {
		int i;
		for (i = 0; i < sk_X509_num(peer); i++) {
			X509 *ca = sk_X509_value(peer, i);
			if (X509_check_issued(ca, cur) != X509_V_OK) continue;
			if (n < max) { X509_up_ref(ca); out[n++] = ca; }
			X509_free(cur);
			cur = sk_X509_delete(peer, i);
			break;
		}
		if (i == sk_X509_num(peer)) break;
	}
	/* GetLastIssuedCert: continue through the context's store */
	while (X509_check_issued(cur, cur) != X509_V_OK) {
		X509_STORE *store = SSL_CTX_get_cert_store(SSL_get_SSL_CTX(t->ssl));
		X509_STORE_CTX *sctx = X509_STORE_CTX_new();
		X509 *ca = NULL;
		if (!(sctx && X509_STORE_CTX_init(sctx, store, NULL, NULL) == 1 &&
		      X509_STORE_CTX_get1_issuer(&ca, sctx, cur) == 1)) ca = NULL;
		X509_STORE_CTX_free(sctx);
		if (!ca) break;
		if (n < max) { X509_up_ref(ca); out[n++] = ca; }
		if (cur == ca) { X509_free(ca); break; }
		X509_free(cur);
		cur = ca;
	}
	if (X509_check_issued(cur, cur) == X509_V_OK) *self = 1;
	X509_free(cur);
	sk_X509_pop_free(peer, X509_free);
	ERR_clear_error();
	return n;
}
