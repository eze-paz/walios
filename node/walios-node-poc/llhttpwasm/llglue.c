// llhttp.wasm glue: node's vendored llhttp (v22.23.2: deps/llhttp, 9.x) with the callback
// settings node_http_parser.cc installs, each forwarded to ONE import, walios.cb(parser, kind,
// at, len) -> int, where llhttp-binding.js runs the Parser method node's C++ would. Everything
// else (llhttp_* calls, the parser struct's fields node reads) is a small export.
#include <stdlib.h>
#include "llhttp.h"

#define IMPORT(n) __attribute__((import_module("walios"), import_name(n)))
#define EXPORT(n) __attribute__((export_name(n)))

IMPORT("cb") int walios_cb(llhttp_t* p, int kind, const char* at, size_t len);

enum { K_MESSAGE_BEGIN = 0, K_URL, K_STATUS, K_HEADER_FIELD, K_HEADER_VALUE, K_CHUNK_EXTENSION,
       K_HEADERS_COMPLETE, K_BODY, K_MESSAGE_COMPLETE, K_CHUNK_HEADER, K_CHUNK_COMPLETE };

#define CB(name, kind) static int name(llhttp_t* p) { return walios_cb(p, kind, 0, 0); }
#define DCB(name, kind) static int name(llhttp_t* p, const char* at, size_t n) { return walios_cb(p, kind, at, n); }
CB(c_message_begin, K_MESSAGE_BEGIN)
DCB(c_url, K_URL)
DCB(c_status, K_STATUS)
DCB(c_header_field, K_HEADER_FIELD)
DCB(c_header_value, K_HEADER_VALUE)
DCB(c_chunk_extension, K_CHUNK_EXTENSION)
CB(c_headers_complete, K_HEADERS_COMPLETE)
DCB(c_body, K_BODY)
CB(c_message_complete, K_MESSAGE_COMPLETE)
CB(c_chunk_header, K_CHUNK_HEADER)
CB(c_chunk_complete, K_CHUNK_COMPLETE)

static llhttp_settings_t settings;
static int settings_ready;

// node's lenient flag bits (kLenient*) -> llhttp's setters, as Parser::Init applies them
EXPORT("ll_init") void ll_init(llhttp_t* p, int type, unsigned lenient) {
  if (!settings_ready) {
    llhttp_settings_init(&settings);
    settings.on_message_begin = c_message_begin;
    settings.on_url = c_url;
    settings.on_status = c_status;
    settings.on_header_field = c_header_field;
    settings.on_header_value = c_header_value;
    settings.on_chunk_extension_name = c_chunk_extension;
    settings.on_chunk_extension_value = c_chunk_extension;
    settings.on_headers_complete = c_headers_complete;
    settings.on_body = c_body;
    settings.on_message_complete = c_message_complete;
    settings.on_chunk_header = c_chunk_header;
    settings.on_chunk_complete = c_chunk_complete;
    settings_ready = 1;
  }
  llhttp_init(p, (llhttp_type_t)type, &settings);
  if (lenient & (1 << 0)) llhttp_set_lenient_headers(p, 1);
  if (lenient & (1 << 1)) llhttp_set_lenient_chunked_length(p, 1);
  if (lenient & (1 << 2)) llhttp_set_lenient_keep_alive(p, 1);
  if (lenient & (1 << 3)) llhttp_set_lenient_transfer_encoding(p, 1);
  if (lenient & (1 << 4)) llhttp_set_lenient_version(p, 1);
  if (lenient & (1 << 5)) llhttp_set_lenient_data_after_close(p, 1);
  if (lenient & (1 << 6)) llhttp_set_lenient_optional_lf_after_cr(p, 1);
  if (lenient & (1 << 7)) llhttp_set_lenient_optional_crlf_after_chunk(p, 1);
  if (lenient & (1 << 8)) llhttp_set_lenient_optional_cr_before_lf(p, 1);
  if (lenient & (1 << 9)) llhttp_set_lenient_spaces_after_chunk_size(p, 1);
}
EXPORT("ll_new") llhttp_t* ll_new(void) { return (llhttp_t*)calloc(1, sizeof(llhttp_t)); }
EXPORT("ll_free") void ll_free(llhttp_t* p) { free(p); }
EXPORT("ll_execute") int ll_execute(llhttp_t* p, const char* d, size_t n) { return llhttp_execute(p, d, n); }
EXPORT("ll_finish") int ll_finish(llhttp_t* p) { return llhttp_finish(p); }
EXPORT("ll_pause") void ll_pause(llhttp_t* p) { llhttp_pause(p); }
EXPORT("ll_resume") void ll_resume(llhttp_t* p) { llhttp_resume(p); }
EXPORT("ll_resume_after_upgrade") void ll_resume_after_upgrade(llhttp_t* p) { llhttp_resume_after_upgrade(p); }
EXPORT("ll_error_pos") const char* ll_error_pos(llhttp_t* p) { return llhttp_get_error_pos(p); }
EXPORT("ll_error_reason") const char* ll_error_reason(llhttp_t* p) { return llhttp_get_error_reason(p); }
EXPORT("ll_errno_name") const char* ll_errno_name(int e) { return llhttp_errno_name((llhttp_errno_t)e); }
// the reasons node's callbacks set (they must outlive the call: static strings)
EXPORT("ll_set_reason") void ll_set_reason(llhttp_t* p, int which) {
  static const char* const R[] = { "HPE_HEADER_OVERFLOW:Header overflow", "HPE_JS_EXCEPTION:JS Exception",
                                   "HPE_CHUNK_EXTENSIONS_OVERFLOW:Chunk extensions overflow", "Paused in callback" };
  llhttp_set_error_reason(p, R[which]);
}
EXPORT("ll_type") int ll_type(llhttp_t* p) { return p->type; }
EXPORT("ll_method") int ll_method(llhttp_t* p) { return p->method; }
EXPORT("ll_status_code") int ll_status_code(llhttp_t* p) { return p->status_code; }
EXPORT("ll_http_major") int ll_http_major(llhttp_t* p) { return p->http_major; }
EXPORT("ll_http_minor") int ll_http_minor(llhttp_t* p) { return p->http_minor; }
EXPORT("ll_upgrade") int ll_upgrade(llhttp_t* p) { return p->upgrade; }
EXPORT("ll_should_keep_alive") int ll_should_keep_alive(llhttp_t* p) { return llhttp_should_keep_alive(p); }
EXPORT("ll_buf") char* ll_buf(size_t n) { return (char*)malloc(n); }
EXPORT("ll_buf_free") void ll_buf_free(char* b) { free(b); }
