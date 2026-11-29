/* xdo: drive the X display like a user (walios farm, agent hands), via XTEST.
 * usage: xdo move X Y        -- move the pointer
 *        xdo click [BTN]     -- press+release a button (default 1)
 *        xdo key SYM         -- press+release a keysym (Return, a, F1, ...)
 *        xdo type TEXT       -- type text (one argv word; quote for spaces)
 * Waits up to ~15 s for the display (the kernel autostarts Xvfb on connect).
 */
#include <X11/Xlib.h>
/* walios: the farm's libx11 does not ship X11/Xkeysym.h -- define what we use.
   Printable ASCII/Latin-1 keysyms equal their code points (a=0x61, A=0x41). */
#define XK_space     0x0020
#define XK_BackSpace 0xff08
#define XK_Tab       0xff09
#define XK_Return    0xff0d
#define XK_Escape    0xff1b
#define XK_Delete    0xffff
#define XK_Home      0xff50
#define XK_Left      0xff51
#define XK_Up        0xff52
#define XK_Right     0xff53
#define XK_Down      0xff54
#define XK_Page_Up   0xff55
#define XK_Page_Down 0xff56
#define XK_End       0xff57
#define XK_F1        0xffbe
#define XK_Shift_L   0xffe1
#define XK_Control_L 0xffe2
#define XK_Alt_L     0xffe9#include <X11/extensions/XTest.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static Display *dpy;

static void fake_key(KeySym ks, int down) {
	KeyCode kc = XKeysymToKeycode(dpy, ks);
	if (!kc) { fprintf(stderr, "xdo: no keycode for keysym 0x%lx\n", (unsigned long)ks); exit(1); }
	int col = 0, want = 0;
	for (int c = 0; c < 8; c++) {
		if (XKeycodeToKeysym(dpy, kc, c) == ks) { col = c; want = 1; break; }
	}
	int shift = want && (col & 1);
	if (shift) XTestFakeKeyEvent(dpy, XKeysymToKeycode(dpy, XK_Shift_L), down ? True : False, CurrentTime);
	XTestFakeKeyEvent(dpy, kc, down ? True : False, CurrentTime);
	if (shift) XTestFakeKeyEvent(dpy, XKeysymToKeycode(dpy, XK_Shift_L), down ? False : True, CurrentTime);
}

static void tap_key(KeySym ks) {
	fake_key(ks, 1);
	usleep(15000);
	fake_key(ks, 0);
	usleep(25000);
}

static KeySym sym_of(const char *name) {
	if (!strcmp(name, "Enter")) name = "Return";
	KeySym ks = XStringToKeysym(name);
	if (!ks) { fprintf(stderr, "xdo: unknown keysym '%s'\n", name); exit(2); }
	return ks;
}

int main(int argc, char **argv) {
	if (argc < 2) { fprintf(stderr, "usage: xdo move X Y | click [BTN] | key SYM | type TEXT\n"); return 2; }
	for (int i = 0; i < 60; i++) {
		dpy = XOpenDisplay(NULL);
		if (dpy) break;
		usleep(250000);
	}
	if (!dpy) { fprintf(stderr, "xdo: cannot open display\n"); return 1; }
	if (!strcmp(argv[1], "move")) {
		if (argc != 4) { fprintf(stderr, "usage: xdo move X Y\n"); return 2; }
		XTestFakeMotionEvent(dpy, -1, atoi(argv[2]), atoi(argv[3]), CurrentTime);
	} else if (!strcmp(argv[1], "click")) {
		int btn = argc >= 3 ? atoi(argv[2]) : 1;
		XTestFakeButtonEvent(dpy, btn, True, CurrentTime);
		usleep(30000);
		XTestFakeButtonEvent(dpy, btn, False, CurrentTime);
	} else if (!strcmp(argv[1], "key")) {
		if (argc != 3) { fprintf(stderr, "usage: xdo key SYM\n"); return 2; }
		tap_key(sym_of(argv[2]));
	} else if (!strcmp(argv[1], "type")) {
		if (argc != 3) { fprintf(stderr, "usage: xdo type TEXT\n"); return 2; }
		for (const char *c = argv[2]; *c; c++) {
			char s[2] = { *c, 0 };
			KeySym ks = (*c == ' ') ? XK_space : (*c == '\n') ? XK_Return : XStringToKeysym(s);
			if (!ks) { fprintf(stderr, "xdo: no keysym for char 0x%02x\n", (unsigned char)*c); return 2; }
			tap_key(ks);
		}
	} else {
		fprintf(stderr, "xdo: unknown command '%s'\n", argv[1]);
		return 2;
	}
	XFlush(dpy);
	XCloseDisplay(dpy);
	return 0;
}
