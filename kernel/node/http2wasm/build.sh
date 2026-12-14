#!/bin/bash
# build.sh <workdir> -- http2.wasm: nghttp2 (the version node v22.23.2 vendors) + h2glue.c, the
# nghttp2 half of walios-node's internalBinding('http2') (http2-binding.js is the node_http2.cc
# half). A standalone wasm32-wasip1 reactor with its own memory, instantiated synchronously on
# first use like crypto.wasm. WASI imports: clock_time_get (nghttp2's rate limiter) and the stubs
# every wasi-libc reactor links; the nghttp2 callbacks are imports from module "walios".
#   WASI_SDK=<dir> (default: downloads wasi-sdk $WASI_SDK_VER into <workdir>)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mkdir -p "${1:?usage: build.sh <workdir>}" && cd "$1" && pwd)
NGHTTP2=${NGHTTP2:-1.69.0}
WASI_SDK_VER=${WASI_SDK_VER:-25}
cd "$W"
rm -f "$W/http2.wasm" "$W/http2.wasm.gz"
if [ -z "${WASI_SDK:-}" ]; then
  WASI_SDK=$W/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux
  [ -x "$WASI_SDK/bin/clang" ] || curl -fsSL --retry 6 --retry-all-errors \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_VER/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux.tar.gz" | tar xz
fi
CC="$WASI_SDK/bin/clang --target=wasm32-wasip1 --sysroot=$WASI_SDK/share/wasi-sysroot"
[ -d "nghttp2-$NGHTTP2" ] || curl -fsSL --retry 6 --retry-all-errors \
  "https://github.com/nghttp2/nghttp2/releases/download/v$NGHTTP2/nghttp2-$NGHTTP2.tar.gz" | tar xz
NG=$W/nghttp2-$NGHTTP2
SRCS=$(ls "$NG"/lib/*.c)
SF=$(find "$NG" -name sfparse.c | head -1)
case " $SRCS " in *sfparse.c*) ;; *) [ -n "$SF" ] && SRCS="$SRCS $SF" ;; esac
INC="-I$HERE -I$NG/lib/includes -I$NG/lib"
[ -n "$SF" ] && INC="$INC -I$(dirname "$SF")"
# node's defines for its vendored nghttp2 (deps/nghttp2/nghttp2.gyp) + our config.h
DEFS="-DHAVE_CONFIG_H -DNGHTTP2_STATICLIB -DBUILDING_NGHTTP2 -D_U_= -D_WASI_EMULATED_PROCESS_CLOCKS"
# nghttp2's public API that http2-binding.js calls directly (a static nghttp2 exports nothing)
NGAPI="nghttp2_session_mem_recv nghttp2_session_mem_send nghttp2_session_want_read nghttp2_session_want_write
nghttp2_session_terminate_session nghttp2_submit_rst_stream nghttp2_submit_settings nghttp2_submit_ping
nghttp2_submit_goaway nghttp2_submit_altsvc nghttp2_submit_origin nghttp2_submit_priority
nghttp2_session_change_stream_priority nghttp2_submit_push_promise nghttp2_submit_headers nghttp2_submit_trailer
nghttp2_session_resume_data nghttp2_session_consume_stream nghttp2_session_consume_connection nghttp2_session_consume
nghttp2_session_set_next_stream_id nghttp2_session_set_local_window_size nghttp2_session_get_local_settings
nghttp2_session_get_remote_settings nghttp2_session_get_effective_local_window_size
nghttp2_session_get_effective_recv_data_length nghttp2_session_get_next_stream_id nghttp2_session_get_local_window_size
nghttp2_session_get_last_proc_stream_id nghttp2_session_get_remote_window_size nghttp2_session_get_outbound_queue_size
nghttp2_session_get_hd_deflate_dynamic_table_size nghttp2_session_get_hd_inflate_dynamic_table_size
nghttp2_session_find_stream nghttp2_stream_get_state nghttp2_stream_get_weight nghttp2_stream_get_sum_dependency_weight
nghttp2_session_get_stream_local_close nghttp2_session_get_stream_remote_close nghttp2_session_get_stream_local_window_size
nghttp2_strerror nghttp2_is_fatal nghttp2_pack_settings_payload nghttp2_version"
EXPORTS=$(printf -- '-Wl,--export=%s ' $NGAPI)
$CC -O2 $DEFS $INC -mexec-model=reactor $SRCS "$HERE/h2glue.c" \
  -Wno-deprecated-declarations $EXPORTS \
  -Wl,--export=malloc,--export=free,--export-dynamic,--strip-debug -o "$W/http2.wasm"
ls -la "$W/http2.wasm"
"$WASI_SDK/bin/llvm-objdump" -x "$W/http2.wasm" 2>/dev/null | sed -n '/^Import\[/,/^Export\[/p' | head -40 || true
