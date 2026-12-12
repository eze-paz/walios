      SUBROUTINE DAXPYX(N,DA,DX,DY)
      INTEGER N,I
      DOUBLE PRECISION DA,DX(*),DY(*)
      DO 10 I = 1,N
        DY(I) = DY(I) + DA*DX(I)
   10 CONTINUE
      RETURN
      END
