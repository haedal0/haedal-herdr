#!/usr/bin/env python3
"""Parse the active Claude Code or Antigravity (agy) transcript into MIN-1 chat turns,
bound deterministically to the specific Herdr terminal (via PID/session file/open fd/screen),
including live task status, elapsed turn timestamps, shell command previews, and slash commands."""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import subprocess
from pathlib import Path

HOME = Path.home()
USER_REQ_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
AGY_LOCK_RE = re.compile(r"/\.gemini/antigravity-cli/presence/([0-9a-fA-F-]{36})\.lock$")
AGY_DB_RE = re.compile(r"/\.gemini/antigravity-cli/conversations/([0-9a-fA-F-]{36})\.db(?:-shm|-wal)?$")
CMD_NAME_RE = re.compile(r"<command-name>\s*(.*?)\s*</command-name>", re.DOTALL)
CMD_ARGS_RE = re.compile(r"<command-args>\s*(.*?)\s*</command-args>", re.DOTALL)
LOCAL_OUT_RE = re.compile(r"<local-command-(?:stdout|stderr)>\s*(.*?)\s*</local-command-(?:stdout|stderr)>", re.DOTALL)
BASH_IN_RE = re.compile(r"<bash-input>\s*(.*?)\s*</bash-input>", re.DOTALL)
BASH_OUT_RE = re.compile(r"<bash-stdout>\s*(.*?)\s*</bash-stdout>", re.DOTALL)
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SHELL_NAMES = {"zsh", "bash", "fish", "sh", "nu", "pwsh", "tcsh", "csh", "dash", "ksh", "shell", "terminal"}

BUILTIN_COMMANDS = [
    {"cmd": "/usage", "desc": "계정 사용량 · 5h/7d 한도 확인"},
    {"cmd": "/cost", "desc": "현재 세션 비용 · 토큰 확인"},
    {"cmd": "/status", "desc": "에이전트 및 세션 상태 확인"},
    {"cmd": "/context", "desc": "현재 컨텍스트 윈도우 사용량 확인"},
    {"cmd": "/model", "desc": "사용 모델 전환"},
    {"cmd": "/clear", "desc": "새 대화 시작 (컨텍스트 초기화)"},
    {"cmd": "/compact", "desc": "대화 요약 및 컨텍스트 압축"},
    {"cmd": "/plan", "desc": "단계별 구현 계획 먼저 수립"},
    {"cmd": "/resume", "desc": "이전 대화 세션 이어서 열기"},
    {"cmd": "/rename", "desc": "현재 세션 이름 변경"},
    {"cmd": "/review", "desc": "변경사항 코드 리뷰"},
    {"cmd": "/diff", "desc": "현재 변경된 파일 diff 확인"},
    {"cmd": "/mcp", "desc": "MCP 서버 연결 상태 관리"},
    {"cmd": "/memory", "desc": "메모리 · 지침 파일 관리"},
    {"cmd": "/config", "desc": "에이전트 설정 확인 · 변경"},
    {"cmd": "/permissions", "desc": "도구 실행 권한 설정"},
    {"cmd": "/fast", "desc": "Fast 모드 토글"},
    {"cmd": "/effort", "desc": "추론 강도(effort) 조절"},
    {"cmd": "/tasks", "desc": "백그라운드 작업 목록 확인"},
    {"cmd": "/agents", "desc": "에이전트 목록 · 관리"},
    {"cmd": "/skills", "desc": "사용 가능한 스킬 목록"},
    {"cmd": "/hooks", "desc": "훅 설정 확인"},
    {"cmd": "/plugin", "desc": "플러그인 관리"},
    {"cmd": "/doctor", "desc": "환경 및 설치 상태 점검"},
    {"cmd": "/init", "desc": "프로젝트 초기화 (CLAUDE.md 생성)"},
    {"cmd": "/export", "desc": "현재 대화 내보내기"},
    {"cmd": "/rewind", "desc": "이전 체크포인트로 되돌리기"},
    {"cmd": "/stats", "desc": "사용 통계 확인"},
    {"cmd": "/goal", "desc": "목표 완료까지 자율 실행"},
    {"cmd": "/grill-me", "desc": "설계 결정 인터뷰 진행"},
    {"cmd": "/boost", "desc": "심층 추론 · 다각도 검증 모드"},
    {"cmd": "/browser", "desc": "웹 탐색 · 브라우저 작업 모드"},
    {"cmd": "/schedule", "desc": "타이머 · 반복 작업 예약"},
    {"cmd": "/teamwork", "desc": "멀티 에이전트 협업 실행"},
    {"cmd": "/learn", "desc": "규칙 및 패턴 영구 학습"},
    {"cmd": "/artifact", "desc": "생성된 아티팩트 확인"},
    {"cmd": "/help", "desc": "명령어 도움말 표시"},
]
# Antigravity-only built-ins: Claude Code answers these with "Unknown command".
AGY_ONLY_COMMANDS = {"/grill-me", "/boost", "/browser", "/teamwork", "/learn", "/artifact"}

# Claude Code never reports a status to Herdr (OSC 7501); its session file has one.
CLAUDE_STATUS = {"busy": "working", "waiting": "blocked", "idle": "idle"}
TODO_STATUS = {"completed": "done"}


def parse_ts(val) -> int | None:
    if not val:
        return None
    if isinstance(val, (int, float)):
        return int(val / 1000) if val > 1e12 else int(val)
    if isinstance(val, str):
        try:
            s = val[:-1] + "+00:00" if val.endswith("Z") else val
            return int(dt.datetime.fromisoformat(s).timestamp())
        except Exception:
            return None
    return None


def short_path(p: str) -> str:
    if not p:
        return ""
    p = p.strip().strip('"').strip("'")
    h = str(HOME)
    if p.startswith(h + "/"):
        p = "~/" + p[len(h) + 1 :]
    parts = p.split("/")
    return "/".join(parts[-2:]) if len(parts) > 2 else p


