"""Render a tmux capture-pane -epN frame using Menlo and the captured SGR colors."""

import argparse
import re
import unicodedata
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

SGR = re.compile(r"\033\[([0-9;]*)m")
BASE = [
    "#15161a", "#c14f4f", "#57a56b", "#b1a24c", "#6280bc", "#9a65ad", "#58a9a4", "#d3d5dc",
    "#666a75", "#f16a67", "#83d48b", "#efd56c", "#82a8f1", "#c890e1", "#70d3cc", "#f4f5f8",
]
DEFAULT_FG, DEFAULT_BG = "#d0d4da", "#101216"
CELL_WIDTH, CELL_HEIGHT = 9, 18


def index_color(index):
    if index < 16:
        return BASE[index]
    if index >= 232:
        value = 8 + (index - 232) * 10
        return (value, value, value)
    cube = (0, 95, 135, 175, 215, 255)
    value = index - 16
    return (cube[value // 36], cube[value // 6 % 6], cube[value % 6])


def style(params, fg, bg, inverse):
    codes = iter(int(code or "0") for code in params.split(";"))
    for code in codes:
        if code == 0:
            fg, bg, inverse = DEFAULT_FG, DEFAULT_BG, False
        elif code == 7:
            inverse = True
        elif code == 27:
            inverse = False
        elif code == 39:
            fg = DEFAULT_FG
        elif code == 49:
            bg = DEFAULT_BG
        elif code in (38, 48):
            mode = next(codes, 0)
            color = tuple(next(codes, 0) for _ in range(3)) if mode == 2 else index_color(next(codes, 0)) if mode == 5 else None
            if color is not None:
                if code == 38:
                    fg = color
                else:
                    bg = color
        elif 30 <= code <= 37 or 90 <= code <= 97:
            fg = BASE[code - 30 if code < 90 else code - 82]
        elif 40 <= code <= 47 or 100 <= code <= 107:
            bg = BASE[code - 40 if code < 100 else code - 92]
    return fg, bg, inverse


def render(source, columns, default_bg=DEFAULT_BG):
    global DEFAULT_BG
    DEFAULT_BG = default_bg
    lines = source.read_text(encoding="utf-8").split("\n")
    if lines[-1] == "":
        lines.pop()
    image = Image.new("RGB", (columns * CELL_WIDTH, len(lines) * CELL_HEIGHT), DEFAULT_BG)
    brush = ImageDraw.Draw(image)
    font = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", 14)
    for row, line in enumerate(lines):
        column = 0
        fg, bg, inverse = DEFAULT_FG, DEFAULT_BG, False
        y = row * CELL_HEIGHT
        for i, chunk in enumerate(SGR.split(line)):
            if i % 2:
                fg, bg, inverse = style(chunk, fg, bg, inverse)
                continue
            ink, paper = (bg, fg) if inverse else (fg, bg)
            for char in chunk:
                if ord(char) < 32:
                    continue
                span = 0 if unicodedata.combining(char) else 2 if unicodedata.east_asian_width(char) in "WF" else 1
                x = max(0, column - (span == 0)) * CELL_WIDTH
                if span:
                    brush.rectangle((x, y, x + span * CELL_WIDTH - 1, y + CELL_HEIGHT - 1), fill=paper)
                if char in "▀▄█":
                    top = y + (CELL_HEIGHT // 2 if char == "▄" else 0)
                    bottom = y + (CELL_HEIGHT // 2 if char == "▀" else CELL_HEIGHT) - 1
                    brush.rectangle((x, top, x + CELL_WIDTH - 1, bottom), fill=ink)
                elif char != " ":
                    brush.text((x, y + 14), char, fill=ink, font=font, anchor="ls")
                column += span
    image.save(source.with_suffix(".png"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("columns", type=int)
    parser.add_argument("--bg", default=DEFAULT_BG)
    args = parser.parse_args()
    render(args.capture, args.columns, args.bg)
# last modified by AI tools on 2026-12-16
