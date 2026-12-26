"""Run: python3 -B tests/test_theme.py"""
import json
import unittest
from pathlib import Path

THEME = Path(__file__).parent.parent / "herdr-app/themes/frosted-mist.json"


def luminance(color):
    parts = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


class Contrast(unittest.TestCase):
    def test_small_text_meets_wcag_aa(self):
        colors = json.loads(THEME.read_text())["colors"]
        for ink in ("foreground", "muted", "dim"):
            for back in ("canvas", "chrome", "surface", "popover", "raised"):
                with self.subTest(ink=ink, back=back):
                    self.assertGreaterEqual(contrast(colors[ink], colors[back]), 4.5)


if __name__ == "__main__":
    unittest.main()