def clean_str(s: str) -> str:
    return (s or "").strip().strip('"').strip("'")


def first_line(s: str, limit: int) -> str:
    """First line of `s`, or "" — `"".splitlines()[0]` raises."""
    return next(iter(clean_str(s).splitlines()), "")[:limit]


def norm_text(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "")).strip()


def format_model(raw: str) -> str:
    if not raw:
        return ""
    m = raw.lower()
    for name in ("fable", "mythos", "opus", "sonnet", "haiku"):
        if name in m:
            return name.capitalize()
    if "neon" in m:
        return "Gemini Neon"
    if "helium" in m:
        return "Gemini Helium"
    if "carbon" in m:
        return "Gemini Carbon"
    return raw[:24]


def run_cmd(cmd: list[str], timeout: float = 1.5) -> str:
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
    out = run_cmd(["hc", "get", terminal, "--json"], timeout=1.5).strip()
    if not out:
        return None
    try:
        obj = json.loads(out)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def read_terminal_screen(terminal: str) -> str:
    if not terminal or "/" in terminal:
        return ""
    return run_cmd(["hc", "read", terminal], timeout=1.5)


def descendant_pids(root_pid: int | None) -> list[tuple[int, str]]:
    """Return [(pid, comm_basename), ...] for root_pid and all its descendants."""
    if not root_pid or root_pid <= 0:
        return []
    out = run_cmd(["ps", "-eo", "pid=,ppid=,comm="], timeout=1.5)
    if not out:
        return []
    children: dict[int, list[int]] = {}
    comms: dict[int, str] = {}
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        try:
            pid = int(parts[0])
            ppid = int(parts[1])
        except ValueError:
            continue
        comm = os.path.basename(parts[2].strip()).lower()
        comms[pid] = comm
        children.setdefault(ppid, []).append(pid)

    result: list[tuple[int, str]] = []
    seen: set[int] = set()
    queue = [root_pid]
    while queue:
        cur = queue.pop(0)
        if cur in seen:
            continue
        seen.add(cur)
        if cur in comms:
            result.append((cur, comms[cur]))
        queue.extend(children.get(cur, []))
    return result


def read_command_desc(md_path: Path, fallback: str) -> str:
    try:
        with open(md_path, "r", encoding="utf-8", errors="ignore") as f:
            lines = [line.strip() for _, line in zip(range(16), f)]
    except OSError:
        return fallback
    for i, s in enumerate(lines):
        if s.startswith("description:"):
            val = clean_str(s.split(":", 1)[1])
            if val in (">", "|", ">-", "|-") and i + 1 < len(lines):
                val = lines[i + 1]
            if val:
                return val[:56]
        if s and not s.startswith("---") and not s.startswith("#") and ":" not in s[:16]:
            return s[:56]
    return fallback


def enabled_claude_plugins() -> list[tuple[str, Path]]:
    """[(plugin name, install folder)] for the plugins enabled in the user's settings."""
    root = HOME / ".claude"
    try:
        enabled = json.loads((root / "settings.json").read_text(encoding="utf-8")).get("enabledPlugins") or {}
        installed = json.loads((root / "plugins" / "installed_plugins.json").read_text(encoding="utf-8")).get("plugins") or {}
    except (OSError, ValueError, AttributeError):
        return []
    found = []
    for key, on in enabled.items():
        entries = installed.get(key)
        if on and isinstance(entries, list) and entries and entries[0].get("installPath"):
            found.append((key.split("@", 1)[0], Path(entries[0]["installPath"])))
    return found


def load_slash_commands(kind: str = "", cwd: str = "") -> list[dict]:
    is_claude = kind == "claude"
    cmds = [c for c in BUILTIN_COMMANDS if not (is_claude and c["cmd"] in AGY_ONLY_COMMANDS)]
    seen = {c["cmd"] for c in cmds}

    def add(name: str, path: Path, fallback: str) -> None:
        if name not in seen:
            seen.add(name)
            cmds.append({"cmd": name, "desc": read_command_desc(path, fallback)})

    def add_folder(root: Path, prefix: str = "") -> None:
        # commands/github/pr.md is typed /github:pr
        for p in sorted((root / "commands").glob("**/*.md" if is_claude else "*.md")):
            add(f"/{prefix}" + ":".join(p.relative_to(root / "commands").with_suffix("").parts), p, "Custom command")
        for p in sorted((root / "skills").glob("*/SKILL.md")):
            add(f"/{prefix}{p.parent.name}", p, "Skill")

    if is_claude and cwd:
        add_folder(Path(cwd) / ".claude")
    add_folder(HOME / ".claude")
    add_folder(HOME / ".agents")
    if is_claude:
        for name, folder in enabled_claude_plugins():
            add_folder(folder, f"{name}:")
    return cmds


def summarize_tools(tools: list[dict]) -> str:
    if not tools:
        return ""
    counts: dict[str, int] = {}
    edited: list[str] = []
    for t in tools:
        kind = t.get("kind", "Tool")
        counts[kind] = counts.get(kind, 0) + 1
        if kind in ("Edit", "Write") and t.get("target"):
            name = t["target"]
            if name not in edited:
                edited.append(name)
    parts: list[str] = []
    for k in ("Read", "Edit", "Write", "Bash", "Figma", "Image", "Search"):
        if k in counts:
            if k in ("Edit", "Write") and edited:
                parts.append(f"{k} {edited[0]}" + (f" +{len(edited)-1}" if len(edited) > 1 else ""))
            else:
                parts.append(f"{k} {counts[k]}")
    for k, v in counts.items():
        if k not in ("Read", "Edit", "Write", "Bash", "Figma", "Image", "Search"):
            parts.append(f"{k} {v}")
    return " · ".join(parts[:4])


def changed_files(tools: list[dict]) -> list[str]:
    return sorted({t["target"] for t in tools if t["kind"] in ("Edit", "Write") and t["target"]})


