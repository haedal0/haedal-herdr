#!/usr/bin/env python3
"""Fast local usage & burn-rate aggregator for Herdr.app accounts-pace mod.

Reads local Claude Code JSONL transcripts (~/.claude/projects/*/*.jsonl), the plan name and
model prices Claude Code keeps in ~/.claude.json, and official Antigravity (`agy usage --json`)
5h & 7d quota with disk caching and rolling burn-rate tracking.

Exact Claude limits come from Claude Code's status line input. Pipe it through
`usage.py --save-statusline`, which saves the limits and prints the input unchanged.
Without it, the 5h/7d percentages are estimates from local token costs.
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()

# USD per million tokens (input, output, cache read), used when ~/.claude.json has no price for a
# model. Cache writes cost 1.25x input (5m) or 2x input (1h).
# https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-26)
MODEL_PRICING = {
    "claude-fable-5-2": (8.0, 40.0, 0.2),
    "claude-fable-5-1": (10.0, 50.0, 0.25),
    "claude-fable-5": (10.0, 50.0, 1.0),
    "claude-opus-5-6": (4.0, 20.0, 0.2),
    "claude-opus-5-5": (4.0, 20.0, 0.2),
    "claude-opus-5": (5.0, 25.0, 0.5),
    "claude-opus-4-8": (5.0, 25.0, 0.5),
    "claude-opus-4-7": (5.0, 25.0, 0.5),
    "claude-opus-4-6": (5.0, 25.0, 0.5),
    "claude-opus-4-5": (5.0, 25.0, 0.5),
    "claude-opus-4": (15.0, 75.0, 1.5),
    "claude-sonnet-5-6": (2.0, 10.0, 0.1),
    "claude-sonnet-5-5": (2.0, 10.0, 0.1),
    "claude-sonnet-5": (2.0, 10.0, 0.2),
    "claude-sonnet-4": (3.0, 15.0, 0.3),
    "claude-haiku-5-5": (0.1, 0.5, 0.01),
    "claude-haiku-4-5": (1.0, 5.0, 0.1),
}
DEFAULT_PRICING = MODEL_PRICING["claude-sonnet-5-6"]
FAST_MODE_MULTIPLIER = 2.0
# Haiku 5.5 charges 5x for the whole request once its prompt passes 100k tokens
HAIKU_LONG_PROMPT_TOKENS = 100_000
HAIKU_LONG_PROMPT_MULTIPLIER = 5.0

CONTEXT_WINDOW_STANDARD = 200_000
CONTEXT_WINDOW_1M = 1_000_000
# First version of each family that Claude Code runs with a 1M window by default
# https://code.claude.com/docs/en/model-config#extended-context
NATIVE_1M_SINCE = {"fable": (5, 0), "mythos": (5, 0), "opus": (4, 7), "sonnet": (5, 0), "haiku": (5, 5)}
MODEL_VERSION_RE = re.compile(r"(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?")

# Rough guesses, not published limits: only used while no official percentage is available
CLAUDE_5H_USD_BUDGET = 50.0
CLAUDE_7D_USD_BUDGET = 800.0
GEMINI_5H_STEPS_BUDGET = 500.0
GEMINI_7D_STEPS_BUDGET = 4500.0

CACHE_DIR = HOME / ".cache" / "herdr-frosted"
STATUS_CACHE_PATH = CACHE_DIR / "claude-status.json"
AGY_CACHE_PATH = CACHE_DIR / "agy-usage.json"
AGY_LOCK_PATH = CACHE_DIR / "agy-usage.lock"
AGY_CACHE_TTL = 120.0
AGY_STALE_AFTER = 1800.0  # refreshes have been failing: the numbers are no longer current
AGY_TIMEOUT = 10.0  # under the 15s that /usage in frosted-chat waits for this script


def read_json_dict(path: Path) -> dict:
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def write_cache(path: Path, payload: dict) -> None:
    """Replace a cache file atomically, in a folder only this user can read."""
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except OSError as e:
        print(f"cache write failed: {e}", file=sys.stderr)


def load_pricing(claude_config: dict) -> dict[str, tuple[float, float, float]]:
    """Bundled prices, overridden by the ones Claude Code caches (undocumented, so optional)."""
    cached = claude_config.get("additionalModelCostsCache")
    prices = dict(MODEL_PRICING)
    for model, cost in (cached.items() if isinstance(cached, dict) else ()):
        if not isinstance(cost, dict):
            continue
        row = tuple(cost.get(k) for k in ("inputTokens", "outputTokens", "promptCacheReadTokens"))
        if all(isinstance(v, (int, float)) for v in row):
            prices[model] = row
    return prices


def usage_cost(model: str, usage: dict, prices: dict[str, tuple[float, float, float]]) -> float:
    inp = int(usage.get("input_tokens") or 0)
    out = int(usage.get("output_tokens") or 0)
    cw = int(usage.get("cache_creation_input_tokens") or 0)
    cr = int(usage.get("cache_read_input_tokens") or 0)
    cw_1h = min(cw, int((usage.get("cache_creation") or {}).get("ephemeral_1h_input_tokens") or 0))

    # Longest match, so claude-opus-5-6 doesn't take the claude-opus-5 price
    key = max((k for k in prices if model.startswith(k)), key=len, default=None)
    p_in, p_out, p_cr = prices[key] if key else DEFAULT_PRICING
    usd = (inp * p_in + out * p_out + (cw - cw_1h) * p_in * 1.25 + cw_1h * p_in * 2 + cr * p_cr) / 1_000_000.0
    if usage.get("speed") == "fast":
        usd *= FAST_MODE_MULTIPLIER
    if model.startswith("claude-haiku-5-5") and inp + cw + cr > HAIKU_LONG_PROMPT_TOKENS:
        usd *= HAIKU_LONG_PROMPT_MULTIPLIER
    return usd


def context_window_for(model: str, tokens: int, reported: dict) -> int:
    """The size Claude Code reported for this model, or else its documented default."""
    size = reported.get(model)
    if not isinstance(size, int) or size <= 0:
        m = MODEL_VERSION_RE.search(model)
        native_1m = bool(m) and (int(m[2]), int(m[3] or 0)) >= NATIVE_1M_SINCE[m[1]]
        size = CONTEXT_WINDOW_1M if native_1m else CONTEXT_WINDOW_STANDARD
    # Transcripts drop the [1m] suffix, but a prompt over 200k can only be a 1M session
    return CONTEXT_WINDOW_1M if tokens > size else size


def plan_name(claude_config: dict) -> str:
    """'claude_pro' -> 'Pro', or '' when Claude Code hasn't stored a plan."""
    account = claude_config.get("oauthAccount")
    kind = account.get("organizationType") if isinstance(account, dict) else None
    return kind.removeprefix("claude_").replace("_", " ").title() if isinstance(kind, str) else ""


