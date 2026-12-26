import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, run } from "herdr";
import { AMBER, ROSE } from "./ui.js";
import { takesOwnWords } from "./questions.js";

const PERMISSION_PROMPT = "permission prompt";

export function renderOption(view, t, question, qIdx, optIdx, on, canPick) {
  const option = question.questions[qIdx].options[optIdx];
  return h_flex()
    .id(`m1-opt-${question.id}-${qIdx}-${optIdx}`)
    .px(9)
    .py(6)
    .gap(9)
    .items_start()
    .rounded(7)
    .border_1()
    .border_color(on ? AMBER + "99" : "#ffffff14")
    .bg(on ? AMBER + "1f" : "#ffffff08")
    .when(canPick, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg("#ffffff16"))
        .on_click((_e, cx) => view.pick(question, qIdx, optIdx, cx))
    )
    .child(
      div()
        .w(14)
        .flex_none()
        .text_size(12)
        .line_height("18px")
        .text_color(on ? AMBER : t.dim)
        .child(on ? "✓" : String(optIdx + 1))
    )
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .child(div().text_size(12.5).line_height("18px").text_color(t.foreground).child(option.label))
        .when(Boolean(option.desc), (el) =>
          el.child(div().text_size(11.5).line_height("17px").text_color(t.muted).child(option.desc))
        )
    );
}

export function renderQuestion(view, t, question) {
  const picks = view.picksFor(question);
  const busy = view.answeringId === question.id;
  const canPick = question.answerable && !busy;
  const oneClick = takesOwnWords(question);
  const ready = canPick && !oneClick && picks.every((mine) => mine.length > 0);
  const hint = busy
    ? "답변 보내는 중..."
    : !question.answerable
      ? "이 질문은 PTY에서 답해 주세요"
      : oneClick
        ? "선택하거나 아래 입력창에 직접 답을 써 주세요"
        : "모두 고른 뒤 보내 주세요";
  const textButton = (id, label, action) =>
    div()
      .id(id)
      .px(6)
      .py(4)
      .text_size(11.5)
      .text_color(t.muted)
      .hover((s) => s.text_color(t.foreground))
      .cursor_pointer()
      .on_click(action)
      .child(label);

  return v_flex()
    .id(`m1-question-${question.id}`)
    .ml(22)
    .p(12)
    .gap(12)
    .rounded(10)
    .bg("#171a23d9")
    .border_1()
    .border_color(AMBER + "55")
    .opacity(busy ? 0.6 : 1)
    .children(
      question.questions.map((q, qIdx) =>
        v_flex()
          .gap(5)
          .child(
            div()
              .text_size(13)
              .line_height("20px")
              .font_weight(500)
              .text_color(t.foreground)
              .child(q.multi ? `${q.text} (여러 개 선택)` : q.text)
          )
          .children(
            q.options.map((_o, optIdx) =>
              renderOption(view, t, question, qIdx, optIdx, picks[qIdx].includes(optIdx), canPick)
            )
          )
      )
    )
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(hint))
        .when(!busy, (el) =>
          el
            .child(textButton("m1-question-skip", "건너뛰기", (_e, cx) => view.answerQuestion(question, {}, cx)))
            .child(textButton("m1-question-pty", "PTY ↗", () => run("layout.select", { stack: "main-stack", child: "pty" })))
        )
        .when(ready, (el) =>
          el.child(
            div()
              .id("m1-question-send")
              .px(10)
              .py(4)
              .rounded(7)
              .bg("#f3f4f6e8")
              .text_color("#111318")
              .text_size(11.5)
              .font_semibold()
              .cursor_pointer()
              .on_click((_e, cx) => view.answerQuestion(question, { picks }, cx))
              .child("답변 보내기")
          )
        )
    );
}

