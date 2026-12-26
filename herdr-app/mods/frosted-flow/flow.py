#!/usr/bin/env python3
"""What the agents of one project are doing, and what its closed Claude Code sessions did.

flow.py '{"terminals": [{"terminal": "t1", "app": "claude", "cwd": "/project"}], "past": ["/project"]}'
"""
from __future__ import annotations

import glob
import json
import os
import sys
import time
from pathlib import Path

MODS = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(MODS / "frosted-chat"), str(MODS / "frosted-side")]
import loops  # noqa: E402
import titles  # noqa: E402
import transcript  # noqa: E402

PAST_MAX = 10
# Empty sessions don't count as past work: look at a few more files than are shown
PAST_FILES_MAX = 30
TEXT_MAX = 1200
TURNS_MAX = 30
SUBAGENT_REPLY_BYTES = 200_000


def is_round(turn: dict) -> bool:
    return bool(turn.get("scheduled")) or turn["user"].startswith("/loop")


def summarize(data: dict) -> dict:
    """An agent's state and its last request, from a parsed transcript."""
    turn = (data.get("turns") or [{}])[-1]
    started, duration = turn.get("started_at"), turn.get("duration_sec")
    questions = (data.get("question") or {}).get("questions") or [{}]
    return {
        "status": data.get("status"),
        "waiting_for": data.get("waiting_for") or "",
        "question": questions[0].get("text") or "",
        "user": (turn.get("user") or "")[:TEXT_MAX],
        "reply": (turn.get("reply") or "")[:TEXT_MAX],
        "action": turn.get("action") or "",
        "action_at": turn.get("action_at"),
        "steps": turn.get("steps") or [],
        "files": len(turn.get("files") or []),
        "started_at": started,
        "ended_at": started + duration if started and duration else None,
        "turns": [
            {
                "id": t["id"],
                "user": t["user"][:300],
                "reply": t["reply"][:600],
                "files": t["files"][:12],
                "ended_at": (t["started_at"] or 0) + (t["duration_sec"] or 0) or None,
            }
            for t in [t for t in data.get("turns") or [] if not is_round(t)][-TURNS_MAX:]
        ],
    }


def last_reply(log: Path) -> str:
    """The last text a subagent wrote, which is its result once it has finished."""
    with open(log, "rb") as f:
        f.seek(max(0, log.stat().st_size - SUBAGENT_REPLY_BYTES))
        lines = f.read().decode("utf-8", "ignore").splitlines()
    for line in reversed(lines):
        try:
            row = json.loads(line)
            texts = [b["text"] for b in row["message"]["content"] if b.get("type") == "text"]
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
        if row.get("type") == "assistant" and texts:
            return texts[-1]
    return ""


def subagents_of(path: str, process_started: float, now: float, since: float) -> list[dict]:
    """The subagents running in a session, and those that finished since its last request began."""
    running = {s["id"] for s in titles.running_subagents(path, process_started, now)}
    found = []
    for meta_path in (Path(path).with_suffix("") / "subagents").glob("**/agent-*.meta.json"):
        sid = meta_path.name.removesuffix(".meta.json")
        log = meta_path.with_name(f"{sid}.jsonl")
        is_running = sid in running
        try:
            ended = log.stat().st_mtime
            if not is_running and ended < since:
                continue
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            with open(log, encoding="utf-8", errors="ignore") as f:
                started = transcript.parse_ts(json.loads(f.readline()).get("timestamp")) or 0
            if not is_running and not (meta.get("finished") and started >= since):
                continue
            reply = "" if is_running else last_reply(log)[:TEXT_MAX]
        except (OSError, ValueError, AttributeError):
            continue
        found.append({
            "id": sid,
            "name": str(meta.get("description") or meta.get("name") or meta.get("agentType") or "Subagent")[:48],
            "status": "working" if is_running else "idle",
            "started_at": started or None,
            "ended_at": None if is_running else int(ended),
            "reply": reply,
        })
    return sorted(found, key=lambda s: s["started_at"] or 0)