def describe_ag_tool(name: str, args: dict) -> str:
    if name == "read_file":
        return f"Reading {short_path(str(args.get('Path') or ''))}"
    if name == "edit_file":
        return f"Editing {short_path(str(args.get('Path') or ''))}"
    if name == "write_file":
        return f"Writing {short_path(str(args.get('Path') or ''))}"
    if name == "run_command":
        summary = clean_str(str(args.get("toolSummary") or ""))
        cmd = first_line(str(args.get("CommandLine") or ""), 54)
        return f"Running · {summary or cmd}"
    if name == "call_mcp_tool":
        tname = clean_str(str(args.get("ToolName") or "MCP"))
        return f"Calling {tname}"
    if name == "invoke_subagent":
        role = clean_str(str(args.get("Role") or args.get("TypeName") or "subagent"))
        return f"Subagent · {role}"
    if name == "search_web":
        return f"Searching · {clean_str(str(args.get('query') or ''))[:40]}"
    return f"Running {name}"


# ---------------------------------------------------------------------------
# Per-terminal exact session resolution
# ---------------------------------------------------------------------------

def encode_claude_cwd(cwd: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", cwd)


def find_claude_jsonl_by_id(session_id: str, cwd: str = "") -> str | None:
    if not session_id:
        return None
    proj_root = HOME / ".claude" / "projects"
    if not proj_root.exists():
        return None
    if cwd:
        p = proj_root / encode_claude_cwd(cwd) / f"{session_id}.jsonl"
        if p.exists():
            return str(p)
    hits = glob.glob(str(proj_root / "*" / f"{session_id}.jsonl"))
    if hits:
        hits.sort(key=lambda x: os.path.getmtime(x), reverse=True)
        return hits[0]
    return None


def read_json_object(path: Path) -> dict:
    try:
        obj = json.loads(path.read_text(encoding="utf-8", errors="ignore"))
    except (OSError, ValueError):
        return {}
    return obj if isinstance(obj, dict) else {}


def is_alive(pid: object) -> bool:
    try:
        os.kill(int(pid), 0)
    except PermissionError:
        return True
    except (OSError, TypeError, ValueError):
        return False
    return True


def claude_session_record(pid: int | None, home: Path | None = None) -> dict:
    """What the Claude Code in process `pid` shows: {"sessionId", "cwd", "status", ...}, or {}.

    A conversation can move to the background while its terminal goes on showing it. The first
    program's record then stays as it was, "busy" included, and names the job that took over."""
    claude = (home or HOME) / ".claude"
    record = read_json_object(claude / "sessions" / f"{pid}.json") if pid and pid > 0 else {}
    job = str(record.get("parkedJobId") or "")
    if not job:
        return record
    for path in (claude / "sessions").glob("*.json"):
        found = read_json_object(path)
        if found.get("jobId") == job and is_alive(found.get("pid")):
            return found
    # The job's program is gone, so nothing is running
    session_id = read_json_object(claude / "jobs" / Path(job).name / "state.json").get("sessionId")
    return {**record, "sessionId": session_id or record.get("sessionId"), "status": "idle", "waitingFor": ""}


def read_claude_pid_session(pid: int | None) -> tuple[str, str] | None:
    record = claude_session_record(pid)
    session_id = str(record.get("sessionId") or "").strip()
    return (session_id, str(record.get("cwd") or "").strip()) if session_id else None


def claude_live_status(term_info: dict | None) -> dict:
    """{"status": working|blocked|idle|None, "waiting_for": str} of the Claude Code in this terminal."""
    if not term_info:
        return {"status": None, "waiting_for": ""}
    fg = term_info.get("foreground") or {}
    pids = [fg.get("pid")]
    if not read_claude_pid_session(pids[0]):
        pids = [pid for pid, _comm in descendant_pids(term_info.get("pid"))]
    for pid in pids:
        obj = claude_session_record(pid)
        if obj:
            return {
                "status": CLAUDE_STATUS.get(str(obj.get("status") or "")),
                "waiting_for": str(obj.get("waitingFor") or ""),
            }
    return {"status": None, "waiting_for": ""}


def extract_uuid_from_argv(argv: list[str]) -> str:
    for i, a in enumerate(argv):
        s = str(a)
        if s in ("--resume", "-r", "--session-id") and i + 1 < len(argv):
            m = UUID_RE.search(str(argv[i + 1]))
            if m:
                return m.group(0)
        if s.startswith("--resume=") or s.startswith("--session-id="):
            m = UUID_RE.search(s.split("=", 1)[1])
            if m:
                return m.group(0)
    return ""


def extract_claude_screen_prompts(screen: str) -> list[str]:
    prompts: list[str] = []
    for raw in screen.splitlines():
        line = raw.strip()
        if not line.startswith("❯"):
            continue
        rest = line[1:].strip()
        if not rest:
            continue
        if rest.startswith('Try "') and rest.endswith('"'):
            continue
        prompts.append(norm_text(rest))
    return prompts


def match_claude_by_screen(terminal: str, cwd: str) -> tuple[str | None, str]:
    screen = read_terminal_screen(terminal)
    if not screen:
        return None, ""
    prompts = extract_claude_screen_prompts(screen)
    if not prompts:
        return None, ""

    proj_root = HOME / ".claude" / "projects"
    if not proj_root.exists():
        return None, ""
    candidates: list[str] = []
    if cwd:
        cand_dir = proj_root / encode_claude_cwd(cwd)
        if cand_dir.exists():
            candidates = glob.glob(str(cand_dir / "*.jsonl"))
    if not candidates:
        candidates = glob.glob(str(proj_root / "*" / "*.jsonl"))
    candidates.sort(key=lambda p: os.path.getmtime(p), reverse=True)

    wanted = prompts[-3:]
    best_path: str | None = None
    best_score = 0
    for path in candidates[:15]:
        try:
            text = Path(path).read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        score = 0
        for pr in wanted:
            needle = pr[:60]
            if needle and needle in text:
                score += 2
            elif len(pr) >= 8 and pr[:24] in text:
                score += 1
        if score > best_score:
            best_score = score
            best_path = path
    if best_path:
        return best_path, Path(best_path).stem
    return None, ""


def resolve_claude_session(terminal: str, term_info: dict | None, cwd: str) -> tuple[str | None, str, bool]:
    """Return (jsonl_path, session_id, bound_exact).
    When bound_exact=True and jsonl_path is None, the terminal is an active brand-new
    Claude session with zero turns yet — callers MUST NOT fall back to another session."""
    if term_info:
        fg = term_info.get("foreground") or {}
        fg_pid = fg.get("pid") if isinstance(fg.get("pid"), int) else None
        shell_pid = term_info.get("pid") if isinstance(term_info.get("pid"), int) else None
        fg_cwd = str(fg.get("cwd") or term_info.get("cwd") or cwd or "")

        # 1) Fast path: direct foreground PID session file (~0.1ms)
        hit = read_claude_pid_session(fg_pid)
        if hit:
            sid, scwd = hit
            return find_claude_jsonl_by_id(sid, scwd or fg_cwd), sid, True

        # 2) Walk shell descendants (handles Claude mid-tool-call when fg is bash/node/python)
        if shell_pid:
            for pid, _comm in descendant_pids(shell_pid):
                if pid == fg_pid:
                    continue
                hit = read_claude_pid_session(pid)
                if hit:
                    sid, scwd = hit
                    return find_claude_jsonl_by_id(sid, scwd or fg_cwd), sid, True

        # 3) Explicit --resume / --session-id in foreground argv
        fg_argv = fg.get("argv") if isinstance(fg.get("argv"), list) else []
        sid = extract_uuid_from_argv(fg_argv)
        if sid:
            return find_claude_jsonl_by_id(sid, fg_cwd), sid, True

        # 4) Fallback: match visible terminal prompts via `hc read <terminal>`
        path, sid = match_claude_by_screen(terminal, fg_cwd or cwd)
        return path, sid, True

    # No terminal specified (CLI invocation without --terminal): newest in cwd
    proj_root = HOME / ".claude" / "projects"
    if not proj_root.exists():
        return None, "", False
    candidates: list[str] = []
    if cwd:
        cand_dir = proj_root / encode_claude_cwd(cwd)
        if cand_dir.exists():
            candidates = glob.glob(str(cand_dir / "*.jsonl"))
    if not candidates:
        candidates = glob.glob(str(proj_root / "*" / "*.jsonl"))
    if not candidates:
        return None, "", False
    candidates.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    return candidates[0], Path(candidates[0]).stem, False


def find_agy_conv_by_pid(pid: int | None) -> tuple[str, bool]:
    """Return (conversation_id, lsof_succeeded) for an `agy` process."""
    if not pid or pid <= 0:
        return "", False
    out = run_cmd(["lsof", "-Fn", "-p", str(pid)], timeout=1.5)
    if not out:
        return "", False
    lock_ids: list[str] = []
    db_ids: list[str] = []
    for line in out.splitlines():
        if not line.startswith("n"):
            continue
        p = line[1:]
        m = AGY_LOCK_RE.search(p)
        if m:
            cid = m.group(1)
            if cid not in lock_ids:
                lock_ids.append(cid)
            continue
        m = AGY_DB_RE.search(p)
        if m:
            cid = m.group(1)
            if cid not in db_ids:
                db_ids.append(cid)

    pool = lock_ids or db_ids
    if not pool:
        return "", True
    if len(pool) == 1:
        return pool[0], True

    def mtime_of(cid: str) -> float:
        tp = HOME / ".gemini" / "antigravity-cli" / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        try:
            return os.path.getmtime(tp)
        except OSError:
            return 0.0

    pool.sort(key=mtime_of, reverse=True)
    return pool[0], True


def find_agy_conv_by_title(title: str, cwd: str = "") -> str:
    if not title:
        return ""
    db_path = HOME / ".gemini" / "antigravity-cli" / "conversation_summaries.db"
    if not db_path.exists():
        return ""
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.0)
        cur = conn.cursor()
        if cwd:
            row = cur.execute(
                """
                SELECT conversation_id FROM conversation_summaries
                WHERE non_top_level = 0 AND title = ? AND workspace_uris LIKE ?
                ORDER BY last_modified_time DESC LIMIT 1
                """,
                (title, f"%{cwd}%"),
            ).fetchone()
            if row and row[0]:
                conn.close()
                return str(row[0]).strip()
        row = cur.execute(
            """
            SELECT conversation_id FROM conversation_summaries
            WHERE non_top_level = 0 AND title = ?
            ORDER BY last_modified_time DESC LIMIT 1
            """,
            (title,),
        ).fetchone()
        conn.close()
        return str(row[0]).strip() if row and row[0] else ""
    except Exception:
        return ""


