"""Run: python3 -B tests/test_usage.py"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "herdr-app/mods/accounts-pace"))
import usage as U  # noqa: E402

NOW = 1_800_000_000.0


class ContextWindow(unittest.TestCase):
    def test_uses_documented_default_per_model(self):
        for model, want in {
            "claude-opus-5-6": 1_000_000,
            "claude-opus-5": 1_000_000,
            "claude-opus-4-7": 1_000_000,
            "claude-opus-4-6": 200_000,
            "claude-opus-4-20250514": 200_000,
            "claude-haiku-5-5": 1_000_000,
            "claude-haiku-4-5-20251001": 200_000,
            "something-else": 200_000,
        }.items():
            self.assertEqual(U.context_window_for(model, 10, {}), want, model)

    def test_prefers_size_reported_by_claude_code(self):
        self.assertEqual(U.context_window_for("claude-opus-5-6", 10, {"claude-opus-5-6": 200_000}), 200_000)

    def test_prompt_over_200k_means_1m_session(self):
        self.assertEqual(U.context_window_for("claude-opus-4-6", 250_000, {}), 1_000_000)


class Pricing(unittest.TestCase):
    def cost(self, model, prices=U.MODEL_PRICING, **usage):
        return round(U.usage_cost(model, usage, prices), 6)

    def test_longest_model_match_wins(self):
        self.assertEqual(self.cost("claude-opus-5-6", input_tokens=1_000_000), 4)
        self.assertEqual(self.cost("claude-opus-5", input_tokens=1_000_000), 5)
        self.assertEqual(self.cost("claude-opus-4-1-20250805", input_tokens=1_000_000), 15)

    def test_one_hour_cache_writes_cost_more(self):
        usage = {"cache_creation_input_tokens": 1_000_000}
        self.assertEqual(self.cost("claude-opus-5-6", **usage), 5)
        self.assertEqual(
            self.cost("claude-opus-5-6", **usage, cache_creation={"ephemeral_1h_input_tokens": 1_000_000}), 8
        )

    def test_fast_mode_and_long_haiku_prompts(self):
        self.assertEqual(self.cost("claude-opus-5-5", input_tokens=1_000_000, speed="fast"), 8)
        self.assertEqual(self.cost("claude-haiku-5-5", input_tokens=100_000), 0.01)
        self.assertEqual(self.cost("claude-haiku-5-5", input_tokens=200_000), 0.1)

    def test_cached_prices_override_and_bad_ones_are_ignored(self):
        good = {"inputTokens": 7, "outputTokens": 9, "promptCacheReadTokens": 1}
        prices = U.load_pricing({"additionalModelCostsCache": {"claude-new-9": good, "claude-opus-5-6": {"inputTokens": "x"}}})
        self.assertEqual(prices["claude-new-9"], (7, 9, 1))
        self.assertEqual(prices["claude-opus-5-6"], U.MODEL_PRICING["claude-opus-5-6"])


class StatusLine(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "cache" / "status.json"
        patch = mock.patch.object(U, "STATUS_CACHE_PATH", self.path)
        patch.start()
        self.addCleanup(patch.stop)

    def save(self, **data):
        U.save_statusline(json.dumps(data))
        return U.read_json_dict(self.path)

    def test_saves_limits_privately_and_keeps_them_when_absent(self):
        limits = {"five_hour": {"used_percentage": 23.5, "resets_at": NOW + 60}}
        self.save(model={"id": "claude-opus-4-6[1m]"}, context_window={"context_window_size": 1_000_000}, rate_limits=limits)
        saved = self.save(model={"id": "claude-haiku-4-5"}, context_window={"context_window_size": 200_000})
        self.assertEqual(saved["windows"], {"claude-opus-4-6": 1_000_000, "claude-haiku-4-5": 200_000})
        self.assertEqual(U.official_limit(saved, "five_hour", NOW), (23.5, NOW + 60))
        self.assertIsNone(U.official_limit(saved, "seven_day", NOW))
        self.assertEqual(self.path.parent.stat().st_mode & 0o777, 0o700)

    def test_one_missing_window_keeps_its_last_value(self):
        self.save(rate_limits={"five_hour": {"used_percentage": 5, "resets_at": NOW + 60}})
        saved = self.save(rate_limits={"seven_day": {"used_percentage": 7, "resets_at": NOW + 90}})
        self.assertEqual(U.official_limit(saved, "five_hour", NOW), (5.0, NOW + 60))
        self.assertEqual(U.official_limit(saved, "seven_day", NOW), (7.0, NOW + 90))

    def test_ignores_window_that_already_reset(self):
        status = {"rate_limits": {"five_hour": {"used_percentage": 90, "resets_at": NOW - 1}}}
        self.assertIsNone(U.official_limit(status, "five_hour", NOW))

    def test_bad_input_writes_nothing(self):
        U.save_statusline("not json")
        self.assertFalse(self.path.exists())


class Scan(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        for name, value in {
            "HOME": self.home,
            "STATUS_CACHE_PATH": self.home / "status.json",
            "AGY_CACHE_PATH": self.home / "agy.json",
        }.items():
            patch = mock.patch.object(U, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def log(self, name, now, tokens, **extra):
        path = self.home / ".claude/projects/p" / f"{name}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        stamp = U.dt.datetime.fromtimestamp(now, U.dt.timezone.utc).isoformat()
        message = {"model": "claude-opus-5-6", "usage": {"input_tokens": tokens}}
        path.write_text(json.dumps({"timestamp": stamp, "requestId": name, "message": message, **extra}))

    def test_counts_every_transcript(self):
        now = U.time.time()
        for i in range(60):
            self.log(f"s{i}", now - 10, 250_000)
        self.assertEqual(U.scan_claude(now)["day_usd"], 60)

    def test_context_ignores_subagents(self):
        now = U.time.time()
        self.log("main", now - 10, 500_000)
        self.log("agent", now - 5, 10_000, isSidechain=True)
        self.assertEqual(U.scan_claude(now)["ctx_pct"], 50)

    def test_first_run_does_not_wait_for_agy(self):
        with mock.patch.object(U, "refresh_agy_cache_sync") as sync, mock.patch.object(U, "trigger_agy_bg_refresh") as bg:
            out = U.scan_gemini(NOW)
        sync.assert_not_called()
        bg.assert_called_once()
        self.assertEqual(out["estimated"], ["5h", "7d"])

    def test_marks_only_the_missing_agy_window(self):
        U.write_cache(U.AGY_CACHE_PATH, {"fetched_at": NOW, "gemini_7d": {"used_pct": 65, "reset_ts": NOW + 60}})
        out = U.scan_gemini(NOW)
        self.assertEqual((out["estimated"], out["d7_pct"]), (["5h"], 65))

    def agy(self, age, h5_reset, d7_reset):
        def limit(window, pct, reset):
            return {"window": window, "used_pct": pct, "reset_ts": reset}

        h5, d7 = limit("5h", 95, h5_reset), limit("weekly", 65, d7_reset)
        U.write_cache(U.AGY_CACHE_PATH, {
            "fetched_at": NOW - age, "gemini_5h": h5, "gemini_7d": d7, "groups": [{"name": "Gemini", "buckets": [h5, d7]}],
        })
        with mock.patch.object(U, "trigger_agy_bg_refresh") as bg:
            return U.scan_gemini(NOW), bg

    def test_drops_an_agy_window_that_already_reset(self):
        out, bg = self.agy(10, NOW - 1, NOW + 60)
        self.assertEqual((out["estimated"], out["h5_pct"], out["h5_reset_text"], out["d7_pct"]), (["5h"], 0, "", 65))
        bg.assert_called_once()
        text = U.format_markdown({"claude": U.scan_claude(NOW), "gemini": out})
        self.assertNotIn("95%", text)
        self.assertIn("65%", text)

    def test_marks_old_agy_numbers_as_estimates(self):
        out, _ = self.agy(3600, NOW + 60, NOW + 60)
        self.assertEqual((out["estimated"], out["h5_pct"]), (["5h", "7d"], 95))

    def test_fresh_agy_numbers_are_official(self):
        out, bg = self.agy(10, NOW + 60, NOW + 60)
        self.assertEqual((out["estimated"], out["h5_pct"]), ([], 95))
        bg.assert_not_called()


class Plan(unittest.TestCase):
    def test_reads_plan_name(self):
        self.assertEqual(U.plan_name({"oauthAccount": {"organizationType": "claude_max"}}), "Max")
        self.assertEqual(U.plan_name({}), "")


if __name__ == "__main__":
    unittest.main()
