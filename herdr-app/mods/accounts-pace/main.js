import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, setShared, theme, window } from "herdr";

const AMBER = "#e5a54b";
const ROSE = "#e05d6f";
const SAGE = "#8ec49e";
const CLAUDE_CORAL = "#d97757";
const GEMINI_BLUE = "#8ab4f8";
const BAR_SILVER = "#c0c8d6";
const TRACK_BG = "#ffffff16";

function paceColor(risk, t) {
  if (risk === "danger") return ROSE;
  if (risk === "warn") return AMBER;
  return t.foreground;
}

function barColor(risk) {
  if (risk === "danger") return ROSE;
  if (risk === "warn") return AMBER;
  return BAR_SILVER;
}

function ctxColor(pct, t) {
  if (pct >= 75) return ROSE;
  if (pct >= 40) return AMBER;
  return t.muted;
}

function etaColor(risk, etaMin, t) {
  if (risk === "danger") return ROSE;
  if (risk === "warn" && typeof etaMin === "number") return AMBER;
  return t.dim;
}

// Plan name, marked when the percentages are estimates rather than the provider's own
function tierLabel(account) {
  const estimated = account.estimated ?? (account.source === "local" ? ["5h", "7d"] : []);
  return [account.tier, estimated.length > 0 && `${estimated.join("·")} 추정`].filter(Boolean).join(" · ");
}

const DEFAULT_DATA = {
  claude: {
    name: "Claude Code",
    tier: "",
    source: "local",
    h5_pct: 0,
    h5_burn_h: 0,
    d7_pct: 0,
    d7_burn_d: 0,
    today_usd: 0,
    day_usd: 0,
    usd_per_h: 0,
    ctx_pct: 0,
  },
  gemini: {
    name: "Gemini · Agy",
    tier: "",
    source: "local",
    h5_pct: 0,
    h5_burn_h: 0,
    h5_eta_text: "—",
    h5_eta_min: null,
    h5_reset_text: "",
    h5_reset_clock: "",
    d7_pct: 0,
    d7_burn_d: 0,
    d7_eta_text: "—",
    d7_eta_min: null,
    d7_reset_text: "",
    d7_reset_clock: "",
  },
};

export default class AccountsPace extends View {
  init(_props, cx) {
    this.data = DEFAULT_DATA;
    this.loading = false;
    this.autoPoll = true;
    this.error = null;
    this.barWidth = 122;
    if (checking()) return;
    this.refresh(cx);
    this.startPolling(cx);
  }

  startPolling(cx) {
    if (this.timer || !this.autoPoll) return;
    this.timer = cx.timer.every(30000, (cx) => {
      if (!this.autoPoll || window()?.visible === false) {
        this.timer?.cancel();
        this.timer = null;
        return;
      }
      this.refresh(cx);
    });
  }

  toggleAuto(cx) {
    this.autoPoll = !this.autoPoll;
    if (this.autoPoll) {
      this.startPolling(cx);
      this.refresh(cx);
    } else {
      this.timer?.cancel();
      this.timer = null;
    }
    cx.notify();
  }

