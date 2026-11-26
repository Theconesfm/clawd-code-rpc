"""Draw the small status-dot badges for the Discord presence.

Pure Python, no libraries. Writes transparent PNGs into ./assets:
  status_thinking.png status_working.png status_waiting.png status_idle.png   (1024x576 16:9, dot in a dark ring, small badge)
Upload each in the Discord developer portal (Rich Presence > Art Assets) with the
file name (without .png) as the asset key.
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).with_name("assets")
OUT.mkdir(exist_ok=True)

GRID, SCALE = 32, 16  # 32x32 pixel art scaled to 512x512

CORAL = (226, 132, 100)
CORAL_DARK = (176, 96, 72)
SCREEN = (28, 28, 34)
EYE = (120, 220, 200)
PEACH = (247, 190, 150)
BLUE = (64, 140, 185)
YELLOW = (246, 192, 48)
YELLOW_DARK = (206, 150, 30)
GREY = (150, 152, 162)
RED = (236, 72, 72)
WHITE = (225, 225, 232)


def png(path, w, h, pixels):
    """pixels: function (x, y) -> (r, g, b, a)."""
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw += bytes(pixels(x, y))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    data += chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    path.write_bytes(data)


class Sprite:
    def __init__(self):
        self.px = {}

    def rect(self, x0, y0, x1, y1, color):  # inclusive
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.px[(x, y)] = color

    def dot(self, x, y, color):
        self.px[(x, y)] = color

    def save(self, name):
        def pixel(x, y):
            c = self.px.get((x // SCALE, y // SCALE))
            return (*c, 255) if c else (0, 0, 0, 0)

        png(OUT / f"{name}.png", GRID * SCALE, GRID * SCALE, pixel)


# status dots (anti-aliased circles)
DOTS = {"thinking": (241, 181, 52), "working": (67, 181, 129), "waiting": (237, 66, 69), "idle": (88, 101, 242)}
W, H, SS = 1024, 576, 4  # Discord crops art to 16:9 (minimum 512x288)
RING = (17, 18, 20)      # Discord's dark card colour, so the badge reads as a ring
R_OUT = H / 2 - 4        # dark disc fills the circle Discord crops for the badge
R_IN = R_OUT * 0.55      # the coloured dot inside it


def coverage(x, y, r):
    d = ((x + 0.5 - W / 2) ** 2 + (y + 0.5 - H / 2) ** 2) ** 0.5
    if d < r - 1:
        return 1.0
    if d > r + 1:
        return 0.0
    hits = 0  # only edge pixels get supersampled
    for sy in range(SS):
        for sx in range(SS):
            px, py = x + (sx + 0.5) / SS - W / 2, y + (sy + 0.5) / SS - H / 2
            hits += px * px + py * py <= r * r
    return hits / (SS * SS)


for name, color in DOTS.items():
    def pixel(x, y, color=color):
        outer = coverage(x, y, R_OUT)
        if not outer:
            return (0, 0, 0, 0)
        inner = coverage(x, y, R_IN)
        c = tuple(round(color[i] * inner + RING[i] * (1 - inner)) for i in range(3))
        return (*c, round(255 * outer))

    png(OUT / f"status_{name}.png", W, H, pixel)

print("wrote", sorted(p.name for p in OUT.iterdir()))