def agy_transcript_path(conv_id: str) -> str | None:
    if not conv_id:
        return None
    p = HOME / ".gemini" / "antigravity-cli" / "brain" / conv_id / ".system_generated" / "logs" / "transcript.jsonl"
    return str(p) if p.exists() else None


def resolve_antigravity_session(terminal: str, term_info: dict | None, cwd: str) -> tuple[str | None, str, bool]:
    """Return (transcript_path, conv_id, bound_exact)."""
    if term_info:
        fg = term_info.get("foreground") or {}
        fg_pid = fg.get("pid") if isinstance(fg.get("pid"), int) else None
        fg_name = str(fg.get("name") or "").lower()
        shell_pid = term_info.get("pid") if isinstance(term_info.get("pid"), int) else None
        fg_cwd = str(fg.get("cwd") or term_info.get("cwd") or cwd or "")
        status_obj = term_info.get("status") if isinstance(term_info.get("status"), dict) else {}
        status_title = str(status_obj.get("title") or "").strip()

        # 1) Direct lsof on foreground `agy` PID
        agy_pids: list[int] = []
        if fg_pid and ("agy" in fg_name or "antigravity" in fg_name):
            agy_pids.append(fg_pid)
        if not agy_pids and shell_pid:
            for pid, comm in descendant_pids(shell_pid):
                if "agy" in comm or "antigravity" in comm:
                    agy_pids.append(pid)

        lsof_checked = False
        for pid in agy_pids:
            cid, ok = find_agy_conv_by_pid(pid)
            if ok:
                lsof_checked = True
            if cid:
                return agy_transcript_path(cid), cid, True

        # 2) Match exact OSC status.title in conversation_summaries.db
        if status_title:
            cid = find_agy_conv_by_title(status_title, fg_cwd or cwd)
            if cid:
                return agy_transcript_path(cid), cid, True

        # 3) If lsof confirmed an `agy` process has no active conversation open yet, it's empty!
        if lsof_checked:
            return None, "", True

        # 4) Fallback: match visible `> <prompt>` lines from `hc read <terminal>`
        screen = read_terminal_screen(terminal)
        if screen:
            prompts: list[str] = []
            for raw in screen.splitlines():
                s = raw.strip()
                if s.startswith("> ") and len(s) > 3:
                    prompts.append(norm_text(s[2:]))
            if not prompts:
                return None, "", True
            pattern = str(HOME / ".gemini" / "antigravity-cli" / "brain" / "*" / ".system_generated" / "logs" / "transcript.jsonl")
            candidates = glob.glob(pattern)
            candidates.sort(key=lambda p: os.path.getmtime(p), reverse=True)
            wanted = prompts[-3:]
            for path in candidates[:12]:
                try:
                    txt = Path(path).read_text(encoding="utf-8", errors="ignore")
                except OSError:
                    continue
                if any(pr[:48] in txt for pr in wanted if pr):
                    cid = Path(path).parents[2].name
                    return path, cid, True
        return None, "", True

    # CLI invocation without --terminal
    pattern = str(HOME / ".gemini" / "antigravity-cli" / "brain" / "*" / ".system_generated" / "logs" / "transcript.jsonl")
    candidates = glob.glob(pattern)
    if not candidates:
        return None, "", False
    candidates.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    cid = Path(candidates[0]).parents[2].name
    return candidates[0], cid, False


