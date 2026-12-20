run 50552976244 on 1d9e908, 2026-12-20T00:01:59Z

## build-desktop.sh: xfconf exo xfwm4 xfce4-panel xfdesktop thunar xfce4-settings mousepad ristretto xfce4-taskmanager (base farm-2026-12-02-138 farm-2026-12-03-140 farm-2026-12-03-142 farm-2026-12-03-147 farm-2026-12-03-157 farm-2026-12-03-158 farm-2026-12-03-159 farm-2026-12-03-160 farm-2026-12-03-161 farm-2026-12-03-162 farm-2026-12-03-163 farm-2026-12-03-164 farm-2026-12-03-165 farm-2026-12-03-166 farm-2026-12-03-167 farm-2026-12-03-168 farm-2026-12-03-169 farm-2026-12-04-170)
aports 5636accd 2026-12-19
{"count":143,"seeds":10,"missing":1,"waves":[34,17,14,8,5,7,6,7,11,12,3,1,2,1,1,3,7,4,0,0,0,0,0,0,0,0,0,0]}
closure: 143 packages (133 besides PKGS) [6 s]
  base farm-2026-12-02-138: 1334 overlays so far
  base farm-2026-12-03-140: 1336 overlays so far
  base farm-2026-12-03-142: 1346 overlays so far
  base farm-2026-12-03-147: 1347 overlays so far
  base farm-2026-12-03-157: 1348 overlays so far
  base farm-2026-12-03-158: 1348 overlays so far
  base farm-2026-12-03-159: 1351 overlays so far
  base farm-2026-12-03-160: 1351 overlays so far
  base farm-2026-12-03-161: 1352 overlays so far
  base farm-2026-12-03-162: 1352 overlays so far
  base farm-2026-12-03-163: 1352 overlays so far
  base farm-2026-12-03-164: 1353 overlays so far
  base farm-2026-12-03-165: 1356 overlays so far
  base farm-2026-12-03-166: 1361 overlays so far
  base farm-2026-12-03-167: 1361 overlays so far
  base farm-2026-12-03-168: 1361 overlays so far
  base farm-2026-12-03-169: 1361 overlays so far
  base farm-2026-12-04-170: 1361 overlays so far
