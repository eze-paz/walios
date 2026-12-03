/* nzlib.c -- the native half of walios-node's internalBinding('zlib'): node v22's
 * src/node_zlib.cc compression contexts (ZlibContext, BrotliEncoderContext,
 * BrotliDecoderContext, ZstdCompressContext, ZstdDecompressContext) ported to C over zlib 1.3.1,
 * brotli 1.1.0 and zstd 1.5.7, the versions node v22.23.2 bundles. zlib-binding.js (JS) is the
 * CompressionStream / AsyncWrap half: it owns argument checking, the write-in-progress state,
 * callbacks and errors, and copies the caller's input/output windows in and out of this
 * module's memory around each nz_work().
 *
 * One stream = one `struct nz` (nz_new(mode) .. nz_destroy). The last CompressionError of a
 * stream is kept in it: functions that can fail return 1 on error, then nz_err_message /
 * nz_err_code / nz_err_num read it (NUL-terminated strings in this memory). */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "zlib.h"
#include "brotli/decode.h"
#include "brotli/encode.h"
#include "zstd.h"
#include "zstd_errors.h"

#define EXPORT(name) __attribute__((export_name(#name)))

enum { NONE, DEFLATE, INFLATE, GZIP, GUNZIP, DEFLATERAW, INFLATERAW, UNZIP,
       BROTLI_DECODE, BROTLI_ENCODE, ZSTD_COMPRESS, ZSTD_DECOMPRESS };

#define GZIP_HEADER_ID1 0x1f
#define GZIP_HEADER_ID2 0x8b

typedef struct { const char *message, *code; int err; } cerr_t;   /* code == 0: no error */

struct nz {
  int kind;               /* the mode given at construction: what family this stream is */
  int mode;               /* node's mode_ (zlib changes UNZIP -> INFLATE/GUNZIP; Close -> NONE) */
  cerr_t ce;              /* the last CompressionError */
  /* zlib */
  int zlib_init_done, err, flush, level, mem_level, strategy, window_bits;
  unsigned gzip_id_bytes_read;
  unsigned char *dict; size_t dict_len;
  z_stream strm;
  /* brotli */
  const uint8_t *next_in; uint8_t *next_out; size_t avail_in, avail_out;
  int bflush;
  int enc_last_result;
  BrotliEncoderState *enc;
  BrotliDecoderResult dec_last_result;
  BrotliDecoderErrorCode dec_error;
  char dec_error_string[96];
  BrotliDecoderState *dec;
  /* zstd */
  ZSTD_EndDirective zflush;
  ZSTD_inBuffer input; ZSTD_outBuffer output;
  ZSTD_ErrorCode zerror;
  const char *zerror_string, *zerror_code_string;
  ZSTD_CCtx *cctx; ZSTD_DCtx *dctx;
  unsigned long long pledged_src_size;
};

EXPORT(nz_alloc) void *nz_alloc(size_t n) { return malloc(n ? n : 1); }
EXPORT(nz_free) void nz_free(void *p) { free(p); }

static int is_zlib(int k) { return k >= DEFLATE && k <= UNZIP; }
static int set_err(struct nz *s, const char *message, const char *code, int err) {
  s->ce.message = message; s->ce.code = code; s->ce.err = err; return code != 0;
}
static int no_err(struct nz *s) { return set_err(s, 0, 0, 0); }

EXPORT(nz_err_message) const char *nz_err_message(struct nz *s) { return s->ce.message ? s->ce.message : ""; }
EXPORT(nz_err_code) const char *nz_err_code(struct nz *s) { return s->ce.code ? s->ce.code : ""; }
EXPORT(nz_err_num) int nz_err_num(struct nz *s) { return s->ce.err; }