# ---------------------------------------------------------------------------
# Transcript parsers
# ---------------------------------------------------------------------------

def json_arg(val: object) -> object:
    """Antigravity logs tool arguments as JSON text: `"[{...}]"` for a list."""
    if not isinstance(val, str):
        return val
    try:
        return json.loads(val)
    except ValueError:
        return val


def parse_question(qid: object, raw: object) -> dict | None:
    """One shape for Claude Code's AskUserQuestion and Antigravity's ask_question."""
    questions = []
    answerable = True
    raw = json_arg(raw)
    for q in raw if isinstance(raw, list) else []:
        if not isinstance(q, dict):
            return None
        options = []
        for o in q.get("options") or []:
            o = o if isinstance(o, dict) else {"label": o}
            options.append({"label": str(o.get("label") or ""), "desc": str(o.get("description") or "")})
            # An option with a preview gets another dialog, whose keys are unknown here
            answerable = answerable and not o.get("preview")
        # Options are picked with the keys 1-9, and the one after the last is "write my own"
        answerable = answerable and 1 <= len(options) <= 8
        questions.append({
            "text": str(q.get("question") or ""),
            "multi": bool(q.get("multiSelect") or q.get("is_multi_select")),
            "options": options,
        })
    return {"id": str(qid), "questions": questions, "answerable": answerable} if questions else None


