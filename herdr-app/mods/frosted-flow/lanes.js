// Draws the streams of a space: requests behind now, the work at now, steps and instructions ahead.
import { Background, PathBuilder, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking } from "herdr";
import { COLORS, CREW, GREY, appIcon, crewDeck, crewList, line } from "./crew.js";
import { LANE_H, buildStream, crewOf, layoutFor, pastWindow, waveY } from "./river.js";
import { loopDetail, loopRing } from "./loop.js";
import { ago, clip, plainLine } from "./sections.js";
import { AMBER, CORAL, ROSE, fmtElapsed } from "./ui.js";

const TODO_NAMES_MAX = 3;
const PATH_PARTS = 40;
const FIRST_WIDTH = 888; // until the first layout tells
const RESULT_LINES = 3;
const RESULT_TEXT = 13;
const RESULT_LEADING = 1.45;
const LETTER_W = 6.1; // of a Latin letter in the result
const FADES = [0.5, 0.75, 1];

const seedOf = (key) => [...key].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 6;

function ribbon(from, to, wave, halfWidth) {
  const xs = Array.from({ length: PATH_PARTS + 1 }, (_, i) => from + ((to - from) * i) / PATH_PARTS);
  const edge = (x, side) => [x, wave(x) + side * halfWidth(x)];
  return PathBuilder.fill()
    .add_polygon([...xs.map((x) => edge(x, -1)), ...[...xs].reverse().map((x) => edge(x, 1))], true)
    .build();
}

function strand(from, to, wave, dash) {
  const path = PathBuilder.stroke(1.6);
  if (dash) path.dash_array([5, 6]);
  path.move_to(from, wave(from));
  for (let i = 1; i <= PATH_PARTS; i += 1) {
    const x = from + ((to - from) * i) / PATH_PARTS;
    path.line_to(x, wave(x));
  }
  return path.build();
}

const layer = (path, from, to) =>
  globalThis.window.paint_path(path, Background.linear_gradient(90, from, to)).absolute().left(0).top(0).w_full().h(LANE_H);

export class Lanes {
  constructor(openAgent, aim) {
    this.openAgent = openAgent;
    this.aim = aim;
    this.width = FIRST_WIDTH;
    this.entered = new Set(); // points that have moved in
    this.reset();
  }

  reset() {
    this.offsets = {}; // stream -> how many requests back in time it shows
    this.detail = null; // the picked point: { key, item }
  }

  // now, loaded: of the data. target: the terminal instructions go to.
  begin({ t, now, loaded, target }) {
    Object.assign(this, { t, now, loaded, target, seen: [], crews: {}, loops: {}, place: layoutFor(this.width) });
  }

  // New points start where they come from; the next frame lets them glide to their place
  settle(cx) {
    const isSame = this.seen.length === this.entered.size && this.seen.every((id) => this.entered.has(id));
    if (isSame) return;
    const seen = new Set(this.seen);
    if (checking()) {
      this.entered = seen;
      return;
    }
    cx.timer.after(18, (cx) => {
      this.entered = seen;
      cx.notify();
    });
  }

  since(ts) {
    return typeof ts === "number" ? fmtElapsed(Math.max(0, this.now - ts)) : "";
  }

  until(ts) {
    return ts > this.now ? `${fmtElapsed(ts - this.now)} 뒤` : "곧";
  }

  pick(key, item) {
    return (_e, cx) => {
      this.detail = this.isPicked(key, item) ? null : { key, item };
      cx.notify();
    };
  }

  isPicked(key, item) {
    return this.detail?.key === key && this.detail.item.id === item.id;
  }