def save_statusline(raw: str) -> None:
    """Keep the limits from Claude Code's status line input (code.claude.com/docs/en/statusline)."""
    try:
        data = json.loads(raw)
    except ValueError:
        return
    if not isinstance(data, dict):
        return
    prev = read_json_dict(STATUS_CACHE_PATH)
    model = str((data.get("model") or {}).get("id") or "").removesuffix("[1m]")
    size = (data.get("context_window") or {}).get("context_window_size")
    windows = prev.get("windows") if isinstance(prev.get("windows"), dict) else {}
    if model and isinstance(size, int):
        windows = {**windows, model: size}
    # Either window can be absent: keep its last known value, which official_limit drops once it resets
    limits = {**(prev.get("rate_limits") or {}), **(data.get("rate_limits") or {})}
    write_cache(STATUS_CACHE_PATH, {"windows": windows, "rate_limits": limits})


def official_limit(status: dict, key: str, now: float) -> tuple[float, float] | None:
    """(used %, reset timestamp) of a window that hasn't reset since it was saved."""
    limits = status.get("rate_limits")
    window = limits.get(key) if isinstance(limits, dict) else None
    if not isinstance(window, dict):
        return None
    used, reset = window.get("used_percentage"), window.get("resets_at")
    if not isinstance(used, (int, float)) or not isinstance(reset, (int, float)) or reset <= now:
        return None
    return float(used), float(reset)


def parse_iso_ts(ts_str: str | None) -> float | None:
    if not ts_str or not isinstance(ts_str, str):
        return None
    try:
        if ts_str.endswith("Z"):
            ts_str = ts_str[:-1] + "+00:00"
        return dt.datetime.fromisoformat(ts_str).timestamp()
    except Exception:
        return None


def format_countdown(sec: float | None, day_mode: bool = False) -> str:
    if sec is None:
        return ""
    if sec <= 0:
        return "곧 리셋"
    mins = max(1, int(round(sec / 60.0)))
    if day_mode and mins >= 24 * 60:
        days = mins // (24 * 60)
        rem_h = (mins % (24 * 60)) // 60
        return f"{days}d {rem_h}h" if rem_h else f"{days}d"
    if mins < 60:
        return f"{mins}m"
    h, m = divmod(mins, 60)
    return f"{h}h {m:02d}m" if m else f"{h}h"


