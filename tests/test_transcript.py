"""Run: python3 -B tests/test_transcript.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "herdr-app/mods/frosted-chat"))
import transcript as T  # noqa: E402

TS = "2026-12-26T00:00:00Z"


def user(content, **extra):
    return {"type": "user", "timestamp": TS, "message": {"content": content}, **extra}


def tool(name, **inp):
    block = {"type": "tool_use", "name": name, "input": inp}
    return {"type": "assistant", "timestamp": TS, "message": {"model": "claude-fable-5-2", "content": [block]}}


def parse(*rows):
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "s.jsonl"
        path.write_text("\n".join(json.dumps(r) for r in rows))
        with mock.patch.object(T, "resolve_claude_session", return_value=(str(path), "s", True)):
            return T.parse_claude("")


class ParseClaude(unittest.TestCase):
    def users(self, *rows):
        return [t["user"] for t in parse(*rows)["turns"]]

    def test_empty_command_does_not_crash(self):
        self.assertEqual(parse(user("hi"), tool("Bash"))["turns"][0]["commands"], [])
        self.assertEqual(T.describe_ag_tool("run_command", {"CommandLine": '""'}), "Running · ")

    def test_only_what_a_person_typed_is_a_turn(self):
        self.assertEqual(self.users(
            user("hi"),
            user([{"type": "text", "text": "skill body"}], isMeta=True),
            user("summary", isCompactSummary=True),
            user("<task-notification>x</task-notification>", origin={"kind": "task-notification"}),
        ), ["hi"])

    def test_prompt_sent_while_working_is_a_turn(self):
        def queued(mode, kind):
            return {"type": "attachment", "timestamp": TS, "attachment": {
                "type": "queued_command", "prompt": mode, "commandMode": mode, "origin": {"kind": kind}}}
        self.assertEqual(self.users(user("hi"), queued("prompt", "human"),
                                    queued("task-notification", "task-notification")), ["hi", "prompt"])

    def test_interrupt_ends_the_turn(self):
        turns = parse(user("hi"), user([{"type": "text", "text": "[Request interrupted by user]"}]))["turns"]
        self.assertEqual(len(turns), 1)
        self.assertIn("중단", turns[0]["reply"])

    def test_local_command_output(self):
        out = "<local-command-stdout>done</local-command-stdout>"
        turns = parse({"type": "system", "subtype": "local_command", "timestamp": TS, "content": out,
                       "commandRun": {"command": "goal", "args": "x"}})["turns"]
        self.assertEqual((turns[0]["user"], turns[0]["reply"]), ("/goal x", "```\ndone\n```"))

    def test_steps(self):
        turn = parse(user("hi"), tool("TaskCreate", subject="A"), tool("TaskCreate", subject="B"),
                     tool("TaskUpdate", taskId="1", status="completed"),
                     tool("TaskUpdate", taskId="2", status="in_progress"))["turns"][0]
        self.assertEqual([(s["title"], s["status"]) for s in turn["steps"]], [("A", "done"), ("B", "in_progress")])
        turn = parse(user("hi"), tool("TodoWrite", todos=[{"content": "A", "status": "completed"}]))["turns"][0]
        self.assertEqual(turn["steps"], [{"title": "A", "status": "done"}])

    def test_tool_and_model_names(self):
        data = parse(user("hi"), tool("mcp__figma__get_file"), tool("Agent", description="review"))
        self.assertEqual(data["model"], "Fable")
        self.assertEqual(data["turns"][0]["tool_items"], ["Figma get_file", "Agent review"])


class Questions(unittest.TestCase):
    ASK = [{"question": "Color?", "multiSelect": False, "options": [{"label": "Red", "description": "d"}, {"label": "Blue"}]}]

    def ask(self, *after):
        row = tool("AskUserQuestion", questions=self.ASK)
        row["message"]["content"][0]["id"] = "toolu_1"
        with mock.patch.object(T, "claude_live_status", return_value={"status": "blocked", "waiting_for": "input needed"}):
            return parse(user("hi"), row, *after)["question"]

    def test_claude_question_until_answered(self):
        q = self.ask()
        self.assertEqual((q["id"], q["answerable"], q["questions"][0]["options"][0]), ("toolu_1", True, {"label": "Red", "desc": "d"}))
        self.assertIsNone(self.ask(user([{"type": "tool_result", "tool_use_id": "toolu_1", "content": "Red"}])))

    def test_agy_question_and_steps_are_json_text(self):
        call = {"type": "PLANNER_RESPONSE", "step_index": 1, "created_at": TS, "tool_calls": [
            {"name": "update_steps", "args": {"steps": '[{"status":"in_progress","title":"A"}]'}},
            {"name": "ask_question", "args": {"questions": '[{"is_multi_select":true,"options":["S","M"],"question":"Size?"}]'}}]}
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "t.jsonl"
            path.write_text("\n".join(json.dumps(r) for r in [{"type": "USER_INPUT", "content": "hi", "created_at": TS}, call]))
            with mock.patch.object(T, "resolve_antigravity_session", return_value=(str(path), "c", True)):
                data = T.parse_antigravity(term_info={"status": {"kind": "question"}})
        self.assertTrue(data["question"]["questions"][0]["multi"])
        self.assertEqual(data["turns"][0]["steps"], [{"title": "A", "status": "in_progress"}])

    def test_unreadable_or_preview_questions_are_not_answerable(self):
        self.assertIsNone(T.parse_question(1, '[{"cut off'))
        self.assertFalse(T.parse_question(1, [{"question": "q", "options": [{"label": "a", "preview": "x"}]}])["answerable"])


class LiveStatus(unittest.TestCase):
    def test_session_file_status(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(T, "HOME", Path(d)):
            folder = Path(d) / ".claude/sessions"
            folder.mkdir(parents=True)
            (folder / "7.json").write_text(json.dumps(
                {"sessionId": "s", "status": "waiting", "waitingFor": "permission prompt"}))
            self.assertEqual(T.claude_live_status({"foreground": {"pid": 7}}),
                             {"status": "blocked", "waiting_for": "permission prompt"})
            self.assertIsNone(T.claude_live_status(None)["status"])


if __name__ == "__main__":
    unittest.main()
