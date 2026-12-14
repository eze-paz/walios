# glib's code generators for a farm recipe (source it from build(): . "$FARM_CI_DIR"/glib-tools.sh).
# They run on the build machine, but the overlay's glib names them at overlay paths where they
# are wasm or missing ("could not find gdbus-codegen", xfconf R1). The Python ones (gdbus-codegen,
# glib-mkenums, glib-genmarshal) come from glib's SOURCE (the recipe lists the tarball, see
# GLIB_TOOLS_SRC below) with an absolute python3 shebang; glib-compile-resources/-schemas from the
# runner when it has them. Then: PATH, the usual env variables, and the .pc tool variables
# (pkg-config answers overlay paths: PKG_CONFIG_SYSROOT_DIR) all point at them.
# Same fix as build/workarounds/aports/community/gtk+3.0 (R92-R95), shared for the XFCE packages.
#   glib_tools <glib source dir> <scratch dir>
GLIB_TOOLS_VER=2.90.2
GLIB_TOOLS_SRC="https://download.gnome.org/sources/glib/2.90/glib-$GLIB_TOOLS_VER.tar.xz"
GLIB_TOOLS_SHA512="a696dff41555d67fba4dd9f9105253886394852b2f4f654e016da87d3c0986592c6994dee3ba6c788c73769814dc5a22fec507145d54612298215144f3397dbf"
glib_tools() {
	local G="$1" T="$2" py; py=$(command -v python3)
	mkdir -p "$T/bin" "$T/share/glib-2.0/codegen"
	cp "$G"/gio/gdbus-2.0/codegen/*.py "$T/share/glib-2.0/codegen/" || return 1
	sed -e "s/@VERSION@/$GLIB_TOOLS_VER/" -e 's/@MAJOR_VERSION@/2/' -e 's/@MINOR_VERSION@/90/' \
		"$G"/gio/gdbus-2.0/codegen/config.py.in > "$T/share/glib-2.0/codegen/config.py"
	sed -e "s|@PYTHON@|$py|" -e "s|@DATADIR@|$T/share|" "$G"/gio/gdbus-2.0/codegen/gdbus-codegen.in > "$T/bin/gdbus-codegen"
	sed -e "s|@PYTHON@|$py|" -e "s/@VERSION@/$GLIB_TOOLS_VER/" "$G"/gobject/glib-mkenums.in > "$T/bin/glib-mkenums"
	sed -e "s|@PYTHON@|$py|" -e "s/@VERSION@/$GLIB_TOOLS_VER/" "$G"/gobject/glib-genmarshal.in > "$T/bin/glib-genmarshal"
	chmod +x "$T"/bin/*
	export PATH="$T/bin:$PATH" GDBUS_CODEGEN="$T/bin/gdbus-codegen" GLIB_MKENUMS="$T/bin/glib-mkenums" GLIB_GENMARSHAL="$T/bin/glib-genmarshal"
	local t v h pc="${PKG_CONFIG:-pkg-config}"
	for t in gdbus_codegen:gio-2.0 glib_mkenums:glib-2.0 glib_genmarshal:glib-2.0 glib_compile_resources:gio-2.0 glib_compile_schemas:gio-2.0; do
		v=$($pc --variable=${t%%:*} ${t#*:} 2>/dev/null)
		case "${t%%:*}" in gdbus_codegen|glib_mkenums|glib_genmarshal) h="$T/bin/$(printf %s "${t%%:*}" | tr _ -)";;
			*) h=$(command -v $(printf %s "${t%%:*}" | tr _ -) 2>/dev/null);; esac
		echo "glib-tools: ${t%%:*}: pc=[$v] tool=[$h]" >&2
		[ -n "$v" ] && [ -n "$h" ] && [ "$h" != "$v" ] || continue
		case "${t%%:*}" in
			gdbus_codegen|glib_mkenums|glib_genmarshal) rm -f "$v"; mkdir -p "$(dirname "$v")" && ln -s "$h" "$v" && echo "glib-tools: $v -> $h" >&2;;
			*) if [ ! -e "$v" ] || [ "$(head -c4 "$v" | od -An -tx1 | tr -d ' \n')" = 0061736d ]; then
				rm -f "$v"; mkdir -p "$(dirname "$v")" && ln -s "$h" "$v" && echo "glib-tools: $v -> $h" >&2; fi;;
		esac
	done
	# the runner's glib-compile-resources/-schemas (apt-tools.sh) under the env names configure reads
	command -v glib-compile-resources >/dev/null && export GLIB_COMPILE_RESOURCES=$(command -v glib-compile-resources)
	command -v glib-compile-schemas >/dev/null && export GLIB_COMPILE_SCHEMAS=$(command -v glib-compile-schemas)
	# A dependency's .pc (at-spi2's) carries -DG_LOG_DOMAIN=atspi in its Cflags: every target that
	# does not set its own log domain fails with "use of undeclared identifier 'atspi'" (gtk R99/R100).
	local f; for f in $(grep -l 'G_LOG_DOMAIN' "${WALI_OVERLAY:-${OVERLAY:-/nonexistent}}"/usr/lib/pkgconfig/*.pc "${WALI_OVERLAY:-${OVERLAY:-/nonexistent}}"/usr/share/pkgconfig/*.pc 2>/dev/null); do
		sed -i 's/ *-DG_LOG_DOMAIN=[^ ]*//g' "$f" && echo "glib-tools: G_LOG_DOMAIN dropped from $f" >&2
	done
	return 0
}