def format_clock_local(ts: float | None) -> str:
    if not ts:
        return ""
    try:
        d = dt.datetime.fromtimestamp(ts)
        now_d = dt.datetime.now()
        if d.date() == now_d.date():
            return d.strftime("%H:%M")
        return d.strftime("%m/%d %H:%M")
    except Exception:
        return ""


def format_eta(rem_pct: float, burn_per_hour: float, max_hours: float = 24.0, day_mode: bool = False) -> dict:
    if rem_pct <= 0:
        return {"eta_min": 0, "eta_text": "소진", "eta_clock": ""}
    if burn_per_hour <= 0.05:
        return {"eta_min": None, "eta_text": "—", "eta_clock": ""}
    hours = rem_pct / burn_per_hour
    mins = max(1, int(round(hours * 60)))
    clock = (dt.datetime.now() + dt.timedelta(minutes=mins)).strftime("%H:%M")
    if day_mode and hours >= 24.0:
        days = round(hours / 24.0, 1)
        label = f"{int(days)}d" if days >= 2 else f"{days}d"
        return {"eta_min": mins, "eta_text": f"~{label}", "eta_clock": clock}
    if not day_mode and hours >= max_hours:
        return {"eta_min": mins, "eta_text": f"{int(max_hours)}h+", "eta_clock": clock}
    if mins < 120:
        return {"eta_min": mins, "eta_text": f"{mins}분", "eta_clock": clock}
    h, m = divmod(mins, 60)
    return {"eta_min": mins, "eta_text": f"{h}h {m:02d}m" if m else f"{h}h", "eta_clock": clock}


def assess_reset_risk(
    used_pct: float,
    burn_per_hour: float,
    reset_sec: float | None,
    fallback_window_hours: float,
) -> tuple[str, int]:
    """Classify risk ('danger' | 'warn' | 'safe') based on whether current burn rate
    will exhaust quota BEFORE the window resets, plus projected % at reset."""
    if used_pct >= 100.0:
        return "danger", 100
    hours_left = (
        max(0.0, reset_sec / 3600.0)
        if isinstance(reset_sec, (int, float))
        else fallback_window_hours
    )
    if burn_per_hour <= 0.05:
        proj = min(100, round(used_pct))
        return ("warn" if used_pct >= 90.0 else "safe"), proj

    projected = used_pct + burn_per_hour * hours_left
    proj_int = min(999, round(projected))
    if projected >= 100.0:
        return "danger", proj_int
    if projected >= 80.0 or used_pct >= 90.0:
        return "warn", proj_int
    return "safe", proj_int


