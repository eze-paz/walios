# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux

Run 50275590590 on 0504a549: failure

```
llvm-toolchain-unwrapped>   backslashes.
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>   Since the policy is not set, backslashes in the arguments:
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>    "// \\\n//\nint main(void) {return 0;}"
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>   will be interpreted as escape sequences for compatibility.
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>   Set the policy to NEW to instead pass
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>    "// \\\\\\n//\\nint main(void) {return 0;}"
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>   so that argument parsing will preserve the original values.
llvm-toolchain-unwrapped> Call Stack (most recent call first):
llvm-toolchain-unwrapped>   CMakeLists.txt:1071 (include)
llvm-toolchain-unwrapped> This warning is for project developers.  Use -Wno-author or -Wno-policy to
llvm-toolchain-unwrapped> suppress it.
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped> -- Performing Test C_WCOMMENT_ALLOWS_LINE_WRAP
llvm-toolchain-unwrapped> -- Performing Test C_WCOMMENT_ALLOWS_LINE_WRAP - Success
llvm-toolchain-unwrapped> -- Performing Test C_SUPPORTS_MISLEADING_INDENTATION_FLAG
llvm-toolchain-unwrapped> -- Performing Test C_SUPPORTS_MISLEADING_INDENTATION_FLAG - Success
llvm-toolchain-unwrapped> -- Performing Test CXX_SUPPORTS_MISLEADING_INDENTATION_FLAG
llvm-toolchain-unwrapped> -- Performing Test CXX_SUPPORTS_MISLEADING_INDENTATION_FLAG - Success
llvm-toolchain-unwrapped> -- Performing Test C_SUPPORTS_CTAD_MAYBE_UNSPPORTED_FLAG
llvm-toolchain-unwrapped> -- Performing Test C_SUPPORTS_CTAD_MAYBE_UNSPPORTED_FLAG - Success
llvm-toolchain-unwrapped> -- Performing Test CXX_SUPPORTS_CTAD_MAYBE_UNSPPORTED_FLAG
source>   0      0   0      0   0      0      0      0           00:18              0
llvm-toolchain-unwrapped> -- Performing Test CXX_SUPPORTS_CTAD_MAYBE_UNSPPORTED_FLAG - Success
llvm-toolchain-unwrapped> -- Performing Test LINKER_SUPPORTS_COLOR_DIAGNOSTICS
llvm-toolchain-unwrapped> -- Performing Test LINKER_SUPPORTS_COLOR_DIAGNOSTICS - Failed
llvm-toolchain-unwrapped> -- Looking for os_signpost_interval_begin
llvm-toolchain-unwrapped> -- Looking for os_signpost_interval_begin - not found
llvm-toolchain-unwrapped> -- Looking for flock
llvm-toolchain-unwrapped> -- Looking for flock - found
llvm-toolchain-unwrapped> -- Linker detection: GNU ld
llvm-toolchain-unwrapped> -- Performing Test LLVM_LINKER_SUPPORTS_B_SYMBOLIC_FUNCTIONS
llvm-toolchain-unwrapped> -- Performing Test LLVM_LINKER_SUPPORTS_B_SYMBOLIC_FUNCTIONS - Success
llvm-toolchain-unwrapped> -- Performing Test HAS_WERROR_GLOBAL_CTORS
llvm-toolchain-unwrapped> -- Performing Test HAS_WERROR_GLOBAL_CTORS - Success
llvm-toolchain-unwrapped> -- Performing Test LLVM_HAS_NOGLOBAL_CTOR_MUTEX
llvm-toolchain-unwrapped> -- Performing Test LLVM_HAS_NOGLOBAL_CTOR_MUTEX - Success
llvm-toolchain-unwrapped> -- Looking for __x86_64__
llvm-toolchain-unwrapped> -- Looking for __x86_64__ - found
llvm-toolchain-unwrapped> -- Could NOT find Git (missing: GIT_EXECUTABLE)
llvm-toolchain-unwrapped> -- Looking for logf128
source>   0      0   0      0   0      0      0      0           00:19              0
llvm-toolchain-unwrapped> -- Looking for logf128 - found
llvm-toolchain-unwrapped> -- Targeting X86
llvm-toolchain-unwrapped> -- Targeting WebAssembly
llvm-toolchain-unwrapped> -- LLD version: 22.1.8
llvm-toolchain-unwrapped> -- Could NOT find Git (missing: GIT_EXECUTABLE)
llvm-toolchain-unwrapped> -- Could NOT find Git (missing: GIT_EXECUTABLE)
llvm-toolchain-unwrapped> -- Looking for sys/resource.h
llvm-toolchain-unwrapped> -- Looking for sys/resource.h - found
llvm-toolchain-unwrapped> -- Looking for dlfcn.h
llvm-toolchain-unwrapped> -- Looking for dlfcn.h - found
llvm-toolchain-unwrapped> -- Looking for dladdr
llvm-toolchain-unwrapped> -- Looking for dladdr - found
llvm-toolchain-unwrapped> -- Clang version: 22.1.8
llvm-toolchain-unwrapped> -- Could NOT find Git (missing: GIT_EXECUTABLE)
llvm-toolchain-unwrapped> -- Could NOT find Git (missing: GIT_EXECUTABLE)
llvm-toolchain-unwrapped> -- Looking for include file sys/inotify.h
llvm-toolchain-unwrapped> -- Looking for include file sys/inotify.h - found
llvm-toolchain-unwrapped> -- Performing Test HAVE_LINKER_FLAG_LONG_PLT
source>   0      0   0      0   0      0      0      0           00:20              0
llvm-toolchain-unwrapped> -- Performing Test HAVE_LINKER_FLAG_LONG_PLT - Failed
llvm-toolchain-unwrapped> -- Registering ExampleIRTransforms as a pass plugin (static build: OFF)
llvm-toolchain-unwrapped> -- Registering Bye as a pass plugin (static build: OFF)
llvm-toolchain-unwrapped> -- Configuring done (11.2s)
source>   0      0   0      0   0      0      0      0           00:21              0
llvm-toolchain-unwrapped> -- Generating done (1.0s)
llvm-toolchain-unwrapped> CMake Warning (unused-cli):
llvm-toolchain-unwrapped>   Manually-specified variables were not used by the project:
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped>     LLVM_ENABLE_TERMINFO
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped> 
llvm-toolchain-unwrapped> -- Build files have been written to: /build/source/build
llvm-toolchain-unwrapped> Running phase: buildPhase
source>   0      0   0      0   0      0      0      0           00:22              0
source>   0      0   0      0   0      0      0      0           00:23              0
source> curl: (22) The requested URL returned error: 429
source> error: cannot download source from any mirror
error: Cannot build '/nix/store/d8c1afvygvv5ib37sv26d06qr7ci2r4f-source.drv'.
       Reason: builder failed with exit code 1.
       Output paths:
         /nix/store/a6n92fmnqalpv98rzbpxq3yaiwid0d7g-source
       Last 25 log lines:
       >   0      0   0      0   0      0      0      0           00:01              0
       >   0      0   0      0   0      0      0      0           00:02              0
       >   0      0   0      0   0      0      0      0           00:03              0
       >   0      0   0      0   0      0      0      0           00:04              0
       >   0      0   0      0   0      0      0      0           00:05              0
       >   0      0   0      0   0      0      0      0           00:06              0
       >   0      0   0      0   0      0      0      0           00:07              0
       >   0      0   0      0   0      0      0      0           00:08              0
       >   0      0   0      0   0      0      0      0           00:09              0
       >   0      0   0      0   0      0      0      0           00:10              0
       >   0      0   0      0   0      0      0      0           00:11              0
       >   0      0   0      0   0      0      0      0           00:12              0
       >   0      0   0      0   0      0      0      0           00:13              0
       >   0      0   0      0   0      0      0      0           00:14              0
       >   0      0   0      0   0      0      0      0           00:15              0
       >   0      0   0      0   0      0      0      0           00:16              0
       >   0      0   0      0   0      0      0      0           00:17              0
       >   0      0   0      0   0      0      0      0           00:18              0
       >   0      0   0      0   0      0      0      0           00:19              0
       >   0      0   0      0   0      0      0      0           00:20              0
       >   0      0   0      0   0      0      0      0           00:21              0
       >   0      0   0      0   0      0      0      0           00:22              0
       >   0      0   0      0   0      0      0      0           00:23              0
       > curl: (22) The requested URL returned error: 429
       > error: cannot download source from any mirror
       For full logs, run:
         nix log /nix/store/d8c1afvygvv5ib37sv26d06qr7ci2r4f-source.drv
error: Cannot build '/nix/store/1zksh3gdklmapvrnq0qsc37p9fv8y0mw-linux-0.0.0.drv'.
       Reason: 1 dependency failed.
       Output paths:
         /nix/store/xkqy9qj9kb44v0rasfr27vg1cqkzym9m-linux-0.0.0
```
