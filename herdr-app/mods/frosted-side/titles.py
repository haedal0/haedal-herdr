#!/usr/bin/env python3
"""Resolve live human-readable session titles for Antigravity and Claude Code tabs,
bound deterministically to each specific Herdr terminal via PID/session/open-fd,
and the subagents each Claude Code session is running."""

from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "frosted-chat"))
import transcript  # noqa: E402

HOME = Path.home()
UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
AGY_LOCK_RE = re.compile(r"/\.gemini/antigravity-cli/presence/([0-9a-fA-F-]{36})\.lock$")
AGY_DB_RE = re.compile(r"/\.gemini/antigravity-cli/conversations/([0-9a-fA-F-]{36})\.db(?:-shm|-wal)?$")

# A subagent that wrote nothing for this long is taken for dead
SUBAGENT_SILENT_SEC = 1800


def run_cmd(cmd: list[str], timeout: float = 1.2) -> str:
    try:
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            check=False,
        )
        return res.stdout if res.returncode == 0 else ""
    except Exception:
        return ""


def get_terminal_info(terminal: str) -> dict | None:
    if not terminal or "/" in terminal:
        return None
    out = run_cmd(["hc", "get", terminal, "--json"], timeout=1.2).strip()
    if not out:
        return None
    try:
        obj = json.loads(out)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def descendant_pids(root_pid: int | None, ps_cache: list[tuple[int, int, str]] | None = None) -> list[tuple[int, str]]:
    if not root_pid or root_pid <= 0:
        return []
    rows = ps_cache
    if rows is None:
        out = run_cmd(["ps", "-eo", "pid=,ppid=,comm="], timeout=1.2)
        rows = []
        for line in out.splitlines():
            parts = line.strip().split(None, 2)
            if len(parts) < 3:
                continue
            try:
                rows.append((int(parts[0]), int(parts[1]), os.path.basename(parts[2].strip()).lower()))
            except ValueError:
                continue
    children: dict[int, list[int]] = {}
    comms: dict[int, str] = {}
    for pid, ppid, comm in rows:
        comms[pid] = comm
        children.setdefault(ppid, []).append(pid)

    result: list[tuple[int, str]] = []
    seen: set[int] = set()
    q = [root_pid]
    while q:
        cur = q.pop(0)
        if cur in seen:
            continue
        seen.add(cur)
        if cur in comms:
            result.append((cur, comms[cur]))
        q.extend(children.get(cur, []))
    return result


def agy_title_by_id(conv_id: str) -> str:
    if not conv_id:
        return ""
    db_path = HOME / ".gemini" / "antigravity-cli" / "conversation_summaries.db"
    if not db_path.exists():
        return ""
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.0)
        row = conn.execute(
            "SELECT title FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
            (conv_id,),
        ).fetchone()
        conn.close()
        return str(row[0]).strip() if row and row[0] else ""
    except Exception:
        return ""


