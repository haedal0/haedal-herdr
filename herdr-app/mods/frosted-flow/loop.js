// A loop on its stream: the ring that stands for its rounds, and the list of rounds that opens from it.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { line } from "./crew.js";
import { ago, everyText, plainLine } from "./sections.js";
import { AMBER, fmtElapsed } from "./ui.js";

const ROUNDS_H = 150;

export function loopRing({ color, isPicked, isTurning }) {
  return div()
    .size(26)
    .flex()
    .items_center()
    .justify_center()
    .rounded(13)
    .bg("#171a22")
    .border_2()
    .border_color(isPicked ? "#f3f4f6" : color)
    .text_size(14)
    .text_color(isPicked ? "#f3f4f6" : color)
    .when(isTurning, (el) => el.loop("opacity", { from: 0.55, to: 1, period: 1800 }))
    .child("↻");
}

function roundRow(round, { t, now }) {
  const mark = round.noop === null ? "" : round.noop ? "변화 없음" : "변화";
  const text = plainLine(round.reply) || (round.ended_at ? "답 없이 끝났습니다." : "도는 중");
  return h_flex()
    .w_full()
    .h(22)
    .flex_none()
    .gap(10)
    .items_center()
    .child(div().w(52).flex_none().text_size(11.5).text_color(t.dim).child(`${round.nth}바퀴`))
    .child(div().flex_1().min_w(0).child(line(text, round.noop ? t.muted : "#e5e7eb", 12)))
    .child(div().flex_none().text_size(11).text_color(round.noop === false ? AMBER : t.dim).child(mark))
    .child(div().w(64).flex_none().text_right().text_size(11).text_color(t.dim).child(round.started_at ? ago(now - round.started_at) : ""));
}

export function loopDetail(loop, { t, now }) {
  const next = loop.next_at ? `다음 바퀴 ${fmtElapsed(Math.max(0, loop.next_at - now))} 뒤` : "";
  const facts = [loop.is_alive ? next : "끝난 루프", everyText(loop.schedule), loop.is_alive ? loop.reason : ""].filter(Boolean).join(" · ");
  return v_flex()
    .w_full()
    .gap(4)
    .child(line(plainLine(loop.prompt), "#e5e7eb", 13))
    .when(Boolean(facts), (el) => el.child(line(facts, t.muted, 11.5)))
    .child(
      v_flex().id("flow-loop-rounds").w_full().max_h(ROUNDS_H).overflow_y_scroll()
        .children([...loop.rounds].reverse().map((round) => roundRow(round, { t, now })))
    );
}
