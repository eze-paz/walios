# demos/blocks.woff: the block characters (U+2580..U+259F) drawn to fill a whole terminal cell, in IBM Plex Mono's
# metrics, so that pictures made of them have no gaps. Made by: python3 demos/blocks-font.py (needs fonttools).
import os
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
W, TOP, BOT, O = 600, 1025, -275, 24        # cell, and how far a shape reaches under its right and lower neighbour
H, MID = TOP - BOT, (TOP + BOT) // 2
def glyph(rects):
    p = TTGlyphPen(None)
    for x0, y0, x1, y1 in rects:
        x1 += O if x1 == W else 0; y0 -= O if y0 == BOT else 0
        p.moveTo((x0, y0)); p.lineTo((x0, y1)); p.lineTo((x1, y1)); p.lineTo((x1, y0)); p.closePath()
    return p.glyph()
g = {0x2580: [(0, MID, W, TOP)], 0x2590: [(W // 2, BOT, W, TOP)], 0x2594: [(0, TOP - H // 8, W, TOP)], 0x2595: [(W - W // 8, BOT, W, TOP)]}
for i in range(1, 9): g[0x2580 + i] = [(0, BOT, W, BOT + H * i // 8)]          # lower eighths, U+2588 full
for i in range(1, 8): g[0x2590 - i] = [(0, BOT, W * i // 8, TOP)]              # left eighths
Q = {'ul': (0, MID, W // 2, TOP), 'ur': (W // 2, MID, W, TOP), 'll': (0, BOT, W // 2, MID), 'lr': (W // 2, BOT, W, MID)}
for i, q in enumerate(['ll', 'lr', 'ul', 'ul ll lr', 'ul lr', 'ul ur ll', 'ul ur lr', 'ur', 'ur ll', 'ur ll lr']): g[0x2596 + i] = [Q[k] for k in q.split()]
names = {c: 'u%04X' % c for c in g}
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(['.notdef'] + list(names.values())); fb.setupCharacterMap(names)
fb.setupGlyf({'.notdef': glyph([]), **{names[c]: glyph(r) for c, r in g.items()}})
fb.setupHorizontalMetrics({n: (W, 0) for n in ['.notdef'] + list(names.values())}); fb.setupHorizontalHeader(ascent=TOP, descent=BOT)
fb.setupNameTable({'familyName': 'Walios Blocks', 'styleName': 'Regular'})
fb.setupOS2(sTypoAscender=TOP, sTypoDescender=BOT, usWinAscent=TOP, usWinDescent=-BOT); fb.setupPost()
fb.font.flavor = 'woff'; fb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'blocks.woff'))