def describe_agent(terminal: str, app: str, cwd: str, ps_cache: list | None, now: float) -> dict | None:
    info = transcript.get_terminal_info(terminal)
    if not info:
        return None
    if transcript.detect_agent_kind(app, info) == "antigravity":
        return {
            **summarize(transcript.parse_antigravity(terminal, info, cwd, limit=30)),
            "title": titles.agy_title_for(terminal, cwd, ps_cache),
            "subagents": [],
        }
    path, process_started = titles.claude_session_of(info, cwd, ps_cache)
    live = transcript.claude_live_status(info)
    if not path:
        return {**summarize(live), "title": "", "subagents": []}
    summary = summarize(transcript.parse_claude_file(path, Path(path).stem, live, limit=0))
    busy = summary["status"] in ("working", "blocked")
    return {
        **summary,
        "loop": loops.read_loop(path, now, busy, process_started),
        "title": titles.parse_claude_file_title(path),
        "subagents": subagents_of(path, process_started, now, summary["started_at"] or 0),
    }


def open_session_ids() -> set[str]:
    """The Claude Code sessions a running process has open, in any terminal."""
    found = set()
    for path in (transcript.HOME / ".claude" / "sessions").glob("*.json"):
        try:
            session = json.loads(path.read_text(encoding="utf-8"))
            os.kill(int(session["pid"]), 0)
            found.add(str(session["sessionId"]))
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return found


def ran_by_program(path: str) -> bool:
    """Started through the SDK or `claude -p`, not by the person at a terminal."""
    with open(path, encoding="utf-8", errors="ignore") as f:
        return any('"entrypoint":"sdk' in line.replace(" ", "") for line, _ in zip(f, range(20)))


def past_sessions(folders: list[str], open_ids: set[str]) -> list[dict]:
    """The closed Claude Code sessions of these project folders, newest first."""
    projects = transcript.HOME / ".claude" / "projects"
    names = {transcript.encode_claude_cwd(folder) for folder in folders if folder}
    paths = [
        p for name in names for p in glob.glob(str(projects / name / "*.jsonl")) if Path(p).stem not in open_ids
    ]
    paths.sort(key=os.path.getmtime, reverse=True)
    found = []
    for path in paths[:PAST_FILES_MAX]:
        if ran_by_program(path):
            continue
        sid = Path(path).stem
        turns = transcript.parse_claude_file(path, sid, {"status": None, "waiting_for": ""}, limit=0)["turns"]
        # Commands such as /model are not work
        requests = [t for t in turns if not t["user"].startswith(("/", "!")) and not is_round(t)]
        if not requests:
            continue
        last = requests[-1]
        ended = (last["started_at"] or 0) + (last["duration_sec"] or 0)
        found.append({
            "id": sid,
            "title": titles.parse_claude_file_title(path) or transcript.first_line(requests[0]["user"], 60),
            "files": len({f for t in turns for f in t["files"]}),
            "ended_at": ended or int(os.path.getmtime(path)),
            "user": last["user"][:TEXT_MAX],
            "reply": last["reply"][:TEXT_MAX],
        })
        if len(found) == PAST_MAX:
            break
    return sorted(found, key=lambda past: past["ended_at"], reverse=True)


def main() -> None:
    try:
        req = json.loads(sys.argv[1])
    except (IndexError, ValueError):
        sys.exit("flow.py: expected one JSON argument")
    now = time.time()
    wanted = req.get("terminals") or []
    ps_cache = titles.list_processes() if wanted else None
    agents = {}
    for item in wanted:
        found = describe_agent(item["terminal"], item.get("app") or "", item.get("cwd") or "", ps_cache, now)
        if found:
            agents[item["terminal"]] = found
    out = {"agents": agents}
    if req.get("past"):
        out["past"] = past_sessions(req["past"], open_session_ids())
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
