"""The loop a Claude Code session runs: /loop with its own pace, or a job at a fixed interval."""
from __future__ import annotations

import json
import re

import transcript

ROUNDS_MAX = 30
REPLY_MAX = 300
# A planned round that didn't start by then won't: the loop was interrupted or its program closed
MISSED_SEC = 180
MARKS = ('"ScheduleWakeup"', '"CronCreate"')
INTERVAL_RE = re.compile(r"^Every (?:(\d+) )?(minute|hour)s?$")
UNIT_SEC = {"minute": 60, "hour": 3600}


def interval_of(schedule: str) -> int | None:
    match = INTERVAL_RE.match(schedule)
    return int(match[1] or 1) * UNIT_SEC[match[2]] if match else None


def new_loop(prompt: str, schedule: str, ts: int | None) -> dict:
    prompt = re.sub(r"^/loop\s*", "", prompt)
    return {"prompt": prompt, "schedule": schedule, "reason": "", "next_at": None, "ended_at": None, "seen_at": ts, "rounds": []}


class Reader:
    """Follows a session's records. `turn` is the request or round that is being answered."""

    def __init__(self) -> None:
        self.turn: dict | None = None
        self.wake: dict | None = None  # the loop with its own pace; a session has one at a time
        self.jobs: dict[str, dict] = {}
        self.calls: dict[str, tuple[str, dict]] = {}
        self.latest: dict | None = None

    def begin(self, ts: int | None, is_loop: bool) -> dict:
        self.turn = {"started_at": ts, "ended_at": None, "reply": "", "noop": None, "is_loop": is_loop}
        return self.turn

    def fire(self, task: str, ts: int | None) -> None:
        loop = self.jobs.get(task) or self.wake
        turn = self.begin(ts, True)
        if not loop or loop["ended_at"]:
            return
        interval = interval_of(loop["schedule"])
        loop["rounds"].append(turn)
        loop.update(seen_at=ts, next_at=ts + interval if ts and interval else None)
        self.latest = loop

    def assistant(self, content: list, ts: int | None) -> None:
        if self.turn:
            self.turn["ended_at"] = ts
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text" and self.turn and str(block.get("text") or "").strip():
                self.turn["reply"] = str(block["text"]).strip()
            if block.get("type") == "tool_use" and isinstance(block.get("input"), dict):
                self.called(str(block.get("name")), str(block.get("id")), block["input"], ts)

    def called(self, name: str, uid: str, given: dict, ts: int | None) -> None:
        if name == "CronCreate" or (name == "ScheduleWakeup" and not given.get("stop")):
            self.calls[uid] = (name, given)
        elif name == "ScheduleWakeup" and self.wake:
            self.wake["ended_at"] = ts
        elif name == "CronDelete" and str(given.get("id")) in self.jobs:
            self.jobs[str(given["id"])]["ended_at"] = ts

    def planned(self, uid: str, result: dict, ts: int | None) -> None:
        """The result of a call that plans the next round."""
        name, given = self.calls.pop(uid)
        if name == "ScheduleWakeup" and result.get("scheduledFor"):
            if not self.wake or self.wake["ended_at"]:
                self.wake = new_loop(str(given.get("prompt") or ""), "", ts)
                if self.turn:
                    self.wake["rounds"].append(self.turn)
            if self.turn and isinstance(given.get("noop"), bool):
                self.turn["noop"] = given["noop"]
            self.wake.update(next_at=int(result["scheduledFor"] / 1000), reason=str(given.get("reason") or ""), seen_at=ts)
            self.latest = self.wake
        elif name == "CronCreate" and result.get("id") and result.get("recurring"):
            loop = new_loop(str(given.get("prompt") or ""), str(result.get("humanSchedule") or ""), ts)
            loop["next_at"] = int(result["nextFireAt"] / 1000) if result.get("nextFireAt") else None
            if self.turn and self.turn["is_loop"]:
                loop["rounds"].append(self.turn)  # /loop 5m does the work once right away
            self.jobs[str(result["id"])] = self.latest = loop

    def user(self, obj: dict, ts: int | None) -> None:
        content = (obj.get("message") or {}).get("content")
        result = obj.get("toolUseResult")
        for block in content if isinstance(content, list) else []:
            uid = str(block.get("tool_use_id")) if isinstance(block, dict) else ""
            if uid in self.calls and isinstance(result, dict):
                self.planned(uid, result, ts)
        if obj.get("turnOrigin") == "scheduled" and obj.get("scheduledTaskId"):
            self.fire(str(obj["scheduledTaskId"]), ts)
            return
        text = transcript.claude_user_text(obj)
        if text and not text.startswith(("[Request interrupted", "<local-command")):
            self.begin(ts, "<command-name>/loop<" in text)


def is_alive(loop: dict, is_running: bool, is_paced: bool, busy: bool, now: float, process_started: float) -> bool:
    if loop["ended_at"]:
        return False
    if is_running:
        return True
    if loop["next_at"]:
        return busy or loop["next_at"] > now - MISSED_SEC
    # A loop with its own pace goes on only if it planned to. Jobs end with the program that keeps them.
    return not is_paced and (loop["seen_at"] or 0) >= process_started


def read_loop(path: str, now: float, busy: bool, process_started: float) -> dict | None:
    """The session's latest loop, or None. ponytail: one loop per session, add the others if several run at once."""
    reader = Reader()
    try:
        with open(path, encoding="utf-8", errors="ignore") as f:
            text = f.read()
    except OSError:
        return None
    if not any(mark in text for mark in MARKS):
        return None
    for line in text.splitlines():
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if not isinstance(obj, dict) or obj.get("isSidechain"):
            continue
        ts = transcript.parse_ts(obj.get("timestamp"))
        if obj.get("type") == "assistant" and isinstance((obj.get("message") or {}).get("content"), list):
            reader.assistant(obj["message"]["content"], ts)
        elif obj.get("type") in ("user", "attachment"):
            reader.user(obj, ts)
    loop = reader.latest
    if not loop:
        return None
    rounds = loop["rounds"]
    is_running = bool(busy and rounds and rounds[-1] is reader.turn and not loop["ended_at"])
    noops = [r["noop"] for r in rounds if r["noop"] is not None]
    alive = is_alive(loop, is_running, loop is reader.wake, busy, now, process_started)
    first = max(0, len(rounds) - ROUNDS_MAX)
    return {
        "prompt": loop["prompt"][:REPLY_MAX],
        "schedule": loop["schedule"],
        "reason": loop["reason"],
        "count": len(rounds),
        "changed": noops.count(False) if noops else None,
        "next_at": loop["next_at"] if alive else None,
        "ended_at": loop["ended_at"] or (rounds[-1]["ended_at"] if rounds else loop["seen_at"]),
        "is_alive": alive,
        "is_running": is_running,
        "rounds": [
            {
                "nth": first + i + 1, "reply": r["reply"][:REPLY_MAX], "noop": r["noop"],
                "started_at": r["started_at"], "ended_at": r["ended_at"],
            }
            for i, r in enumerate(rounds[first:])
        ],
    }
