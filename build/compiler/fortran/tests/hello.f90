module m
  implicit none
contains
  function dot(a, b) result(s)
    real(8), intent(in) :: a(:), b(:)
    real(8) :: s
    s = sum(a * b)
  end function
end module
program hello
  use m
  implicit none
  real(8), allocatable :: x(:), y(:)
  complex(8) :: z
  integer :: i
  character(len=20) :: str
  external daxpyx
  real(8), external :: cmnget
  allocate(x(10), y(10))
  x = [(real(i, 8), i = 1, 10)]
  y = 1.0d0
  call daxpyx(10, 2.0d0, x, y)
  z = exp(cmplx(0.0d0, 3.141592653589793d0, 8))
  write(str, '(F10.3)') dot(x, x)
  print *, 'hello from fortran', dot(x, x), trim(adjustl(str))
  print '(A,I0,A,F8.3,A,2F8.3)', 'size=', size(x), ' sum(y)=', sum(y), ' z=', z
  print '(A,ES12.5)', 'matmul trace ', sum(matmul(reshape(x(1:9), [3, 3]), reshape(y(1:9), [3, 3])))
  call cmnset(41.0d0)
  print '(A,F8.3)', 'common block ', cmnget()
  block
    integer(8) :: big
    big = 5000000000_8
    print *, 'int8', big, huge(big)
  end block
end program
