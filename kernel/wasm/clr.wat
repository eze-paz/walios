(module
  (import "m" "m" (memory $m 1 65536 shared))
  ;; Zero the dirty 64 KiB pages of a dead stack [0, top) that grows down from top: scan pages from
  ;; the top down, zero each one holding anything, and stop after $gap clean pages in a row (a
  ;; stack is used contiguously below its top; the gap covers big untouched local buffers).
  ;; Scanning ALL of it read ~8 MB of never-touched memory: ~2,000 page faults, ~2 ms.
  ;; Returns the number of pages cleared.
  (func (export "clear") (param $top i32) (param $gap i32) (result i32)
    (local $a i32) (local $p i32) (local $e i32) (local $n i32) (local $clean i32)
    (local.set $a (local.get $top))
    (block $done (loop $pg
      (br_if $done (i32.lt_u (local.get $a) (i32.const 65536)))
      (br_if $done (i32.ge_u (local.get $clean) (local.get $gap)))
      (local.set $a (i32.sub (local.get $a) (i32.const 65536)))
      (local.set $p (local.get $a))
      (local.set $e (i32.add (local.get $a) (i32.const 65536)))
      (local.set $clean (i32.add (local.get $clean) (i32.const 1)))
      (block $zero (loop $l
        (if (v128.any_true (v128.or (v128.or (v128.load (local.get $p)) (v128.load offset=16 (local.get $p)))
                                    (v128.or (v128.load offset=32 (local.get $p)) (v128.load offset=48 (local.get $p)))))
          (then (memory.fill (local.get $a) (i32.const 0) (i32.const 65536))
                (local.set $n (i32.add (local.get $n) (i32.const 1)))
                (local.set $clean (i32.const 0))
                (br $zero)))
        (local.set $p (i32.add (local.get $p) (i32.const 64)))
        (br_if $l (i32.lt_u (local.get $p) (local.get $e)))))
      (br $pg)))
    (local.get $n))
)