def parse_antigravity(terminal: str = "", term_info: dict | None = None, cwd: str = "", limit: int = 8) -> dict:
    path, conv_id, _bound = resolve_antigravity_session(terminal, term_info, cwd)
    status_obj = (term_info or {}).get("status")
    waiting_for = str(status_obj.get("kind") or "") if isinstance(status_obj, dict) else ""
    question: dict | None = None
    if not path:
        return {"source": "antigravity", "session_id": conv_id, "model": "Gemini", "turns": []}

    sess_tag = (conv_id[:8] if conv_id else "ag")
    turns: list[dict] = []
    cur: dict | None = None
    model = ""

    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                t = obj.get("type")
                ts = parse_ts(obj.get("created_at") or obj.get("timestamp"))
                question = None  # whatever follows a question means it was answered
                if t == "USER_INPUT":
                    raw = str(obj.get("content") or "")
                    m = USER_REQ_RE.search(raw)
                    text = m.group(1).strip() if m else raw.strip()
                    if not text or text.startswith("<SYSTEM_MESSAGE>"):
                        continue
                    cur = {
                        "id": f"ag-{sess_tag}-{len(turns)}",
                        "user": text,
                        "started_at": ts,
                        "ended_at": None,
                        "action": "Thinking...",
                        "action_at": ts,
                        "steps": [],
                        "tools": [],
                        "commands": [],
                        "diff": [],
                        "reply": "",
                    }
                    turns.append(cur)
                elif t == "PLANNER_RESPONSE":
                    if obj.get("model"):
                        model = format_model(str(obj["model"]))
                    if cur is None:
                        continue
                    if obj.get("thinking"):
                        cur["action"] = "Thinking..."
                        cur["action_at"] = ts or cur["action_at"]
                    for tc in obj.get("tool_calls") or []:
                        name = str(tc.get("name") or "")
                        args = tc.get("args") or tc.get("arguments") or {}
                        if not isinstance(args, dict):
                            args = {}
                        if name == "update_steps":
                            raw_steps = json_arg(args.get("steps"))
                            if isinstance(raw_steps, list):
                                cur["steps"] = [
                                    {"title": clean_str(str(st.get("title") or "")), "status": TODO_STATUS.get(str(st.get("status")), str(st.get("status") or ""))}
                                    for st in raw_steps
                                    if isinstance(st, dict)
                                ]
                            continue
                        if name == "ask_question":
                            question = parse_question(f"{sess_tag}-{obj.get('step_index')}", args.get("questions"))
                        cur["action"] = describe_ag_tool(name, args)
                        cur["action_at"] = ts or cur["action_at"]
                        if name == "read_file":
                            cur["tools"].append({"kind": "Read", "target": short_path(str(args.get("Path") or ""))})
                        elif name in ("edit_file", "write_file"):
                            kind = "Edit" if name == "edit_file" else "Write"
                            tgt = short_path(str(args.get("Path") or ""))
                            cur["tools"].append({"kind": kind, "target": tgt})
                            if name == "edit_file" and not cur["diff"]:
                                old_s = clean_str(str(args.get("Target") or ""))
                                new_s = clean_str(str(args.get("Replacement") or ""))
                                for ln in old_s.splitlines()[:2]:
                                    cur["diff"].append("- " + ln[:86])
                                for ln in new_s.splitlines()[:3]:
                                    cur["diff"].append("+ " + ln[:86])
                        elif name == "run_command":
                            raw_cmd = clean_str(str(args.get("CommandLine") or ""))
                            summary = clean_str(str(args.get("toolSummary") or ""))
                            preview = first_line(raw_cmd, 96) or summary[:96]
                            cur["tools"].append({"kind": "Bash", "target": summary or preview[:44]})
                            if preview:
                                cur["commands"].append(preview)
                        elif name == "call_mcp_tool":
                            tname = clean_str(str(args.get("ToolName") or "mcp"))
                            cur["tools"].append({"kind": "Figma" if "figma" in tname else "MCP", "target": tname})
                        elif name == "invoke_subagent":
                            cur["tools"].append({
                                "kind": "Image" if args.get("TypeName") == "image-generator" else "Agent",
                                "target": clean_str(str(args.get("Role") or "")),
                            })
                    content = str(obj.get("content") or "").strip()
                    if content:
                        cur["reply"] = content
                        cur["ended_at"] = ts or cur["ended_at"]
    except OSError:
        return {"source": "antigravity", "session_id": conv_id, "model": "Gemini", "turns": []}

    out_turns = []
    for tr in turns[-limit:]:
        dur = (
            max(1, tr["ended_at"] - tr["started_at"])
            if tr["started_at"] and tr["ended_at"] and tr["ended_at"] >= tr["started_at"]
            else None
        )
        out_turns.append({
            "id": tr["id"],
            "user": tr["user"],
            "started_at": tr["started_at"],
            "duration_sec": dur,
            "action": tr["action"],
            "action_at": tr["action_at"],
            "steps": tr["steps"],
            "trace": summarize_tools(tr["tools"]),
            "tool_items": [f"{x['kind']} {x['target']}".strip() for x in tr["tools"][:8]],
            "last_cmd": tr["commands"][-1] if tr["commands"] else "",
            "commands": tr["commands"][-3:],
            "diff": tr["diff"][:6],
            "files": changed_files(tr["tools"]),
            "reply": tr["reply"],
        })
    return {
        "source": "antigravity", "session_id": conv_id, "model": model or "Gemini", "turns": out_turns,
        "waiting_for": waiting_for, "question": question if waiting_for == "question" else None,
    }


def new_claude_turn(turn_id: str, user: str, ts: int | None, command: bool = False) -> dict:
    return {
        "id": turn_id,
        "user": user,
        "started_at": ts,
        "ended_at": ts if command else None,
        "action": "" if command else "Thinking...",
        "action_at": ts,
        "steps": [],
        "tools": [],
        "commands": [],
        "diff": [],
        "reply": "",
    }


def claude_user_text(obj: dict) -> str:
    """What a person typed in this record (or a local command's record), else ""."""
    if obj.get("isMeta") or obj.get("isCompactSummary") or obj.get("isSidechain"):
        return ""
    source = obj
    content = None
    if obj.get("type") == "attachment":
        # A prompt sent while Claude works is recorded as an attachment, not as a user record.
        source = obj.get("attachment") or {}
        if source.get("type") != "queued_command" or source.get("commandMode") != "prompt":
            return ""
        content = source.get("prompt")
    elif obj.get("type") == "user" and isinstance(obj.get("message"), dict):
        content = obj["message"].get("content")
    origin = source.get("origin")
    if isinstance(origin, dict) and origin.get("kind") not in (None, "human"):
        return ""
    if isinstance(content, list):
        content = "\n".join(
            str(b.get("text") or "")
            for b in content
            if isinstance(b, dict) and b.get("type") == "text" and str(b.get("text") or "").strip()
        )
    text = content.strip() if isinstance(content, str) else ""
    return "" if text.startswith(("<local-command-caveat", "<task-notification")) else text


def claude_round_text(obj: dict) -> str:
    """The prompt of a round that a recurring job started, else "". It gets its own turn: its
    answer is not the answer to the person's last request."""
    if obj.get("type") != "user" or obj.get("turnOrigin") != "scheduled" or not obj.get("isMeta"):
        return ""
    content = (obj.get("message") or {}).get("content")
    return f"↻ {content.strip()}" if isinstance(content, str) and content.strip() else ""