  publishPace(data) {
    const cBurn = Number(data?.claude?.h5_burn_h || 0);
    const gBurn = Number(data?.gemini?.h5_burn_h ?? data?.gemini?.burn_h ?? 0);
    const topBurn = Math.max(cBurn, gBurn);
    const topPct = Math.max(
      Number(data?.claude?.h5_pct || 0),
      Number(data?.gemini?.h5_pct ?? data?.gemini?.day_pct ?? 0)
    );
    setShared("accounts.pace", {
      burn: topBurn,
      pct: topPct,
      text: `-${topBurn}%/h`,
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/accounts-pace/usage.py`;
        const res = await exec("python3", [script], { timeout: 14000 });
        if (res.code === 0 && res.stdout.trim()) {
          this.data = JSON.parse(res.stdout.trim());
          this.error = null;
          this.publishPace(this.data);
        } else {
          this.error = res.stderr?.trim() || "usage.py failed";
        }
      } catch (e) {
        this.error = String(e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  meterRow(t, key, label, pct, burnText, risk, projPct, etaText, etaMin, etaClock, resetText = "", resetClock = "") {
    const clamped = Math.max(0, Math.min(100, pct));
    const remPct = Math.max(0, 100 - clamped);
    const fillPx = Math.max(clamped > 0 ? 5 : 0, Math.round((this.barWidth * clamped) / 100));
    const effRisk = risk || "safe";
    const bColor = barColor(effRisk);
    const pColor = paceColor(effRisk, t);
    const eColor = etaColor(effRisk, etaMin, t);
    const parts = [`사용 ${clamped}% · 남음 ${remPct}%`];
    if (effRisk === "danger") {
      if (etaMin === 0 || clamped >= 100) {
        parts.push("한도 소진됨");
      } else if (typeof etaMin === "number") {
        parts.push(`현재 속도(${burnText}) 기준 리셋 전 소진 예상 (약 ${etaMin}분 후${etaClock ? ` ${etaClock}` : ""})`);
      } else {
        parts.push(`현재 속도(${burnText}) 기준 리셋 전 소진 예상`);
      }
    } else if (effRisk === "warn") {
      parts.push(
        typeof projPct === "number"
          ? `현재 속도 유지 시 리셋 시점 약 ${Math.min(99, projPct)}% 도달 예상 (주의)`
          : "리셋 전 한도 근접 예상 (주의)"
      );
    } else if (typeof projPct === "number") {
      parts.push(`현재 속도 유지 시 리셋 시점 약 ${projPct}% 예상 (여유)`);
    }
    if (resetText) {
      parts.push(`리셋 ${resetClock ? `${resetClock} ` : ""}(${resetText} 후)`);
    }
    const tip = parts.join(" · ");

    return h_flex()
      .id(`acct-row-${key}`)
      .h(20)
      .w_full()
      .items_center()
      .gap(6)
      .tooltip(tip)
      .child(
        div()
          .w(22)
          .flex_none()
          .text_size(11)
          .text_color(t.dim)
          .child(label)
      )
      .child(
        div()
          .id(`acct-track-${key}`)
          .flex_1()
          .min_w(42)
          .h(4)
          .rounded(2)
          .bg(TRACK_BG)
          .overflow_hidden()
          .on_size_change((size) => {
            if (size.width > 20) this.barWidth = size.width;
          })
          .child(
            div()
              .id(`acct-bar-${key}`)
              .h(4)
              .w(fillPx)
              .rounded(2)
              .bg(bColor)
              .transition("width", { duration: 380, easing: "ease-out" })
          )
      )
      .child(
        div()
          .w(46)
          .flex_none()
          .text_right()
          .text_size(11)
          .font_semibold()
          .text_color(pColor)
          .child(burnText)
      )
      .child(
        div()
          .w(26)
          .flex_none()
          .text_right()
          .text_size(10.5)
          .text_color(t.muted)
          .child(`${clamped}%`)
      )
      .child(
        div()
          .w(52)
          .flex_none()
          .text_right()
          .text_size(10.5)
          .font_medium()
          .text_color(eColor)
          .child(etaText || "—")
      );
  }

  providerHeader(t, iconPath, iconColor, name, tier) {
    return h_flex()
      .w_full()
      .items_center()
      .justify_between()
      .child(
        h_flex()
          .items_center()
          .gap(7)
          .child(svg(iconPath).size(13).flex_none().text_color(iconColor))
          .child(div().text_size(12).font_medium().text_color(t.foreground).child(name))
      )
      .child(div().text_size(10.5).text_color(t.dim).child(tier));
  }

  render(cx) {
    if (!checking() && this.autoPoll && !this.timer && window()?.visible !== false) {
      this.startPolling(cx);
    }
    const t = theme();
    const c = this.data?.claude ?? DEFAULT_DATA.claude;
    const g = this.data?.gemini ?? DEFAULT_DATA.gemini;

    const usdPerH = Number(c.usd_per_h || 0).toFixed(2);
    const hasToday = Number(c.today_usd || 0) >= 0.01;
    const dayLabel = hasToday ? "Today" : "24h";
    const dayUsd = Number(hasToday ? c.today_usd : (c.day_usd || 0)).toFixed(2);
    const ctxPct = Number(c.ctx_pct || 0);

    return v_flex()
      .id("accounts-pace-root")
      .size_full()
      .px(14)
      .py(12)
      .gap(10)
      .text_color(t.foreground)
      // Header row (clean Accounts title + Auto switch)
      .child(
        h_flex()
          .w_full()
          .items_center()
          .justify_between()
          .child(
            div()
              .text_size(12.5)
              .font_semibold()
              .text_color(t.foreground)
              .child("Accounts")
          )
          .when(Boolean(this.error), (el) =>
            el.child(
              div()
                .id("accounts-error")
                .text_size(10.5)
                .text_color(ROSE)
                .tooltip(String(this.error).slice(-300))
                .child("갱신 실패")
            )
          )
          .child(
            h_flex()
              .items_center()
              .gap(7)
              .child(
                h_flex()
                  .id("accounts-auto-toggle")
                  .items_center()
                  .gap(5)
                  .cursor_pointer()
                  .tooltip(this.autoPoll ? "Auto-refresh every 30s (click to pause)" : "Auto-refresh paused (click to enable)")
                  .on_click((_e, cx) => this.toggleAuto(cx))
                  .child(
                    h_flex()
                      .w(24)
                      .h(13)
                      .px(2)
                      .rounded(7)
                      .items_center()
                      .when(this.autoPoll, (el) => el.justify_end().bg("#ffffff22"))
                      .when(!this.autoPoll, (el) => el.justify_start().bg("#ffffff10"))
                      .child(
                        div()
                          .size(9)
                          .rounded(5)
                          .bg(this.autoPoll ? SAGE : t.dim)
                      )
                  )
                  .child(
                    div()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child("Auto")
                  )
              )
              .child(
                h_flex()
                  .id("accounts-refresh")
                  .size(20)
                  .items_center()
                  .justify_center()
                  .rounded(5)
                  .cursor_pointer()
                  .text_color(t.dim)
                  .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
                  .tooltip("Refresh usage now")
                  .on_click((_e, cx) => this.refresh(cx))
                  .child(
                    this.loading
                      ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.muted).spin(900)
                      : div().text_size(12).child("↻")
                  )
              )
          )
      )
      // Claude Code section (flat, borderless, warm coral icon)
      .child(
        v_flex()
          .w_full()
          .gap(4)
          .child(this.providerHeader(t, "icons/claude.svg", CLAUDE_CORAL, c.name, tierLabel(c)))
          .child(
            this.meterRow(
              t,
              "c5h",
              "5h",
              c.h5_pct,
              `-${c.h5_burn_h}%/h`,
              c.h5_risk,
              c.h5_proj_pct,
              c.h5_eta_text,
              c.h5_eta_min,
              c.h5_eta_clock,
              c.h5_reset_text,
              c.h5_reset_clock
            )
          )
          .child(
            this.meterRow(
              t,
              "c7d",
              "7d",
              c.d7_pct,
              `-${c.d7_burn_d}%/d`,
              c.d7_risk,
              c.d7_proj_pct,
              c.d7_eta_text,
              c.d7_eta_min,
              c.d7_eta_clock,
              c.d7_reset_text,
              c.d7_reset_clock
            )
          )
      )
      // Gemini / Agy section (flat, borderless, soft periwinkle icon — 5h & 7d quotas)
      .child(
        v_flex()
          .w_full()
          .gap(4)
          .child(this.providerHeader(t, "icons/gemini.svg", GEMINI_BLUE, g.name, tierLabel(g)))
          .child(
            this.meterRow(
              t,
              "g5h",
              "5h",
              g.h5_pct ?? g.day_pct ?? 0,
              `-${g.h5_burn_h ?? g.burn_h ?? 0}%/h`,
              g.h5_risk,
              g.h5_proj_pct,
              g.h5_eta_text,
              g.h5_eta_min,
              g.h5_eta_clock,
              g.h5_reset_text,
              g.h5_reset_clock
            )
          )
          .child(
            this.meterRow(
              t,
              "g7d",
              "7d",
              g.d7_pct ?? 0,
              `-${g.d7_burn_d ?? 0}%/d`,
              g.d7_risk,
              g.d7_proj_pct,
              g.d7_eta_text,
              g.d7_eta_min,
              g.d7_eta_clock,
              g.d7_reset_text,
              g.d7_reset_clock
            )
          )
      )
      // Subtle hairline + session cost & context footer
      .child(
        h_flex()
          .w_full()
          .pt(7)
          .border_t(1)
          .border_color("#ffffff14")
          .items_center()
          .justify_between()
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(`$${usdPerH}/h · ${dayLabel} $${dayUsd}`)
          )
          .child(
            div()
              .text_size(11)
              .font_semibold()
              .text_color(ctxColor(ctxPct, t))
              .child(`ctx ${ctxPct}%`)
          )
      );
  }
}
