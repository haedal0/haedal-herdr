"""Run: python3 -B tests/test_titles.py"""
import json
import os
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


class RunningSubagents(unittest.TestCase):
    NOW = 1_800_000_000

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.session = Path(tmp.name) / "s1.jsonl"

    def agent(self, name, age=5, **meta):
        folder = self.session.with_suffix("") / "subagents"
        folder.mkdir(parents=True, exist_ok=True)
        for path, text in ((folder / f"agent-{name}.meta.json", json.dumps(meta)), (folder / f"agent-{name}.jsonl", "{}")):
            path.write_text(text)
            os.utime(path, (self.NOW - age, self.NOW - age))

    def names(self, started_at=0):
        return [a["name"] for a in T.running_subagents(str(self.session), started_at, self.NOW)]

    def test_lists_only_unfinished_ones_oldest_first(self):
        self.agent("b", age=5, description="Write tests", agentType="tester")
        self.agent("a", age=60, description="Review code", agentType="reviewer")
        self.agent("c", description="Done", finished=True)
        self.assertEqual(self.names(), ["Review code", "Write tests"])

    def test_falls_back_to_the_agent_type(self):
        self.agent("a", agentType="Explore")
        self.assertEqual(self.names(), ["Explore"])

    def test_skips_ones_cut_off_by_a_restart_or_long_silent(self):
        self.agent("a", age=100, description="Before restart")
        self.assertEqual(self.names(started_at=self.NOW - 50), [])
        self.agent("a", age=T.SUBAGENT_SILENT_SEC + 1, description="Silent")
        self.assertEqual(self.names(), [])

    def test_session_without_subagents(self):
        self.assertEqual(self.names(), [])


if __name__ == "__main__":
    unittest.main()
