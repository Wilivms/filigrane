"""Joins the rendered boxes into the two strips read by public/wall.js. usage: strip.py RENDERS ../public/img"""
import os, sys
from PIL import Image

src, out = sys.argv[1:3]


def strip(names, w, h, name):
    sheet = Image.new("RGB", (w, h * len(names)))
    for i, n in enumerate(names):
        sheet.paste(Image.open(f"{src}/{n}.png").convert("RGB").resize((w, h), Image.LANCZOS), (0, i * h))
    sheet.save(os.path.join(out, name), quality=84, method=5)


steps = range(1, 8)
strip(["s_bars_0", "b_x_0"] + [f"s_{c}_{f}" for c in ("bars", "notes", "coins", "empty") for f in steps], 480, 320, "boxes.webp")
strip([f"l_bars_{f}" for f in range(8)] + [f"l_notes_{f}" for f in steps], 720, 480, "large.webp")