def describe_claude_tool(name: str, inp: dict) -> tuple[str, str, str]:
    """(kind, target, action line) for one tool call."""
    def arg(key: str) -> str:
        return clean_str(str(inp.get(key) or ""))

    if name == "Read":
        tgt = short_path(arg("file_path"))
        return "Read", tgt, f"Reading {tgt}"
    if name == "Write":
        tgt = short_path(arg("file_path"))
        return "Write", tgt, f"Writing {tgt}"
    if name in ("Edit", "MultiEdit", "NotebookEdit"):
        tgt = short_path(arg("file_path") or arg("notebook_path"))
        return "Edit", tgt, f"Editing {tgt}"
    if name == "Bash":
        summary = arg("description") or first_line(arg("command"), 96)
        return "Bash", summary[:44], f"Running · {summary[:48]}"
    if name in ("Grep", "Glob", "WebSearch", "ToolSearch"):
        pat = (arg("pattern") or arg("query"))[:40]
        return "Search", pat, f"Searching · {pat}"
    if name == "WebFetch":
        return "Fetch", arg("url")[:44], f"Fetching {arg('url')[:44]}"
    if name in ("Agent", "Task"):
        role = (arg("description") or arg("subagent_type") or "subagent")[:44]
        return "Agent", role, f"Subagent · {role}"
    if name == "Skill":
        return "Skill", arg("skill")[:44], f"Skill · {arg('skill')[:44]}"
    if name.startswith("mcp__"):
        tool = name.split("__")[-1]
        return ("Figma" if "figma" in name.lower() else "MCP"), tool, f"Calling {tool}"
    return name[:12], "", f"Running {name}"


def update_claude_steps(name: str, inp: dict, tasks: dict[str, dict]) -> bool:
    """Apply a to-do tool call to `tasks`. False if `name` isn't one."""
    def step(title: object, status: object) -> dict:
        status = str(status or "pending")
        return {"title": clean_str(str(title or "")), "status": TODO_STATUS.get(status, status)}

    if name == "TodoWrite":
        todos = inp.get("todos")
        tasks.clear()
        for i, todo in enumerate(todos if isinstance(todos, list) else []):
            if isinstance(todo, dict):
                tasks[str(i + 1)] = step(todo.get("content"), todo.get("status"))
        return True
    if name == "TaskCreate":
        # Task ids count up from 1 within a session.
        tasks[str(len(tasks) + 1)] = step(inp.get("subject"), "pending")
        return True
    if name == "TaskUpdate":
        old = tasks.get(str(inp.get("taskId") or ""))
        if old:
            old.update(step(inp.get("subject") or old["title"], inp.get("status") or old["status"]))
        return True
    return False


def apply_claude_assistant(cur: dict, content: list, ts: int | None, tasks: dict[str, dict]) -> None:
    texts = []
    for b in content:
        if not isinstance(b, dict):
            continue
        bt = b.get("type")
        if bt == "text" and b.get("text"):
            texts.append(str(b["text"]).strip())
        if bt not in ("thinking", "tool_use"):
            continue
        cur["action_at"] = ts or cur["action_at"]
        if bt == "thinking":
            cur["action"] = "Thinking..."
            continue
        name = str(b.get("name") or "")
        inp = b.get("input") if isinstance(b.get("input"), dict) else {}
        if update_claude_steps(name, inp, tasks):
            cur["steps"] = [dict(st) for st in tasks.values() if st["status"] != "deleted"]
            continue
        kind, target, cur["action"] = describe_claude_tool(name, inp)
        cur["tools"].append({"kind": kind, "target": target})
        if name == "Bash":
            cmd_line = first_line(str(inp.get("command") or ""), 96)
            if cmd_line:
                cur["commands"].append(cmd_line)
        elif name == "Edit" and not cur["diff"]:
            cur["diff"] += ["- " + ln[:86] for ln in str(inp.get("old_string") or "").splitlines()[:2]]
            cur["diff"] += ["+ " + ln[:86] for ln in str(inp.get("new_string") or "").splitlines()[:3]]
    if texts:
        cur["reply"] = "\n\n".join(texts)
        cur["ended_at"] = ts or cur["ended_at"]


def parse_claude(cwd: str, terminal: str = "", term_info: dict | None = None, limit: int = 8) -> dict:
    path, session_id, _bound = resolve_claude_session(terminal, term_info, cwd)
    live = claude_live_status(term_info)
    if not path:
        return {"source": "claude", "session_id": session_id, "model": "Claude", "turns": [], **live}
    return parse_claude_file(path, session_id, live, limit)


