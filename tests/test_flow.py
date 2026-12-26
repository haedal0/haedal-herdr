"""Run: python3 -B tests/test_flow.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "herdr-app/mods/frosted-flow"))
import flow as F  # noqa: E402

NOW = 1_800_000_000


def user(text, ts):
    return {"type": "user", "timestamp": ts, "message": {"content": text}}


def bot(ts, *content):
    return {"type": "assistant", "timestamp": ts, "message": {"model": "claude-opus-5-6", "content": list(content)}}


def text(value):
    return {"type": "text", "text": value}


def edit(path):
    return {"type": "tool_use", "id": path, "name": "Edit", "input": {"file_path": path, "old_string": "a", "new_string": "b"}}


class Flow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        for module in (F.transcript, F.titles):
            patch = mock.patch.object(module, "HOME", self.home)
            patch.start()
            self.addCleanup(patch.stop)

    def session(self, sid, rows, age=0, cwd="/work/app"):
        folder = self.home / ".claude/projects" / F.transcript.encode_claude_cwd(cwd)
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{sid}.jsonl"
        path.write_text("\n".join(map(json.dumps, rows)))
        os.utime(path, (NOW - age, NOW - age))
        return path

    def test_past_session_sums_up_its_work(self):
        self.session("s1", [
            user("/model opus", NOW - 95) | {"message": {"content": "<command-name>/model</command-name>"}},
            user("Fix the login page\nplease", NOW - 90),
            bot(NOW - 80, edit("src/a.css"), edit("src/b.css")),
            bot(NOW - 70, edit("src/a.css"), text("Fixed it.")),
        ])
        [past] = F.past_sessions(["/work/app"], set())
        self.assertEqual(past, {
            "id": "s1", "title": "Fix the login page", "files": 2, "ended_at": NOW - 70,
            "user": "Fix the login page\nplease", "reply": "Fixed it.",
        })

    def test_past_prefers_the_session_title_and_newest_first(self):
        self.session("old", [user("one", NOW - 900), bot(NOW - 890, text("ok"))], age=800)
        self.session("new", [user("two", NOW - 90), {"type": "ai-title", "aiTitle": "Second job"}])
        self.assertEqual([p["title"] for p in F.past_sessions(["/work/app"], set())], ["Second job", "one"])

    def test_past_goes_by_when_the_work_ended(self):
        self.session("touched", [user("one", NOW - 900), bot(NOW - 890, text("ok"))], age=0)
        self.session("later", [user("two", NOW - 90), bot(NOW - 80, text("ok"))], age=50)
        self.assertEqual([p["id"] for p in F.past_sessions(["/work/app"], set())], ["later", "touched"])

    def test_past_covers_every_folder_of_the_space_once(self):
        self.session("a", [user("one", NOW - 90)])
        self.session("b", [user("two", NOW - 50)], cwd="/work/lib")
        got = F.past_sessions(["/work/app", "/work/lib", "/work/app"], set())
        self.assertEqual([p["id"] for p in got], ["b", "a"])

    def test_past_leaves_out_open_and_empty_sessions(self):
        self.session("open", [user("one", NOW - 90)])
        self.session("empty", [{"type": "summary", "summary": "x"}])
        self.assertEqual(F.past_sessions(["/work/app"], {"open"}), [])

    def test_past_leaves_out_sessions_other_programs_ran(self):
        self.session("auto", [user("Summarize this log", NOW - 90) | {"entrypoint": "sdk-cli"}])
        self.assertEqual(F.past_sessions(["/work/app"], set()), [])

    def test_past_leaves_out_sessions_with_only_loop_rounds(self):
        tick = user("check", NOW - 50) | {"isMeta": True, "turnOrigin": "scheduled", "scheduledTaskId": "j"}
        self.session("loop", [user("<command-name>/loop</command-name>", NOW - 90), tick, bot(NOW - 45, text("ok"))])
        self.assertEqual(F.past_sessions(["/work/app"], set()), [])

    def test_past_is_limited(self):
        for i in range(F.PAST_MAX + 3):
            self.session(f"s{i}", [user(f"job {i}", NOW - i)], age=i)
        self.assertEqual(len(F.past_sessions(["/work/app"], set())), F.PAST_MAX)

    def test_folder_without_sessions(self):
        self.assertEqual(F.past_sessions(["/nowhere"], set()), [])
        self.assertEqual(F.past_sessions([""], set()), [])

    def test_open_sessions_need_a_running_process(self):
        folder = self.home / ".claude/sessions"
        folder.mkdir(parents=True)
        (folder / f"{os.getpid()}.json").write_text(json.dumps({"pid": os.getpid(), "sessionId": "alive"}))
        (folder / "999999.json").write_text(json.dumps({"pid": 999999, "sessionId": "dead"}))
        (folder / "broken.json").write_text("{")
        self.assertEqual(F.open_session_ids(), {"alive"})

    def test_agent_shows_its_last_request(self):
        data = {"status": "working", "waiting_for": "", "question": {"questions": [{"text": "Which one?"}]}, "turns": [
            {"id": "t", "user": "a", "reply": "done", "files": ["x"], "started_at": 1, "duration_sec": 2, "action": "", "steps": []},
            {"id": "t", "user": "b", "reply": "", "files": ["y", "z"], "started_at": 10, "duration_sec": None, "action": "Editing y", "steps": [{"title": "t", "status": "done"}]},
        ]}
        got = F.summarize(data)
        self.assertEqual((got["user"], got["files"], got["action"], got["ended_at"]), ("b", 2, "Editing y", None))
        self.assertEqual((got["status"], got["question"]), ("working", "Which one?"))

    def test_agent_history_keeps_every_request_short(self):
        turns = [
            {"id": "t1", "user": "x" * 900, "reply": "y" * 900, "files": ["a.css"], "started_at": NOW, "duration_sec": 5},
            {"id": "t2", "user": "next", "reply": "", "files": [], "started_at": None, "duration_sec": None},
        ]
        first, second = F.summarize({"turns": turns})["turns"]
        self.assertEqual((first["id"], first["files"], first["ended_at"]), ("t1", ["a.css"], NOW + 5))
        self.assertLess(len(first["user"]) + len(first["reply"]), 1000)
        self.assertIsNone(second["ended_at"])

    def subagent(self, session, name, started, ended, finished):
        folder = session.with_suffix("") / "subagents"
        folder.mkdir(parents=True, exist_ok=True)
        meta, log = folder / f"agent-{name}.meta.json", folder / f"agent-{name}.jsonl"
        meta.write_text(json.dumps({"description": name, "finished": finished}))
        log.write_text("\n".join(map(json.dumps, [user("go", started), bot(started, text(f"{name} result"))])))
        for path in (meta, log):
            os.utime(path, (ended, ended))

    def test_subagents_of_the_last_request(self):
        session = self.session("s1", [user("one", NOW - 90)])
        self.subagent(session, "earlier", NOW - 500, NOW - 400, True)
        self.subagent(session, "checked", NOW - 80, NOW - 50, True)
        self.subagent(session, "running", NOW - 60, NOW - 1, False)
        got = F.subagents_of(str(session), NOW - 1000, NOW, NOW - 90)
        self.assertEqual([(s["name"], s["status"], s["ended_at"], s["reply"]) for s in got], [
            ("checked", "idle", NOW - 50, "checked result"), ("running", "working", None, ""),
        ])
        self.assertEqual(got[0]["started_at"], NOW - 80)

    def test_session_without_subagents(self):
        session = self.session("s1", [user("one", NOW - 90)])
        self.assertEqual(F.subagents_of(str(session), NOW - 1000, NOW, 0), [])

    def test_rounds_of_a_loop_are_not_requests(self):
        turn = {"reply": "", "files": [], "started_at": NOW, "duration_sec": 5}
        turns = [{"id": "a", "user": "fix it", **turn}, {"id": "b", "user": "check", "scheduled": True, **turn}, {"id": "c", "user": "/loop check", **turn}]
        self.assertEqual([t["id"] for t in F.summarize({"turns": turns})["turns"]], ["a"])

    def test_agent_without_requests(self):
        got = F.summarize({"turns": []})
        self.assertEqual((got["status"], got["user"], got["files"], got["question"]), (None, "", 0, ""))


if __name__ == "__main__":
    unittest.main()
