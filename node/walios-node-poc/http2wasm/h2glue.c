// h2glue.c -- the nghttp2 half of walios-node's internalBinding('http2').
//
// node's src/node_http2.cc is an nghttp2 session wrapped in V8 objects. Here the V8 half is JS
// (walios-node-poc/http2-binding.js, a port of node_http2.cc) and this file is what it needs from
// C: one nghttp2_session per Http2Session, its callbacks forwarded to JS imports (module
// "walios"), the option/allocator setup node does in C++, and small readers for nghttp2_frame
// unions. Everything else (submit_*, mem_recv/mem_send, settings, state getters) is nghttp2's own
// public API, exported as is (--export-dynamic).
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <nghttp2/nghttp2.h>

#define IMPORT(n) __attribute__((import_module("walios"), import_name(#n)))
#define EXPORT __attribute__((visibility("default"), used))

IMPORT(h2_begin_headers) int js_begin_headers(int sid, int32_t id, int cat);
IMPORT(h2_header) int js_header(int sid, int32_t id, const uint8_t *n, size_t nl, const uint8_t *v, size_t vl, int flags);
IMPORT(h2_frame_recv) int js_frame_recv(int sid, const nghttp2_frame *f, int type, int32_t id, int flags, int len);
IMPORT(h2_frame_not_send) int js_frame_not_send(int sid, const nghttp2_frame *f, int type, int32_t id, int err);
IMPORT(h2_frame_send) int js_frame_send(int sid, int type);
IMPORT(h2_stream_close) int js_stream_close(int sid, int32_t id, uint32_t code);
IMPORT(h2_data_chunk) int js_data_chunk(int sid, int flags, int32_t id, const uint8_t *d, size_t len);
IMPORT(h2_error) int js_error(int sid, int code);
IMPORT(h2_invalid_frame) int js_invalid_frame(int sid, int code);
IMPORT(h2_send_data) int js_send_data(int sid, int32_t id, const uint8_t *hd, size_t length, size_t padlen);
IMPORT(h2_read) int js_read(int sid, int32_t id, size_t length, uint32_t *flags);

_Static_assert(sizeof(nghttp2_nv) == 20, "nv layout");
_Static_assert(sizeof(nghttp2_settings_entry) == 8, "settings entry layout");
_Static_assert(sizeof(nghttp2_priority_spec) == 12, "priority spec layout");
_Static_assert(sizeof(nghttp2_origin_entry) == 8, "origin entry layout");

typedef struct h2s {
  nghttp2_session *ng;
  int sid;            // the JS session's id, passed back on every callback
  int padding;        // PaddingStrategy: 0 none, 1 aligned, 2 max
  size_t mem;         // bytes nghttp2 holds for this session (node's current_nghttp2_memory_)
} h2s;

// ---- allocator: node's NgLibMemoryManager, a size header in front of every block ----
static void *m_malloc(size_t n, void *ud) {
  h2s *s = ud;
  size_t *p = malloc(n + 8);
  if (!p) return NULL;
  p[0] = n; s->mem += n;
  return (char *)p + 8;
}
static void m_free(void *ptr, void *ud) {
  if (!ptr) return;
  h2s *s = ud;
  size_t *p = (size_t *)((char *)ptr - 8);
  s->mem -= p[0];
  free(p);
}
static void *m_calloc(size_t k, size_t n, void *ud) {
  void *p = m_malloc(k * n, ud);
  if (p) memset(p, 0, k * n);
  return p;
}
static void *m_realloc(void *ptr, size_t n, void *ud) {
  if (!ptr) return m_malloc(n, ud);
  h2s *s = ud;
  size_t *p = (size_t *)((char *)ptr - 8);
  size_t old = p[0];
  size_t *q = realloc(p, n + 8);
  if (!q) return NULL;
  s->mem = s->mem - old + n;
  q[0] = n;
  return (char *)q + 8;
}

