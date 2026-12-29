"""Build the figures the figure-reading golden reads (#124).

    uv run --project backend python evals/build_figure_golden.py

Two sources, both safe to publish:

- D2L's own diagrams, CC BY-SA 4.0, fetched at the commit DATA/books/D2L_ATTRIBUTION.md pins
  and rendered with rsvg-convert. Figures D2L reproduces from papers or third parties are
  left out, because its licence may not cover them.
- Synthetic figures drawn here, whose every fact is known exactly: a bar chart, a line chart,
  a table and a code screenshot, plus a blank page as the control that must score nothing.

The PNGs are committed and they are the golden's input: rebuilding them on another machine
can shift a pixel (fonts, rsvg version), so a rebuild is a new golden, not a reproduction.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT = REPO_ROOT / "evals" / "golden" / "figures"
D2L_COMMIT = "23d7a5aecceee57d1292c56e90cce307f183bb0a"
D2L_FIGURES = (
    "transformer",
    "lenet",
    "vit",
    "gan",
    "residual-block",
    "seq2seq",
    "ml-loop",
    "rl-environment",
    "capacity-vs-error",
    "conv-pad",
    "pooling",
)
WIDTH = 1024
INK = (20, 20, 20)
GRID = (200, 200, 200)
BAR = (90, 140, 200)


def _font(size: int, mono: bool = False) -> ImageFont.FreeTypeFont:
    """A system font where there is one; Pillow's own scalable font otherwise."""
    names = (
        ("Menlo.ttc", "DejaVuSansMono.ttf")
        if mono
        else ("Helvetica.ttc", "DejaVuSans.ttf")
    )
    for folder in ("/System/Library/Fonts", "/usr/share/fonts/truetype/dejavu"):
        for name in names:
            path = Path(folder) / name
            if path.exists():
                return ImageFont.truetype(str(path), size)
    return ImageFont.load_default(size)


def fetch_d2l(out: Path) -> None:
    if not shutil.which("rsvg-convert"):
        raise SystemExit(
            "rsvg-convert is needed to render D2L's SVGs (brew install librsvg)"
        )
    with tempfile.TemporaryDirectory() as tmp:
        for name in D2L_FIGURES:
            svg = Path(tmp) / f"{name}.svg"
            with svg.open("wb") as f:
                subprocess.run(
                    [
                        "gh",
                        "api",
                        f"repos/d2l-ai/d2l-en/contents/img/{name}.svg?ref={D2L_COMMIT}",
                        "-H",
                        "Accept: application/vnd.github.raw",
                    ],
                    stdout=f,
                    check=True,
                )
            subprocess.run(
                ["rsvg-convert", "-b", "white", "-w", str(WIDTH), "--keep-aspect-ratio"]
                + [str(svg), "-o", str(out / f"d2l-{name}.png")],
                check=True,
            )


