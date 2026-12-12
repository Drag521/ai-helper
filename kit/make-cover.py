#!/usr/bin/env python3
"""Generate the Gumroad cover image (1200x630 PNG) without any design tool.

Seller-side helper:  python3 kit/make-cover.py   ->   kit/cover.png
Requires Pillow (pip install pillow, or Termux: pkg install python-pillow).
"""
import glob
import os

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
BG_TOP = (5, 5, 5)
BG_BOT = (10, 26, 10)
GREEN = (51, 255, 51)
GREEN_DIM = (26, 140, 26)
WHITE = (232, 255, 232)
MUTED = (74, 122, 74)


def find_font(bold=True, size=48):
    patterns = []
    prefix = os.environ.get("PREFIX", "")
    if prefix:
        patterns.append(os.path.join(prefix, "share/fonts/**/*.ttf"))
    patterns += [
        "/usr/share/fonts/**/*.ttf",
        "/system/fonts/**/*.ttf",
    ]
    candidates = []
    for pat in patterns:
        candidates += glob.glob(pat, recursive=True)
    want = ("bold" if bold else "regular", "mono")
    def score(p):
        low = p.lower()
        s = 0
        if "mono" in low:
            s += 2
        if bold and "bold" in low:
            s += 2
        if not bold and "dejavu" in low:
            s += 1
        return s
    candidates.sort(key=score, reverse=True)
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            continue
    return ImageFont.load_default(size=size)


def main():
    img = Image.new("RGB", (W, H), BG_TOP)
    px = img.load()
    for y in range(H):
        t = y / H
        r = int(BG_TOP[0] + (BG_BOT[0] - BG_TOP[0]) * t)
        g = int(BG_TOP[1] + (BG_BOT[1] - BG_TOP[1]) * t)
        b = int(BG_TOP[2] + (BG_BOT[2] - BG_TOP[2]) * t)
        for x in range(W):
            px[x, y] = (r, g, b)

    draw = ImageDraw.Draw(img)
    # inset border
    draw.rectangle([24, 24, W - 25, H - 25], outline=GREEN_DIM, width=3)

    small = find_font(bold=False, size=34)
    big = find_font(bold=True, size=92)
    mid = find_font(bold=False, size=46)
    foot = find_font(bold=False, size=30)
    foot_small = find_font(bold=False, size=26)

    draw.text((80, 84), "AI HELPER // PHONE SERVER KIT", font=small, fill=GREEN_DIM)
    draw.text((76, 150), "[<>] POCKET", font=big, fill=GREEN)
    draw.text((76, 258), "SERVER", font=big, fill=GREEN)

    draw.text((80, 392), "Turn an old Android phone into a", font=mid, fill=WHITE)
    draw.text((80, 450), "24/7 automation hub.", font=mid, fill=WHITE)

    draw.line([80, 512, W - 80, 512], fill=GREEN_DIM, width=2)
    echo = "> echo hello from the hub"
    draw.text((80, 526), echo, font=foot, fill=GREEN_DIM)
    ex = 80 + draw.textlength(echo, font=foot) + 10
    draw.rectangle([ex, 530, ex + 14, 556], fill=GREEN)

    footer = "hub + roaming agent + Termux runbook - no root, $0/month"
    draw.text((80, 566), footer, font=foot_small, fill=MUTED)

    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cover.png")
    img.save(out, format="PNG")
    print(f"wrote {out} ({W}x{H})")


def make_thumbnail():
    """Square (1000x1000) thumbnail — Gumroad rejects landscape images here."""
    S = 1000
    img = Image.new("RGB", (S, S), BG_TOP)
    px = img.load()
    for y in range(S):
        t = y / S
        r = int(BG_TOP[0] + (BG_BOT[0] - BG_TOP[0]) * t)
        g = int(BG_TOP[1] + (BG_BOT[1] - BG_TOP[1]) * t)
        b = int(BG_TOP[2] + (BG_BOT[2] - BG_TOP[2]) * t)
        for x in range(S):
            px[x, y] = (r, g, b)
    draw = ImageDraw.Draw(img)
    draw.rectangle([24, 24, S - 25, S - 25], outline=GREEN_DIM, width=3)

    def centered(y, text, font, fill):
        x = (S - draw.textlength(text, font=font)) // 2
        draw.text((x, y), text, font=font, fill=fill)

    centered(104, "AI HELPER // PHONE SERVER KIT", find_font(bold=False, size=30), GREEN_DIM)
    centered(196, "[<>]", find_font(bold=True, size=150), GREEN)
    centered(398, "POCKET", find_font(bold=True, size=104), GREEN)
    centered(522, "SERVER KIT", find_font(bold=True, size=104), GREEN)
    centered(674, "Turn an old Android phone", find_font(bold=False, size=38), WHITE)
    centered(724, "into a 24/7 automation hub.", find_font(bold=False, size=38), WHITE)
    draw.line([140, 822, S - 140, 822], fill=GREEN_DIM, width=2)
    centered(846, "> echo hello from the hub", find_font(bold=False, size=34), GREEN_DIM)
    centered(908, "no root - $0/month", find_font(bold=False, size=30), MUTED)

    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "thumbnail.png")
    img.save(out, format="PNG")
    print(f"wrote {out} ({S}x{S})")


if __name__ == "__main__":
    main()
    make_thumbnail()
