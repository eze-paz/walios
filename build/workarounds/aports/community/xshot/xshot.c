/* xshot: screenshot the X display to a PNG (walios farm, agent eyes).
 * usage: xshot OUT.png            -- full root window
 * Waits up to ~15 s for the display (the kernel autostarts Xvfb on connect).
 */
#include <X11/Xlib.h>
#include <png.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int shift_of(unsigned long m) { int s = 0; while (m && !(m & 1)) { m >>= 1; s++; } return s; }

int main(int argc, char **argv) {
	if (argc != 2) { fprintf(stderr, "usage: xshot OUT.png\n"); return 2; }
	Display *dpy = NULL;
	for (int i = 0; i < 60 && !dpy; i++) { dpy = XOpenDisplay(NULL); if (!dpy) usleep(250000); }
	if (!dpy) { fprintf(stderr, "xshot: cannot open display\n"); return 1; }
	Window root = DefaultRootWindow(dpy);
	XWindowAttributes a;
	if (!XGetWindowAttributes(dpy, root, &a) || a.width < 1) { fprintf(stderr, "xshot: no root geometry\n"); return 1; }
	XImage *img = XGetImage(dpy, root, 0, 0, a.width, a.height, AllPlanes, ZPixmap);
	if (!img) { fprintf(stderr, "xshot: XGetImage failed\n"); return 1; }
	int w = img->width, h = img->height, bpp = img->bits_per_pixel;
	int rs = shift_of(img->red_mask), gs = shift_of(img->green_mask), bs = shift_of(img->blue_mask);
	if (bpp != 24 && bpp != 32) { fprintf(stderr, "xshot: unsupported bpp %d\n", bpp); return 1; }
	int order = img->byte_order; /* LSBFirst=0, MSBFirst=1 */
	int bypp = bpp / 8;
	FILE *f = fopen(argv[1], "wb");
	if (!f) { perror("xshot: fopen"); return 1; }
	png_structp p = png_create_write_struct(PNG_LIBPNG_VER_STRING, 0, 0, 0);
	png_infop info = png_create_info_struct(p);
	png_init_io(p, f);
	png_set_IHDR(p, info, w, h, 8, PNG_COLOR_TYPE_RGB, PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
	png_write_info(p, info);
	unsigned char *row = malloc((size_t)w * 3);
	for (int y = 0; y < h; y++) {
		const unsigned char *src = (const unsigned char *)img->data + (size_t)y * img->bytes_per_line;
		for (int x = 0; x < w; x++) {
			const unsigned char *q = src + (size_t)x * bypp;
			unsigned long pix = bypp == 4
				? (order == 0 ? (unsigned long)q[0] | ((unsigned long)q[1] << 8) | ((unsigned long)q[2] << 16) | ((unsigned long)q[3] << 24)
					      : ((unsigned long)q[0] << 24) | ((unsigned long)q[1] << 16) | ((unsigned long)q[2] << 8) | (unsigned long)q[3])
				: (order == 0 ? (unsigned long)q[0] | ((unsigned long)q[1] << 8) | ((unsigned long)q[2] << 16)
					      : ((unsigned long)q[0] << 16) | ((unsigned long)q[1] << 8) | (unsigned long)q[2]);
			row[x * 3] = (unsigned char)((pix >> rs) & 0xff);
			row[x * 3 + 1] = (unsigned char)((pix >> gs) & 0xff);
			row[x * 3 + 2] = (unsigned char)((pix >> bs) & 0xff);
		}
		png_write_row(p, row);
	}
	png_write_end(p, info);
	png_destroy_write_struct(&p, &info);
	fclose(f);
	free(row);
	XDestroyImage(img);
	XCloseDisplay(dpy);
	return 0;
}