  point(key, item, x, wave, { above, color, fade = 1, isAhead = false, note = "", from = x, isFirst = false }) {
    const { t, place } = this;
    const id = `${key}-${item.id}`;
    this.seen.push(id);
    const isIn = this.entered.has(id);
    const isPicked = this.isPicked(key, item);
    const size = isPicked ? 16 : 12;
    const [firstFrom, firstTo] = place.firstLabel;
    const labelW = isFirst ? firstTo - firstFrom : place.labelW;
    const align = (el) => (isFirst ? el : el.text_center());
    return div()
      .id(`flow-point-${id}`)
      .absolute()
      .left(isIn ? x : from)
      .top(wave(x))
      .size(0)
      .opacity(isIn ? (isPicked ? 1 : fade) : 0)
      .spring("left", { response: 520, damping: 0.9 })
      .transition("opacity", { duration: 320, easing: "ease-out" })
      .child(
        v_flex()
          .absolute()
          .left(isFirst ? firstFrom - x : -labelW / 2)
          .w(labelW)
          .h(44)
          .top(above ? -58 : 14)
          .when(above, (el) => el.justify_end())
          .child(align(line(item.label, isPicked ? t.foreground : "#d6dce6")))
          .when(Boolean(note), (el) => el.child(align(line(note, item.error ? ROSE : t.dim, 11))))
      )
      .child(
        div()
          .id(`flow-dot-${id}`)
          .absolute()
          .left(-14)
          .top(-14)
          .size(28)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .tooltip(item.label)
          .on_click(this.pick(key, item))
          .child(
            item.kind === "loop"
              ? loopRing({ color, isPicked, isTurning: isAhead })
              : div().size(size).rounded(8).bg(isAhead ? "#171a22" : color).border_2().border_color(isPicked ? "#f3f4f6" : color)
          )
      );
  }

  pager(key, view, step) {
    const button = (id, text, tip, by) =>
      div()
        .id(`flow-${id}-${key}`)
        .px(7)
        .h(20)
        .flex()
        .items_center()
        .rounded(6)
        .bg("#ffffff0d")
        .text_size(11)
        .text_color(this.t.muted)
        .cursor_pointer()
        .hover((s) => s.bg("#ffffff1c").text_color(this.t.foreground))
        .tooltip(tip)
        .on_click((_e, cx) => {
          this.offsets = { ...this.offsets, [key]: Math.max(0, (this.offsets[key] ?? 0) + by) };
          cx.notify();
        })
        .child(text);
    return h_flex()
      .absolute()
      .left(0)
      .top(LANE_H - 22)
      .gap(5)
      .when(view.start > 0, (el) => el.child(button("older", `‹ 앞선 ${view.start}개`, "더 먼 과거로", step)))
      .when(view.newer > 0, (el) => el.child(button("newer", "지금 쪽으로 ›", "더 가까운 과거로", -step)));
  }

  // hasTodo: the names of finished steps take the place nearest to now
  pastPoints(key, past, wave, color, hasTodo) {
    const { place } = this;
    const slots = hasTodo ? place.past.slice(0, 2) : place.past;
    const view = pastWindow(past, this.offsets[key] ?? 0, slots.length);
    const skipped = slots.length - view.items.length;
    const points = view.items.map((item, i) => {
      const slot = skipped + i;
      const { ended_at: endedAt, files } = item.turn ?? {};
      const count = Array.isArray(files) ? files.length : files;
      const isNewest = view.newer === 0 && i === view.items.length - 1;
      return this.point(key, item, slots[slot], wave, {
        above: hasTodo ? slot === 1 : (view.start + i) % 2 === 1,
        color,
        fade: FADES[slot],
        note: item.note ?? [endedAt ? ago(this.now - endedAt) : "", count ? `파일 ${count}` : ""].filter(Boolean).join(" · "),
        from: isNewest && key !== "ended" ? place.now - place.cardW / 2 : slots[slot],
        isFirst: slot === 0,
      });
    });
    return [...points, this.pager(key, view, slots.length)];
  }