// Interactive Message Queue strip scoped strictly to the currently viewed terminal (smooth spring reveal)
export function renderQueue(view, t, termAddr, queue) {
  if (!queue.length) return null;
  const open = view.queueOpenAnim || checking();
  const hint = view.hasAgent(termAddr) ? "이 창 작업 완료 시 자동 전송" : "에이전트가 없어 보류 중";
  return v_flex()
    .id("m1-queue-strip")
    .relative()
    .mx(44)
    .mb(8)
    .px(12)
    .py(8)
    .gap(6)
    .rounded(10)
    .bg("#171a23d9")
    .border_1()
    .border_color("#ffffff16")
    .opacity(open ? 1 : 0)
    .top(open ? 0 : 8)
    .transition("opacity", { duration: 180, easing: "ease-out" })
    .spring("top", { response: 230, damping: 0.86 })
    .child(
      h_flex()
        .items_center()
        .justify_between()
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(
              div()
                .size(6)
                .rounded(3)
                .bg(AMBER)
                .loop("opacity", { from: 0.35, to: 1, period: 1300, easing: "ease-in-out" })
            )
            .child(div().text_size(11).font_medium().text_color(t.muted).child(`메시지 큐 · ${queue.length}건 대기 중`))
        )
        .child(div().text_size(10).text_color(t.dim).child(hint))
    )
    .children(
      queue.flatMap((q, idx) => [
        h_flex()
          .id(`m1-q-${q.id}`)
          .h(24)
          .gap(8)
          .items_center()
          .child(div().w(16).flex_none().text_size(10.5).text_color(t.dim).child(`${idx + 1}.`))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(q.text))
          .child(
            h_flex()
              .id(`m1-q-now-${q.id}`)
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(10.5)
              .text_color(t.muted)
              .hover((s) => s.bg("#ffffff16").text_color(t.foreground))
              .cursor_pointer()
              .tooltip("지금 바로 전송")
              .on_click((_e, cx) => view.sendQueuedNow(termAddr, q.id, cx))
              .child("즉시 전송")
          )
          .child(
            h_flex()
              .id(`m1-q-del-${q.id}`)
              .size(20)
              .items_center()
              .justify_center()
              .rounded(5)
              .text_size(12)
              .text_color(t.dim)
              .hover((s) => s.bg("#e05d6f26").text_color(ROSE))
              .cursor_pointer()
              .tooltip("대기열에서 취소")
              .on_click((_e, cx) => view.removeQueued(termAddr, q.id, cx))
              .child("×")
          ),
        ...(q.error
          ? [
              div()
                .id(`m1-q-err-${q.id}`)
                .pl(24)
                .truncate()
                .text_size(11)
                .text_color(ROSE)
                .tooltip(q.error)
                .child(`보내지 못함 · ${q.error}`),
            ]
          : []),
      ])
    );
}

export function renderCommandPreview(view, t, matches) {
  if (!view.showPalette || matches.length === 0) return null;
  const open = view.paletteOpenAnim || checking();
  return v_flex()
    .id("m1-cmd-palette")
    .relative()
    .mx(44)
    .mb(8)
    .p(6)
    .gap(2)
    .rounded(12)
    .bg("#171a23f0")
    .border_1()
    .border_color("#ffffff1c")
    .opacity(open ? 1 : 0)
    .top(open ? 0 : 8)
    .transition("opacity", { duration: 170, easing: "ease-out" })
    .spring("top", { response: 220, damping: 0.88 })
    .child(
      h_flex()
        .px(8)
        .py(3)
        .items_center()
        .justify_between()
        .child(div().text_size(10.5).font_medium().text_color(t.dim).child("명령어 미리보기"))
        .child(div().text_size(10).text_color(t.dim).child("클릭으로 입력 · Esc 닫기"))
    )
    .children(
      matches.map((item, idx) => {
        const active = idx === view.paletteIdx;
        return h_flex()
          .id(`m1-slash-${item.cmd}`)
          .h(28)
          .px(8)
          .gap(12)
          .items_center()
          .rounded(7)
          .cursor_pointer()
          .when(active, (el) => el.bg("#ffffff14"))
          .hover((s) => s.bg("#ffffff14"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => view.pickCommand(item, false, cx))
          .child(
            div()
              .w(118)
              .flex_none()
              .text_size(12)
              .font_semibold()
              .text_color(active ? AMBER : t.foreground)
              .child(item.cmd)
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11.5)
              .text_color(t.muted)
              .child(item.desc)
          )
          .child(
            h_flex()
              .id(`m1-slash-run-${item.cmd}`)
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(10.5)
              .text_color(t.dim)
              .hover((s) => s.bg("#ffffff18").text_color(t.foreground))
              .tooltip("바로 실행")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                view.pickCommand(item, true, cx);
              })
              .child("실행 ↵")
          );
      })
    );
}

