# Penguin kernel build

Run 50276226963 on d4f0043a: failure

```
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/IR/IntrinsicsXCore.h
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/IR/IntrinsicsSPIRV.h
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/IR/IntrinsicsLoongArch.h
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/IR/IntrinsicsHexagon.h
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/IR/IntrinsicEnums.inc
llvm-toolchain-unwrapped> -- Up-to-date: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/Analysis
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/include/llvm/Analysis/TargetLibraryInfo.inc
llvm-toolchain-unwrapped> -- Installing: /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib/cmake/llvm/LLVMConfigExtensions.cmake
llvm-toolchain-unwrapped> buildPhase completed in 1 hours 47 minutes 42 seconds
llvm-toolchain-unwrapped> Running phase: installPhase
llvm-toolchain-unwrapped> Running phase: fixupPhase
llvm-toolchain-unwrapped> shrinking RPATHs of ELF executables and libraries in /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-c-test
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/verify-uselistorder
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/not
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-22
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-lto
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/obj2yaml
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-offload-binary
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-debuginfod
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/lli-child-target
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-mca
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-pdbutil
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-ifs
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-dwp
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/yaml2obj
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/yaml-bench
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-rc
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-tblgen
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-gsymutil
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-extdef-mapping
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cov
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-libtool-darwin
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-linker-wrapper
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-opt-report
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/FileCheck
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-config
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-diff
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-repl
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-profdata
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/sancov
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-split
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-nvlink-wrapper
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cxxmap
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-stress
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-ml
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-debuginfo-analyzer
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-rtdyld
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-offload-wrapper
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llc
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/dsymutil
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-readtapi
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-strings
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cgdata
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-sycl-linker
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-test-mustache-spec
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-check
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cxxdump
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-symbolizer
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-objcopy
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-jitlink
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/lld
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-dwarfutil
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-objdump
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/diagtool
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-lto2
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-scan-deps
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cfi-verify
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/offload-arch
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-refactor
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cat
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/split-file
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cvtres
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cas
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-PerfectShuffle
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-readobj
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-ar
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-offload-bundler
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-tli-checker
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-undname
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-bcanalyzer
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-format
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/UnicodeNameMappingGenerator
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-mt
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/lli
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-as
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-lipo
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/bugpoint
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-reduce
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-ir2vec
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-extract
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-ctxprof-util
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-nm
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-modextract
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/clang-installapi
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/sanstats
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-size
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-sim
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-debuginfod-find
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-remarkutil
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-dwarfdump
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/reduce-chunk-list
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-profgen
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/opt
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-link
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-xray
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-tblgen
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-mc
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-dis
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-cxxfilt
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/llvm-jitlink-executor
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/bin/count
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib/libclang.so.22.1.8
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib/libRemarks.so.22.1
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib/libclang-cpp.so.22.1
llvm-toolchain-unwrapped> shrinking /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib/libLTO.so.22.1
llvm-toolchain-unwrapped> checking for references to /build/ in /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8...
llvm-toolchain-unwrapped> gzipping man pages under /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/share/man/
llvm-toolchain-unwrapped> patching script interpreter paths in /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8
llvm-toolchain-unwrapped> stripping (with command strip and flags -S -p) in /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/lib /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-unwrapped-22.1.8/libexec /nix/store/rl1wbkqd8qsv8rj4n4c8cw032hyd7k7z-llvm-toolchain-u
```