  futurePoints(key, stream, wave, color) {
    const { t, place } = this;
    const hasTodo = stream.left.length > 0;
    const slots = hasTodo ? place.future.slice(1) : place.future;
    const items = [stream.next, ...stream.orders].filter(Boolean);
    const shown = items.slice(0, slots.length - 1);
    const rest = items.length - shown.length;
    const plusX = slots[shown.length];
    const isTarget = this.target === key;
    const points = shown.map((item, i) =>
      this.point(key, item, slots[i], wave, {
        above: hasTodo ? i === 0 : i % 2 === 1,
        color: item.kind === "loop" ? color : CORAL,
        isAhead: true,
        note: item.kind === "loop" ? this.until(item.at) : item.error || "내가 놓은 일",
        from: plusX,
      })
    );
    const plus = div()
      .id(`flow-plus-${key}`)
      .absolute()
      .left(plusX)
      .top(wave(plusX))
      .size(0)
      .spring("left", { response: 520, damping: 0.9 })
      .child(
        div()
          .id(`flow-plus-button-${key}`)
          .absolute()
          .left(-13)
          .top(-13)
          .size(26)
          .flex()
          .items_center()
          .justify_center()
          .rounded(13)
          .bg(isTarget ? CORAL : "#1f232d")
          .border_1()
          .border_color(isTarget ? CORAL : "#ffffff2e")
          .text_size(15)
          .text_color(isTarget ? "#17120f" : t.muted)
          .cursor_pointer()
          .hover((s) => s.border_color(CORAL))
          .tooltip("여기에 다음 일 놓기")
          .on_click((_e, cx) => this.aim(key, cx))
          .child("+")
      )
      .when(rest > 0, (el) =>
        el.child(div().absolute().left(-40).top(17).w(80).child(line(`앞에 ${rest}개 더`, t.dim, 11).text_center()))
      );
    return { points: [...points, plus], end: plusX };
  }

  // The steps nearest to now by name: finished ones behind it, struck through, and the next ones ahead
  todoNames(key, stream, side, wave) {
    const { t, place } = this;
    const isDone = side === "done";
    const steps = stream[side];
    if (!steps.length) return null;
    const near = isDone ? steps.slice(-TODO_NAMES_MAX).reverse() : steps.slice(0, TODO_NAMES_MAX);
    const rest = steps.length - near.length;
    const edge = place.now + (isDone ? -1 : 1) * (place.cardW / 2 + 8);
    const align = (el) => (isDone ? el.text_right() : el);
    return v_flex()
      .id(`flow-todo-${key}-${side}`)
      .absolute()
      .left(isDone ? edge - place.todoW : edge)
      .w(place.todoW)
      .top(wave(edge) + 19)
      .gap(1)
      .cursor_pointer()
      .hover((s) => s.opacity(0.8))
      .tooltip("TODO 모두 보기")
      .on_click(this.pick(key, { kind: "todo", id: "todo" }))
      .children(near.map((step, i) =>
        align(line(step.title, isDone ? t.dim : i === 0 ? "#e5e7eb" : t.muted, 12)).when(isDone, (el) => el.line_through())
      ))
      .when(rest > 0, (el) => el.child(align(line(isDone ? `앞서 ${rest}개` : `그다음 ${rest}개`, t.dim, 11))));
  }

  // gpui's line_clamp is not available to mods, so the text is cut by its estimated width
  resultText(text) {
    const width = Math.floor((this.place.cardW - 30) / LETTER_W) * RESULT_LINES - 6; // lines break early at words
    return div().w_full().max_h(Math.ceil(RESULT_TEXT * RESULT_LEADING * RESULT_LINES)).overflow_hidden().whitespace_normal()
      .text_size(RESULT_TEXT).line_height(RESULT_LEADING).text_color("#f3f4f6").child(clip(text, width));
  }

