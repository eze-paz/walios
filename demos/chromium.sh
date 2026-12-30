#!/bin/sh
# chromium [url...]: Alpine's x86-64 Chromium in the desktop demo, run by Blink (the kernel hands x86-64 programs to it).
# demos/desktop.html installs this as /usr/bin/chromium. The browser's files (chromium.tar.gz in the package index, 240 MB) are
# fetched by the page on the first launch, with its progress shown, kept by the browser, and mounted at /opt/x86_64.
# Flags: one process (no fork of an x86 program's threads), no GPU, no sandbox, V8 without its JIT, no audio; the settings Chromium has for devices with little memory, and nothing it would fetch by itself.
R=/opt/x86_64; B=$R/usr/lib/chromium/chromium
ask() { exec 3<>/dev/hostcall; printf '{"t":"call","id":7001,"op":"%s","plain":1,"args":%s}\n' "$1" "$2" >&3; IFS= read -r reply <&3; exec 3>&-; }
if [ ! -e $B ]; then
  if mkdir /tmp/.chromium-get 2>/dev/null; then
    ask chromium '{"stage":"get"}'
    ask mount '{"url":"pkg:chromium.tar.gz","prefix":"'$R'"}'
    rmdir /tmp/.chromium-get
    [ -e $B ] || { ask chromium '{"stage":"failed"}'; exit 1; }
  else exit 0; fi   # a second click while it downloads
fi
# Its own font folder hides the desktop's: the fonts for Chinese, Japanese, Korean, Hindi, Thai... are linked in.
F=/usr/share/fonts/droid-nonlatin; [ ! -d $F ] || [ -e $R$F ] || ln -s $F $R$F
ask chromium '{"stage":"start"}'
[ $# = 0 ] && set -- https://www.kernel.org/
mkdir -p /tmp/chromium
exec $B --ozone-platform=x11 --no-sandbox --no-zygote --single-process --disable-gpu --disable-software-rasterizer \
  --js-flags="--lite-mode --single-threaded --jitless --no-freeze-flags-after-init" --disable-dev-shm-usage --no-first-run --no-default-browser-check --test-type \
  --disable-crash-reporter --disable-breakpad --disable-crashpad-for-testing --disable-audio-output --mute-audio \
  --force-dark-mode --enable-low-end-device-mode --num-raster-threads=1 --disable-component-update --disable-background-networking --disable-sync --disable-default-apps \
  --disable-features=Vulkan --user-data-dir=/tmp/chromium $CHROMIUM_FLAGS "$@" >>/tmp/chromium.log 2>&1
