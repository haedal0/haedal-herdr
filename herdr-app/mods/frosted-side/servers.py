#!/usr/bin/env python3
"""Fast local dev-server detector for Herdr frosted-side Servers section."""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

DEV_PROCS = {
    "node", "bun", "deno", "python", "python3", "uvicorn", "gunicorn",
    "ruby", "rails", "go", "cargo", "php", "java", "caddy", "nginx",
    "vite", "next", "esbuild", "tsx", "postgres", "redis-ser", "mongod",
}

TOOL_HINTS = [
    ("vite", "vite"),
    ("next", "next"),
    ("astro", "astro"),
    ("nuxt", "nuxt"),
    ("expo", "expo"),
    ("metro", "metro"),
    ("webpack", "webpack"),
    ("storybook", "storybook"),
    ("uvicorn", "uvicorn"),
    ("fastapi", "fastapi"),
    ("flask", "flask"),
    ("http.server", "http"),
    ("manage.py", "django"),
    ("rails", "rails"),
]


def detect_tool(proc: str, args: str) -> str:
    low = (args or "").lower()
    for needle, label in TOOL_HINTS:
        if needle in low:
            return label
    p = proc.lower()
    if p.startswith("python"):
        return "python"
    if p == "redis-ser":
        return "redis"
    return p[:10]


def get_pid_info(pids: list[str]) -> tuple[dict[str, str], dict[str, str]]:
    if not pids:
        return {}, {}
    cwds: dict[str, str] = {}
    args_map: dict[str, str] = {}
    pid_arg = ",".join(pids)
    try:
        out = subprocess.check_output(
            ["lsof", "-a", "-p", pid_arg, "-d", "cwd", "-Fn"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        )
        cur_pid = None
        for line in out.splitlines():
            if line.startswith("p"):
                cur_pid = line[1:]
            elif line.startswith("n") and cur_pid:
                cwds[cur_pid] = line[1:]
    except Exception:
        pass
    try:
        out = subprocess.check_output(
            ["ps", "-p", pid_arg, "-o", "pid=,args="],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        )
        for line in out.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) == 2:
                args_map[parts[0]] = parts[1]
    except Exception:
        pass
    return cwds, args_map


def main() -> None:
    try:
        out = subprocess.check_output(
            ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        )
    except Exception:
        print("[]")
        return

    raw_rows: list[tuple[str, str, int]] = []
    seen_ports: set[int] = set()
    for line in out.splitlines()[1:]:
        cols = line.split()
        if len(cols) < 9:
            continue
        proc, pid = cols[0], cols[1]
        if proc.lower() not in DEV_PROCS:
            continue
        addr = cols[-2] if cols[-1] == "(LISTEN)" else cols[-1]
        m = re.search(r":(\d+)$", addr)
        if not m:
            continue
        port = int(m.group(1))
        if port >= 49152 or port in seen_ports:
            continue
        seen_ports.add(port)
        raw_rows.append((proc, pid, port))

    pids = list({pid for _, pid, _ in raw_rows})
    cwds, args_map = get_pid_info(pids)

    home_str = str(Path.home())
    servers = []
    for proc, pid, port in sorted(raw_rows, key=lambda x: x[2]):
        cwd = cwds.get(pid, "")
        args = args_map.get(pid, "")
        tool = detect_tool(proc, args)
        name = Path(cwd).name if cwd and cwd not in ("/", home_str) else tool
        servers.append({
            "name": name,
            "tool": tool,
            "port": port,
            "pid": int(pid),
        })

    print(json.dumps(servers[:6], ensure_ascii=False))


if __name__ == "__main__":
    main()