def agy_title_for(terminal: str, cwd: str, ps_cache: list[tuple[int, int, str]] | None) -> str:
    if terminal and "/" in terminal:
        return ""
    info = get_terminal_info(terminal) if terminal else None
    if info:
        status_obj = info.get("status") if isinstance(info.get("status"), dict) else {}
        st_title = str(status_obj.get("title") or "").strip()
        if st_title:
            return st_title[:48]

        fg = info.get("foreground") or {}
        fg_pid = fg.get("pid") if isinstance(fg.get("pid"), int) else None
        fg_name = str(fg.get("name") or "").lower()
        shell_pid = info.get("pid") if isinstance(info.get("pid"), int) else None

        agy_pids: list[int] = []
        if fg_pid and ("agy" in fg_name or "antigravity" in fg_name):
            agy_pids.append(fg_pid)
        if not agy_pids and shell_pid:
            for pid, comm in descendant_pids(shell_pid, ps_cache):
                if "agy" in comm or "antigravity" in comm:
                    agy_pids.append(pid)

        for pid in agy_pids:
            out = run_cmd(["lsof", "-Fn", "-p", str(pid)], timeout=1.2)
            if not out:
                continue
            for rx in (AGY_LOCK_RE, AGY_DB_RE):
                for line in out.splitlines():
                    if not line.startswith("n"):
                        continue
                    m = rx.search(line[1:])
                    if m:
                        title = agy_title_by_id(m.group(1))
                        if title:
                            return title[:48]
            return ""
        return ""

    # Fallback when no terminal address was supplied
    db_path = HOME / ".gemini" / "antigravity-cli" / "conversation_summaries.db"
    if not db_path.exists():
        return ""
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.0)
        cur = conn.cursor()
        if cwd:
            row = cur.execute(
                """
                SELECT title FROM conversation_summaries
                WHERE non_top_level = 0 AND trim(title) != '' AND workspace_uris LIKE ?
                ORDER BY last_modified_time DESC LIMIT 1
                """,
                (f"%{cwd}%",),
            ).fetchone()
            if row and row[0]:
                conn.close()
                return str(row[0]).strip()[:48]
        row = cur.execute(
            """
            SELECT title FROM conversation_summaries
            WHERE non_top_level = 0 AND trim(title) != ''
            ORDER BY last_modified_time DESC LIMIT 1
            """
        ).fetchone()
        conn.close()
        return str(row[0]).strip()[:48] if row and row[0] else ""
    except Exception:
        return ""


# The records that name a session, best first: a name the person gave, then ones Claude generated.
CLAUDE_TITLE_FIELDS = {"custom-title": "customTitle", "ai-title": "aiTitle", "summary": "summary"}


def parse_claude_file_title(path: str) -> str:
    """The session's title, or "" while it has none: what the person typed is not a title."""
    found: dict[str, str] = {}
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if not any(f'"{kind}"' in line for kind in CLAUDE_TITLE_FIELDS):
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                kind = obj.get("type") if isinstance(obj, dict) else None
                if kind in CLAUDE_TITLE_FIELDS and obj.get(CLAUDE_TITLE_FIELDS[kind]):
                    found[kind] = str(obj[CLAUDE_TITLE_FIELDS[kind]]).strip()
    except OSError:
        return ""
    return next((found[kind] for kind in CLAUDE_TITLE_FIELDS if found.get(kind)), "")[:48]


def read_claude_pid_session(pid: int | None) -> tuple[str, str, float] | None:
    """(session id, folder, start time in seconds)"""
    record = transcript.claude_session_record(pid, HOME)
    session_id = str(record.get("sessionId") or "").strip()
    if not session_id:
        return None
    started = record.get("startedAt")
    return session_id, str(record.get("cwd") or "").strip(), started / 1000 if isinstance(started, (int, float)) else 0.0


def find_claude_jsonl_by_id(session_id: str, cwd: str) -> str:
    if not session_id:
        return ""
    proj_root = HOME / ".claude" / "projects"
    if not proj_root.exists():
        return ""
    if cwd:
        enc = re.sub(r"[^A-Za-z0-9]", "-", cwd)
        p = proj_root / enc / f"{session_id}.jsonl"
        if p.exists():
            return str(p)
    hits = glob.glob(str(proj_root / "*" / f"{session_id}.jsonl"))
    if hits:
        hits.sort(key=lambda x: os.path.getmtime(x), reverse=True)
        return hits[0]
    return ""


