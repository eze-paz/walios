program lapack_t
  implicit none
  integer, parameter :: n = 3
  real(8) :: a(n, n), b(n), s(n, n), w(n), work(64), c(n, n)
  integer :: ipiv(n), info, i
  a = reshape([4d0, 1d0, 2d0, 1d0, 3d0, 0d0, 2d0, 0d0, 5d0], [n, n])
  s = a
  b = [1d0, 2d0, 3d0]
  call dgesv(n, 1, a, n, ipiv, b, n, info)
  print '(A,I0,A,3F9.4)', 'dgesv info=', info, ' x=', b
  call dsyev('V', 'U', n, s, n, w, work, 64, info)
  print '(A,I0,A,3F9.4)', 'dsyev info=', info, ' w=', w
  c = 0d0
  call dgemm('N', 'T', n, n, n, 1d0, s, n, s, n, 0d0, c, n)
  print '(A,3F9.4)', 'dgemm V*V^T diag=', (c(i, i), i = 1, n)
  call dpotrf('L', n, c, n, info)
  print '(A,I0)', 'dpotrf info=', info
end program