closure packages without an overlay: itstool libffi libucontext musl openssl perl-yaml-syck py3-installer libbsd ruby ruby-logger asciidoctor opensp openjade gobject-introspection
overlay: 5.2G	/home/runner/work/_temp/w/overlay
libraries [118 s]:
library packages: 144; libz.a in: zlib.list 
  libxfconf-0.so 92543 bytes
  libxfconfgsettingsbackend.so 18519 bytes
  libgmp.so 521545 bytes
  libgmpxx.so 15273 bytes
  libltdl.so 26842 bytes
  libyaml.so 116621 bytes
  libz.so 90926 bytes
  libbz2.so 78770 bytes
  libcheck.so 83267 bytes
  libdbus-1.so 307385 bytes
  libxml2mod.so 334661 bytes
  libxml2.so 1306134 bytes
  libgcrypt.so 1291857 bytes
  libgpg-error.so 146672 bytes
  libxslt.so 205955 bytes
  libexslt.so 63056 bytes
  libexecline.so 18081 bytes
  libskarnet.so 181597 bytes
  libexpat.so 191583 bytes
  libfl.so 871 bytes
  libglib-2.0.so 1388987 bytes
  libgmodule-2.0.so 8470 bytes
  libgobject-2.0.so 351862 bytes
  libgthread-2.0.so 1498 bytes
  libgirepository-2.0.so 319748 bytes
  libgio-2.0.so 1976692 bytes
  libcap-ng.so 16831 bytes
  libdrop_ambient.so 902 bytes
  libedit.so 188603 bytes
  libmenuw.so 19241 bytes
  libcursesw.so 377254 bytes
  libncursesw.so 377255 bytes
  libformw.so 55830 bytes
  libpanelw_g.so 107091 bytes
  libncurses++w.so FAILED: wasm-ld: error: /tmp/tmp.Oj0BSHMdc4/libncurses++w.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.Oj0BSHMdc4/libncurses++w.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.Oj0BSHMdc4/libncurses++w.a(cursesm.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` 
  libform.so 55829 bytes
  libmenu.so 19240 bytes
  libpanel.so 6585 bytes
  libcurses.so 377253 bytes
  libncurses.so 377254 bytes
  libformw_g.so 335411 bytes
  libtinfo.so 377252 bytes
  libncursesw_g.so 1863274 bytes
  libncurses++w_g.so FAILED: wasm-ld: error: /tmp/tmp.LB4ErfTMmK/libncurses++w_g.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.LB4ErfTMmK/libncurses++w_g.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.LB4ErfTMmK/libncurses++w_g.a(cursesm.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` 
  libpanelw.so 6586 bytes
  libncurses++.so FAILED: wasm-ld: error: /tmp/tmp.nsDTvQ37PU/libncurses++.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.nsDTvQ37PU/libncurses++.a(cursesf.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` wasm-ld: error: /tmp/tmp.nsDTvQ37PU/libncurses++.a(cursesm.o): relocation R_WASM_MEMORY_ADDR_TLS_SLEB cannot be used against an undefined symbol `__wasm_lpad_context` 
  libmenuw_g.so 143560 bytes
  libtic.so 377250 bytes
  libpcre2-32.so 361300 bytes
  libpcre2-16.so 370517 bytes
  libpcre2-8.so 409488 bytes
  libpcre2-posix.so 4051 bytes
  libeconf.so 34525 bytes
  libpamc.so 8981 bytes
  libpam.so 48078 bytes
  libpam_misc.so 7363 bytes
  libs6.so 45714 bytes
  libs6auto.so 5322 bytes
  libutmps.so 4448 bytes
  libreadline.so 301135 bytes
  libhistory.so 32525 bytes
  libsqlite3.so 1935590 bytes
  libsmartcols.so 305748 bytes
  libblkid.so 392492 bytes
  libuuid.so 19374 bytes
  libmount.so 462566 bytes
  libfdisk.so 498849 bytes
  liblastlog2.so 8029 bytes
  libmd.so 70027 bytes
  libICE.so 78365 bytes
  libSM.so 24421 bytes
  libX11-xcb.so 878 bytes
  libX11.so 1197896 bytes
  libXau.so 4919 bytes
  libxcb-shm.so 5273 bytes
  libxcb-composite.so 5310 bytes
  libxcb-dbe.so 6796 bytes
  libxcb-dri2.so 9682 bytes
  libxcb-xtest.so 3017 bytes
  libxcb-record.so 9869 bytes
  libxcb-present.so 5897 bytes
  libxcb.so 124255 bytes
  libxcb-xfixes.so 21146 bytes
  libxcb-sync.so 16923 bytes
  libxcb-xkb.so 94873 bytes
  libxcb-screensaver.so 7087 bytes
  libxcb-xinput.so 120673 bytes
  libxcb-xinerama.so 4643 bytes
  libxcb-glx.so 77736 bytes
  libxcb-damage.so 3327 bytes
  libxcb-randr.so 46994 bytes
  libxcb-xvmc.so 8052 bytes
  libxcb-xv.so 18134 bytes
  libxcb-dri3.so 9693 bytes
  libxcb-xf86dri.so 9267 bytes
  libxcb-dpms.so 4614 bytes
  libxcb-render.so 39527 bytes
  libxcb-res.so 8100 bytes
  libxcb-shape.so 6378 bytes
  libXdmcp.so 15521 bytes
  libxfce4util.so 67660 bytes
  libexo-2.so 189212 bytes
  libacl.so 22271 bytes
  libattr.so 12972 bytes
  libatk-bridge.so 526203 bytes
  libatk-bridge-2.0.so 199503 bytes
  libatspi.so 202981 bytes
  libatk-1.0.so 151549 bytes
  libbrotlidec.so 51101 bytes
  libbrotlienc.so 614482 bytes
  libbrotlicommon.so 130089 bytes
  libcairo-script-interpreter.so 131042 bytes
  libcairo.so 1241520 bytes
  libcairo-gobject.so 23181 bytes
  libfontconfig.so 449516 bytes
  libfreetype.so 860778 bytes
  libpng16.so 211492 bytes
  libpng.so 211490 bytes
  libXext.so 59550 bytes
  libXrender.so 30582 bytes
  libpixman-1.so 689168 bytes
  libxcb-util.so 12561 bytes
  libXfixes.so 13818 bytes
  libXi.so 55931 bytes
  libXtst.so 17077 bytes
  libcares.so 963257 bytes
  libcurl.so 872943 bytes
  libev.so 46840 bytes
  libidn2.so 187016 bytes
  libunistring.so 2161809 bytes
  libpsl.so 62187 bytes
  libnghttp2.so 173492 bytes
  libzstd.so 586788 bytes
  libfribidi.so 123289 bytes
  libarchive.so 823268 bytes
  liblz4.so 288190 bytes
  liblzma.so 194071 bytes
  libgdk_pixbuf-2.0.so 163675 bytes
  libjpeg.so 615807 bytes
  libturbojpeg.so 848698 bytes
  libgraphite2.so 134127 bytes
  libgailutil-3.so 25024 bytes
  libprintbackend-file.so 7956883 bytes
  libgtk-3.so 7331601 bytes
  libgdk-3.so 666856 bytes
  libharfbuzz-gpu.so 181685 bytes
  libharfbuzz-raster.so 104176 bytes
  libharfbuzz-icu.so 4557 bytes
  libharfbuzz.so 2646311 bytes
  libharfbuzz-gobject.so 94542 bytes
  libharfbuzz-cairo.so 43093 bytes
  libharfbuzz-vector.so 212642 bytes
  libharfbuzz-subset.so 5507797 bytes
  libicudata.so 1022 bytes
  libicutest.so 57883 bytes
  libicui18n.so 3965552 bytes
  libicutu.so 217703 bytes
  libicuio.so 48525 bytes
  libicuuc.so 2184782 bytes
  libepoxy.so 894596 bytes
  libXcomposite.so 4865 bytes
  libXcursor.so 35562 bytes
  libXdamage.so 4308 bytes
  libXft.so 72762 bytes
  libXinerama.so 4795 bytes
  libXrandr.so 34073 bytes
  libpangocairo-1.0.so 47398 bytes
  libpango-1.0.so 408544 bytes
  libpangoft2-1.0.so 78385 bytes
  libpangoxft-1.0.so 22918 bytes
  libxfce4kbd-private-3.so 48742 bytes
  libxfce4ui-2.so 103009 bytes
  libstartup-notification-1.so 24477 bytes
  libwnck-3.so 238363 bytes
  libXRes.so 6514 bytes
  libapplicationsmenu.so 234164 bytes
  libactions.so 239092 bytes
  libshowdesktop.so 225845 bytes
  libsystray.so 349084 bytes
  liblauncher.so 283202 bytes
  libtasklist.so 306082 bytes
  libclock.so 274672 bytes
  libseparator.so 222216 bytes
  libpager.so 247038 bytes
  libdirectorymenu.so 242250 bytes
  libwindowmenu.so 245008 bytes
  libxfce4panel-2.0.so 80549 bytes
  libgarcon-gtk3-1.so 22594 bytes
  libgarcon-1.so 115055 bytes
  libdisplay-info.so 205790 bytes
  libxfce4windowingui-0.so 26190 bytes
  libxfce4windowing-0.so 135503 bytes
  libthunarx-3.so 39806 bytes
  libxfsettingsd-gtk-settings-sync.so 211215 bytes
  libmousepad.so 368395 bytes
  libgtksourceview-4.so 596551 bytes
  libexif.so 503345 bytes
  libXmuu.so 8592 bytes
  libXmu.so 87860 bytes
  libXt.so 356643 bytes
  libintl.so 980 bytes
944 libc symbols for the program to export; 55 wanted elsewhere: PyArg_ParseTuple PyBool_Type PyBytes_AsString PyBytes_Size PyCallable_Check PyCapsule_GetName PyCapsule_GetPointer PyCapsule_New PyCapsule_Type PyDict_New PyDict_SetItem PyErr_NoMemory PyErr_Occurred PyErr_Print PyErr_SetString PyErr_WarnFormat PyExc_AssertionError PyExc_Exception PyExc_IndexError PyExc_MemoryError PyExc_PendingDeprecationWarning PyExc_TypeError PyExc_ValueError PyFloat_FromDouble PyFloat_Type PyList_GetItem PyList_New PyList_SetItem PyList_Size PyLong_AsLong PyLong_FromLong PyLong_FromVoidPtr PyLong_Type PyModule_Create2 PyObject_AsFileDescriptor PyObject_CallFunction PyObject_CallMethod PyObject_CallObject PyObject_GetAttrString PyObject_HasAttrString PyTuple_New PyTuple_SetItem PyType_IsSubtype PyUnicode_AsUTF8AndSize PyUnicode_FromString PyUnicode_FromStringAndSize Py_BuildValue _Py_Dealloc _Py_NoneStruct _Py_TrueStruct __lsan_disable __lsan_enable __lsan_ignore_object lzo2a_999_compress lzo2a_decompress
needed lists:
libpam_misc.so: needs libpam.so libeconf.so
libpamc.so: needs libeconf.so
libpanel.so: needs libcurses.so
libpanelw.so: needs libcurses.so
libpanelw_g.so: needs libncursesw_g.so libcurses.so
libpango-1.0.so: needs libglib-2.0.so libgobject-2.0.so libharfbuzz.so libgio-2.0.so libfribidi.so
libpangocairo-1.0.so: needs libglib-2.0.so libpango-1.0.so libgobject-2.0.so libcairo.so libharfbuzz.so libpangoft2-1.0.so libfontconfig.so
libpangoft2-1.0.so: needs libglib-2.0.so libpango-1.0.so libgobject-2.0.so libharfbuzz.so libfontconfig.so libgio-2.0.so libfreetype.so
libpangoxft-1.0.so: needs libglib-2.0.so libpangoft2-1.0.so libgobject-2.0.so libpango-1.0.so libXft.so libfontconfig.so libX11.so libXrender.so
libpcre2-16.so: needs nothing
libpcre2-32.so: needs nothing
libpcre2-8.so: needs nothing
libpcre2-posix.so: needs libpcre2-8.so
libpixman-1.so: needs nothing
libpng.so: needs libz.so
libpng16.so: needs libz.so
libprintbackend-file.so: needs libgobject-2.0.so libglib-2.0.so libgio-2.0.so libcairo.so libpango-1.0.so libX11.so libatk-1.0.so libgdk_pixbuf-2.0.so libgmodule-2.0.so libpangocairo-1.0.so libcairo-gobject.so libharfbuzz.so libfribidi.so libpangoft2-1.0.so libfontconfig.so libXi.so libepoxy.so libatk-bridge-2.0.so libXfixes.so libXcursor.so libXrandr.so libXcomposite.so libXdamage.so libXext.so libXinerama.so
libpsl.so: needs libidn2.so libunistring.so
libreadline.so: needs libcurses.so
libs6.so: needs libskarnet.so
libs6auto.so: needs libskarnet.so
libseparator.so: needs libgio-2.0.so libxfce4panel-2.0.so libgobject-2.0.so libgtk-3.so libglib-2.0.so libgdk-3.so libcairo.so libxfce4util.so libxfce4ui-2.so libatk-1.0.so libxfce4windowing-0.so libxfconf-0.so
libshowdesktop.so: needs libgio-2.0.so libxfce4panel-2.0.so libgobject-2.0.so libgtk-3.so libxfce4util.so libglib-2.0.so libxfce4windowing-0.so libgdk-3.so libxfce4ui-2.so libatk-1.0.so libxfconf-0.so
libskarnet.so: needs nothing
libsmartcols.so: needs nothing
libsqlite3.so: needs nothing
libstartup-notification-1.so: needs libX11-xcb.so libxcb.so libxcb-util.so
libsystray.so: needs libgobject-2.0.so libglib-2.0.so libgio-2.0.so libxfce4panel-2.0.so libgtk-3.so libgdk-3.so libxfce4ui-2.so libgdk_pixbuf-2.0.so libcairo.so libxfce4util.so libX11.so libatk-1.0.so libxfce4windowing-0.so libxfconf-0.so
libtasklist.so: needs libgio-2.0.so libxfce4panel-2.0.so libgobject-2.0.so libgtk-3.so libxfce4util.so libglib-2.0.so libgdk-3.so libcairo.so libxfce4windowing-0.so libgdk_pixbuf-2.0.so libpango-1.0.so libX11.so libxfce4windowingui-0.so libxfce4ui-2.so libXext.so libpangocairo-1.0.so libatk-1.0.so libxfconf-0.so
libthunarx-3.so: needs libglib-2.0.so libgobject-2.0.so libgtk-3.so libgdk-3.so libgmodule-2.0.so
libtic.so: needs libcurses.so
libtinfo.so: needs libcurses.so
libturbojpeg.so: needs nothing
libunistring.so: needs nothing
libutmps.so: needs libskarnet.so
libuuid.so: needs nothing
libwindowmenu.so: needs libgio-2.0.so libxfce4panel-2.0.so libgobject-2.0.so libgtk-3.so libpango-1.0.so libglib-2.0.so libgdk-3.so libxfce4util.so libxfce4windowing-0.so libcairo.so libgdk_pixbuf-2.0.so libexo-2.so libxfce4windowingui-0.so libxfce4ui-2.so libatk-1.0.so libxfconf-0.so
libwnck-3.so: needs libglib-2.0.so libgobject-2.0.so libgio-2.0.so libgdk-3.so libgtk-3.so libcairo.so libgdk_pixbuf-2.0.so libpango-1.0.so libatk-1.0.so libX11.so libstartup-notification-1.so libXRes.so libXrender.so
libxcb-composite.so: needs libxcb.so
libxcb-damage.so: needs libxcb.so
libxcb-dbe.so: needs libxcb.so
libxcb-dpms.so: needs libxcb.so
libxcb-dri2.so: needs libxcb.so
libxcb-dri3.so: needs libxcb.so
libxcb-glx.so: needs libxcb.so
libxcb-present.so: needs libxcb.so
libxcb-randr.so: needs libxcb.so
libxcb-record.so: needs libxcb.so
libxcb-render.so: needs libxcb.so
libxcb-res.so: needs libxcb.so
libxcb-screensaver.so: needs libxcb.so
libxcb-shape.so: needs libxcb.so
libxcb-shm.so: needs libxcb.so
libxcb-sync.so: needs libxcb.so
libxcb-util.so: needs libxcb.so
libxcb-xf86dri.so: needs libxcb.so
libxcb-xfixes.so: needs libxcb.so
libxcb-xinerama.so: needs libxcb.so
libxcb-xinput.so: needs libxcb.so
libxcb-xkb.so: needs libxcb.so
libxcb-xtest.so: needs libxcb.so
libxcb-xv.so: needs libxcb.so
libxcb-xvmc.so: needs libxcb.so
libxcb.so: needs libXau.so libXdmcp.so
libxfce4kbd-private-3.so: needs libglib-2.0.so libgobject-2.0.so libxfconf-0.so libxfce4util.so libxfce4ui-2.so libgtk-3.so libgdk-3.so libX11.so
libxfce4panel-2.0.so: needs libgobject-2.0.so libglib-2.0.so libgtk-3.so libgdk-3.so libgdk_pixbuf-2.0.so libxfce4util.so libcairo.so libxfce4ui-2.so
libxfce4ui-2.so: needs libgobject-2.0.so libglib-2.0.so libgio-2.0.so libgtk-3.so libxfce4util.so libgdk-3.so libgdk_pixbuf-2.0.so libX11.so libatk-1.0.so libxfconf-0.so libstartup-notification-1.so libICE.so libSM.so
libxfce4util.so: needs libglib-2.0.so libgobject-2.0.so libgio-2.0.so
libxfce4windowing-0.so: needs libglib-2.0.so libgobject-2.0.so libwnck-3.so libgio-2.0.so libgtk-3.so libgdk-3.so libXrandr.so libX11.so libdisplay-info.so libcairo.so
libxfce4windowingui-0.so: needs libglib-2.0.so libgtk-3.so libgobject-2.0.so libxfce4windowing-0.so libgdk-3.so libcairo.so libpango-1.0.so libgdk_pixbuf-2.0.so
libxfconf-0.so: needs libglib-2.0.so libgobject-2.0.so libgio-2.0.so
libxfconfgsettingsbackend.so: needs libgobject-2.0.so libgio-2.0.so libglib-2.0.so libxfconf-0.so
libxfsettingsd-gtk-settings-sync.so: needs libxfconf-0.so libgobject-2.0.so libglib-2.0.so libgtk-3.so libgmodule-2.0.so libgdk-3.so libXrandr.so libX11.so
libxml2.so: needs libz.so liblzma.so
libxml2mod.so: needs libxml2.so; defined nowhere (50): env.PyArg_ParseTuple env.PyCallable_Check env.PyErr_SetString env._Py_Dealloc env.PyLong_FromLong env.PyObject_CallFunction env.PyObject_HasAttrString env.PyErr_NoMemory env.PyObject_CallMethod env.PyBytes_Size env.PyBytes_AsString env.PyUnicode_AsUTF8AndSize env.PyTuple_New env.PyTuple_SetItem env.PyObject_CallObject env.PyErr_Print env.PyErr_WarnFormat env.PyModule_Create2 env.PyUnicode_FromStringAndSize env.PyLong_AsLong env.PyErr_Occurred env.PyList_New env.PyUnicode_FromString env.PyList_SetItem env.PyDict_New env.PyDict_SetItem env.PyCapsule_GetName env.PyCapsule_GetPointer env.Py_BuildValue env.PyLong_FromVoidPtr env.PyObject_AsFileDescriptor env.PyFloat_FromDouble env.PyCapsule_New env.PyType_IsSubtype env.PyList_Size env.PyList_GetItem env.PyObject_GetAttrString GOT.mem._Py_NoneStruct GOT.mem.PyExc_ValueError GOT.mem.PyExc_AssertionError
libxslt.so: needs libxml2.so
libyaml.so: needs nothing
libz.so: needs nothing
libzstd.so: needs nothing
61 imports defined nowhere
fpcast-emu of the libraries [130 s]
table imports added: 40
libraries without a table import: 0
libraries done: 198, 65740473 bytes [200 s]
build xfconf [200 s]
{"pkg":"xfconf","ver":"4.20.0","status":"pass","reason":"ok","kind":"pkg","secs":42,"smoke":"xfconf-query: xfconf-query 4.20.0","abiwarn":0,"deps":[],"bins":["xfconf-query"]}

build exo [255 s]
{"pkg":"exo","ver":"4.20.0","status":"pass","reason":"ok","kind":"pkg","secs":97,"smoke":"exo-desktop-item-edit: ","abiwarn":0,"deps":[],"bins":["exo-desktop-item-edit","exo-open"]}

build mousepad [386 s]
{"pkg":"mousepad","ver":"0.6.5","status":"pass","reason":"ok","kind":"pkg","secs":56,"smoke":"mousepad: ","abiwarn":0,"deps":[],"bins":["mousepad"]}

build ristretto [463 s]
{"pkg":"ristretto","ver":"0.13.4","status":"pass","reason":"ok","kind":"pkg","secs":63,"smoke":"ristretto: ","abiwarn":0,"deps":[],"bins":["ristretto"]}

build xfce4-taskmanager [544 s]
{"pkg":"xfce4-taskmanager","ver":"1.6.0","status":"pass","reason":"ok","kind":"pkg","secs":53,"smoke":"xfce4-taskmanager: ","abiwarn":0,"deps":[],"bins":["xfce4-taskmanager"]}

build xfwm4 [615 s]
{"pkg":"xfwm4","ver":"4.20.0","status":"pass","reason":"ok","kind":"pkg","secs":197,"smoke":"xfwm4: ","abiwarn":0,"deps":[],"bins":["xfwm4","xfwm4-settings","xfwm4-tweaks-settings","xfwm4-workspace-settings"]}

build thunar [890 s]
{"pkg":"thunar","ver":"4.20.8","status":"pass","reason":"ok","kind":"pkg","secs":272,"smoke":"thunar: **","abiwarn":0,"deps":[],"bins":["Thunar","thunar","thunar-settings"]}

build xfce4-panel [1206 s]
{"pkg":"xfce4-panel","ver":"4.20.8","status":"pass","reason":"ok","kind":"pkg","secs":195,"smoke":"xfce4-panel: ","abiwarn":0,"deps":[],"bins":["startxfce4-walios","xfce4-panel","xfce4-popup-applicationsmenu","xfce4-popup-directorymenu","xfce4-popup-windowmenu"]}

build xfce4-settings [1454 s]
{"pkg":"xfce4-settings","ver":"4.20.5","status":"pass","reason":"ok","kind":"pkg","secs":168,"smoke":"xfce4-accessibility-settings: ","abiwarn":0,"deps":[],"bins":["xfce4-accessibility-settings","xfce4-appearance-settings","xfce4-display-settings","xfce4-find-cursor","xfce4-keyboard-settings","xfce4-mime-helper","xfce4-mime-settings","xfce4-mouse-settings","xfce4-settings-editor","xfce4-settings-manager","xfsettingsd"]}

build xfdesktop [1786 s]
{"pkg":"xfdesktop","ver":"4.20.2","status":"pass","reason":"ok","kind":"pkg","secs":112,"smoke":"xfdesktop: ","abiwarn":0,"deps":[],"bins":["xfdesktop","xfdesktop-settings"]}

second links: 30 made, 0 failed
  xfconf ./usr/bin/xfconf-query: x.wasm: needs libglib-2.0.so libxfce4util.so libxfconf-0.so libgobject-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfconf ./usr/bin/xfconf-query: 2526996 -> 3114564 bytes
  xfconf ./usr/lib/xfce4/xfconf/xfconfd: x.wasm: needs libglib-2.0.so libgobject-2.0.so libxfce4util.so libgio-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfconf ./usr/lib/xfce4/xfconf/xfconfd: 2573918 -> 3166409 bytes
xfconf.pkg.tar.gz: 1784423 -> 2367427 bytes
  exo ./usr/bin/exo-open: x.wasm: needs libxfce4util.so libglib-2.0.so libgtk-3.so libexo-2.so libgio-2.0.so libgobject-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  exo ./usr/bin/exo-open: 17652667 -> 3113651 bytes
  exo ./usr/bin/exo-desktop-item-edit: x.wasm: needs libgobject-2.0.so libglib-2.0.so libgtk-3.so libgdk-3.so libxfce4util.so libgdk_pixbuf-2.0.so libexo-2.so libcairo.so libgio-2.0.so libxfce4ui-2.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  exo ./usr/bin/exo-desktop-item-edit: 17846786 -> 3154019 bytes
exo.pkg.tar.gz: 11664506 -> 2363674 bytes
  xfwm4 ./usr/bin/xfwm4-settings: x.wasm: needs libgtk-3.so libglib-2.0.so libgobject-2.0.so libxfce4util.so libgdk-3.so libxfconf-0.so libxfce4ui-2.so libxfce4kbd-private-3.so libcairo.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfwm4 ./usr/bin/xfwm4-settings: 17822456 -> 3189088 bytes
  xfwm4 ./usr/bin/xfwm4: x.wasm: needs libglib-2.0.so libgobject-2.0.so libX11.so libcairo.so libgdk-3.so libXext.so libgtk-3.so libXfixes.so libXdamage.so libXrender.so libXcomposite.so libXrandr.so libXRes.so libxfce4ui-2.so libpango-1.0.so libpangocairo-1.0.so libxfce4util.so libgdk_pixbuf-2.0.so libxfconf-0.so libXinerama.so libxfce4kbd-private-3.so libstartup-notification-1.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfwm4 ./usr/bin/xfwm4: 18128955 -> 3382913 bytes
  xfwm4 ./usr/bin/xfwm4-workspace-settings: x.wasm: needs libgtk-3.so libxfce4util.so libglib-2.0.so libxfconf-0.so libxfce4ui-2.so libgdk_pixbuf-2.0.so libgobject-2.0.so libwnck-3.so libgdk-3.so libgio-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfwm4 ./usr/bin/xfwm4-workspace-settings: 17900445 -> 3227245 bytes
  xfwm4 ./usr/bin/xfwm4-tweaks-settings: x.wasm: needs libgtk-3.so libxfce4util.so libglib-2.0.so libgdk-3.so libxfconf-0.so libxfce4ui-2.so libgobject-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfwm4 ./usr/bin/xfwm4-tweaks-settings: 17780342 -> 3162458 bytes
  xfwm4 ./usr/lib/xfce4/xfwm4/helper-dialog: x.wasm: needs libxfce4util.so libgtk-3.so libglib-2.0.so libgobject-2.0.so libgdk-3.so libX11.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfwm4 ./usr/lib/xfce4/xfwm4/helper-dialog: 17644523 -> 3102995 bytes
xfwm4.pkg.tar.gz: 29417437 -> 6116811 bytes
  xfce4-panel ./usr/bin/xfce4-panel: x.wasm: needs libgobject-2.0.so libglib-2.0.so libgtk-3.so libxfconf-0.so libgio-2.0.so libxfce4util.so libgdk-3.so libxfce4ui-2.so libxfce4windowing-0.so libX11.so libxfce4panel-2.0.so libcairo.so libgmodule-2.0.so libpango-1.0.so libatk-1.0.so libgarcon-1.so libgarcon-gtk3-1.so libexo-2.so libgdk_pixbuf-2.0.so libwnck-3.so libxfce4windowingui-0.so libXext.so libpangocairo-1.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-panel ./usr/bin/xfce4-panel: 22374095 -> 6555192 bytes
  xfce4-panel ./usr/lib/xfce4/panel/wrapper-2.0: x.wasm: needs libglib-2.0.so libgobject-2.0.so libgio-2.0.so libxfce4util.so libgmodule-2.0.so libgtk-3.so libgdk-3.so libxfce4panel-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-panel ./usr/lib/xfce4/panel/wrapper-2.0: 17694357 -> 3119160 bytes
xfce4-panel.pkg.tar.gz: 12717235 -> 2983570 bytes
  xfdesktop ./usr/bin/xfdesktop: x.wasm: needs libglib-2.0.so libgobject-2.0.so libgtk-3.so libgio-2.0.so libxfce4ui-2.so libxfce4util.so libxfce4windowing-0.so libgarcon-1.so libgarcon-gtk3-1.so libxfconf-0.so libxfce4windowingui-0.so libgdk-3.so libcairo.so libgdk_pixbuf-2.0.so libX11.so libpango-1.0.so libexo-2.so libyaml.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfdesktop ./usr/bin/xfdesktop: 18734962 -> 3483708 bytes
  xfdesktop ./usr/bin/xfdesktop-settings: x.wasm: needs libgtk-3.so libgobject-2.0.so libxfce4util.so libglib-2.0.so libxfconf-0.so libxfce4ui-2.so libxfce4windowing-0.so libgdk-3.so libgio-2.0.so libX11.so libgdk_pixbuf-2.0.so libcairo.so libcairo-gobject.so libxfce4kbd-private-3.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfdesktop ./usr/bin/xfdesktop-settings: 18225022 -> 3279164 bytes
xfdesktop.pkg.tar.gz: 15955084 -> 6341174 bytes
  thunar ./usr/bin/thunar: x.wasm: needs libgobject-2.0.so libgtk-3.so libthunarx-3.so libgio-2.0.so libglib-2.0.so libxfce4ui-2.so libcairo.so libxfce4util.so libxfconf-0.so libgdk-3.so libexo-2.so libgdk_pixbuf-2.0.so libpango-1.0.so libatk-1.0.so libICE.so libxfce4kbd-private-3.so libSM.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  thunar ./usr/bin/thunar: 18711225 -> 3800838 bytes
  thunar ./usr/lib/Thunar/thunar-sendto-email: x.wasm: needs libxfce4util.so libgtk-3.so libgio-2.0.so libglib-2.0.so libgobject-2.0.so libexo-2.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  thunar ./usr/lib/Thunar/thunar-sendto-email: 17652818 -> 3111394 bytes
thunar.pkg.tar.gz: 11988720 -> 2629617 bytes
  xfce4-settings ./usr/bin/xfce4-find-cursor: x.wasm: needs libxfconf-0.so libgtk-3.so libgdk-3.so libgobject-2.0.so libglib-2.0.so libcairo.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-find-cursor: 17664909 -> 3106106 bytes
  xfce4-settings ./usr/bin/xfce4-appearance-settings: x.wasm: needs libgtk-3.so libglib-2.0.so libgobject-2.0.so libgio-2.0.so libxfce4util.so libxfconf-0.so libxfce4ui-2.so libcairo-gobject.so libgdk_pixbuf-2.0.so libgdk-3.so libcairo.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-appearance-settings: 17965555 -> 3354919 bytes
  xfce4-settings ./usr/bin/xfce4-accessibility-settings: x.wasm: needs libgtk-3.so libgio-2.0.so libxfce4util.so libglib-2.0.so libgdk-3.so libgobject-2.0.so libxfconf-0.so libxfce4ui-2.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-accessibility-settings: 17948528 -> 3328632 bytes
  xfce4-settings ./usr/bin/xfce4-mime-settings: x.wasm: needs libgtk-3.so libgobject-2.0.so libglib-2.0.so libxfce4util.so libxfconf-0.so libgdk-3.so libxfce4ui-2.so libgio-2.0.so libcairo.so libatk-1.0.so libgdk_pixbuf-2.0.so libpango-1.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-mime-settings: 17758685 -> 3163610 bytes
  xfce4-settings ./usr/bin/xfsettingsd: x.wasm: needs libgtk-3.so libglib-2.0.so libgobject-2.0.so libgio-2.0.so libxfce4util.so libxfce4ui-2.so libxfconf-0.so libgdk-3.so libX11.so libXi.so libxfce4kbd-private-3.so libfontconfig.so libXrandr.so libXext.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfsettingsd: 18105311 -> 3381067 bytes
  xfce4-settings ./usr/bin/xfce4-keyboard-settings: x.wasm: needs libgtk-3.so libgio-2.0.so libxfce4util.so libglib-2.0.so libgdk-3.so libgobject-2.0.so libxfconf-0.so libxfce4ui-2.so libxfce4kbd-private-3.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-keyboard-settings: 17982203 -> 3349667 bytes
  xfce4-settings ./usr/bin/xfce4-mouse-settings: x.wasm: needs libgtk-3.so libglib-2.0.so libgio-2.0.so libxfce4util.so libgdk-3.so libgobject-2.0.so libxfconf-0.so libXi.so libX11.so libxfce4ui-2.so libXcursor.so libcairo-gobject.so libcairo.so libgdk_pixbuf-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-mouse-settings: 17970819 -> 3350699 bytes
  xfce4-settings ./usr/bin/xfce4-display-settings: x.wasm: needs libgtk-3.so libglib-2.0.so libgobject-2.0.so libgio-2.0.so libxfce4util.so libxfconf-0.so libxfce4ui-2.so libgdk-3.so libcairo.so libpango-1.0.so libpangocairo-1.0.so libXrandr.so libX11.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-display-settings: 18215716 -> 3611424 bytes
  xfce4-settings ./usr/bin/xfce4-mime-helper: x.wasm: needs libgobject-2.0.so libglib-2.0.so libgtk-3.so libcairo.so libatk-1.0.so libxfce4ui-2.so libgdk-3.so libgdk_pixbuf-2.0.so libgio-2.0.so libxfce4util.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-mime-helper: 17698695 -> 3141965 bytes
  xfce4-settings ./usr/bin/xfce4-settings-manager: x.wasm: needs libxfce4util.so libgtk-3.so libglib-2.0.so libxfconf-0.so libgarcon-1.so libgdk-3.so libgobject-2.0.so libxfce4ui-2.so libgio-2.0.so libexo-2.so libpango-1.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-settings-manager: 17908650 -> 3129329 bytes
  xfce4-settings ./usr/bin/xfce4-settings-editor: x.wasm: needs libgtk-3.so libgobject-2.0.so libglib-2.0.so libxfce4util.so libxfconf-0.so libgdk-3.so libxfce4ui-2.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-settings ./usr/bin/xfce4-settings-editor: 17751273 -> 3153547 bytes
xfce4-settings.pkg.tar.gz: 64653779 -> 13437613 bytes
  mousepad ./usr/bin/mousepad: x.wasm: needs libmousepad.so libgobject-2.0.so libgio-2.0.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  mousepad ./usr/bin/mousepad: 19251686 -> 3100984 bytes
mousepad.pkg.tar.gz: 7272280 -> 2148468 bytes
  ristretto ./usr/bin/ristretto: x.wasm: needs libgobject-2.0.so libgtk-3.so libglib-2.0.so libgio-2.0.so libexif.so libxfce4util.so libgdk_pixbuf-2.0.so libgdk-3.so libxfce4ui-2.so libcairo.so libxfconf-0.so libexo-2.so libpango-1.0.so libpangocairo-1.0.so libX11.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  ristretto ./usr/bin/ristretto: 18316183 -> 3404484 bytes
ristretto.pkg.tar.gz: 6292490 -> 1520978 bytes
  xfce4-taskmanager ./usr/bin/xfce4-taskmanager: x.wasm: needs libgtk-3.so libglib-2.0.so libgio-2.0.so libxfce4util.so libgobject-2.0.so libxfconf-0.so libxfce4ui-2.so libgdk-3.so libcairo.so libcairo-gobject.so libX11.so libXmu.so libwnck-3.so; defined nowhere (4): env.__wali_ffi_call env.__wali_ffi_table_alloc env.__wali_ffi_closure_free env.__wali_ffi_closure
  xfce4-taskmanager ./usr/bin/xfce4-taskmanager: 17830922 -> 3228806 bytes
xfce4-taskmanager.pkg.tar.gz: 5966891 -> 1304690 bytes
walios-shlibs.tar.gz: 20291088 bytes, 65740473 unpacked [2098 s]
link check:
programs with libraries: 29, static programs: 0, libraries compiled: 77
left unresolved on purpose (ALLOW): 9
  unresolved function __lsan_disable (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function __lsan_enable (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function __lsan_ignore_object (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function __lsan_ignore_object (needed by libglib-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function address __lsan_disable (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function address __lsan_enable (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function address __lsan_enable (needed by libglib-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function address __lsan_ignore_object (needed by libgio-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
  unresolved function address __lsan_ignore_object (needed by libglib-2.0.so)  [29: exo-desktop-item-edit exo-open mousepad ristretto thunar xfce4-accessibility-settings ...]
functions defined by more than one library (the first wins; check each is meant): 5 pairs
  libmount.so before libblkid.so: 429 (streq_paths ul_canonicalize_path loopcxt_init loopcxt_set_device loopcxt_is_autoclear ...)
  libatk-1.0.so before libatk-bridge.so: 307 (atk_scroll_type_get_type atk_hyperlink_state_flags_get_type atk_role_get_type atk_layer_get_type atk_live_get_type ...)
  libatk-bridge-2.0.so before libatk-bridge.so: 99 (spi_initialize_accessible spi_atk_add_interface droute_not_yet_handled_error droute_invalid_arguments_error spi_object_return_reference ...)
  libmount.so before libblkid.so before libuuid.so: 13 (ul_MD5Init ul_MD5Update ul_MD5Transform ul_MD5Final rand_get_number ...)
  libmount.so before libuuid.so before libblkid.so: 13 (ul_MD5Init ul_MD5Update ul_MD5Transform ul_MD5Final rand_get_number ...)
problems: 0
total 60884
drwxr-xr-x 2 runner runner     4096 Dec 20 00:01 .
drwxr-xr-x 6 runner runner     4096 Dec 20 00:01 ..
-rw-r--r-- 1 runner runner    44283 Dec 20 00:01 exo.log
-rw-r--r-- 1 runner runner  2363674 Dec 19 23:59 exo.pkg.tar.gz
-rw-r--r-- 1 runner runner      784 Dec 20 00:01 link.log
-rw-r--r-- 1 runner runner    30813 Dec 20 00:01 mousepad.log
-rw-r--r-- 1 runner runner  2148468 Dec 20 00:01 mousepad.pkg.tar.gz
-rw-r--r-- 1 runner runner    37976 Dec 20 00:01 ristretto.log
-rw-r--r-- 1 runner runner  1520978 Dec 20 00:01 ristretto.pkg.tar.gz
-rw-r--r-- 1 runner runner     1800 Dec 20 00:01 sizes.json
-rw-r--r-- 1 runner runner    77677 Dec 20 00:01 thunar.log
-rw-r--r-- 1 runner runner  2629617 Dec 20 00:00 thunar.pkg.tar.gz
-rw-r--r-- 1 runner runner 20291088 Dec 20 00:01 walios-shlibs.tar.gz
-rw-r--r-- 1 runner runner   243373 Dec 20 00:01 xfce4-panel.log
-rw-r--r-- 1 runner runner  2983570 Dec 20 00:00 xfce4-panel.pkg.tar.gz
-rw-r--r-- 1 runner runner    89938 Dec 20 00:01 xfce4-settings.log
-rw-r--r-- 1 runner runner 13437613 Dec 20 00:01 xfce4-settings.pkg.tar.gz
-rw-r--r-- 1 runner runner    35518 Dec 20 00:01 xfce4-taskmanager.log
-rw-r--r-- 1 runner runner  1304690 Dec 20 00:01 xfce4-taskmanager.pkg.tar.gz
-rw-r--r-- 1 runner runner    46236 Dec 20 00:01 xfconf.log
-rw-r--r-- 1 runner runner  2367427 Dec 19 23:59 xfconf.pkg.tar.gz
-rw-r--r-- 1 runner runner   110457 Dec 20 00:01 xfdesktop.log
-rw-r--r-- 1 runner runner  6341174 Dec 20 00:00 xfdesktop.pkg.tar.gz
-rw-r--r-- 1 runner runner    71978 Dec 20 00:01 xfwm4.log
-rw-r--r-- 1 runner runner  6116811 Dec 19 23:59 xfwm4.pkg.tar.gz
release pg-shared-libs-16