def claude_session_of(info: dict, cwd: str, ps_cache: list[tuple[int, int, str]] | None) -> tuple[str, float]:
    """(transcript path or "", when its process started) of the Claude Code in this terminal."""
    fg = info.get("foreground") or {}
    fg_pid = fg.get("pid") if isinstance(fg.get("pid"), int) else None
    shell_pid = info.get("pid") if isinstance(info.get("pid"), int) else None
    fg_cwd = str(fg.get("cwd") or info.get("cwd") or cwd or "")

    for pid in [fg_pid, *(pid for pid, _comm in descendant_pids(shell_pid, ps_cache) if pid != fg_pid)]:
        hit = read_claude_pid_session(pid)
        if hit:
            sid, scwd, started_at = hit
            return find_claude_jsonl_by_id(sid, scwd or fg_cwd), started_at

    fg_argv = fg.get("argv") if isinstance(fg.get("argv"), list) else []
    for flag, value in zip(fg_argv, fg_argv[1:]):
        m = UUID_RE.search(str(value)) if str(flag) in ("--resume", "-r", "--session-id") else None
        if m:
            return find_claude_jsonl_by_id(m.group(0), fg_cwd), 0.0
    return "", 0.0


def running_subagents(session_path: str, started_at: float, now: float) -> list[dict]:
    """[{"id", "name"}] of the subagents Claude Code runs inside this session, oldest first."""
    found = []
    for meta_path in (Path(session_path).with_suffix("") / "subagents").glob("**/agent-*.meta.json"):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            created = meta_path.stat().st_mtime
            log = meta_path.with_name(meta_path.name.replace(".meta.json", ".jsonl"))
            active = log.stat().st_mtime if log.exists() else created
        except (OSError, ValueError):
            continue
        if not isinstance(meta, dict) or meta.get("finished"):
            continue
        # One cut off by a crash, or written by an older version, is never marked finished
        if active < started_at or now - active > SUBAGENT_SILENT_SEC:
            continue
        name = str(meta.get("description") or meta.get("name") or meta.get("agentType") or "Subagent")
        found.append((created, {"id": meta_path.name.removesuffix(".meta.json"), "name": name[:48]}))
    return [entry for _, entry in sorted(found, key=lambda x: x[0])]


def newest_claude_title(cwd: str) -> str:
    """For an item without a terminal: the title of the newest titled session in this folder."""
    if not cwd:
        return ""
    enc = re.sub(r"[^A-Za-z0-9]", "-", cwd)
    d = HOME / ".claude" / "projects" / enc
    if not d.exists():
        return ""
    files = glob.glob(str(d / "*.jsonl"))
    if not files:
        return ""
    files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    for path in files[:5]:
        title = parse_claude_file_title(path)
        if title:
            return title
    return ""


def list_processes() -> list[tuple[int, int, str]]:
    """(pid, parent pid, lowercase program name) of every process."""
    found = []
    for line in run_cmd(["ps", "-eo", "pid=,ppid=,comm="], timeout=1.2).splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        try:
            found.append((int(parts[0]), int(parts[1]), os.path.basename(parts[2].strip()).lower()))
        except ValueError:
            continue
    return found


def main() -> None:
    raw = sys.argv[1] if len(sys.argv) > 1 else "[]"
    try:
        items = json.loads(raw)
    except Exception:
        items = []

    out: dict[str, str] = {}
    subagents: dict[str, list[dict]] = {}
    ps_cache: list[tuple[int, int, str]] | None = None
    if any(isinstance(it, dict) and it.get("terminal") for it in items):
        ps_cache = list_processes()

    for item in items:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        app = str(item.get("app") or "").lower()
        cwd = str(item.get("cwd") or "")
        terminal = str(item.get("terminal") or "")
        if not key:
            continue
        title = ""
        if "antigravity" in app or app == "agy":
            title = agy_title_for(terminal, cwd, ps_cache)
        elif "claude" in app:
            info = get_terminal_info(terminal) if terminal else None
            if info:
                path, started_at = claude_session_of(info, cwd, ps_cache)
                title = parse_claude_file_title(path) if path else ""
                running = running_subagents(path, started_at, time.time()) if path else []
                if running:
                    subagents[terminal] = running
            elif "/" not in terminal:
                title = newest_claude_title(cwd)
        if title:
            out[key] = title

    print(json.dumps({"titles": out, "subagents": subagents}, ensure_ascii=False))


if __name__ == "__main__":
    main()
