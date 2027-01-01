#include <stdio.h>
#include <string.h>
#include <time.h>
extern int *tl(void); extern int pl(int); extern int pf(int *);
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e9+t.tv_nsec;}
#define R(name,body) do{double m=1e18;for(int r=0;r<8;r++){double t=now();for(int i=0;i<1000000;i++){body;}t=now()-t;if(t<m)m=t;}printf(" %s %.1f",name,m/1e6);}while(0)
int main(void){volatile long s=0;char A[256],B[256];memset(A,1,256);memcpy(B,A,256);int (*volatile q)(int)=pl;size_t (*volatile sl)(const char*)=strlen;void*(*volatile mc)(void*,const void*,size_t)=memcpy;int(*volatile mm)(const void*,const void*,size_t)=memcmp;volatile size_t n;
A[200]=0;B[200]=0;
printf("ns a call:");R("empty",s+=i);R("plain",s+=pl(i));R("pointer",s+=q(i));R("tls",s+=*tl());R("tls-4-sites",s+=*tl();s+=*tl();s+=*tl();s+=*tl());
n=8;R("memcpy8",mc(A,B,n));n=32;R("memcpy32",mc(A,B,n));n=200;R("memcpy200",mc(A,B,n));R("strlen200",s+=sl(A));n=16;R("memcmp16",s+=mm(A,B,n));puts("");return 0;}
