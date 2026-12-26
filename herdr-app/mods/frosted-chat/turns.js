import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking } from "herdr";
import { AMBER, CORAL, ROSE, SAGE, fmtElapsed } from "./ui.js";

export function renderTurn(view, turn, idx, t, curTerm) {
  const scopeId = `${curTerm}:${turn.id}`;
  const isOpen = view.expanded.has(scopeId);
  const revealed = view.revealedIds.has(scopeId) || checking();
  const detRevealed = view.revealedIds.has(`det-${scopeId}`) || checking();
  const hasDetails = Boolean(
    (turn.diff && turn.diff.length) ||
      (turn.commands && turn.commands.length) ||
      (turn.tool_items && turn.tool_items.length)
  );
  const durStr = fmtElapsed(turn.duration_sec);

  return v_flex()
    .id(`m1-turn-${scopeId}`)
    .relative()
    .w_full()
    .gap(11)
    .opacity(revealed ? 1 : 0)
    .top(revealed ? 0 : 8)
    .transition("opacity", { duration: 220, easing: "ease-out" })
    .spring("top", { response: 260, damping: 0.88 })
    .when(idx > 0, (el) => el.pt(18).border_t(1).border_color("#ffffff0f"))
    // MIN-1 User prompt
    .child(
      h_flex()
        .w_full()
        .gap(10)
        .items_start()
        .child(
          div()
            .w(12)
            .flex_none()
            .text_size(16)
            .font_bold()
            .text_color(CORAL)
            .child("›")
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .text_size(14)
            .font_weight(500)
            .line_height("21px")
            .text_color(t.foreground)
            .child(turn.user)
        )
    )
    // MIN-1 Single-line quiet collapsible trace + turn duration
    .when(Boolean(turn.trace), (el) =>
      el.child(
        h_flex()
          .id(`m1-trace-${scopeId}`)
          .pl(22)
          .gap(8)
          .items_center()
          .when(hasDetails, (r) =>
            r
              .cursor_pointer()
              .hover((s) => s.text_color(t.muted))
              .on_click((_e, cx) => view.toggleTrace(scopeId, cx))
          )
          .text_size(11.5)
          .text_color(t.dim)
          .child(div().min_w(0).truncate().child(turn.trace))
          .when(Boolean(durStr), (r) => r.child(div().flex_none().text_color(t.dim).child(`· ${durStr}`)))
          .when(hasDetails, (r) => r.child(div().flex_none().child(isOpen ? "▴" : "▾")))
      )
    )
    // Quiet 1-line shell command preview
    .when(Boolean(turn.last_cmd) && !isOpen, (el) =>
      el.child(
        h_flex()
          .pl(22)
          .gap(7)
          .items_center()
          .text_size(11.5)
          .child(div().flex_none().font_semibold().text_color(AMBER).child("$"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(turn.last_cmd))
      )
    )
    // MIN-1 Expanded borderless 2px left-rail command / diff / tool details (smooth reveal)
    .when(isOpen && hasDetails, (el) =>
      el.child(
        h_flex()
          .id(`m1-det-${scopeId}`)
          .relative()
          .pl(22)
          .gap(12)
          .items_stretch()
          .opacity(detRevealed ? 1 : 0)
          .top(detRevealed ? 0 : 5)
          .transition("opacity", { duration: 180, easing: "ease-out" })
          .spring("top", { response: 220, damping: 0.9 })
          .child(div().w(2).flex_none().rounded(1).bg(turn.diff?.length ? SAGE + "88" : AMBER + "77"))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(4)
              .py(2)
              .when(Boolean(turn.commands?.length), (col) =>
                col.children(
                  turn.commands.map((cmd, i) =>
                    h_flex()
                      .id(`m1-cmd-${scopeId}-${i}`)
                      .gap(6)
                      .items_center()
                      .text_size(11.5)
                      .child(div().flex_none().font_semibold().text_color(AMBER).child("$"))
                      .child(div().flex_1().min_w(0).truncate().text_color("#cfd6e2").child(cmd))
                  )
                )
              )
              .when(Boolean(turn.diff?.length), (col) =>
                col.children(
                  turn.diff.map((line, i) =>
                    div()
                      .id(`m1-diff-${scopeId}-${i}`)
                      .text_size(11.5)
                      .line_height("18px")
                      .truncate()
                      .text_color(line.startsWith("+") ? SAGE : line.startsWith("-") ? ROSE : t.muted)
                      .child(line)
                  )
                )
              )
              .when(!turn.diff?.length && !turn.commands?.length && Boolean(turn.tool_items?.length), (col) =>
                col.children(
                  turn.tool_items.map((item, i) =>
                    div()
                      .id(`m1-tool-${scopeId}-${i}`)
                      .text_size(11.5)
                      .line_height("18px")
                      .truncate()
                      .text_color(t.muted)
                      .child(`· ${item}`)
                  )
                )
              )
          )
      )
    )
    // MIN-1 Unboxed generous markdown prose (matched to crisp terminal D2Coding 14px / weight 500 / 21px density)
    .when(Boolean(turn.reply), (el) =>
      el.child(
        div()
          .pl(22)
          .w_full()
          .text_size(14)
          .font_weight(500)
          .line_height("21px")
          .text_color("#dce2ec")
          .child(
            TextView.markdown(`m1-md-${scopeId}`, turn.reply)
              .raw_html(false)
              .selectable(true)
          )
      )
    );
}

export function renderLiveProgress(view, t, lastTurn) {
  const rawAction = (lastTurn?.action || "작업 진행 중").replace(/\.+$/, "");
  const turnElapsed =
    typeof lastTurn?.started_at === "number" ? fmtElapsed(Math.max(0, view.nowSec - lastTurn.started_at)) : "";
  const stepElapsed =
    typeof lastTurn?.action_at === "number" && lastTurn.action_at !== lastTurn.started_at
      ? fmtElapsed(Math.max(0, view.nowSec - lastTurn.action_at))
      : "";
  const steps = lastTurn?.steps ?? [];
  const doneSteps = steps.filter((s) => s.status === "done").length;
  const activeStep = steps.find((s) => s.status === "in_progress");

  return v_flex()
    .id("m1-live-progress")
    .pl(22)
    .pt(6)
    .gap(6)
    // Main live task + breathing opacity + native animated dots + ticking elapsed time (no left-right bar)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(AMBER).spin(900))
        .child(
          h_flex()
            .min_w(0)
            .items_center()
            .loop("opacity", { from: 0.68, to: 1, period: 1600, easing: "ease-in-out" })
            .child(div().min_w(0).truncate().text_size(12.5).font_weight(500).text_color("#e5e7eb").child(rawAction))
            .child(
              div()
                .w(20)
                .flex_none()
                .text_size(12.5)
                .text_color(AMBER)
                .frames(["", ".", "..", "..."], 380)
            )
        )
        .when(Boolean(stepElapsed), (el) =>
          el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`(${stepElapsed})`))
        )
        .child(div().flex_1())
        .when(Boolean(turnElapsed), (el) =>
          el.child(div().flex_none().text_size(12).font_weight(500).text_color(AMBER).child(turnElapsed))
        )
    )
    .when(steps.length > 0, (el) =>
      el.child(
        h_flex()
          .pl(20)
          .gap(8)
          .items_center()
          .text_size(11.5)
          .child(div().flex_none().text_color(SAGE).child(`${doneSteps}/${steps.length} steps`))
          .when(Boolean(activeStep), (row) =>
            row
              .child(div().text_color(t.dim).child("·"))
              .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(activeStep.title))
          )
      )
    );
}
