# Sourced after the APKBUILD (build-one.sh): walios' own build()/package() for cmake.
# Alpine's ./bootstrap compiles a first cmake with $CC and runs it to configure the real one;
# here $CC makes wasm, so bootstrap stopped before writing build.ninja. The runner's cmake
# configures it instead, cross, through the farm's toolchain file, with cmake's bundled
# third-party libraries (no wave of deps, no ncurses dialog). TLS is the sysroot's OpenSSL: a
# project's FetchContent / file(DOWNLOAD https://...) runs in the tab (port: CoolProp fetches
# Eigen and valijson so). CA certificates: OpenSSL's defaults, so SSL_CERT_FILE is honoured.
build() {
	cmake -B build -G Ninja \
		-DCMAKE_TOOLCHAIN_FILE="$CMAKE_TOOLCHAIN_FILE" \
		-DCMAKE_BUILD_TYPE=Release \
		-DCMAKE_INSTALL_PREFIX=/usr \
		-DCMAKE_DATA_DIR=share/cmake \
		-DCMAKE_DOC_DIR=share/doc/cmake \
		-DCMAKE_MAN_DIR=share/man \
		-DCMAKE_USE_SYSTEM_LIBRARIES=OFF \
		-DCMAKE_USE_OPENSSL=ON \
		-DOPENSSL_ROOT_DIR="$WALI_SYSROOT" \
		-DOPENSSL_USE_STATIC_LIBS=ON \
		-DCURL_CA_BUNDLE=none \
		-DCURL_CA_PATH=none \
		-DCMake_ENABLE_DEBUGGER=OFF \
		-DBUILD_CursesDialog=OFF \
		-DBUILD_QtDialog=OFF \
		-DBUILD_TESTING=OFF \
		-DSPHINX_MAN=OFF
	ninja -C build
}
package() {
	DESTDIR="$pkgdir" cmake --install build
	local exe; for exe in cmake ctest; do
		printf '#!/bin/sh\nexport CMAKE_POLICY_VERSION_MINIMUM=3.5\nexec %s "$@"\n' "$exe" > "$pkgdir"/usr/bin/${exe}3.5
		chmod 0755 "$pkgdir"/usr/bin/${exe}3.5
	done
}