// Messages left over from terminals that closed: put one back in the input, or drop it
export function renderLost(view, t) {
  const action = (id, label, tip, onClick) =>
    h_flex()
      .id(id)
      .px(6)
      .py(2)
      .flex_none()
      .rounded(5)
      .text_size(11)
      .text_color(t.muted)
      .hover((s) => s.bg("#ffffff16").text_color(t.foreground))
      .cursor_pointer()
      .tooltip(tip)
      .on_click(onClick)
      .child(label);
  return v_flex()
    .id("m1-lost-strip")
    .mx(44)
    .mb(8)
    .px(12)
    .py(8)
    .gap(6)
    .max_h(140)
    .overflow_y_scrollbar()
    .rounded(10)
    .bg("#171a23d9")
    .border_1()
    .border_color(ROSE + "55")
    .child(div().text_size(11).font_medium().text_color(t.muted).child(`닫힌 터미널의 보내지 못한 메시지 · ${view.lost.length}건`))
    .children(
      view.lost.map((q) =>
        h_flex()
          .id(`m1-lost-${q.id}`)
          .h(24)
          .flex_none()
          .gap(8)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(q.text))
          .child(action(`m1-lost-use-${q.id}`, "입력창으로", "입력창에 다시 넣기", (_e, cx) => view.reuseLost(q, cx)))
          .child(action(`m1-lost-del-${q.id}`, "×", "삭제", (_e, cx) => view.removeLost(q.id, cx)))
      )
    );
}

// The bar shown while the agent waits for an answer that has no question card
export function renderBlockedBar(view, t, ctx, curData) {
  const isClaude = curData?.source === "claude";
  // Only a permission prompt has a yes and a no; questions and /model-like dialogs are answered in the PTY
  const canAllow = isClaude ? ctx.waitingFor === PERMISSION_PROMPT : curData?.waiting_for !== "question";
  return (
    h_flex()
      .id("m1-blocked-bar")
      .pl(22)
      .pt(6)
      .gap(12)
      .items_center()
      .child(
        div()
          .size(6)
          .rounded(3)
          .bg(AMBER)
          .loop("opacity", { from: 0.3, to: 1, period: 1000, easing: "ease-in-out" })
      )
      .child(div().text_size(12.5).text_color(AMBER).child(canAllow ? "에이전트 승인 대기 중" : "PTY에서 응답이 필요합니다"))
      .child(div().flex_1())
      .when(canAllow, (bar) => bar.child(
        h_flex()
          .id("m1-allow")
          .px(10)
          .py(4)
          .rounded(7)
          .bg("#f3f4f6e8")
          .text_color("#111318")
          .text_size(11.5)
          .font_semibold()
          .cursor_pointer()
          .on_click((_e, cx) => (isClaude ? view.answerClaude("1", cx) : view.sendQuick("y", cx)))
          .child("Allow")
      ))
      .when(canAllow || isClaude, (bar) => bar.child(
        div()
          .id("m1-deny")
          .px(6)
          .py(4)
          .text_size(11.5)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .cursor_pointer()
          .on_click((_e, cx) => (isClaude ? view.answerClaude("esc", cx) : view.sendQuick("n", cx)))
          .child(canAllow ? "Deny" : "닫기")
      ))
      .child(
        div()
          .id("m1-open-pty")
          .px(6)
          .py(4)
          .text_size(11.5)
          .text_color(t.muted)
          .hover((s) => s.text_color(t.foreground))
          .cursor_pointer()
          .on_click(() => run("layout.select", { stack: "main-stack", child: "pty" }))
          .child("PTY ↗")
      )
  );
}
