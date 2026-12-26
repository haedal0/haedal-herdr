"""Run: python3 -B tests/test_titles.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "herdr-app/mods/frosted-side"))
import titles as T  # noqa: E402

PROMPTS = (
    {"type": "user", "message": {"content": "모두 고쳐줘"}},
    {"type": "last-prompt", "lastPrompt": "왼쪽 띠 없애줘"},
)


def title(*rows):
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "s.jsonl"
        path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows))
        return T.parse_claude_file_title(str(path))


class ClaudeTitle(unittest.TestCase):
    def test_uses_the_newest_title_claude_generated(self):
        rows = ({"type": "ai-title", "aiTitle": "Old"}, *PROMPTS, {"type": "ai-title", "aiTitle": "Fix Herdr sidebar"})
        self.assertEqual(title(*rows), "Fix Herdr sidebar")

    def test_a_name_the_person_gave_wins(self):
        rows = ({"type": "custom-title", "customTitle": "내 작업"}, {"type": "ai-title", "aiTitle": "Generated"})
        self.assertEqual(title(*rows), "내 작업")

    def test_never_shows_what_the_person_typed(self):
        self.assertEqual(title(*PROMPTS), "")


if __name__ == "__main__":
    unittest.main()
