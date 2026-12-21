#!/bin/sh
# /usr/bin/browser in Penguin's desktop (x11-live.mjs WEBKIT=1): WebKitGTK's MiniBrowser (walios package webkit2gtk-4.1).
# No GL in walios: pages are drawn on the CPU (no compositing), and the bubblewrap sandbox is not built.
export WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
[ $# -gt 0 ] || set -- file:///usr/share/walios/browser/simple.html
exec /usr/libexec/webkit2gtk-4.1/MiniBrowser ${BROWSER_FLAGS:-} "$@" >>/tmp/browser.log 2>&1
