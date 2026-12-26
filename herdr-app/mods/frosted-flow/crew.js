// The agents a stream started: a deck of sheets under its card, and the list that opens from it.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { crewNote } from "./river.js";
import { plainLine } from "./sections.js";
import { AMBER, ROSE, SAGE, fmtElapsed } from "./ui.js";

export const GREY = "#8b93a3";
export const COLORS = { working: AMBER, blocked: ROSE, idle: SAGE };
export const CREW = { kind: "crew", id: "crew" };
const LIST_H = 190;
const NAME_W = 190;

export const line = (text, color, size = 12.5) => div().w_full().min_w(0).truncate().text_size(size).text_color(color).child(text);

export function appIcon(program, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(15).flex_none().text_color(program.color ?? t.foreground)
    : image(program.icon).size(15).flex_none();
}

const dot = (status) => div().size(6).flex_none().rounded(3).bg(COLORS[status] ?? GREY);

export function crewDeck(key, crew, { t, width, isPicked, onPick }) {
  const [first] = crew;
  const rest = crew.length - 1;
  const note = crewNote(crew);
  const sheet = (inset, height, radius, bg) =>
    h_flex().w(width - inset * 2).h(height).flex_none().rounded_b(radius).border_1().border_t_0().border_color(isPicked ? "#ffffff40" : "#ffffff14").bg(bg);
  return v_flex()
    .id(`flow-crew-${key}`)
    .w_full()
    .items_center()
    .cursor_pointer()
    .hover((s) => s.opacity(0.8))
    .tooltip(isPicked ? "접기" : "맡긴 에이전트 모두 보기")
    .on_click(onPick)
    .child(
      sheet(10, 29, 12, "#171b24")
        .px(12)
        .gap(7)
        .items_center()
        .child(dot(first.status))
        .child(div().flex_1().min_w(0).child(line(first.name + (rest ? ` 외 ${rest}` : ""), t.muted, 11.5)))
        .child(div().flex_none().text_size(11).text_color(note.status === "blocked" ? ROSE : t.dim).child(note.text))
    )
    .when(rest > 0, (el) => el.child(sheet(20, 6, 6, "#141821")))
    .when(rest > 1, (el) => el.child(sheet(30, 5, 5, "#12151d")));
}

const STATES = { blocked: "답을 기다리고 있습니다", working: "일하는 중", idle: "끝났습니다" };

function crewRow(member, { t, now, openAgent }) {
  const { agent, status } = member;
  const until = status === "idle" ? member.ended_at : now;
  const time = member.started_at && until && status ? fmtElapsed(Math.max(0, until - member.started_at)) : "";
  return h_flex()
    .id(`flow-crew-row-${member.id}`)
    .w_full()
    .h(24)
    .px(6)
    .flex_none()
    .gap(9)
    .items_center()
    .rounded(6)
    .when(Boolean(agent), (el) => el.cursor_pointer().hover((s) => s.bg("#ffffff12")).tooltip("터미널 보기").on_click(() => openAgent(agent)))
    .child(h_flex().w(15).flex_none().justify_center().child(appIcon(agent?.program, t) ?? dot(status)))
    .child(div().w(NAME_W).flex_none().child(line(member.name, status === "idle" ? t.muted : "#e5e7eb")))
    .child(div().flex_1().min_w(0).child(line(plainLine(member.text) || STATES[status] || "상태 모름", status === "blocked" ? ROSE : t.muted, 12)))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(time));
}

export function crewList(crew, options) {
  return v_flex().id("flow-crew-list").w_full().max_h(LIST_H).overflow_y_scroll().gap(2).children(crew.map((member) => crewRow(member, options)));
}