def scan_claude(now: float) -> dict:
    projects_dir = HOME / ".claude" / "projects"
    cutoff_7d = now - 7 * 86400
    cutoff_24h = now - 86400
    cutoff_5h = now - 5 * 3600
    cutoff_1h = now - 3600
    local_midnight = dt.datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()

    usd_7d = 0.0
    usd_24h = 0.0
    usd_5h = 0.0
    usd_1h = 0.0
    usd_today = 0.0
    turns_5h = 0
    oldest_5h_ts: float | None = None
    oldest_7d_ts: float | None = None
    latest_ctx_ts = 0.0
    latest_ctx_tokens = 0
    latest_model = ""
    seen_req_ids: set[str] = set()
    config = read_json_dict(HOME / ".claude.json")
    prices = load_pricing(config)

    if projects_dir.exists():
        files = []
        for root, _, names in os.walk(projects_dir):
            for name in names:
                if not name.endswith(".jsonl"):
                    continue
                p = os.path.join(root, name)
                try:
                    mtime = os.path.getmtime(p)
                    if mtime >= cutoff_7d:
                        files.append((mtime, p))
                except OSError:
                    continue

        files.sort(reverse=True)
        for _, fpath in files:
            try:
                with open(fpath, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        if '"usage"' not in line:
                            continue
                        try:
                            obj = json.loads(line)
                        except Exception:
                            continue
                        msg = obj.get("message")
                        if not isinstance(msg, dict):
                            continue
                        usage = msg.get("usage")
                        if not isinstance(usage, dict):
                            continue
                        ts = parse_iso_ts(obj.get("timestamp"))
                        if ts is None or ts < cutoff_7d:
                            continue

                        req_id = obj.get("requestId") or msg.get("id")
                        if req_id:
                            if req_id in seen_req_ids:
                                continue
                            seen_req_ids.add(req_id)

                        model = msg.get("model") or ""
                        cost = usage_cost(model, usage, prices)

                        usd_7d += cost
                        if oldest_7d_ts is None or ts < oldest_7d_ts:
                            oldest_7d_ts = ts
                        if ts >= cutoff_24h:
                            usd_24h += cost
                        if ts >= local_midnight:
                            usd_today += cost
                        if ts >= cutoff_5h:
                            usd_5h += cost
                            turns_5h += 1
                            if oldest_5h_ts is None or ts < oldest_5h_ts:
                                oldest_5h_ts = ts
                        if ts >= cutoff_1h:
                            usd_1h += cost

                        ctx_tokens = sum(
                            int(usage.get(k) or 0)
                            for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
                        )
                        # A subagent has its own context: show the main conversation's
                        if ctx_tokens > 0 and ts >= latest_ctx_ts and not obj.get("isSidechain"):
                            latest_ctx_ts = ts
                            latest_ctx_tokens = ctx_tokens
                            latest_model = model
            except OSError:
                continue

    status = read_json_dict(STATUS_CACHE_PATH)
    h5_official = official_limit(status, "five_hour", now)
    d7_official = official_limit(status, "seven_day", now)
    h5_used = h5_official[0] if h5_official else (usd_5h / CLAUDE_5H_USD_BUDGET) * 100.0
    d7_used = d7_official[0] if d7_official else (usd_7d / CLAUDE_7D_USD_BUDGET) * 100.0
    # An official percentage also tells what 100% costs, which makes the burn rate follow it
    h5_budget = usd_5h / (h5_used / 100.0) if h5_used >= 1 and usd_5h > 0 else CLAUDE_5H_USD_BUDGET
    d7_budget = usd_7d / (d7_used / 100.0) if d7_used >= 1 and usd_7d > 0 else CLAUDE_7D_USD_BUDGET
    h5_pct = min(100, round(h5_used))
    d7_pct = min(100, round(d7_used))
    h5_burn_float = ((usd_1h if usd_1h > 0.01 else usd_5h / 5.0) / h5_budget) * 100.0
    h5_burn_h = min(99, round(h5_burn_float))
    daily_usd = usd_today if usd_today >= 0.05 else (usd_7d / 7.0)
    d7_burn_day_float = (daily_usd / d7_budget) * 100.0
    d7_burn_d = min(99, round(d7_burn_day_float))
    usd_per_h = usd_1h if usd_1h > 0.01 else (usd_5h / 5.0)

    source = "official" if h5_official or d7_official else "local"
    estimated = [name for name, limit in (("5h", h5_official), ("7d", d7_official)) if not limit]
    h5_reset_ts = h5_official[1] if h5_official else (oldest_5h_ts + 5 * 3600 if oldest_5h_ts else None)
    d7_reset_ts = d7_official[1] if d7_official else (oldest_7d_ts + 7 * 86400 if oldest_7d_ts else None)

    h5_reset_sec = max(0.0, h5_reset_ts - now) if h5_reset_ts else None
    d7_reset_sec = max(0.0, d7_reset_ts - now) if d7_reset_ts else None
    h5_reset_text = format_countdown(h5_reset_sec, day_mode=False) if h5_reset_sec is not None else ""
    d7_reset_text = format_countdown(d7_reset_sec, day_mode=True) if d7_reset_sec is not None else ""
    h5_reset_clock = format_clock_local(h5_reset_ts)
    d7_reset_clock = format_clock_local(d7_reset_ts)

    h5_eta = format_eta(100.0 - h5_pct, h5_burn_float, max_hours=24.0, day_mode=False)
    d7_eta = format_eta(100.0 - d7_pct, d7_burn_day_float / 24.0, max_hours=168.0, day_mode=True)
    h5_risk, h5_proj = assess_reset_risk(h5_pct, h5_burn_float, h5_reset_sec, 5.0)
    d7_risk, d7_proj = assess_reset_risk(d7_pct, d7_burn_day_float / 24.0, d7_reset_sec, 168.0)

    windows = status.get("windows")
    ctx_win = context_window_for(latest_model, latest_ctx_tokens, windows if isinstance(windows, dict) else {})
    ctx_pct = min(100, round((latest_ctx_tokens / ctx_win) * 100)) if latest_ctx_tokens > 0 else 0

    return {
        "name": "Claude Code",
        "tier": plan_name(config),
        "source": source,
        "estimated": estimated,
        "h5_pct": h5_pct,
        "h5_burn_h": h5_burn_h,
        "h5_risk": h5_risk,
        "h5_proj_pct": h5_proj,
        "h5_eta_min": h5_eta["eta_min"],
        "h5_eta_text": h5_eta["eta_text"],
        "h5_eta_clock": h5_eta["eta_clock"],
        "h5_reset_text": h5_reset_text,
        "h5_reset_clock": h5_reset_clock,
        "d7_pct": d7_pct,
        "d7_burn_d": d7_burn_d,
        "d7_risk": d7_risk,
        "d7_proj_pct": d7_proj,
        "d7_eta_min": d7_eta["eta_min"],
        "d7_eta_text": d7_eta["eta_text"],
        "d7_eta_clock": d7_eta["eta_clock"],
        "d7_reset_text": d7_reset_text,
        "d7_reset_clock": d7_reset_clock,
        "today_usd": round(usd_today, 2),
        "day_usd": round(usd_24h, 2),
        "usd_per_h": round(usd_per_h, 2),
        "ctx_pct": ctx_pct,
        "ctx_window": ctx_win,
        "turns_5h": turns_5h,
    }


def read_agy_cache() -> dict | None:
    return read_json_dict(AGY_CACHE_PATH) or None


def parse_agy_usage_json(raw: dict) -> dict | None:
    cmd = raw.get("command")
    if not isinstance(cmd, dict):
        return None
    data = cmd.get("data")
    if not isinstance(data, dict):
        return None
    groups = data.get("groups")
    if not isinstance(groups, list):
        return None

    parsed_groups = []
    gemini_5h = None
    gemini_7d = None

    for grp in groups:
        if not isinstance(grp, dict):
            continue
        gname = str(grp.get("name") or "")
        buckets = []
        for b in grp.get("buckets") or []:
            if not isinstance(b, dict):
                continue
            rem = b.get("remaining_fraction")
            if not isinstance(rem, (int, float)):
                continue
            rem_f = max(0.0, min(1.0, float(rem)))
            used_pct = max(0.0, min(100.0, (1.0 - rem_f) * 100.0))
            bid = str(b.get("id") or "")
            win = str(b.get("window") or "")
            rt = str(b.get("reset_time") or "")
            entry = {
                "id": bid,
                "name": str(b.get("name") or ""),
                "window": win,
                "remaining_fraction": rem_f,
                "used_pct": used_pct,
                "reset_time": rt,
                "reset_ts": parse_iso_ts(rt),
                "description": str(b.get("description") or ""),
            }
            buckets.append(entry)
            if bid == "gemini-5h" or ("gemini" in gname.lower() and win == "5h"):
                gemini_5h = entry
            elif bid == "gemini-weekly" or ("gemini" in gname.lower() and win == "weekly"):
                gemini_7d = entry
        parsed_groups.append({"name": gname, "buckets": buckets})

    if not gemini_5h and not gemini_7d:
        return None
    return {
        "gemini_5h": gemini_5h,
        "gemini_7d": gemini_7d,
        "groups": parsed_groups,
    }


def refresh_agy_cache_sync(now: float) -> dict | None:
    """Run `agy usage --json` and persist parsed quota + rolling burn-rate samples."""
    try:
        res = subprocess.run(
            ["agy", "usage", "--json"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=AGY_TIMEOUT,
            check=False,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return read_agy_cache()
        raw = json.loads(res.stdout.strip())
    except Exception:
        return read_agy_cache()

    parsed = parse_agy_usage_json(raw)
    if not parsed:
        return read_agy_cache()

    prev = read_agy_cache() or {}
    samples = prev.get("samples") if isinstance(prev.get("samples"), list) else []
    cutoff_7d = now - 7 * 86400
    samples = [s for s in samples if isinstance(s, dict) and isinstance(s.get("ts"), (int, float)) and s["ts"] >= cutoff_7d]

    h5_used = parsed["gemini_5h"]["used_pct"] if parsed.get("gemini_5h") else 0.0
    d7_used = parsed["gemini_7d"]["used_pct"] if parsed.get("gemini_7d") else 0.0
    if not samples or (now - samples[-1]["ts"]) >= 45.0:
        samples.append({"ts": now, "h5": round(h5_used, 3), "d7": round(d7_used, 3)})
    else:
        samples[-1] = {"ts": now, "h5": round(h5_used, 3), "d7": round(d7_used, 3)}
    samples = samples[-400:]

    payload = {
        "fetched_at": now,
        "gemini_5h": parsed["gemini_5h"],
        "gemini_7d": parsed["gemini_7d"],
        "groups": parsed["groups"],
        "samples": samples,
    }
    write_cache(AGY_CACHE_PATH, payload)
    return payload


def trigger_agy_bg_refresh(now: float) -> None:
    try:
        if AGY_LOCK_PATH.exists():
            if now - AGY_LOCK_PATH.stat().st_mtime < 25.0:
                return
        CACHE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        AGY_LOCK_PATH.write_text(str(os.getpid()), encoding="utf-8")
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--refresh-agy-cache"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        pass


def compute_sample_burn(samples: list[dict], key: str, now: float, window_sec: float, unit_sec: float) -> float | None:
    """Compute consumption rate (% per `unit_sec`) from positive quota deltas within `window_sec`."""
    if not samples or len(samples) < 2:
        return None
    recent = [s for s in samples if isinstance(s.get("ts"), (int, float)) and s["ts"] >= now - window_sec]
    if len(recent) < 2:
        return None
    # Walk backwards until quota drops (a reset boundary)
    end = recent[-1]
    start = end
    for s in reversed(recent[:-1]):
        if float(s.get(key, 0.0)) > float(start.get(key, 0.0)) + 2.0:
            break
        start = s
    dt_sec = end["ts"] - start["ts"]
    if dt_sec < 60.0:
        return None
    delta = float(end.get(key, 0.0)) - float(start.get(key, 0.0))
    if delta < 0:
        return None
    return (delta / dt_sec) * unit_sec


def scan_gemini_local_steps(now: float) -> tuple[int, int, int, int]:
    cutoff_7d = now - 7 * 86400
    cutoff_24h = now - 86400
    cutoff_5h = now - 5 * 3600
    cutoff_1h = now - 3600
    e_7d = 0
    e_24h = 0
    e_5h = 0
    e_1h = 0

    hist = HOME / ".gemini" / "antigravity-cli" / "history.jsonl"
    if hist.exists():
        try:
            with open(hist, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    ts = obj.get("timestamp") or obj.get("ts")
                    if isinstance(ts, (int, float)):
                        if ts > 1e12:
                            ts /= 1000.0
                    else:
                        ts = parse_iso_ts(ts)
                    if ts and ts >= cutoff_7d:
                        e_7d += 1
                        if ts >= cutoff_24h:
                            e_24h += 1
                        if ts >= cutoff_5h:
                            e_5h += 1
                        if ts >= cutoff_1h:
                            e_1h += 1
        except OSError:
            pass

    brain_root = HOME / ".gemini" / "antigravity-cli" / "brain"
    if brain_root.exists():
        for conv in glob.glob(str(brain_root / "*" / ".system_generated" / "steps" / "*")):
            try:
                mt = os.path.getmtime(conv)
                if mt >= cutoff_7d:
                    e_7d += 1
                    if mt >= cutoff_24h:
                        e_24h += 1
                    if mt >= cutoff_5h:
                        e_5h += 1
                    if mt >= cutoff_1h:
                        e_1h += 1
            except OSError:
                continue

    return e_1h, e_5h, e_24h, e_7d


def drop_reset_windows(cached: dict, now: float) -> tuple[dict, bool]:
    """(cache without the windows that have reset since it was saved, whether a Gemini one had)."""
    def is_current(window: object) -> bool:
        reset = window.get("reset_ts") if isinstance(window, dict) else None
        return not isinstance(reset, (int, float)) or reset > now

    expired = [k for k in ("gemini_5h", "gemini_7d") if not is_current(cached.get(k))]
    # /usage lists the groups; without a Gemini window it shows the 5h and 7d estimates instead
    groups = [] if expired else [
        {**g, "buckets": [b for b in g.get("buckets") or [] if is_current(b)]} for g in cached.get("groups") or []
    ]
    return {**cached, **dict.fromkeys(expired), "groups": groups}, bool(expired)


def scan_gemini(now: float, force_agy: bool = False) -> dict:
    e_1h, e_5h, e_24h, e_7d = scan_gemini_local_steps(now)

    cached = read_agy_cache()
    if force_agy:
        cached = refresh_agy_cache_sync(now)
    age = now - float((cached or {}).get("fetched_at") or 0.0)
    has_expired = False
    if cached:
        cached, has_expired = drop_reset_windows(cached, now)
    if not force_agy and (age > AGY_CACHE_TTL or has_expired):
        trigger_agy_bg_refresh(now)

    source = "local"
    estimated = [
        name
        for name, key in (("5h", "gemini_5h"), ("7d", "gemini_7d"))
        if age > AGY_STALE_AFTER or not isinstance((cached or {}).get(key), dict)
    ]
    h5_pct = min(100, round((e_5h / GEMINI_5H_STEPS_BUDGET) * 100))
    d7_pct = min(100, round((e_7d / GEMINI_7D_STEPS_BUDGET) * 100))
    h5_reset_ts: float | None = None
    d7_reset_ts: float | None = None
    groups: list[dict] = []

    h5_burn_float = (
        (e_1h / GEMINI_5H_STEPS_BUDGET) * 100.0
        if e_1h > 0
        else ((e_5h / 5.0) / GEMINI_5H_STEPS_BUDGET) * 100.0
    )
    d7_burn_day_float = (
        (e_24h / GEMINI_7D_STEPS_BUDGET) * 100.0
        if e_24h > 0
        else ((e_7d / 7.0) / GEMINI_7D_STEPS_BUDGET) * 100.0
    )

    if cached:
        g5 = cached.get("gemini_5h")
        g7 = cached.get("gemini_7d")
        groups = cached.get("groups") or []
        samples = cached.get("samples") or []
        if isinstance(g5, dict):
            h5_pct = min(100, max(0, round(float(g5.get("used_pct") or 0.0))))
            h5_reset_ts = g5.get("reset_ts")
            source = "agy"
            sb5 = compute_sample_burn(samples, "h5", now, 5400.0, 3600.0)
            if sb5 is not None:
                h5_burn_float = sb5
        if isinstance(g7, dict):
            d7_pct = min(100, max(0, round(float(g7.get("used_pct") or 0.0))))
            d7_reset_ts = g7.get("reset_ts")
            source = "agy"
            sb7 = compute_sample_burn(samples, "d7", now, 86400.0, 86400.0)
            if sb7 is not None:
                d7_burn_day_float = sb7

    h5_burn_h = min(99, round(h5_burn_float))
    d7_burn_d = min(99, round(d7_burn_day_float))

    h5_eta = format_eta(100.0 - h5_pct, h5_burn_float, max_hours=24.0, day_mode=False)
    d7_eta = format_eta(100.0 - d7_pct, d7_burn_day_float / 24.0, max_hours=168.0, day_mode=True)

    h5_reset_sec = (h5_reset_ts - now) if isinstance(h5_reset_ts, (int, float)) else None
    d7_reset_sec = (d7_reset_ts - now) if isinstance(d7_reset_ts, (int, float)) else None
    h5_reset_text = format_countdown(h5_reset_sec, day_mode=False)
    d7_reset_text = format_countdown(d7_reset_sec, day_mode=True)
    h5_reset_clock = format_clock_local(h5_reset_ts)
    d7_reset_clock = format_clock_local(d7_reset_ts)

    h5_risk, h5_proj = assess_reset_risk(h5_pct, h5_burn_float, h5_reset_sec, 5.0)
    d7_risk, d7_proj = assess_reset_risk(d7_pct, d7_burn_day_float / 24.0, d7_reset_sec, 168.0)

    # Prefer depletion ETA if it will run out BEFORE reset; otherwise show clean reset countdown `↻ ...`
    h5_right = h5_eta["eta_text"]
    h5_right_min = h5_eta["eta_min"]
    if h5_reset_text and h5_risk != "danger":
        h5_right = f"↻{h5_reset_text}"
        h5_right_min = None

    d7_right = d7_eta["eta_text"]
    d7_right_min = d7_eta["eta_min"]
    if d7_reset_text and d7_risk != "danger":
        d7_right = f"↻{d7_reset_text}"
        d7_right_min = None

    return {
        "name": "Gemini · Agy",
        "tier": "",  # agy usage doesn't report the plan
        "source": source,
        "estimated": estimated,
        "h5_pct": h5_pct,
        "h5_burn_h": h5_burn_h,
        "h5_risk": h5_risk,
        "h5_proj_pct": h5_proj,
        "h5_eta_min": h5_right_min,
        "h5_eta_text": h5_right,
        "h5_eta_clock": h5_eta["eta_clock"],
        "h5_reset_text": h5_reset_text,
        "h5_reset_clock": h5_reset_clock,
        "d7_pct": d7_pct,
        "d7_burn_d": d7_burn_d,
        "d7_risk": d7_risk,
        "d7_proj_pct": d7_proj,
        "d7_eta_min": d7_right_min,
        "d7_eta_text": d7_right,
        "d7_eta_clock": d7_eta["eta_clock"],
        "d7_reset_text": d7_reset_text,
        "d7_reset_clock": d7_reset_clock,
        # Backwards-compat fields
        "day_pct": h5_pct,
        "burn_h": h5_burn_h,
        "events_24h": e_24h,
        "groups": groups,
    }


def render_bar(pct: int, width: int = 12) -> str:
    pct = max(0, min(100, pct))
    filled = round((pct / 100.0) * width)
    return "█" * filled + "░" * (width - filled)


def format_markdown(out: dict, program: str = "") -> str:
    c = out["claude"]
    g = out["gemini"]
    p = (program or "").lower()
    now = time.time()

    lines: list[str] = []

    def add_agy() -> None:
        note = f" ({'·'.join(g['estimated'])} 추정)" if g["estimated"] else ""
        lines.append(f"**Gemini · Antigravity{note}**")
        groups = g.get("groups") or []
        if groups:
            for grp in groups:
                gname = grp.get("name") or "Models"
                for b in grp.get("buckets") or []:
                    used = min(100, max(0, round(float(b.get("used_pct") or 0.0))))
                    rem = 100 - used
                    win = "5h" if b.get("window") == "5h" else "7d" if b.get("window") == "weekly" else b.get("window")
                    rt_ts = b.get("reset_ts")
                    reset_part = ""
                    if isinstance(rt_ts, (int, float)):
                        cd = format_countdown(rt_ts - now, day_mode=(win == "7d"))
                        clk = format_clock_local(rt_ts)
                        reset_part = f" · 리셋 `{clk}` ({cd} 후)"
                    lines.append(f"- **{gname} · {win}**: `{render_bar(used)}` **{used}% 사용** ({rem}% 남음){reset_part}")
        else:
            lines.append(f"- **5h 한도**: `{render_bar(g['h5_pct'])}` **{g['h5_pct']}% 사용** (-{g['h5_burn_h']}%/h)")
            lines.append(f"- **7d 한도**: `{render_bar(g['d7_pct'])}` **{g['d7_pct']}% 사용** (-{g['d7_burn_d']}%/d)")

    def add_claude() -> None:
        src_note = f"{'·'.join(c['estimated'])} 추정" if c["estimated"] else "공식 수치"
        lines.append(f"**Claude Code ({' · '.join(filter(None, (c.get('tier'), src_note)))})**")
        lines.append(
            f"- **5h 한도**: `{render_bar(c['h5_pct'])}` **{c['h5_pct']}% 사용** ({100 - c['h5_pct']}% 남음) · `-{c['h5_burn_h']}%/h` · 예상 소진 `{c['h5_eta_text']}`"
        )
        lines.append(
            f"- **7d 한도**: `{render_bar(c['d7_pct'])}` **{c['d7_pct']}% 사용** ({100 - c['d7_pct']}% 남음) · `-{c['d7_burn_d']}%/d` · 예상 소진 `{c['d7_eta_text']}`"
        )
        lines.append(
            f"- **비용 · 컨텍스트**: `${c['usd_per_h']:.2f}/h` · 오늘 `${c['today_usd']:.2f}` · 최근 컨텍스트 `{c['ctx_pct']}%` / {c['ctx_window'] // 1000}k"
        )

    if "antigravity" in p or p == "agy":
        add_agy()
        lines.append("")
        add_claude()
    elif "claude" in p:
        add_claude()
        lines.append("")
        add_agy()
    else:
        add_claude()
        lines.append("")
        add_agy()

    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force-agy", action="store_true")
    ap.add_argument("--refresh-agy-cache", action="store_true")
    ap.add_argument("--save-statusline", action="store_true")
    ap.add_argument("--markdown", action="store_true")
    ap.add_argument("--program", default="")
    args = ap.parse_args()

    if args.save_statusline:
        raw = sys.stdin.read()
        sys.stdout.write(raw)
        save_statusline(raw)
        return

    now = time.time()
    if args.refresh_agy_cache:
        refresh_agy_cache_sync(now)
        try:
            AGY_LOCK_PATH.unlink(missing_ok=True)
        except OSError:
            pass
        return

    out = {
        "updated_at": int(now),
        "claude": scan_claude(now),
        "gemini": scan_gemini(now, force_agy=args.force_agy),
    }
    if args.markdown:
        print(format_markdown(out, args.program))
    else:
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