EXPORT(nz_new) struct nz *nz_new(int mode) {
  struct nz *s = calloc(1, sizeof *s);
  if (!s) return 0;
  s->kind = mode; s->mode = mode;
  s->bflush = BROTLI_OPERATION_PROCESS;
  s->dec_last_result = BROTLI_DECODER_RESULT_SUCCESS;
  s->dec_error = BROTLI_DECODER_NO_ERROR;
  s->zflush = ZSTD_e_continue;
  s->zerror = ZSTD_error_no_error;
  s->pledged_src_size = ZSTD_CONTENTSIZE_UNKNOWN;
  return s;
}

/* ---- zlib (ZlibContext) ------------------------------------------------------------------ */
static const char *zlib_strerror(int err) {
  switch (err) {
    case Z_OK: return "Z_OK"; case Z_STREAM_END: return "Z_STREAM_END"; case Z_NEED_DICT: return "Z_NEED_DICT";
    case Z_ERRNO: return "Z_ERRNO"; case Z_STREAM_ERROR: return "Z_STREAM_ERROR"; case Z_DATA_ERROR: return "Z_DATA_ERROR";
    case Z_MEM_ERROR: return "Z_MEM_ERROR"; case Z_BUF_ERROR: return "Z_BUF_ERROR"; case Z_VERSION_ERROR: return "Z_VERSION_ERROR";
  }
  return "Z_UNKNOWN_ERROR";
}
static int zlib_error_for(struct nz *s, const char *message) {
  if (s->strm.msg) message = s->strm.msg;
  return set_err(s, message, zlib_strerror(s->err), s->err);
}
static void zlib_clear_dict(struct nz *s) { free(s->dict); s->dict = 0; s->dict_len = 0; }

static int zlib_set_dictionary(struct nz *s) {
  if (!s->dict_len) return no_err(s);
  s->err = Z_OK;
  switch (s->mode) {
    case DEFLATE: case DEFLATERAW: s->err = deflateSetDictionary(&s->strm, s->dict, s->dict_len); break;
    case INFLATERAW: s->err = inflateSetDictionary(&s->strm, s->dict, s->dict_len); break;
    default: break;
  }
  if (s->err != Z_OK) return zlib_error_for(s, "Failed to set dictionary");
  return no_err(s);
}

/* returns 1 on the first (initializing) call */
static int zlib_init_zlib(struct nz *s) {
  if (s->zlib_init_done) return 0;
  switch (s->mode) {
    case DEFLATE: case GZIP: case DEFLATERAW:
      s->err = deflateInit2(&s->strm, s->level, Z_DEFLATED, s->window_bits, s->mem_level, s->strategy); break;
    case INFLATE: case GUNZIP: case INFLATERAW: case UNZIP:
      s->err = inflateInit2(&s->strm, s->window_bits); break;
    default: s->err = Z_STREAM_ERROR; break;   /* node: UNREACHABLE() */
  }
  if (s->err != Z_OK) { zlib_clear_dict(s); s->mode = NONE; return 1; }
  zlib_set_dictionary(s);
  s->zlib_init_done = 1;
  return 1;
}

/* ZlibContext::Init (the CHECKs on its arguments are made by zlib-binding.js); takes the dict */
EXPORT(nz_zlib_init) void nz_zlib_init(struct nz *s, int level, int window_bits, int mem_level, int strategy,
                                       unsigned char *dict, size_t dict_len) {
  s->level = level; s->window_bits = window_bits; s->mem_level = mem_level; s->strategy = strategy;
  s->flush = Z_NO_FLUSH; s->err = Z_OK;
  if (s->mode == GZIP || s->mode == GUNZIP) s->window_bits += 16;
  if (s->mode == UNZIP) s->window_bits += 32;
  if (s->mode == DEFLATERAW || s->mode == INFLATERAW) s->window_bits *= -1;
  zlib_clear_dict(s);
  if (dict_len) { s->dict = malloc(dict_len); memcpy(s->dict, dict, dict_len); s->dict_len = dict_len; }
}

