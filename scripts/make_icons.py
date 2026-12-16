#!/usr/bin/env python3
"""Генератор иконок расширения Flex Comments.

Рисует скруглённый квадрат с «облаком» комментария и штриховой линией,
затем масштабирует результат в набор PNG-размеров для Chrome.

Запуск:  python3 scripts/make_icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

ORANGE_TOP = (247, 169, 59, 255)
ORANGE_BOTTOM = (222, 106, 0, 255)
WHITE = (255, 255, 255, 255)
DASH = (222, 106, 0, 255)

SS = 8  # коэффициент суперсэмплинга для сглаживания
CANVAS = 128
SIZES = (16, 32, 48, 128)


def draw_master() -> Image.Image:
    size = CANVAS * SS
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    # Вертикальный градиент
    gradient = Image.new("RGBA", (size, size), ORANGE_TOP)
    gd = ImageDraw.Draw(gradient)
    for y in range(size):
        t = y / (size - 1)
        color = tuple(
            round(ORANGE_TOP[i] + (ORANGE_BOTTOM[i] - ORANGE_TOP[i]) * t) for i in range(4)
        )
        gd.line([(0, y), (size, y)], fill=color)

    # Маска скруглённого квадрата
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    radius = round(size * 0.24)
    md.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    img.paste(gradient, (0, 0), mask)

    draw = ImageDraw.Draw(img)

    # Облако комментария (белое) + «хвостик»
    bubble = [
        round(size * 0.17),
        round(size * 0.17),
        round(size * 0.83),
        round(size * 0.63),
    ]
    draw.rounded_rectangle(bubble, radius=round(size * 0.12), fill=WHITE)
    draw.polygon(
        [
            (round(size * 0.28), round(size * 0.55)),
            (round(size * 0.46), round(size * 0.55)),
            (round(size * 0.28), round(size * 0.80)),
        ],
        fill=WHITE,
    )

    # Штриховые линии «текста с подчёркиванием» внутри облака
    line_h = round(size * 0.055)
    x_start = round(size * 0.27)
    x_end = round(size * 0.73)
    dash_len = round(size * 0.11)
    gap = round(size * 0.065)
    for row, y in enumerate((round(size * 0.29), round(size * 0.41))):
        x = x_start
        while x + dash_len <= x_end or x < x_end:
            right = min(x + dash_len, x_end)
            if right > x:
                draw.rectangle([x, y, right, y + line_h], fill=DASH)
            x = right + gap
        if row == 1 and x_end - x > size * 0.04:
            draw.rectangle([x, y, x_end, y + line_h], fill=DASH)

    return img


def main() -> None:
    master = draw_master()
    out_dir = Path(__file__).resolve().parent.parent / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        icon = master.resize((size, size), Image.LANCZOS)
        target = out_dir / f"icon{size}.png"
        icon.save(target, format="PNG", optimize=True)
        print(f"written {target} ({size}x{size})")


if __name__ == "__main__":
    main()