// ---- callbacks: straight through to JS ----
static int32_t frame_id(const nghttp2_frame *f) {
  return f->hd.type == NGHTTP2_PUSH_PROMISE ? f->push_promise.promised_stream_id : f->hd.stream_id;
}
static int cb_begin_headers(nghttp2_session *ng, const nghttp2_frame *f, void *ud) {
  return js_begin_headers(((h2s *)ud)->sid, frame_id(f), f->headers.cat);
}
static int cb_header(nghttp2_session *ng, const nghttp2_frame *f, nghttp2_rcbuf *name, nghttp2_rcbuf *value, uint8_t flags, void *ud) {
  nghttp2_vec n = nghttp2_rcbuf_get_buf(name), v = nghttp2_rcbuf_get_buf(value);
  return js_header(((h2s *)ud)->sid, frame_id(f), n.base, n.len, v.base, v.len, flags);
}
static int cb_frame_recv(nghttp2_session *ng, const nghttp2_frame *f, void *ud) {
  return js_frame_recv(((h2s *)ud)->sid, f, f->hd.type, frame_id(f), f->hd.flags, (int)f->hd.length);
}
static int cb_frame_not_send(nghttp2_session *ng, const nghttp2_frame *f, int err, void *ud) {
  return js_frame_not_send(((h2s *)ud)->sid, f, f->hd.type, f->hd.stream_id, err);
}
static int cb_frame_send(nghttp2_session *ng, const nghttp2_frame *f, void *ud) {
  return js_frame_send(((h2s *)ud)->sid, f->hd.type);
}
static int cb_stream_close(nghttp2_session *ng, int32_t id, uint32_t code, void *ud) {
  return js_stream_close(((h2s *)ud)->sid, id, code);
}
static int cb_invalid_header(nghttp2_session *ng, const nghttp2_frame *f, nghttp2_rcbuf *n, nghttp2_rcbuf *v, uint8_t flags, void *ud) {
  return 0;   // node: ignored (the header is dropped)
}
static int cb_data_chunk(nghttp2_session *ng, uint8_t flags, int32_t id, const uint8_t *d, size_t len, void *ud) {
  return js_data_chunk(((h2s *)ud)->sid, flags, id, d, len);
}
static ssize_t cb_select_padding(nghttp2_session *ng, const nghttp2_frame *f, size_t max_payload, void *ud) {
  h2s *s = ud;
  size_t len = f->hd.length;
  if (s->padding == 2) return (ssize_t)max_payload;          // PADDING_STRATEGY_MAX
  if (s->padding == 1) {                                     // PADDING_STRATEGY_ALIGNED
    size_t r = (len + 9) % 8;
    if (r == 0) return (ssize_t)len;
    size_t pad = len + (8 - r);
    return (ssize_t)(pad < max_payload ? pad : max_payload);
  }
  return (ssize_t)len;
}
static int cb_error(nghttp2_session *ng, int code, const char *msg, size_t len, void *ud) {
  if (code == NGHTTP2_ERR_SETTINGS_EXPECTED) return js_error(((h2s *)ud)->sid, code);
  return 0;
}
static int cb_send_data(nghttp2_session *ng, nghttp2_frame *f, const uint8_t *hd, size_t length, nghttp2_data_source *src, void *ud) {
  return js_send_data(((h2s *)ud)->sid, f->hd.stream_id, hd, length, f->data.padlen);
}
static int cb_invalid_frame(nghttp2_session *ng, const nghttp2_frame *f, int code, void *ud) {
  return js_invalid_frame(((h2s *)ud)->sid, code);
}
static ssize_t data_read(nghttp2_session *ng, int32_t id, uint8_t *buf, size_t length, uint32_t *flags, nghttp2_data_source *src, void *ud) {
  return js_read(((h2s *)ud)->sid, id, length, flags);
}

