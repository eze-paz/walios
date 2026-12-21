#!/usr/bin/env bash
# walios's port of WebKit to wasm32 (ILP32 Linux): small edits by pattern, each checked, so a new WebKit tag fails loudly
# instead of building something else.   bash port-webkit.sh <WebKit source dir>
set -euo pipefail
S=${1:?usage: port-webkit.sh <WebKit dir>}
edit() {  # edit <file> <perl expression> <grep -E that must match afterwards>
  local f=$S/$1; [ -f "$f" ] || { echo "port-webkit: no $1" >&2; exit 1; }
  grep -qE "$3" "$f" && { echo "port-webkit: $1 already done"; return; }
  perl -0pi -e "$2" "$f"; grep -qE "$3" "$f" || { echo "port-webkit: $1 did not change, look at it:" >&2; grep -nE '^#(if|elif|else|error)' "$f" | head -30 >&2; exit 1; }; echo "port-webkit: $1"
}
# double-conversion: wasm has IEEE doubles with correct rounding (upstream double-conversion knows __wasm32__, WebKit's older copy not)
edit Source/WTF/wtf/dtoa/utils.h 's/#if (defined\(_M_X64\) \|\| defined\(__x86_64__\))/#if defined(__wasm__) || $1/' '__wasm__'
# RawHex has no constructor that `unsigned int` matches exactly on wasm32 (uint32_t is not that type here): two debug prints
edit Source/JavaScriptCore/bytecode/ExpressionInfo.cpp 's/RawHex\(value\)/RawHex(static_cast<uint64_t>(value))/g' 'RawHex\(static_cast<uint64_t>\(value\)\)'
# An option of type `unsigned long` (size_t on wasm32) has no parse<> of its own: there OptionsStorage::Size is another type
edit Source/JavaScriptCore/runtime/Options.cpp 's/(template<>\s*\nstd::optional<OptionsStorage::Double> parse)/#if defined(__wasm32__)\ntemplate<>\nstd::optional<unsigned long> parse(const char* string)\n{\n    auto v = parse<OptionsStorage::Size>(string);\n    if (!v)\n        return std::nullopt;\n    return static_cast<unsigned long>(*v);\n}\n#endif\n\n$1/' 'std::optional<unsigned long> parse'
