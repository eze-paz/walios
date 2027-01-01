// thread-local variables of libraries loaded, used, unloaded and loaded again
#include <dlfcn.h>
#include <stdio.h>
int main(void){char n[32];void*h[4];long t=0;int*(*volatile f[4])(void);
for(int r=0;r<8;r++){for(int j=0;j<4;j++){int k=(j+r)%4;snprintf(n,32,"./libd%d.so",k);if(!(h[k]=dlopen(n,RTLD_NOW)))return puts(dlerror()),1;f[k]=(int*(*)(void))dlsym(h[k],"tl");
for(int q=0;q<=j;q++)for(int i=0;i<100000;i++)t+=*f[(q+r)%4]()+=q;}
for(int k=0;k<4;k++)dlclose(h[k]);printf("%d %ld\n",r,t);}return 0;}