# GSettings schemas for a farm package: compiled into the package's own dir
# /usr/share/walios-schemas/<name> (one gschemas.compiled per package, so packages mounted at / do
# not overwrite each other's), together with the overlay's schemas (GTK's file/color chooser).
# startxfce4-walios puts every such dir in GSETTINGS_SCHEMA_DIR. Call from package():
#   walios_schemas "$pkgdir" "$pkgname"
walios_schemas() {
	local d="$1" n="$2" t c; c=$(command -v glib-compile-schemas) || { echo "walios_schemas: no glib-compile-schemas" >&2; return 1; }
	t=$(mktemp -d)
	cp "${WALI_OVERLAY:-${OVERLAY:-/nonexistent}}"/usr/share/glib-2.0/schemas/*.gschema.xml "$t"/ 2>/dev/null
	cp "$d"/usr/share/glib-2.0/schemas/*.gschema.xml "$t"/ || return 1
	mkdir -p "$d/usr/share/walios-schemas/$n" && "$c" --targetdir="$d/usr/share/walios-schemas/$n" "$t" || return 1
	echo "walios_schemas: $(ls "$t" | tr '\n' ' ')" >&2; rm -rf "$t"
}

# wasm32: size_t is `unsigned long`, the farm glib's gsize `unsigned int` (same ABI, different C++
# types). Writes a glibconfig.h with gsize/gssize as long into <dir>, to force-include in C++ only
# (CXXFLAGS="... -include <dir>/glibconfig.h"); see community/vte3.
#   glib_cxx_config <dir>
glib_cxx_config() {
	local gcfg="$(pkg-config --variable=libdir glib-2.0)/glib-2.0/include/glibconfig.h"
	[ -f "$gcfg" ] || gcfg="${PKG_CONFIG_SYSROOT_DIR:-}$gcfg"
	mkdir -p "$1"
	{ echo '#if __has_include(<glib/gmacros.h>)'; echo '#define __GLIB_H_INSIDE__ 1'
	  sed -e 's/^typedef signed int gssize;/typedef signed long gssize;/' \
	      -e 's/^typedef unsigned int gsize;/typedef unsigned long gsize;/' \
	      -e 's/^#define G_GSIZE_MODIFIER ""/#define G_GSIZE_MODIFIER "l"/' \
	      -e 's/^#define G_GSSIZE_MODIFIER ""/#define G_GSSIZE_MODIFIER "l"/' \
	      -e 's/^#define G_GSIZE_FORMAT "u"/#define G_GSIZE_FORMAT "lu"/' \
	      -e 's/^#define G_GSSIZE_FORMAT "i"/#define G_GSSIZE_FORMAT "li"/' "$gcfg"
	  echo '#undef __GLIB_H_INSIDE__'; echo '#endif'; } > "$1/glibconfig.h"
}
