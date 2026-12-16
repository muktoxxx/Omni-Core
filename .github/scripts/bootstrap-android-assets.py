#!/usr/bin/env python3
"""Generate Android launcher/splash PNGs with the OmniCore mark when they are missing.

The real binary assets live in the source zip/patch, but some upload routes
cannot carry binary files. CI runs this before the Gradle build so the APK
still builds with placeholder artwork. Existing files are never overwritten,
so committing real icons later makes this script a no-op.

Dependency-free: writes PNGs with zlib/struct only (no PIL needed).
"""
import math
import os
import struct
import sys
import zlib

RES = os.path.join("apps", "web", "android", "app", "src", "main", "res")

# (relative path under res/, width, height)
ASSETS = [
    ("drawable-land-hdpi/splash.png", 800, 480),
    ("drawable-land-mdpi/splash.png", 480, 320),
    ("drawable-land-xhdpi/splash.png", 1280, 720),
    ("drawable-land-xxhdpi/splash.png", 1600, 960),
    ("drawable-land-xxxhdpi/splash.png", 1920, 1280),
    ("drawable-port-hdpi/splash.png", 480, 800),
    ("drawable-port-mdpi/splash.png", 320, 480),
    ("drawable-port-xhdpi/splash.png", 720, 1280),
    ("drawable-port-xxhdpi/splash.png", 960, 1600),
    ("drawable-port-xxxhdpi/splash.png", 1280, 1920),
    ("drawable/splash.png", 480, 320),
    ("mipmap-hdpi/ic_launcher.png", 72, 72),
    ("mipmap-hdpi/ic_launcher_foreground.png", 162, 162),
    ("mipmap-hdpi/ic_launcher_round.png", 72, 72),
    ("mipmap-mdpi/ic_launcher.png", 48, 48),
    ("mipmap-mdpi/ic_launcher_foreground.png", 108, 108),
    ("mipmap-mdpi/ic_launcher_round.png", 48, 48),
    ("mipmap-xhdpi/ic_launcher.png", 96, 96),
    ("mipmap-xhdpi/ic_launcher_foreground.png", 216, 216),
    ("mipmap-xhdpi/ic_launcher_round.png", 96, 96),
    ("mipmap-xxhdpi/ic_launcher.png", 144, 144),
    ("mipmap-xxhdpi/ic_launcher_foreground.png", 324, 324),
    ("mipmap-xxhdpi/ic_launcher_round.png", 144, 144),
    ("mipmap-xxxhdpi/ic_launcher.png", 192, 192),
    ("mipmap-xxxhdpi/ic_launcher_foreground.png", 432, 432),
    ("mipmap-xxxhdpi/ic_launcher_round.png", 192, 192),
]

BG = (22, 35, 63)       # navy
FG = (242, 237, 227)    # ivory O ring
CORE = (198, 161, 91)   # brass task tick
TRANSPARENT = (0, 0, 0, 0)


def chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path, width, height, foreground_only=False):
    """RGBA PNG: navy background (or transparent) with the Check O mark."""
    cx, cy = width / 2.0, height / 2.0
    unit = min(width, height) / 1000.0  # design units (see logo O4)
    # foreground PNGs are the adaptive-icon layer: shrink into the safe zone
    k = 0.62 if foreground_only else 1.0
    def pt(px, py):
        return (cx + (px - 500) * unit * k, cy + (py - 500) * unit * k)
    ring_r, ring_half = 280 * unit * k, 50 * unit * k
    tick = [pt(385, 520), pt(475, 615), pt(660, 395)]
    tick_half = 48 * unit * k
    def seg_dist(px, py, a, b):
        vx, vy = b[0] - a[0], b[1] - a[1]
        t = max(0.0, min(1.0, ((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy)))
        return math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy))
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter: none
        for x in range(width):
            px, py = x + 0.5, y + 0.5
            if min(seg_dist(px, py, tick[0], tick[1]), seg_dist(px, py, tick[1], tick[2])) <= tick_half:
                raw += bytes(CORE + (255,))
            elif abs(math.hypot(px - cx, py - cy) - ring_r) <= ring_half:
                raw += bytes(FG + (255,))
            elif foreground_only:
                raw += bytes(TRANSPARENT)
            else:
                raw += bytes(BG + (255,))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(png)


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    created = 0
    for rel, width, height in ASSETS:
        path = os.path.join(root, RES, rel)
        if os.path.exists(path):
            continue
        write_png(path, width, height, foreground_only="foreground" in rel)
        created += 1
        print(f"generated placeholder {rel} ({width}x{height})")
    print(f"bootstrap-android-assets: {created} placeholder(s) generated, "
          f"{len(ASSETS) - created} existing asset(s) left untouched")


if __name__ == "__main__":
    main()