def parse_claude_file(path: str, session_id: str, live: dict, limit: int = 8) -> dict:
    sess_tag = (session_id[:8] if session_id else "cl")
    turns: list[dict] = []
    tasks: dict[str, dict] = {}
    question: dict | None = None
    cur: dict | None = None
    model = ""

    def start(user: str, ts: int | None, command: bool = False) -> dict:
        turn = new_claude_turn(f"cl-{sess_tag}-{len(turns)}", user, ts, command)
        turns.append(turn)
        return turn

    def finish(turn: dict, reply: str, ts: int | None) -> None:
        turn["reply"] = reply
        turn["ended_at"] = ts or turn["ended_at"]

    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if not isinstance(obj, dict):
                    continue
                t = obj.get("type")
                ts = parse_ts(obj.get("timestamp"))

                round_text = claude_round_text(obj)
                if round_text:
                    cur = start(round_text, ts)
                    cur["scheduled"] = True
                    continue

                if t == "assistant":
                    msg = obj.get("message")
                    if not isinstance(msg, dict) or obj.get("isSidechain"):
                        continue
                    if msg.get("model") and msg["model"] != "<synthetic>":
                        model = format_model(str(msg["model"]))
                    if cur is not None and isinstance(msg.get("content"), list):
                        apply_claude_assistant(cur, msg["content"], ts, tasks)
                        for b in msg["content"]:
                            if isinstance(b, dict) and b.get("name") == "AskUserQuestion":
                                question = parse_question(b.get("id"), (b.get("input") or {}).get("questions"))
                    continue

                if question and t == "user" and question["id"] in line:
                    question = None  # its tool result: answered or dismissed

                if t == "system" and obj.get("subtype") == "local_command":
                    text = str(obj.get("content") or "").strip()
                    ran = obj.get("commandRun")
                    if isinstance(ran, dict) and ran.get("command"):
                        user = f"/{str(ran['command']).lstrip('/')} {ran.get('args') or ''}".strip()
                        if cur is None or cur["user"] != user or cur["reply"]:
                            cur = start(user, ts, command=True)
                else:
                    text = claude_user_text(obj)
                if not text:
                    continue

                # Output of a local slash command (e.g. /cost, /context, /status) or a `!` shell line
                out_m = LOCAL_OUT_RE.search(text) or BASH_OUT_RE.search(text)
                if out_m:
                    cleaned = ANSI_RE.sub("", out_m.group(1)).strip()
                    if cleaned and cur is not None:
                        finish(cur, f"```\n{cleaned}\n```", ts)
                    continue
                cmd_m = CMD_NAME_RE.search(text)
                if cmd_m:
                    cname = cmd_m.group(1).strip()
                    if cname and cname != "/clear":
                        args_m = CMD_ARGS_RE.search(text)
                        cur = start(f"{cname} {args_m.group(1).strip() if args_m else ''}".strip(), ts, command=True)
                    continue
                bash_m = BASH_IN_RE.search(text)
                if bash_m:
                    cur = start(f"! {bash_m.group(1)}", ts, command=True)
                    continue
                if text.startswith("[Request interrupted by user"):
                    if cur is not None:
                        finish(cur, cur["reply"] or "_사용자가 중단했습니다._", ts)
                    continue
                if text.startswith(("<command-", "<local-command", "<bash-")) or t not in ("user", "attachment"):
                    continue
                cur = start(text, ts)
    except OSError:
        return {"source": "claude", "session_id": session_id, "model": "Claude", "turns": [], **live}

    out_turns = []
    for tr in turns[-limit:]:
        dur = (
            max(1, tr["ended_at"] - tr["started_at"])
            if tr["started_at"] and tr["ended_at"] and tr["ended_at"] >= tr["started_at"]
            else None
        )
        out_turns.append({
            "id": tr["id"],
            "user": tr["user"],
            "scheduled": tr.get("scheduled", False),
            "started_at": tr["started_at"],
            "duration_sec": dur,
            "action": tr["action"],
            "action_at": tr["action_at"],
            "steps": tr["steps"],
            "trace": summarize_tools(tr["tools"]),
            "tool_items": [f"{x['kind']} {x['target']}".strip() for x in tr["tools"][:8]],
            "last_cmd": tr["commands"][-1] if tr["commands"] else "",
            "commands": tr["commands"][-3:],
            "diff": tr["diff"][:6],
            "files": changed_files(tr["tools"]),
            "reply": tr["reply"],
        })
    return {"source": "claude", "session_id": session_id, "model": model or "Claude", "turns": out_turns, **live,
            "question": question if live["waiting_for"] == "input needed" else None}


def detect_agent_kind(prog: str, term_info: dict | None) -> str:
    """Detect whether this terminal is running antigravity, claude, shell, or unknown."""
    if term_info:
        fg = term_info.get("foreground") or {}
        fg_name = str(fg.get("name") or "").lower()
        status_obj = term_info.get("status") if isinstance(term_info.get("status"), dict) else {}
        status_app = str(status_obj.get("app") or "").lower()

        if "antigravity" in status_app or status_app == "agy" or "agy" in fg_name or "antigravity" in fg_name:
            return "antigravity"
        if "claude" in status_app or "claude" in fg_name:
            return "claude"

        # If foreground is a child tool process (bash/node/python) spawned inside claude/agy, check ancestors/siblings
        shell_pid = term_info.get("pid") if isinstance(term_info.get("pid"), int) else None
        if fg_name and fg_name not in SHELL_NAMES and shell_pid:
            desc = descendant_pids(shell_pid)
            for pid, comm in desc:
                if "claude" in comm or read_claude_pid_session(pid):
                    return "claude"
                if "agy" in comm or "antigravity" in comm:
                    return "antigravity"

        if fg_name in SHELL_NAMES:
            return "shell"

    p = (prog or "").lower()
    if "antigravity" in p or p == "agy":
        return "antigravity"
    if "claude" in p:
        return "claude"
    if p in SHELL_NAMES:
        return "shell"
    return "unknown"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--terminal", default="")
    ap.add_argument("--cwd", default="")
    ap.add_argument("--program", default="")
    ap.add_argument("--limit", type=int, default=8)
    ap.add_argument("--with-commands", action="store_true")
    ap.add_argument("--status", nargs="+", default=[], metavar="TERMINAL",
                    help="only print {terminal: {status, waiting_for}} of these Claude Code terminals")
    args = ap.parse_args()

    if args.status:
        print(json.dumps({t: claude_live_status(get_terminal_info(t)) for t in args.status}))
        return

    kind = ""
    eff_cwd = args.cwd

    terminal = (args.terminal or "").strip()
    if terminal and "/" in terminal:
        data = {"source": "remote", "session_id": "", "model": args.program or "Remote", "turns": []}
    else:
        term_info = get_terminal_info(terminal) if terminal else None
        kind = detect_agent_kind(args.program, term_info)
        if term_info:
            fg = term_info.get("foreground") or {}
            eff_cwd = str(fg.get("cwd") or term_info.get("cwd") or args.cwd or "")

        if kind == "antigravity":
            data = parse_antigravity(terminal, term_info, eff_cwd, args.limit)
        elif kind == "claude":
            data = parse_claude(eff_cwd, terminal, term_info, args.limit)
        elif kind == "shell":
            fg_name = ""
            if term_info and isinstance(term_info.get("foreground"), dict):
                fg_name = str(term_info["foreground"].get("name") or "")
            data = {"source": "shell", "session_id": "", "model": fg_name or args.program or "shell", "turns": []}
        else:
            if terminal:
                data = {"source": "none", "session_id": "", "model": args.program or "", "turns": []}
            else:
                data = parse_claude(eff_cwd, "", None, args.limit) or parse_antigravity("", None, eff_cwd, args.limit)

    if not data:
        data = {"source": "none", "session_id": "", "model": "", "turns": []}
    if args.with_commands:
        data["slash_commands"] = load_slash_commands(kind, eff_cwd)
    print(json.dumps(data, ensure_ascii=False))


if __name__ == "__main__":
    main()
