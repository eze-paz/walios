#!/bin/bash
# The farm's compiler; when it links one of $PARTS, that program's own code is also kept as one object
# ($PARTS_OUT/<name>.o, symbols still public: localize.py) with the libraries it named (<name>.libs).
"$PARTCC_REAL" "$@" || exit $?
out= prev=
for a in "$@"; do [ "$prev" = -o ] && out=$a; prev=$a; done
case " $PARTS " in *" ${out##*/} "*) ;; *) exit 0;; esac
name=${out##*/} objs=() libs=()
for a in "$@"; do case "$a" in
  *.o) objs+=("$a");;
  /*.a|-l*) libs+=("$a");;
  -L/*) libs+=("$a");;
  -Wl,--undefined=*|-Wl,--export-if-defined=*) libs+=("$a");;   # keeps a static library's resources (icons, dialogs) in the program
  *.a) objs+=("$a");;   # the package's own convenience libraries
esac; done
[ ${#objs[@]} -gt 0 ] || exit 0
"$WALI_LLVM/wasm-ld" -r --allow-multiple-definition -o "$PARTS_OUT/$name.o" "${objs[@]}" || exit 1
printf '%s\n' "${libs[@]}" > "$PARTS_OUT/$name.libs"
