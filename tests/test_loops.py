"""Run: python3 -B tests/test_loops.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "herdr-app/mods/frosted-flow"))
import loops as L  # noqa: E402

T0 = 1_800_000_000
SELF_TICK = "<command-name>/loop</command-name>\n<command-args>check the deploy</command-args>"


def record(kind, ts, content, **extra):
    return {"type": kind, "timestamp": ts, "message": {"content": content}, **extra}


def human(ts, text):
    return record("user", ts, text, origin={"kind": "human"}, turnOrigin="human")


def fire(ts, text, task, **extra):
    return record("user", ts, text, turnOrigin="scheduled", scheduledTaskId=task, **extra)


def says(ts, text):
    return record("assistant", ts, [{"type": "text", "text": text}])


def calls(ts, name, given, result=None):
    uid = f"{name}-{ts}"
    done = record("user", ts, [{"type": "tool_result", "tool_use_id": uid, "content": "x"}], toolUseResult=result)
    return [record("assistant", ts, [{"type": "tool_use", "id": uid, "name": name, "input": given}]), done]


def wakes(ts, at, noop):
    return calls(ts, "ScheduleWakeup", {"delaySeconds": 60, "noop": noop, "prompt": "/loop check the deploy", "reason": "CI is slow"}, {"scheduledFor": at * 1000})


def every(ts, minutes=5, task="job1", recurring=True):
    result = {"id": task, "humanSchedule": f"Every {minutes} minutes", "recurring": recurring, "nextFireAt": (ts + minutes * 60) * 1000}
    return calls(ts, "CronCreate", {"cron": "x", "prompt": "check the deploy", "recurring": recurring}, result)


class Loops(unittest.TestCase):
    def read(self, *rows, now, busy=False, process_started=0):
        with tempfile.NamedTemporaryFile("w", suffix=".jsonl") as f:
            f.write("\n".join(map(json.dumps, rows)))
            f.flush()
            return L.read_loop(f.name, now, busy, process_started)

    def test_session_without_a_loop(self):
        self.assertIsNone(self.read(human(T0, "ScheduleWakeup and CronCreate are tools"), says(T0 + 1, "yes"), now=T0 + 5))

    def test_self_paced_loop_waits_for_its_next_round(self):
        got = self.read(
            human(T0, SELF_TICK), says(T0 + 1, "still building"), *wakes(T0 + 2, T0 + 60, True),
            fire(T0 + 60, SELF_TICK, "a"), says(T0 + 61, "deployed"), *wakes(T0 + 62, T0 + 300, False),
            now=T0 + 100,
        )
        self.assertEqual((got["prompt"], got["count"], got["changed"], got["next_at"]), ("check the deploy", 2, 1, T0 + 300))
        self.assertEqual((got["is_alive"], got["is_running"], got["reason"]), (True, False, "CI is slow"))
        self.assertEqual([(r["nth"], r["reply"], r["noop"]) for r in got["rounds"]], [(1, "still building", True), (2, "deployed", False)])

    def test_round_in_progress(self):
        rows = [human(T0, SELF_TICK), *wakes(T0 + 2, T0 + 60, True), fire(T0 + 60, SELF_TICK, "a")]
        got = self.read(*rows, now=T0 + 65, busy=True)
        self.assertEqual((got["is_running"], got["is_alive"], got["count"], got["next_at"]), (True, True, 2, None))

    def test_self_paced_loop_ends_when_told_or_not_planned_again(self):
        start = [human(T0, SELF_TICK), *wakes(T0 + 2, T0 + 60, True), fire(T0 + 60, SELF_TICK, "a"), says(T0 + 61, "all done")]
        self.assertFalse(self.read(*start, now=T0 + 70)["is_alive"])
        stopped = self.read(*start, *calls(T0 + 62, "ScheduleWakeup", {"stop": True}, {}), now=T0 + 70)
        self.assertEqual((stopped["is_alive"], stopped["count"], stopped["ended_at"]), (False, 2, T0 + 62))

    def test_loop_at_a_fixed_interval_counts_on_from_its_last_round(self):
        got = self.read(
            human(T0, "<command-name>/loop</command-name><command-args>5m check the deploy</command-args>"), *every(T0 + 5), says(T0 + 9, "first"),
            fire(T0 + 305, "check the deploy", "job1", isMeta=True), says(T0 + 310, "second"),
            now=T0 + 400,
        )
        self.assertEqual((got["count"], got["next_at"], got["schedule"], got["changed"]), (2, T0 + 605, "Every 5 minutes", None))
        self.assertEqual([r["reply"] for r in got["rounds"]], ["first", "second"])

    def test_a_request_between_rounds_is_not_a_round(self):
        got = self.read(human(T0, "watch the deploy"), *every(T0 + 5), says(T0 + 9, "will do"), human(T0 + 20, "and the logs?"), says(T0 + 25, "fine"), now=T0 + 30, busy=True)
        self.assertEqual((got["count"], got["rounds"], got["is_running"], got["is_alive"]), (0, [], False, True))

    def test_deleted_missed_and_one_time_jobs_do_not_run(self):
        self.assertFalse(self.read(human(T0, "go"), *every(T0), *calls(T0 + 9, "CronDelete", {"id": "job1"}, {}), now=T0 + 10)["is_alive"])
        self.assertFalse(self.read(human(T0, "go"), *every(T0), now=T0 + 3600)["is_alive"])
        self.assertIsNone(self.read(human(T0, "go"), *every(T0, recurring=False), fire(T0 + 300, "check", "job1", isMeta=True), now=T0 + 301))

    def test_irregular_schedule_has_no_guessed_time(self):
        rows = every(T0)
        rows[1]["toolUseResult"]["humanSchedule"] = "Weekdays at 9:00 AM"
        rows += [fire(T0 + 300, "check the deploy", "job1", isMeta=True), says(T0 + 301, "ok")]
        got = self.read(*rows, now=T0 + 9000)
        self.assertEqual((got["next_at"], got["is_alive"]), (None, True))
        self.assertFalse(self.read(*rows, now=T0 + 9000, process_started=T0 + 8000)["is_alive"])


if __name__ == "__main__":
    unittest.main()