def bar_chart(path: Path) -> None:
    """Median ingest time by format. The values are the facts a caption must carry."""
    data = [("PDF", 42), ("EPUB", 18), ("Markdown", 6), ("Audio", 95)]
    img = Image.new("RGB", (WIDTH, 640), "white")
    d = ImageDraw.Draw(img)
    d.text(
        (WIDTH // 2, 30),
        "Median ingest time by format",
        font=_font(34),
        fill=INK,
        anchor="mt",
    )
    left, bottom, top = 120, 560, 110
    d.line([(left, top), (left, bottom), (WIDTH - 60, bottom)], fill=INK, width=3)
    d.text((left, top - 12), "seconds", font=_font(24), fill=INK, anchor="lb")
    step = (WIDTH - 60 - left) // len(data)
    for i, (label, value) in enumerate(data):
        x = left + i * step + step // 4
        y = bottom - int(value / 100 * (bottom - top))
        d.rectangle([x, y, x + step // 2, bottom], fill=BAR)
        d.text(
            (x + step // 4, y - 10), str(value), font=_font(26), fill=INK, anchor="mb"
        )
        d.text(
            (x + step // 4, bottom + 14), label, font=_font(26), fill=INK, anchor="mt"
        )
    img.save(path)


def line_chart(path: Path) -> None:
    """Recall rising month on month: the trend is the fact, with its two ends."""
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"]
    values = [0.62, 0.68, 0.71, 0.79, 0.84, 0.90]
    img = Image.new("RGB", (WIDTH, 640), "white")
    d = ImageDraw.Draw(img)
    d.text(
        (WIDTH // 2, 30), "Recall@50 by month", font=_font(34), fill=INK, anchor="mt"
    )
    left, right, bottom, top = 120, WIDTH - 80, 560, 110
    for tick in (0.5, 0.6, 0.7, 0.8, 0.9, 1.0):
        y = bottom - int((tick - 0.5) / 0.5 * (bottom - top))
        d.line([(left, y), (right, y)], fill=GRID, width=1)
        d.text((left - 12, y), f"{tick:.1f}", font=_font(22), fill=INK, anchor="rm")
    d.line([(left, top), (left, bottom), (right, bottom)], fill=INK, width=3)
    step = (right - left) // (len(months) - 1)
    points = [
        (left + i * step, bottom - int((v - 0.5) / 0.5 * (bottom - top)))
        for i, v in enumerate(values)
    ]
    d.line(points, fill=BAR, width=5)
    for (x, y), month, value in zip(points, months, values, strict=True):
        d.ellipse([x - 8, y - 8, x + 8, y + 8], fill=BAR)
        d.text((x, bottom + 14), month, font=_font(24), fill=INK, anchor="mt")
        if month in ("Jan", "Jun"):
            d.text((x, y - 16), f"{value:.2f}", font=_font(24), fill=INK, anchor="mb")
    img.save(path)


def table(path: Path) -> None:
    """A table rendered as an image: the cells are the facts."""
    rows = [
        ("Model", "Resident", "Role"),
        ("gemma3:4b", "2.92 GB", "unused"),
        ("qwen3.5:4b", "4.31 GB", "chat"),
        ("qwen2.5vl:7b", "8.77 GB", "vision"),
    ]
    widths = (380, 260, 260)
    height = 76
    img = Image.new("RGB", (WIDTH, 60 + height * len(rows) + 40), "white")
    d = ImageDraw.Draw(img)
    x0, y0 = (WIDTH - sum(widths)) // 2, 50
    for r, row in enumerate(rows):
        x = x0
        y = y0 + r * height
        for c, cell in enumerate(row):
            fill = (225, 235, 248) if r == 0 else "white"
            d.rectangle(
                [x, y, x + widths[c], y + height], fill=fill, outline=INK, width=2
            )
            d.text(
                (x + 20, y + height // 2), cell, font=_font(30), fill=INK, anchor="lm"
            )
            x += widths[c]
    img.save(path)


def code_screenshot(path: Path) -> None:
    """Code in an editor theme. The names are invented, so no model can know them."""
    lines = [
        "def reciprocal_rank(ranks, depth=5):",
        '    """Mean of 1/rank over ranks inside depth."""',
        "    hits = [1 / r for r in ranks if r and r <= depth]",
        "    return sum(hits) / max(len(ranks), 1)",
        "",
        "",
        "print(reciprocal_rank([1, 3, None, 7]))",
    ]
    img = Image.new("RGB", (WIDTH, 60 + 44 * len(lines) + 40), (30, 32, 38))
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        y = 40 + i * 44
        d.text((24, y), f"{i + 1:>2}", font=_font(26, mono=True), fill=(110, 115, 125))
        d.text((90, y), line, font=_font(26, mono=True), fill=(220, 223, 228))
    img.save(path)


def blank(path: Path) -> None:
    Image.new("RGB", (WIDTH, 640), "white").save(path)


SYNTHETIC = {
    "synthetic-bar-chart": bar_chart,
    "synthetic-line-chart": line_chart,
    "synthetic-table": table,
    "synthetic-code": code_screenshot,
    "control-blank": blank,
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--skip-d2l", action="store_true", help="draw only the synthetic figures"
    )
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    if not args.skip_d2l:
        fetch_d2l(OUT)
    for name, draw in SYNTHETIC.items():
        draw(OUT / f"{name}.png")
    print(f"wrote {len(list(OUT.glob('*.png')))} figures to {OUT}")


if __name__ == "__main__":
    main()
