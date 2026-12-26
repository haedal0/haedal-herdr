#!/usr/bin/env python3
"""Resolve live human-readable session titles for Antigravity and Claude Code tabs,
bound deterministically to each specific Herdr terminal via PID/session/open-fd."""

from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

HOME = Path.home()
UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
AGY_LOCK_RE = re.compile(r"/\.gemini/antigravity-cli/presence/([0-9a-fA-F-]{36})\.lock$")
AGY_DB_RE = re.compile(r"/\.gemini/antigravity-cli/conversations/([0-9a-fA-F-]{36})\.db(?:-shm|-wal)?$")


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


def parse_claude_file_title(path: str) -> str:
    custom_title = ""
    summary = ""
    last_prompt = ""
    first_prompt = ""
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if (
                    '"custom-title"' not in line
                    and '"summary"' not in line
                    and '"last-prompt"' not in line
                    and '"type":"user"' not in line
                    and '"type": "user"' not in line
                ):
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                t = obj.get("type")
                if t == "custom-title" and obj.get("customTitle"):
                    custom_title = str(obj["customTitle"]).strip()
                elif t == "summary" and obj.get("summary"):
                    summary = str(obj["summary"]).strip()
                elif t == "last-prompt" and obj.get("lastPrompt"):
                    val = str(obj["lastPrompt"]).strip()
                    if val and not val.startswith("<command-") and not val.startswith("<local-command"):
                        last_prompt = val.splitlines()[0].strip()
                elif t == "user" and not first_prompt:
                    msg = obj.get("message")
                    if isinstance(msg, dict):
                        c = msg.get("content")
                        txt = ""
                        if isinstance(c, str):
                            txt = c.strip()
                        elif isinstance(c, list):
                            txt = " ".join(
                                str(b.get("text") or "").strip()
                                for b in c
                                if isinstance(b, dict) and b.get("type") == "text"
                            ).strip()
                        if txt and not txt.startswith("<command-") and not txt.startswith("<local-command"):
                            first_prompt = txt.splitlines()[0].strip()
    except OSError:
        return ""
    chosen = custom_title or summary or last_prompt or first_prompt
    return chosen[:48] if chosen else ""


def read_claude_pid_session(pid: int | None) -> tuple[str, str] | None:
    if not pid or pid <= 0:
        return None
    p = HOME / ".claude" / "sessions" / f"{pid}.json"
    if not p.exists():
        return None
    try:
        obj = json.loads(p.read_text(encoding="utf-8", errors="ignore"))
        sid = str(obj.get("sessionId") or "").strip()
        scwd = str(obj.get("cwd") or "").strip()
        if sid:
            return sid, scwd
    except Exception:
        pass
    return None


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


def claude_title_for(terminal: str, cwd: str, ps_cache: list[tuple[int, int, str]] | None) -> str:
    if terminal and "/" in terminal:
        return ""
    info = get_terminal_info(terminal) if terminal else None
    if info:
        fg = info.get("foreground") or {}
        fg_pid = fg.get("pid") if isinstance(fg.get("pid"), int) else None
        shell_pid = info.get("pid") if isinstance(info.get("pid"), int) else None
        fg_cwd = str(fg.get("cwd") or info.get("cwd") or cwd or "")

        hit = read_claude_pid_session(fg_pid)
        if not hit and shell_pid:
            for pid, _comm in descendant_pids(shell_pid, ps_cache):
                if pid == fg_pid:
                    continue
                hit = read_claude_pid_session(pid)
                if hit:
                    break
        if hit:
            sid, scwd = hit
            jsonl = find_claude_jsonl_by_id(sid, scwd or fg_cwd)
            return parse_claude_file_title(jsonl) if jsonl else ""

        fg_argv = fg.get("argv") if isinstance(fg.get("argv"), list) else []
        for i, a in enumerate(fg_argv):
            s = str(a)
            if s in ("--resume", "-r", "--session-id") and i + 1 < len(fg_argv):
                m = UUID_RE.search(str(fg_argv[i + 1]))
                if m:
                    jsonl = find_claude_jsonl_by_id(m.group(0), fg_cwd)
                    return parse_claude_file_title(jsonl) if jsonl else ""
        # Bound terminal with no active session file yet -> keep generic "Claude Code"
        return ""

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


def main() -> None:
    raw = sys.argv[1] if len(sys.argv) > 1 else "[]"
    try:
        items = json.loads(raw)
    except Exception:
        items = []

    out: dict[str, str] = {}
    ps_cache: list[tuple[int, int, str]] | None = None
    if any(isinstance(it, dict) and it.get("terminal") for it in items):
        ps_out = run_cmd(["ps", "-eo", "pid=,ppid=,comm="], timeout=1.2)
        ps_cache = []
        for line in ps_out.splitlines():
            parts = line.strip().split(None, 2)
            if len(parts) < 3:
                continue
            try:
                ps_cache.append((int(parts[0]), int(parts[1]), os.path.basename(parts[2].strip()).lower()))
            except ValueError:
                continue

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
            title = claude_title_for(terminal, cwd, ps_cache)
        if title:
            out[key] = title

    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
