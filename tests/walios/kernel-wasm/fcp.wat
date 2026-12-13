(module
  ;; Fork's page-sparse memory copy (kernel/wali-worker.js forkCopyPages, FCP_WASM), on two
  ;; memories: $d = the child's, $s = the parent's. 64 KiB pages; a page "holds something" when any
  ;; byte is non-zero (4x v128 per step). The JS version read shared memory through typed arrays,
  ;; ~0.37 ms of a ~2.6 ms busybox spawn (2026-12-14); here it is SIMD + memory.copy/fill.
  (import "m" "d" (memory $d 1 65536 shared))
  (import "m" "s" (memory $s 1 65536 shared))

  (func $nzd (param $a i32) (result i32)
    (local $p i32) (local $e i32)
    (local.set $p (local.get $a))
    (local.set $e (i32.add (local.get $a) (i32.const 65536)))
    (loop $l
      (if (v128.any_true (v128.or (v128.or (v128.load $d (local.get $p)) (v128.load $d offset=16 (local.get $p)))
                                  (v128.or (v128.load $d offset=32 (local.get $p)) (v128.load $d offset=48 (local.get $p)))))
        (then (return (i32.const 1))))
      (local.set $p (i32.add (local.get $p) (i32.const 64)))
      (br_if $l (i32.lt_u (local.get $p) (local.get $e))))
    (i32.const 0))

  (func $nzs (param $a i32) (result i32)
    (local $p i32) (local $e i32)
    (local.set $p (local.get $a))
    (local.set $e (i32.add (local.get $a) (i32.const 65536)))
    (loop $l
      (if (v128.any_true (v128.or (v128.or (v128.load $s (local.get $p)) (v128.load $s offset=16 (local.get $p)))
                                  (v128.or (v128.load $s offset=32 (local.get $p)) (v128.load $s offset=48 (local.get $p)))))
        (then (return (i32.const 1))))
      (local.set $p (i32.add (local.get $p) (i32.const 64)))
      (br_if $l (i32.lt_u (local.get $p) (local.get $e))))
    (i32.const 0))

  ;; is the $d page at byte $a non-zero (restorePages)
  (func (export "nz") (param $a i32) (result i32) (call $nzd (local.get $a)))

  ;; high-water of $s: the end of its last non-zero page (0: all zero)
  (func $hws (result i32)
    (local $a i32)
    (local.set $a (i32.shl (memory.size $s) (i32.const 16)))
    (block $done (loop $l
      (br_if $done (i32.eqz (local.get $a)))
      (if (call $nzs (i32.sub (local.get $a) (i32.const 65536))) (then (br $done)))
      (local.set $a (i32.sub (local.get $a) (i32.const 65536)))
      (br $l)))
    (local.get $a))
  (func (export "hw") (result i32) (call $hws))

  ;; high-water of $d, the same way
  (func $hwd (result i32)
    (local $a i32)
    (local.set $a (i32.shl (memory.size $d) (i32.const 16)))
    (block $done (loop $l
      (br_if $done (i32.eqz (local.get $a)))
      (if (call $nzd (i32.sub (local.get $a) (i32.const 65536))) (then (br $done)))
      (local.set $a (i32.sub (local.get $a) (i32.const 65536)))
      (br $l)))
    (local.get $a))

  ;; $d[lo..] := $s[lo..hw) page-sparse: copy the runs of non-zero source pages, zero the
  ;; destination pages that hold something where the source is zero (up to $d's own high-water).
  ;; Same result as fill(0) + copy, byte for byte, from $lo up. Returns $s's high-water.
  (func (export "copy") (param $lo i32) (result i32)
    (local $hw i32) (local $dhw i32) (local $end i32) (local $a i32) (local $run i32)
    (local.set $hw (call $hws))
    (local.set $dhw (call $hwd))
    (local.set $end (select (local.get $hw) (local.get $dhw) (i32.gt_u (local.get $hw) (local.get $dhw))))
    (local.set $run (i32.const -1))
    (local.set $a (local.get $lo))
    (block $done (loop $l
      (br_if $done (i32.ge_u (local.get $a) (local.get $end)))
      (block $next
        (if (i32.lt_u (local.get $a) (local.get $hw))
          (then (if (call $nzs (local.get $a))
            (then (if (i32.lt_s (local.get $run) (i32.const 0)) (then (local.set $run (local.get $a))))
                  (br $next)))))
        (if (i32.ge_s (local.get $run) (i32.const 0))
          (then (memory.copy $d $s (local.get $run) (local.get $run) (i32.sub (local.get $a) (local.get $run)))
                (local.set $run (i32.const -1))))
        (if (i32.lt_u (local.get $a) (local.get $dhw))
          (then (if (call $nzd (local.get $a))
            (then (memory.fill $d (local.get $a) (i32.const 0) (i32.const 65536)))))))
      (local.set $a (i32.add (local.get $a) (i32.const 65536)))
      (br $l)))
    (if (i32.ge_s (local.get $run) (i32.const 0))
      (then (memory.copy $d $s (local.get $run) (local.get $run) (i32.sub (local.get $hw) (local.get $run)))))
    (local.get $hw))
)