static int zlib_reset_stream(struct nz *s) {
  if (zlib_init_zlib(s) && s->err != Z_OK) return zlib_error_for(s, "Failed to init stream before reset");
  s->err = Z_OK;
  switch (s->mode) {
    case DEFLATE: case DEFLATERAW: case GZIP: s->err = deflateReset(&s->strm); break;
    case INFLATE: case INFLATERAW: case GUNZIP: s->err = inflateReset(&s->strm); break;
    default: break;
  }
  if (s->err != Z_OK) return zlib_error_for(s, "Failed to reset stream");
  return zlib_set_dictionary(s);
}

static void zlib_work(struct nz *s) {
  if (zlib_init_zlib(s) && s->err != Z_OK) return;
  const Bytef *next = 0;
  switch (s->mode) {
    case DEFLATE: case GZIP: case DEFLATERAW:
      s->err = deflate(&s->strm, s->flush);
      break;
    case UNZIP:
      if (s->strm.avail_in > 0) next = s->strm.next_in;
      switch (s->gzip_id_bytes_read) {
        case 0:
          if (!next) break;
          if (*next == GZIP_HEADER_ID1) {
            s->gzip_id_bytes_read = 1; next++;
            if (s->strm.avail_in == 1) break;
          } else { s->mode = INFLATE; break; }
          /* fallthrough */
        case 1:
          if (!next) break;
          if (*next == GZIP_HEADER_ID2) { s->gzip_id_bytes_read = 2; s->mode = GUNZIP; }
          else s->mode = INFLATE;
          break;
        default: break;
      }
      /* fallthrough */
    case INFLATE: case GUNZIP: case INFLATERAW:
      s->err = inflate(&s->strm, s->flush);
      if (s->mode != INFLATERAW && s->err == Z_NEED_DICT && s->dict_len) {
        s->err = inflateSetDictionary(&s->strm, s->dict, s->dict_len);
        if (s->err == Z_OK) s->err = inflate(&s->strm, s->flush);
        else if (s->err == Z_DATA_ERROR) s->err = Z_NEED_DICT;
      }
      while (s->strm.avail_in > 0 && s->mode == GUNZIP && s->err == Z_STREAM_END && s->strm.next_in[0] != 0x00) {
        zlib_reset_stream(s);
        s->err = inflate(&s->strm, s->flush);
      }
      break;
    default: break;
  }
}

static int zlib_error_info(struct nz *s) {
  switch (s->err) {
    case Z_OK: case Z_BUF_ERROR:
      if (s->strm.avail_out != 0 && s->flush == Z_FINISH) return zlib_error_for(s, "unexpected end of file");
      /* fallthrough */
    case Z_STREAM_END: break;
    case Z_NEED_DICT:
      return zlib_error_for(s, s->dict_len ? "Bad dictionary" : "Missing dictionary");
    default:
      return zlib_error_for(s, "Zlib error");
  }
  return no_err(s);
}

EXPORT(nz_zlib_params) int nz_zlib_params(struct nz *s, int level, int strategy) {
  if (zlib_init_zlib(s) && s->err != Z_OK) return zlib_error_for(s, "Failed to init stream before set parameters");
  s->err = Z_OK;
  switch (s->mode) {
    case DEFLATE: case DEFLATERAW: s->err = deflateParams(&s->strm, level, strategy); break;
    default: break;
  }
  if (s->err != Z_OK && s->err != Z_BUF_ERROR) return zlib_error_for(s, "Failed to set parameters");
  return no_err(s);
}

static void zlib_close(struct nz *s) {
  if (!s->zlib_init_done) { zlib_clear_dict(s); s->mode = NONE; return; }
  if (s->mode == DEFLATE || s->mode == GZIP || s->mode == DEFLATERAW) deflateEnd(&s->strm);
  else if (s->mode == INFLATE || s->mode == GUNZIP || s->mode == INFLATERAW || s->mode == UNZIP) inflateEnd(&s->strm);
  s->mode = NONE;
  s->zlib_init_done = 0;   /* (node never re-inits a closed context; this only keeps End once) */
  zlib_clear_dict(s);
}