static nghttp2_session_callbacks *callbacks[2];
static nghttp2_session_callbacks *make_callbacks(int padding) {
  nghttp2_session_callbacks *cb;
  if (nghttp2_session_callbacks_new(&cb) != 0) return NULL;
  nghttp2_session_callbacks_set_on_begin_headers_callback(cb, cb_begin_headers);
  nghttp2_session_callbacks_set_on_header_callback2(cb, cb_header);
  nghttp2_session_callbacks_set_on_frame_recv_callback(cb, cb_frame_recv);
  nghttp2_session_callbacks_set_on_stream_close_callback(cb, cb_stream_close);
  nghttp2_session_callbacks_set_on_data_chunk_recv_callback(cb, cb_data_chunk);
  nghttp2_session_callbacks_set_on_frame_not_send_callback(cb, cb_frame_not_send);
  nghttp2_session_callbacks_set_on_invalid_header_callback2(cb, cb_invalid_header);
  nghttp2_session_callbacks_set_error_callback2(cb, cb_error);
  nghttp2_session_callbacks_set_send_data_callback(cb, cb_send_data);
  nghttp2_session_callbacks_set_on_invalid_frame_recv_callback(cb, cb_invalid_frame);
  nghttp2_session_callbacks_set_on_frame_send_callback(cb, cb_frame_send);
  if (padding) nghttp2_session_callbacks_set_select_padding_callback(cb, cb_select_padding);
  return cb;
}

// Http2Options (node_http2.cc): o = the options buffer as node's JS filled it (Http2OptionsIndex)
enum { O_MAX_DEFLATE_DYNAMIC_TABLE_SIZE, O_MAX_RESERVED_REMOTE_STREAMS, O_MAX_SEND_HEADER_BLOCK_LENGTH,
       O_PEER_MAX_CONCURRENT_STREAMS, O_PADDING_STRATEGY, O_MAX_HEADER_LIST_PAIRS, O_MAX_OUTSTANDING_PINGS,
       O_MAX_OUTSTANDING_SETTINGS, O_MAX_SESSION_MEMORY, O_MAX_SETTINGS, O_STREAM_RESET_RATE,
       O_STREAM_RESET_BURST, O_STRICT_HTTP_FIELD_WHITESPACE_VALIDATION, O_FLAGS };

EXPORT h2s *h2_session_new(int sid, int type, const uint32_t *o, int padding) {
  nghttp2_option *opt;
  if (nghttp2_option_new(&opt) != 0) return NULL;
  nghttp2_option_set_no_closed_streams(opt, 1);
  nghttp2_option_set_no_auto_window_update(opt, 1);
  if (type == 1) {
    nghttp2_option_set_builtin_recv_extension_type(opt, NGHTTP2_ALTSVC);
    nghttp2_option_set_builtin_recv_extension_type(opt, NGHTTP2_ORIGIN);
  }
  uint32_t flags = o[O_FLAGS];
#define HAS(i) (flags & (1u << (i)))
  if (HAS(O_MAX_DEFLATE_DYNAMIC_TABLE_SIZE)) nghttp2_option_set_max_deflate_dynamic_table_size(opt, o[O_MAX_DEFLATE_DYNAMIC_TABLE_SIZE]);
  if (HAS(O_MAX_RESERVED_REMOTE_STREAMS)) nghttp2_option_set_max_reserved_remote_streams(opt, o[O_MAX_RESERVED_REMOTE_STREAMS]);
  if (HAS(O_MAX_SEND_HEADER_BLOCK_LENGTH)) nghttp2_option_set_max_send_header_block_length(opt, o[O_MAX_SEND_HEADER_BLOCK_LENGTH]);
  nghttp2_option_set_peer_max_concurrent_streams(opt, 100);
  if (HAS(O_PEER_MAX_CONCURRENT_STREAMS)) nghttp2_option_set_peer_max_concurrent_streams(opt, o[O_PEER_MAX_CONCURRENT_STREAMS]);
  if (HAS(O_STRICT_HTTP_FIELD_WHITESPACE_VALIDATION))
    nghttp2_option_set_no_rfc9113_leading_and_trailing_ws_validation(opt, o[O_STRICT_HTTP_FIELD_WHITESPACE_VALIDATION]);
  if (HAS(O_MAX_SETTINGS)) nghttp2_option_set_max_settings(opt, o[O_MAX_SETTINGS]);
  if (HAS(O_STREAM_RESET_BURST) && HAS(O_STREAM_RESET_RATE))
    nghttp2_option_set_stream_reset_rate_limit(opt, o[O_STREAM_RESET_BURST], o[O_STREAM_RESET_RATE]);
#undef HAS
  int pad = padding ? 1 : 0;
  if (!callbacks[pad]) callbacks[pad] = make_callbacks(pad);
  h2s *s = calloc(1, sizeof(h2s));
  s->sid = sid;
  s->padding = padding;
  nghttp2_mem mem = { s, m_malloc, m_free, m_calloc, m_realloc };
  int rv = type == 0 ? nghttp2_session_server_new3(&s->ng, callbacks[pad], s, opt, &mem)
                     : nghttp2_session_client_new3(&s->ng, callbacks[pad], s, opt, &mem);
  nghttp2_option_del(opt);
  if (rv != 0) { free(s); return NULL; }
  return s;
}
EXPORT nghttp2_session *h2_ng(h2s *s) { return s->ng; }
EXPORT size_t h2_mem(h2s *s) { return s->mem; }
EXPORT void h2_session_del(h2s *s) {
  if (!s) return;
  if (s->ng) nghttp2_session_del(s->ng);
  free(s);
}

