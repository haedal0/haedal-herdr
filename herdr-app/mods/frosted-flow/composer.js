// Gives an agent an instruction. The chat mod owns the message queue, so it does the sending.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { focused, run, setShared, shared } from "herdr";
import { pickTarget } from "./sections.js";
import { CHAT_FONT, CORAL, ROSE } from "./ui.js";

const OUTBOX = "frosted.outbox";
// The chat takes instructions over within 2 s, unless it was never shown since the app started
const CHAT_WAKE_MS = 4000;
const CHAT_START_MS = 400;

const outbox = () => {
  const list = shared(OUTBOX);
  return Array.isArray(list) ? list : [];
};

export class Composer {
  constructor() {
    this.chosen = "";
    this.draft = "";
    this.target = null;
    this.wokeAt = 0;
    this.input = InputState.new({ placeholder: "다음에 할 일..." });
    this.input.on("change", (_e, cx) => {
      this.draft = this.input.value();
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.send(cx));
  }

  send(cx) {
    const text = this.draft.trim();
    if (!text || !this.target) return;
    const now = Date.now();
    const order = { id: `f-${now}`, terminal: this.target.terminal, text, created_at: Math.floor(now / 1000) };
    setShared(OUTBOX, [...outbox(), order]);
    this.chosen = this.target.terminal;
    this.draft = "";
    this.input.set_value("");
    cx.notify();
  }

  // A mod starts when it is first shown: after a start on Flow, the chat has to be shown once
  wakeChat(cx) {
    const now = Date.now();
    const oldest = outbox()[0];
    if (!oldest || now - oldest.created_at * 1000 < CHAT_WAKE_MS || now - this.wokeAt < CHAT_WAKE_MS) return;
    this.wokeAt = now;
    run("layout.select", { stack: "main-stack", child: "chat" });
    cx.timer.after(CHAT_START_MS, () => run("layout.select", { stack: "main-stack", child: "flow" }));
  }

  aim(terminal, cx) {
    this.chosen = terminal;
    this.input.focus();
    cx.notify();
  }

  render(t, agents) {
    this.target = pickTarget(agents, this.chosen, focused()?.terminal ?? "");
    const canSend = Boolean(this.target && this.draft.trim());
    return v_flex()
      .flex_none()
      .px(44)
      .pt(10)
      .pb(10)
      .gap(6)
      .border_t(1)
      .border_color("#ffffff12")
      .child(
        h_flex()
          .w_full()
          .gap(6)
          .text_size(11.5)
          .when(Boolean(this.target), (el) =>
            el
              .child(div().flex_none().text_color(t.muted).child("다음 일을 받을 에이전트"))
              .child(div().min_w(0).truncate().text_color(CORAL).font_semibold().child(this.target.title))
          )
          .when(!this.target, (el) => el.child(div().text_color(ROSE).child("창이 닫혔습니다. 받을 물줄기의 +를 눌러 주세요")))
      )
      .child(
        h_flex()
          .w_full()
          .gap(10)
          .items_center()
          .child(
            div()
              .id("flow-input-wrap")
              .flex_1()
              .min_w(0)
              .h(32)
              .flex()
              .items_center()
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(Input.new(this.input).h_full().font_family(CHAT_FONT).text_size(12.5).text_color(t.foreground))
          )
          .child(
            h_flex()
              .id("flow-send")
              .size(28)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(14)
              .bg(canSend ? "#f3f4f6e8" : "#ffffff14")
              .text_color(canSend ? "#111318" : t.dim)
              .opacity(canSend ? 1 : 0.55)
              .when(canSend, (el) => el.cursor_pointer())
              .tooltip("지시 보내기")
              .on_click((_e, cx) => this.send(cx))
              .child(div().text_size(13).font_bold().child("↑"))
          )
      );
  }
}
