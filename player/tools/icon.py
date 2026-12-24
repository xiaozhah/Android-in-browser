"""Draws the app's icon: a phone whose screen opens onto a phone inside it.

    python3 player/tools/icon.py [--wallpaper FILE]     (needs Pillow and numpy)

Writes player/site/icon.png (Home Screen, web manifest: the phone stays inside the maskable safe zone, a circle of 80 %)
and the iPhone app's light, dark and tinted icons. iOS rounds the corners itself, so every picture is a full square.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
S = 1024
TILT = 24
W, H, CX, CY = 460, 744, 506, 482
Y, X = np.mgrid[0:S, 0:S].astype(np.float32) + .5


def rgb(h):
    return np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], np.float32)


def ramp(p, q, *stops):
    """A gradient from point p to point q; the colours are evenly spaced."""
    d = np.subtract(q, p)
    t = np.clip(((X - p[0]) * d[0] + (Y - p[1]) * d[1]) / (d @ d), 0, 1)
    c = np.array([rgb(s) for s in stops])
    return np.stack([np.interp(t, np.linspace(0, 1, len(c)), c[:, k]) for k in range(3)], -1)


def phone(inset=0, dx=0, dy=0):
    """Coverage of a tilted phone, its corners a little softer than circles."""
    a, w, h = np.deg2rad(TILT), W / 2 - inset, H / 2 - inset
    r = max(w * .54, 30)
    x, y = X - CX - dx, Y - CY - dy
    qx = np.abs(x * np.cos(a) + y * np.sin(a)) - w + r
    qy = np.abs(y * np.cos(a) - x * np.sin(a)) - h + r
    d = (np.maximum(qx, 0) ** 2.3 + np.maximum(qy, 0) ** 2.3) ** (1 / 2.3) + np.minimum(np.maximum(qx, qy), 0) - r
    return np.clip(.5 - d, 0, 1)


def blur(m, s):
    return np.asarray(Image.fromarray(np.uint8(m * 255)).filter(ImageFilter.GaussianBlur(s)), np.float32) / 255


def over(im, colour, m):
    return im + ((rgb(colour) if isinstance(colour, str) else colour) - im) * m[..., None]


def draw(back, side, face, steps, shadow):
    im = ramp((100, 0), (900, 1024), *back)
    body = np.max([phone(0, 12 * t, 56 * t) for t in np.linspace(0, 1, 40)], 0)
    im = over(im, shadow, np.roll(blur(body, 44), 44, 0) * .45)
    im = over(im, ramp((200, 300), (800, 900), *side), body)
    im = over(im, ramp((600, 100), (400, 900), *face), phone())
    for i, colours in enumerate(steps):
        m = phone(35 + 51 * i)
        im = over(im, ramp((600, 100), (400, 900), *colours), m)
        if i < 2:  # each step lies deeper than the one around it
            im = over(im, shadow, m * np.roll(blur(1 - m, 14), (16, 5), (0, 1)) * .45)
    return Image.fromarray(np.uint8(np.clip(im + .5, 0, 255)))


SCREEN = ("#0b5f63", "#06384a"), ("#25c98a", "#0f9a80"), ("#f4ffe0", "#a8f59c")
LIGHT = dict(back=("#7cf29b", "#25cd8c", "#0b9a8c"), side=("#b4ddd2", "#5f9f9c"), face=("#ffffff", "#eefcf5"), steps=SCREEN, shadow="#00403c")
DARK = dict(back=("#1b2a2c", "#0c1517", "#060a0c"), side=("#1a8f6c", "#0a5a55"), face=("#7cf29b", "#2ccf8e"), steps=SCREEN, shadow="#000608")
# iOS colours this one by its brightness.
TINTED = dict(back=("#262626", "#141414", "#0a0a0a"), side=("#8a8a8a", "#5a5a5a"), face=("#ffffff", "#dcdcdc"),
              steps=(("#303030", "#1c1c1c"), ("#8c8c8c", "#666666"), ("#ffffff", "#d8d8d8")), shadow="#000000")


def wallpaper(file, w=1206, h=2622):
    """The same green for Android's wallpaper: calm at the top for the clock, the icon's steps large and faint below."""
    global S, X, Y, W, H, CX, CY
    k = 2
    w2, h2 = w // k, h // k
    X, Y = np.meshgrid(np.arange(w2, dtype=np.float32) + .5, np.arange(h2, dtype=np.float32) + .5)
    W, H, CX, CY = w2 * 1.30, h2 * 1.02, w2 * .60, h2 * .74
    im = ramp((0, 0), (w2, h2), "#0c5a5c", "#0a4a56", "#06303f")
    for i, c in enumerate((("#0f7a6c", "#0a5560"), ("#1ba57d", "#0d7370"), ("#34c388", "#128c78"), ("#7fe39a", "#25a884"))):
        m = phone(78 * i)
        down = np.pad(blur(m, 30), ((14, 0), (0, 0)))[:h2]
        im = over(im, "#00222c", down * (1 - m) * .35)
        im = over(im, ramp((w2, 0), (0, h2), *c), m)
    noise = np.random.default_rng(17).normal(0, .8, im.shape)  # against bands
    Image.fromarray(np.uint8(np.clip(im + noise + .5, 0, 255))).resize((w, h), Image.LANCZOS).save(file)


if __name__ == "__main__":
    if "--wallpaper" in sys.argv:
        wallpaper(sys.argv[sys.argv.index("--wallpaper") + 1])
        sys.exit()
    ios = ROOT / "ios/Android/Assets.xcassets/AppIcon.appiconset"
    light = draw(**LIGHT)
    light.save(ios / "icon.png", optimize=True)
    draw(**DARK).save(ios / "icon-dark.png", optimize=True)
    draw(**TINTED).convert("L").save(ios / "icon-tinted.png", optimize=True)
    light.resize((512, 512), Image.LANCZOS).save(ROOT / "player/site/icon.png", optimize=True)
