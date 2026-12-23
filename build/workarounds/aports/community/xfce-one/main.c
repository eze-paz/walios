/* One program file for the parts of the XFCE session that always run. Each of them links GTK statically, and a browser keeps
 * the whole file and its compiled code once per file: as one file they share it. The name it is started by picks the program. */
#include <stdio.h>
#include <string.h>
int xfcemain_xfwm4__(int, char **);
int xfcemain_xfsetd_(int, char **);
int xfcemain_xfdeskt(int, char **);
int xfcemain_thunar_(int, char **);
static const struct { const char *name; int (*run)(int, char **); } programs[] = {
	{ "xfwm4", xfcemain_xfwm4__ }, { "xfsettingsd", xfcemain_xfsetd_ }, { "xfdesktop", xfcemain_xfdeskt },
	{ "thunar", xfcemain_thunar_ }, { "Thunar", xfcemain_thunar_ },
};
int main(int argc, char **argv) {
	const char *n = argc > 0 && argv[0] ? argv[0] : "", *s = strrchr(n, '/');
	if (s) n = s + 1;
	for (unsigned i = 0; i < sizeof programs / sizeof *programs; i++)
		if (!strcmp(n, programs[i].name)) return programs[i].run(argc, argv);
	if (argc > 1 && !strcmp(argv[1], "--version")) { puts("xfce-one 1: xfwm4 xfsettingsd xfdesktop thunar"); return 0; }
	fprintf(stderr, "%s: start it as xfwm4, xfsettingsd, xfdesktop or thunar\n", n);
	return 127;
}
