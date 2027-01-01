// thread-local variables of libraries loaded, used from threads started before and after, unloaded, and loaded again
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
static int *(*volatile f[4])(void); static pthread_barrier_t b; static int go;
static void *old(void *a){long s=0;pthread_barrier_wait(&b);pthread_barrier_wait(&b);for(int k=0;k<4;k++)for(int i=0;i<300000;i++)s+=++*f[k]();return(void*)s;}
int main(void){char n[32];void*h[4];long t=0;
for(int r=0;r<6;r++){pthread_t p[3];void*v;pthread_barrier_init(&b,0,4);for(int i=0;i<3;i++)pthread_create(p+i,0,old,0);pthread_barrier_wait(&b);
for(int k=0;k<4;k++){snprintf(n,32,"./libd%d.so",k);if(!(h[k]=dlopen(n,RTLD_NOW)))return puts(dlerror()),1;f[k]=(int*(*)(void))dlsym(h[k],"tl");}
pthread_barrier_wait(&b);for(int k=0;k<4;k++)for(int i=0;i<300000;i++)t+=*f[k]()+=k;
for(int i=0;i<3;i++)pthread_join(p[i],&v),t+=(long)v;for(int k=0;k<4;k++)dlclose(h[k]);printf("%d %ld\n",r,t);}return 0;}
