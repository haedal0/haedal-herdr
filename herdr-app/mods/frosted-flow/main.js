import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { agents, appHome, checking, exec, layout, panes, run, settings, shared, spaces, terminals, theme, window } from "herdr";
import { Composer } from "./composer.js";
import { Lanes } from "./lanes.js";
import { gatherStreams } from "./river.js";
import { collectAgents, foldersOf, sortIntoSections, waitingAt, withoutStatus } from "./sections.js";
import { ROSE } from "./ui.js";

const TICK_MS = 1000;
const POLL_TICKS = 3;
// Closed sessions change rarely, and reading them takes longest
const PAST_POLL_TICKS = 30;

const activeSpace = () => spaces().find((s) => s.active) ?? spaces()[0] ?? null;
const agentsOf = (space) => collectAgents(space, panes(), agents(), terminals());

function findNode(node, id) {
  if (!node || node.id === id) return node ?? null;
  for (const child of node.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

const isShown = () => findNode(layout(), "main-stack")?.active === "flow";

export default class FrostedFlow extends View {
  init(_props, cx) {
    this.spaceId = null;
    this.info = {}; // terminal -> what flow.py read
    this.past = [];
    this.error = "";
    this.loaded = false;
    this.ticks = 0;
    this.now = Date.now() / 1000;
    this.composer = new Composer();
    this.lanes = new Lanes((agent) => this.open(agent), (terminal, cx) => this.composer.aim(terminal, cx));
    if (checking()) return;
    this.tick(cx);
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  tick(cx) {
    if (!window()?.visible || !isShown()) {
      this.ticks = 0; // refresh at once when shown again
      return;
    }
    const space = activeSpace();
    if ((space?.id ?? null) !== this.spaceId) {
      this.spaceId = space?.id ?? null;
      this.info = {};
      this.past = [];
      this.loaded = false;
      this.composer.chosen = "";
      this.lanes.reset();
      this.ticks = 0;
    }
    if (space && this.ticks % POLL_TICKS === 0) this.refresh(space, this.ticks % PAST_POLL_TICKS === 0, cx);
    this.composer.wakeChat(cx);
    this.ticks += 1;
    this.now = Date.now() / 1000;
    cx.notify();
  }

  refresh(space, withPast, cx) {
    if (this.loadingSpace === space.id) return;
    this.loadingSpace = space.id;
    // Only this computer's transcripts can be read
    const wanted = space.machine ? [] : agentsOf(space).filter((a) => !a.terminal.includes("/"));
    const request = {
      terminals: wanted.map((a) => ({ terminal: a.terminal, app: a.program?.key ?? "", cwd: a.cwd ?? "" })),
      past: withPast && !space.machine ? foldersOf(space, wanted) : [],
    };
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/frosted-flow/flow.py`;
        const res = await exec("python3", [script, JSON.stringify(request)], { timeout: 8000 });
        if (this.spaceId !== space.id) return;
        if (res.code !== 0) throw new Error(res.stderr || `exit ${res.code}`);
        const read = JSON.parse(res.stdout);
        this.info = read.agents;
        if (withPast) this.past = read.past ?? [];
        this.error = "";
        this.loaded = true;
      } catch (e) {
        console.error(`frosted-flow: ${e}`);
        this.info = withoutStatus(this.info);
        this.error = "작업 기록을 읽지 못했습니다. 잠시 후 다시 시도합니다.";
      } finally {
        if (this.loadingSpace === space.id) this.loadingSpace = null;
        cx.notify();
      }
    });
  }

  open(agent) {
    if (!agent.pane) {
      run("terminal.peek", { terminal: agent.terminal });
      return;
    }
    run("pane.focus", { pane: agent.pane });
    run("layout.select", { stack: "main-stack", child: "chat" });
  }

  titleOf(agent) {
    return agent.info.title || agent.name || agent.program?.name || agent.terminal;
  }

  era(t, text, part, color) {
    const { width } = this.lanes;
    return div().absolute().left(width * part - 30).w(60).top(9).text_size(11.5).text_center().text_color(color).child(text);
  }

  render(cx) {
    const t = theme();
    const space = activeSpace();
    const { needs, working, recent } = sortIntoSections(space ? agentsOf(space) : [], this.info);
    const all = [...needs, ...working, ...recent].map((a) => ({ ...a, title: this.titleOf(a) }));
    const gathered = gatherStreams(all);
    // Without a choice the first one gets the instruction: an agent the person started, not a helper
    const targets = [...gathered.map((s) => s.agent), ...gathered.flatMap((s) => s.helpers)];
    const composer = all.length ? this.composer.render(t, targets) : null;
    const { lanes } = this;
    lanes.begin({ t, now: this.now, loaded: this.loaded, target: this.composer.target?.terminal });
    const waitingFor = (agent) => waitingAt(agent.terminal, shared("frosted.queues"), shared("frosted.outbox"));
    const streams = gathered.map(({ agent, helpers }) => lanes.lane(agent, agent.title, waitingFor(agent), helpers));
    const ended = this.past.length ? lanes.endedLane(this.past) : null;
    const detail = lanes.detailPanel(this.info[lanes.detail?.key]?.steps ?? []);
    lanes.settle(cx);

    return v_flex()
      .size_full()
      .min_h(0)
      .text_color(t.foreground)
      .child(
        div()
          .relative()
          .h(34)
          .mx(20)
          .flex_none()
          .child(this.era(t, "과거", 0.15, t.muted))
          .child(this.era(t, "지금", 0.5, t.foreground))
          .child(this.era(t, "미래", 0.85, t.muted))
      )
      .child(
        div()
          .id("flow-width")
          .relative()
          .flex_1()
          .min_h(0)
          .mx(20)
          .on_size_change((size, cx) => {
            lanes.width = size.width / (settings().zoom || 1);
            cx.notify();
          })
          .child(div().absolute().left(lanes.width / 2).top(0).w(1).h_full().bg("#ffffff24"))
          .child(
            v_flex()
              .id("flow-river")
              .size_full()
              .overflow_y_scroll()
              .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(ROSE).child(this.error)))
              .children(streams)
              .when(!streams.length, (el) =>
                el.child(
                  v_flex()
                    .py(30)
                    .gap(6)
                    .items_center()
                    .child(div().text_size(14).font_semibold().child("지금 흐르는 일이 없습니다"))
                    .child(div().text_size(12.5).text_color(t.muted).child("위의 + 로 Claude Code나 agy를 열면 물줄기가 생깁니다."))
                )
              )
              .when(Boolean(ended), (el) => el.child(ended))
          )
      )
      .when(Boolean(detail), (el) => el.child(detail))
      .when(Boolean(composer), (el) => el.child(composer));
  }
}
