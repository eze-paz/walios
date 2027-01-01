// what the same work costs as our own code in wasm
#include <wasm_simd128.h>
typedef __UINT32_TYPE__ u32;
#define N 512
static double A[N*N],B[N*N],C[N*N],pa[N*N+64],pb[N*N+64],X[N],Y[N];
static float a[N*N],b[N*N],c[N*N],qa[N*N+64],qb[N*N+64];
void init(void){for(int i=0;i<N*N;i++)A[i]=a[i]=(i*7%100)/100.,B[i]=b[i]=(i*3%100)/100.;for(int i=0;i<N;i++)X[i]=i%9;}
double res(void){return C[5*400+7]+c[5*400+7]+Y[3];}
// y += A x, A column-major n x n (dgemv_n, 4 columns at a time)
void dgemv(int n){for(int j=0;j<n;j+=4){const double*p=A+j*n,*q=p+n,*r=q+n,*s=r+n;v128_t x0=wasm_f64x2_splat(X[j]),x1=wasm_f64x2_splat(X[j+1]),x2=wasm_f64x2_splat(X[j+2]),x3=wasm_f64x2_splat(X[j+3]);
 for(int i=0;i<n;i+=4)for(int k=i;k<i+4;k+=2){v128_t y=wasm_v128_load(Y+k);y=wasm_f64x2_relaxed_madd(wasm_v128_load(p+k),x0,y);y=wasm_f64x2_relaxed_madd(wasm_v128_load(q+k),x1,y);y=wasm_f64x2_relaxed_madd(wasm_v128_load(r+k),x2,y);y=wasm_f64x2_relaxed_madd(wasm_v128_load(s+k),x3,y);wasm_v128_store(Y+k,y);}}}
#define GEMM(name,T,V,MR,KC,A,B,C,pa,pb) \
void name(int n){for(int k0=0;k0<n;k0+=KC){int kc=n-k0<KC?n-k0:KC; \
 for(int j=0;j<n;j+=4)for(int k=0;k<kc;k++)for(int t=0;t<4;t++)pb[j*kc+k*4+t]=B[(j+t)*n+k0+k]; \
 for(int i0=0;i0<n;i0+=128){int mc=n-i0<128?n-i0:128; \
  for(int i=0;i<mc;i+=MR)for(int k=0;k<kc;k++)for(int t=0;t<MR;t++)pa[i*kc+k*MR+t]=A[(k0+k)*n+i0+i+t]; \
  for(int j=0;j<n;j+=4)for(int i=0;i<mc;i+=MR){const T*p=pa+i*kc,*q=pb+j*kc;v128_t z[4][2];for(int t=0;t<4;t++)z[t][0]=z[t][1]=wasm_i32x4_const(0,0,0,0); \
   for(int k=0;k<kc;k++,p+=MR,q+=4){v128_t a0=wasm_v128_load(p),a1=wasm_v128_load(p+MR/2);_Pragma("clang loop unroll(full)")for(int t=0;t<4;t++){v128_t e=V##_splat(q[t]);z[t][0]=V##_relaxed_madd(a0,e,z[t][0]);z[t][1]=V##_relaxed_madd(a1,e,z[t][1]);}} \
   for(int t=0;t<4;t++){T*d=C+(j+t)*n+i0+i;wasm_v128_store(d,V##_add(wasm_v128_load(d),z[t][0]));wasm_v128_store(d+MR/2,V##_add(wasm_v128_load(d+MR/2),z[t][1]));}}}}}
GEMM(dgemm,double,wasm_f64x2,4,256,A,B,C,pa,pb)
GEMM(sgemm,float,wasm_f32x4,8,256,a,b,c,qa,qb)