/* ---- brotli (BrotliEncoderContext / BrotliDecoderContext) -------------------------------- */
EXPORT(nz_brotli_init) int nz_brotli_init(struct nz *s) {
  if (s->kind == BROTLI_ENCODE) {
    if (s->enc) BrotliEncoderDestroyInstance(s->enc);
    s->enc = BrotliEncoderCreateInstance(0, 0, 0);
    if (!s->enc) return set_err(s, "Could not initialize Brotli instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
  } else {
    if (s->dec) BrotliDecoderDestroyInstance(s->dec);
    s->dec = BrotliDecoderCreateInstance(0, 0, 0);
    if (!s->dec) return set_err(s, "Could not initialize Brotli instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
  }
  return no_err(s);
}
EXPORT(nz_brotli_set) int nz_brotli_set(struct nz *s, int key, uint32_t value) {
  int ok = s->kind == BROTLI_ENCODE
    ? BrotliEncoderSetParameter(s->enc, (BrotliEncoderParameter)key, value)
    : BrotliDecoderSetParameter(s->dec, (BrotliDecoderParameter)key, value);
  if (!ok) return set_err(s, "Setting parameter failed", "ERR_BROTLI_PARAM_SET_FAILED", -1);
  return no_err(s);
}
static void brotli_work(struct nz *s) {
  const uint8_t *next_in = s->next_in;
  if (s->kind == BROTLI_ENCODE) {
    s->enc_last_result = BrotliEncoderCompressStream(s->enc, (BrotliEncoderOperation)s->bflush,
                                                     &s->avail_in, &next_in, &s->avail_out, &s->next_out, 0);
  } else {
    s->dec_last_result = BrotliDecoderDecompressStream(s->dec, &s->avail_in, &next_in, &s->avail_out, &s->next_out, 0);
    if (s->dec_last_result == BROTLI_DECODER_RESULT_ERROR) {
      s->dec_error = BrotliDecoderGetErrorCode(s->dec);
      const char *e = BrotliDecoderErrorString(s->dec_error);
      strcpy(s->dec_error_string, "ERR_");
      strncat(s->dec_error_string, e, sizeof s->dec_error_string - 5);
    }
  }
  s->next_in = next_in;
}
static int brotli_error_info(struct nz *s) {
  if (s->kind == BROTLI_ENCODE) {
    if (!s->enc_last_result) return set_err(s, "Compression failed", "ERR_BROTLI_COMPRESSION_FAILED", -1);
    return no_err(s);
  }
  if (s->dec_error != BROTLI_DECODER_NO_ERROR)
    return set_err(s, "Decompression failed", s->dec_error_string, (int)s->dec_error);
  if (s->bflush == BROTLI_OPERATION_FINISH && s->dec_last_result == BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT)
    return set_err(s, "unexpected end of file", "Z_BUF_ERROR", Z_BUF_ERROR);
  return no_err(s);
}

/* ---- zstd (ZstdCompressContext / ZstdDecompressContext) ---------------------------------- */
static const char *zstd_strerror(int err) {
  switch (err) {
#define V(c) case c: return #c;
    V(ZSTD_error_no_error) V(ZSTD_error_GENERIC) V(ZSTD_error_prefix_unknown) V(ZSTD_error_version_unsupported)
    V(ZSTD_error_frameParameter_unsupported) V(ZSTD_error_frameParameter_windowTooLarge)
    V(ZSTD_error_corruption_detected) V(ZSTD_error_checksum_wrong) V(ZSTD_error_literals_headerWrong)
    V(ZSTD_error_dictionary_corrupted) V(ZSTD_error_dictionary_wrong) V(ZSTD_error_dictionaryCreation_failed)
    V(ZSTD_error_parameter_unsupported) V(ZSTD_error_parameter_combination_unsupported)
    V(ZSTD_error_parameter_outOfBound) V(ZSTD_error_tableLog_tooLarge) V(ZSTD_error_maxSymbolValue_tooLarge)
    V(ZSTD_error_maxSymbolValue_tooSmall) V(ZSTD_error_stabilityCondition_notRespected) V(ZSTD_error_stage_wrong)
    V(ZSTD_error_init_missing) V(ZSTD_error_memory_allocation) V(ZSTD_error_workSpace_tooSmall)
    V(ZSTD_error_dstSize_tooSmall) V(ZSTD_error_srcSize_wrong) V(ZSTD_error_dstBuffer_null)
    V(ZSTD_error_noForwardProgress_destFull) V(ZSTD_error_noForwardProgress_inputEmpty)
#undef V
  }
  return "ZSTD_error_GENERIC";
}
/* pledged: lo/hi halves; unknown != 0 = ZSTD_CONTENTSIZE_UNKNOWN */
EXPORT(nz_zstd_init) int nz_zstd_init(struct nz *s, uint32_t lo, uint32_t hi, int unknown,
                                      const void *dict, size_t dict_len) {
  if (s->kind == ZSTD_COMPRESS) {
    s->pledged_src_size = unknown ? ZSTD_CONTENTSIZE_UNKNOWN : (((unsigned long long)hi << 32) | lo);
    if (s->cctx) ZSTD_freeCCtx(s->cctx);
    s->cctx = ZSTD_createCCtx();
    if (!s->cctx) return set_err(s, "Could not initialize zstd instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
    if (dict_len && ZSTD_isError(ZSTD_CCtx_loadDictionary(s->cctx, dict, dict_len)))
      return set_err(s, "Failed to load zstd dictionary", "ERR_ZLIB_DICTIONARY_LOAD_FAILED", -1);
    if (ZSTD_isError(ZSTD_CCtx_setPledgedSrcSize(s->cctx, s->pledged_src_size)))
      return set_err(s, "Could not set pledged src size", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
  } else {
    if (s->dctx) ZSTD_freeDCtx(s->dctx);
    s->dctx = ZSTD_createDCtx();
    if (!s->dctx) return set_err(s, "Could not initialize zstd instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
    if (dict_len && ZSTD_isError(ZSTD_DCtx_loadDictionary(s->dctx, dict, dict_len)))
      return set_err(s, "Failed to load zstd dictionary", "ERR_ZLIB_DICTIONARY_LOAD_FAILED", -1);
  }
  return no_err(s);
}
EXPORT(nz_zstd_set) int nz_zstd_set(struct nz *s, int key, int value) {
  size_t r = s->kind == ZSTD_COMPRESS ? ZSTD_CCtx_setParameter(s->cctx, (ZSTD_cParameter)key, value)
                                      : ZSTD_DCtx_setParameter(s->dctx, (ZSTD_dParameter)key, value);
  if (ZSTD_isError(r)) return set_err(s, "Setting parameter failed", "ERR_ZSTD_PARAM_SET_FAILED", -1);
  return no_err(s);
}
static void zstd_work(struct nz *s) {
  size_t r = s->kind == ZSTD_COMPRESS ? ZSTD_compressStream2(s->cctx, &s->output, &s->input, s->zflush)
                                      : ZSTD_decompressStream(s->dctx, &s->output, &s->input);
  if (ZSTD_isError(r)) {
    s->zerror = ZSTD_getErrorCode(r);
    s->zerror_code_string = zstd_strerror(s->zerror);
    s->zerror_string = ZSTD_getErrorString(s->zerror);
  }
}

/* ---- streaming, common to all ------------------------------------------------------------ */
EXPORT(nz_set_buffers) void nz_set_buffers(struct nz *s, const char *in, uint32_t in_len, char *out, uint32_t out_len) {
  if (is_zlib(s->kind)) {
    s->strm.avail_in = in_len; s->strm.next_in = (Bytef *)in;
    s->strm.avail_out = out_len; s->strm.next_out = (Bytef *)out;
  } else if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) {
    s->next_in = (const uint8_t *)in; s->next_out = (uint8_t *)out; s->avail_in = in_len; s->avail_out = out_len;
  } else {
    s->input.src = in; s->input.size = in_len; s->input.pos = 0;
    s->output.dst = out; s->output.size = out_len; s->output.pos = 0;
  }
}
EXPORT(nz_set_flush) void nz_set_flush(struct nz *s, int flush) {
  if (is_zlib(s->kind)) s->flush = flush;
  else if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) s->bflush = flush;
  else s->zflush = (ZSTD_EndDirective)flush;
}
EXPORT(nz_work) void nz_work(struct nz *s) {
  if (is_zlib(s->kind)) zlib_work(s);
  else if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) brotli_work(s);
  else zstd_work(s);
}
EXPORT(nz_avail_in) uint32_t nz_avail_in(struct nz *s) {
  if (is_zlib(s->kind)) return s->strm.avail_in;
  if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) return (uint32_t)s->avail_in;
  return (uint32_t)(s->input.size - s->input.pos);
}
EXPORT(nz_avail_out) uint32_t nz_avail_out(struct nz *s) {
  if (is_zlib(s->kind)) return s->strm.avail_out;
  if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) return (uint32_t)s->avail_out;
  return (uint32_t)(s->output.size - s->output.pos);
}
/* GetErrorInfo: 1 = error (read it with nz_err_*) */
EXPORT(nz_error) int nz_error(struct nz *s) {
  if (is_zlib(s->kind)) return zlib_error_info(s);
  if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) return brotli_error_info(s);
  if (s->zerror != ZSTD_error_no_error) return set_err(s, s->zerror_string, s->zerror_code_string, (int)s->zerror);
  return no_err(s);
}
/* ResetStream: 1 = error */
EXPORT(nz_reset) int nz_reset(struct nz *s) {
  if (is_zlib(s->kind)) return zlib_reset_stream(s);
  if (s->kind == BROTLI_ENCODE || s->kind == BROTLI_DECODE) return nz_brotli_init(s);
  if (s->kind == ZSTD_COMPRESS) {
    unsigned long long p = s->pledged_src_size;
    return nz_zstd_init(s, (uint32_t)p, (uint32_t)(p >> 32), p == ZSTD_CONTENTSIZE_UNKNOWN, 0, 0);
  }
  return nz_zstd_init(s, 0, 0, 1, 0, 0);
}
EXPORT(nz_close) void nz_close(struct nz *s) {
  if (is_zlib(s->kind)) zlib_close(s);
  else if (s->kind == BROTLI_ENCODE) { if (s->enc) BrotliEncoderDestroyInstance(s->enc); s->enc = 0; s->mode = NONE; }
  else if (s->kind == BROTLI_DECODE) { if (s->dec) BrotliDecoderDestroyInstance(s->dec); s->dec = 0; s->mode = NONE; }
  /* ZstdContext::Close() is empty: the contexts go with the stream (nz_destroy) */
}
EXPORT(nz_destroy) void nz_destroy(struct nz *s) {
  if (!s) return;
  nz_close(s);
  if (s->cctx) ZSTD_freeCCtx(s->cctx);
  if (s->dctx) ZSTD_freeDCtx(s->dctx);
  free(s);
}

EXPORT(nz_crc32) uint32_t nz_crc32(uint32_t value, const unsigned char *data, size_t len) {
  return (uint32_t)crc32(value, data, len);
}
EXPORT(nz_zlib_version) const char *nz_zlib_version(void) { return zlibVersion(); }
EXPORT(nz_brotli_version) uint32_t nz_brotli_version(void) { return BrotliEncoderVersion(); }
EXPORT(nz_zstd_version) const char *nz_zstd_version(void) { return ZSTD_versionString(); }