// ---- submits that carry node's Http2Stream::Provider::Stream (data from JS via h2_read) ----
static nghttp2_data_provider *provider(int has_data, nghttp2_data_provider *p) {
  if (!has_data) return NULL;
  p->source.ptr = NULL;
  p->read_callback = data_read;
  return p;
}
EXPORT int32_t h2_submit_request(h2s *s, const nghttp2_priority_spec *pri, const nghttp2_nv *nva, size_t n, int has_data) {
  nghttp2_data_provider p;
  return nghttp2_submit_request(s->ng, pri, nva, n, provider(has_data, &p), NULL);
}
EXPORT int h2_submit_response(h2s *s, int32_t id, const nghttp2_nv *nva, size_t n, int has_data) {
  nghttp2_data_provider p;
  return nghttp2_submit_response(s->ng, id, nva, n, provider(has_data, &p));
}
EXPORT int h2_submit_data(h2s *s, int flags, int32_t id) {
  nghttp2_data_provider p;
  return nghttp2_submit_data(s->ng, (uint8_t)flags, id, provider(1, &p));
}

// ---- nghttp2_frame readers (the unions JS cannot see) ----
// out: up to 4 words, by frame type
EXPORT void h2_frame_info(const nghttp2_frame *f, uint32_t *out) {
  switch (f->hd.type) {
    case NGHTTP2_PRIORITY:
      out[0] = f->priority.pri_spec.stream_id; out[1] = f->priority.pri_spec.weight; out[2] = f->priority.pri_spec.exclusive;
      break;
    case NGHTTP2_GOAWAY:
      out[0] = f->goaway.error_code; out[1] = f->goaway.last_stream_id;
      out[2] = (uint32_t)(uintptr_t)f->goaway.opaque_data; out[3] = f->goaway.opaque_data_len;
      break;
    case NGHTTP2_SETTINGS:
      out[0] = f->settings.niv; out[1] = (uint32_t)(uintptr_t)f->settings.iv;
      break;
    case NGHTTP2_PING:
      out[0] = (uint32_t)(uintptr_t)f->ping.opaque_data;
      break;
    case NGHTTP2_ALTSVC: {
      nghttp2_ext_altsvc *a = f->ext.payload;
      out[0] = (uint32_t)(uintptr_t)a->origin; out[1] = a->origin_len;
      out[2] = (uint32_t)(uintptr_t)a->field_value; out[3] = a->field_value_len;
      break;
    }
    case NGHTTP2_ORIGIN: {
      nghttp2_ext_origin *o = f->ext.payload;
      out[0] = o->nov; out[1] = (uint32_t)(uintptr_t)o->ov;
      break;
    }
    case NGHTTP2_HEADERS:
      out[0] = f->headers.cat;
      break;
  }
}

EXPORT void *h2_alloc(size_t n) { return malloc(n ? n : 1); }
EXPORT void h2_free(void *p) { free(p); }