  nowCard(agent, title, stream, color, crew) {
    const { t, place } = this;
    const { info, status } = agent;
    const isBlocked = status === "blocked";
    const isWorking = status === "working";
    const { loop, result } = stream;
    const isLooping = Boolean(loop) && !isWorking && !isBlocked;
    const badge = [stream.round && `↻ ${stream.round}`, stream.steps.length && `TODO ${stream.done.length}/${stream.steps.length}`].filter(Boolean).join(" · ");
    const ended = result && !isLooping ? [result.endedAt ? ago(this.now - result.endedAt) : "", result.files ? `파일 ${result.files}` : ""] : [];
    const time = this.since(isBlocked ? info.action_at : isWorking ? info.started_at : null);
    const state = { blocked: "내 답을 기다림", working: "작업 중", idle: isLooping ? "다음 바퀴를 기다림" : result ? "끝남" : "쉬는 중" }[status] ?? "상태 모름";
    const text = isBlocked
      ? plainLine(info.question) || "승인이나 답을 기다리고 있습니다."
      : isWorking
        ? stream.step || plainLine(stream.current?.user) || "작업 중"
        : isLooping ? plainLine(loop.prompt) : this.loaded ? "다음 일을 기다립니다" : "불러오는 중...";
    const card = v_flex()
      .id(`flow-now-${agent.terminal}`)
      .w_full()
      .px(14)
      .py(10)
      .gap(4)
      .rounded(16)
      .bg("#1b1f29f5")
      .border_1()
      .border_color(`${color}${isBlocked ? "b0" : isWorking ? "80" : "38"}`)
      .shadow_lg()
      .cursor_pointer()
      .hover((s) => s.bg("#232836"))
      .tooltip(agent.pane ? "Chat에서 열기" : "터미널 보기")
      .on_click(() => this.openAgent(agent))
      .child(
        h_flex()
          .w_full()
          .gap(7)
          .items_center()
          .when(Boolean(agent.program?.icon), (el) => el.child(appIcon(agent.program, t)))
          .child(div().flex_1().min_w(0).child(line(title, t.muted, 11.5)))
          .when(Boolean(badge), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(badge)))
      )
      .child(result ? this.resultText(result.text) : line(text, isWorking || isBlocked || isLooping ? "#f3f4f6" : t.muted, 13.5))
      .when(isWorking && Boolean(info.action), (el) => el.child(line(info.action, t.muted, 11.5)))
      .child(
        h_flex()
          .w_full()
          .gap(6)
          .items_center()
          .child(
            div()
              .size(7)
              .flex_none()
              .rounded(4)
              .bg(color)
              .when(isWorking || isBlocked, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1600 }))
          )
          .child(div().flex_1().min_w(0).child(line([state, time, ...ended].filter(Boolean).join(" · "), color, 11.5)))
          .when(isBlocked, (el) =>
            el.child(
              div().flex_none().px(9).py(2).rounded(6).bg("#e05d6f40").text_size(11.5).font_semibold().text_color(t.foreground)
                .child(agent.pane ? "답하기" : "열기")
            )
          )
      );
    return v_flex().absolute().left(place.now - place.cardW / 2).top(0).h(LANE_H - 8).w(place.cardW).justify_center().child(card).when(crew.length > 0, (el) => el.child(this.deck(agent.terminal, crew)));
  }

  frame(key) {
    return div().id(`flow-lane-${key}`).relative().w_full().h(LANE_H).flex_none();
  }

  deck(key, crew) {
    const isPicked = this.isPicked(key, CREW);
    return crewDeck(key, crew, { t: this.t, width: this.place.cardW, isPicked, onPick: this.pick(key, CREW) });
  }

  lane(agent, title, waiting, helpers) {
    const { width, now } = this.place;
    const key = agent.terminal;
    const seed = seedOf(key);
    const wave = (x) => waveY(x, width, seed);
    const color = COLORS[agent.status] ?? GREY;
    const stream = buildStream(agent, waiting);
    const crew = crewOf(agent, helpers);
    this.crews[key] = crew;
    this.loops[key] = agent.info.loop;
    const ahead = this.futurePoints(key, stream, wave, color);
    const swell = (x) => 2 + 15 * (x / now) ** 1.8;
    const ebb = (x) => 1 + 11 * (Math.max(0, width - x) / now) ** 1.6;
    return this.frame(key)
      .child(layer(ribbon(0, now, wave, swell), `${color}00`, `${color}66`))
      .child(layer(strand(0, now, wave, false), `${color}10`, `${color}ff`))
      .child(layer(ribbon(now, width, wave, ebb), `${color}2e`, `${color}00`))
      .child(layer(strand(now, ahead.end, wave, true), `${color}c0`, `${color}60`))
      .children([this.todoNames(key, stream, "done", wave), this.todoNames(key, stream, "left", wave)].filter(Boolean))
      .children(this.pastPoints(key, stream.past, wave, color, stream.done.length > 0))
      .children(ahead.points)
      .child(this.nowCard(agent, title, stream, color, crew));
  }

  // Closed sessions: streams that ended before now
  endedLane(sessions) {
    const { width, now, cardW } = this.place;
    const wave = (x) => waveY(x, width, 2);
    const end = now - cardW / 2 + 12;
    const items = [...sessions].reverse().map((s) => ({ kind: "turn", id: s.id, label: s.title, turn: s }));
    const taper = (x) => 1 + 7 * Math.sin((x / end) * Math.PI);
    return this.frame("ended")
      .child(layer(ribbon(0, end, wave, taper), `${GREY}00`, `${GREY}38`))
      .child(layer(strand(0, end, wave, false), `${GREY}10`, `${GREY}90`))
      .children(this.pastPoints("ended", items, wave, GREY, false))
      .child(div().absolute().left(end + 10).top(wave(end) - 9).text_size(11.5).text_color(this.t.dim).child("여기서 끝난 세션들"));
  }

  row(label, content) {
    return h_flex()
      .w_full()
      .gap(12)
      .items_start()
      .child(div().w(38).flex_none().text_size(11.5).text_color(this.t.dim).child(label))
      .child(content);
  }

  textRow(label, text, color) {
    return this.row(label, div().flex_1().min_w(0).max_h(54).overflow_hidden().whitespace_normal().text_size(12.5).text_color(color).child(text));
  }

  detailRows(steps) {
    const { t, detail } = this;
    const { item } = detail;
    if (item.kind === "todo") {
      const names = steps.map((s) => {
        const isDone = s.status === "done";
        const isNow = !isDone && s.status !== "pending";
        return div().text_size(12.5).text_color(isNow ? AMBER : isDone ? t.dim : "#d6dce6").when(isDone, (el) => el.line_through()).child(s.title);
      });
      return names.length ? [this.row("TODO", h_flex().flex_1().min_w(0).flex_wrap().gap(16).children(names))] : [];
    }
    if (item.kind === CREW.kind) {
      const crew = this.crews[detail.key] ?? [];
      return crew.length ? [crewList(crew, { t, now: this.now, openAgent: this.openAgent })] : [];
    }
    if (item.kind === "loop") {
      const loop = this.loops[detail.key];
      return loop ? [loopDetail(loop, { t, now: this.now })] : [];
    }
    if (item.kind === "order") {
      return [this.textRow("놓은 일", item.text, "#e5e7eb"), this.textRow("", item.error || "앞의 일이 끝나면 차례로 전달됩니다.", item.error ? ROSE : t.muted)];
    }
    const { user, reply, files } = item.turn;
    return [
      this.textRow("요청", user, "#e5e7eb"),
      this.textRow("결과", plainLine(reply) || "답 없이 끝났습니다.", t.muted),
      ...(Array.isArray(files) && files.length ? [this.textRow("파일", files.join("  "), t.muted)] : []),
    ];
  }

  // steps: the plan of the agent the picked point belongs to, as it is now
  detailPanel(steps) {
    const rows = this.detail ? this.detailRows(steps) : [];
    if (!rows.length) return null;
    return h_flex()
      .id("flow-detail")
      .flex_none()
      .mx(20)
      .mb(12)
      .px(16)
      .py(12)
      .gap(12)
      .items_start()
      .rounded(12)
      .bg("#ffffff0a")
      .border_1()
      .border_color("#ffffff14")
      .child(v_flex().flex_1().min_w(0).gap(6).children(rows))
      .child(
        div()
          .id("flow-detail-close")
          .px(6)
          .cursor_pointer()
          .text_size(14)
          .text_color(this.t.dim)
          .hover((s) => s.text_color(this.t.foreground))
          .tooltip("닫기")
          .on_click((_e, cx) => {
            this.detail = null;
            cx.notify();
          })
          .child("×")
      );
  }
}
