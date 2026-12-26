import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { appHome, checking, exec, hc, run, theme, window } from "herdr";
import { DEFAULT_SLASH_COMMANDS } from "./commands.js";
import { ChatDelivery, activeContext } from "./delivery.js";
import { renderBlockedBar, renderCommandPreview, renderLost, renderQuestion, renderQueue } from "./panels.js";
import { answerKeys, takesOwnWords } from "./questions.js";
import { renderLiveProgress, renderTurn } from "./turns.js";
import { AMBER, CHAT_FONT, fmtElapsed, shortFolder } from "./ui.js";

const POLL_MS = 1800;

export default class FrostedChat extends ChatDelivery {
  init(_props, cx) {
    this.initDelivery();
    this.dataByTerm = new Map();
    this.slashCommands = DEFAULT_SLASH_COMMANDS;
    this.slashByContext = new Map();
    this.choice = { id: "", picks: [] }; // options picked so far in the question on screen
    this.answeringId = "";
    this.showPalette = false;
    this.paletteIdx = 0;
    this.expanded = new Set();
    this.reqSeq = 0;
    this.inflightTerm = "";
    this.draft = "";
    this.lastKey = "";
    this.stickToBottom = true;
    this.childCount = 1;
    this.nowSec = Math.floor(Date.now() / 1000);
    // Tracks which turns/popovers have completed their 1-frame entrance reveal
    this.revealedIds = new Set();
    this.initializedReveal = false;
    this.paletteOpenAnim = false;
    this.queueOpenAnim = this.queuesByTerm.size > 0;
    this.seq = Date.now() % 100000;

    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "메시지 입력..." });
    this.input.on("change", (_e, cx) => {
      this.draft = this.input.value();
      if (this.draft.startsWith("/")) {
        if (!this.showPalette) {
          this.showPalette = true;
          this.paletteOpenAnim = false;
          cx.timer.after(18, (cx) => {
            this.paletteOpenAnim = true;
            cx.notify();
          });
        }
        this.paletteIdx = 0;
      } else {
        this.showPalette = false;
        this.paletteOpenAnim = false;
      }
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const matches = this.matchingCommands();
      const trimmed = this.draft.trim();
      if (this.showPalette && matches.length > 0 && trimmed.startsWith("/") && !trimmed.includes(" ")) {
        const picked = matches[this.paletteIdx] ?? matches[0];
        if (trimmed === "/" || trimmed.toLowerCase() !== picked.cmd.toLowerCase()) {
          this.pickCommand(picked, picked.cmd === "/usage", cx);
          return;
        }
      }
      this.send(cx);
    });

    if (checking()) return;
    this.refresh(cx, true);
    this.startPolling(cx);
  }

  isNearBottom() {
    const content = this.scroll.content_size().height;
    const view = this.scroll.viewport_size().height;
    if (view <= 0 || content <= view) return true;
    const off = this.scroll.offset().y;
    return off + view >= content - 56;
  }

  scrollToBottomSoon(cx) {
    this.scrollTimer?.cancel();
    this.scrollTimer = cx.timer.after(35, (cx) => {
      this.scrollTimer = null;
      const idx = Math.max(0, this.childCount - 1);
      this.scroll.scroll_to_item(idx);
      cx.notify();
    });
  }

  matchingCommands() {
    const raw = this.draft.trim().toLowerCase();
    const query = raw.startsWith("/") ? raw.slice(1).split(/\s+/)[0] : "";
    if (!query) return this.slashCommands.slice(0, 8);
    const exact = [];
    const prefix = [];
    const sub = [];
    for (const c of this.slashCommands) {
      const name = c.cmd.slice(1).toLowerCase();
      const desc = (c.desc || "").toLowerCase();
      if (name === query) exact.push(c);
      else if (name.startsWith(query)) prefix.push(c);
      else if (name.includes(query) || desc.includes(query)) sub.push(c);
    }
    return [...exact, ...prefix, ...sub].slice(0, 8);
  }

  pickCommand(item, sendNow, cx) {
    this.showPalette = false;
    this.paletteIdx = 0;
    const val = item.cmd;
    if (sendNow) {
      this.draft = "";
      this.input.set_value("");
      this.dispatchOrQueue(val, cx, true);
    } else {
      this.draft = val + " ";
      this.input.set_value(this.draft);
      this.input.focus();
      cx.notify();
    }
  }

  runNativeUsage(targetTerm, progKey, cx) {
    if (!targetTerm) return;
    const now = Math.floor(Date.now() / 1000);
    const id = `local-usage-${++this.seq}`;
    const turn = {
      id,
      terminal: targetTerm,
      user: "/usage",
      started_at: now,
      duration_sec: null,
      action: "계정 사용량 · 한도 조회 중",
      action_at: now,
      steps: [],
      trace: "Local · accounts-pace",
      tool_items: [],
      last_cmd: "",
      commands: [],
      diff: [],
      reply: "_사용량 및 5h / 7d 한도를 불러오는 중..._",
    };
    const list = [...this.getLocalTurns(targetTerm), turn].slice(-6);
    this.localTurnsByTerm.set(targetTerm, list);
    this.scheduleReveal([`${targetTerm}:${id}`], cx);
    this.stickToBottom = true;
    this.scrollToBottomSoon(cx);
    cx.notify();

    cx.spawn(async (cx) => {
      const t0 = Date.now();
      let reply = "사용량 정보를 불러오지 못했습니다.";
      try {
        const script = `${appHome()}/mods/accounts-pace/usage.py`;
        const res = await exec("python3", [script, "--markdown", "--force-agy", "--program", progKey || ""], {
          timeout: 15000,
        });
        if (res.code === 0 && res.stdout.trim()) {
          reply = res.stdout.trim();
        } else if (res.stderr?.trim()) {
          reply = `사용량 조회 오류:\n\`\`\`\n${res.stderr.trim()}\n\`\`\``;
        }
      } catch (e) {
        reply = `사용량 조회 오류: ${String(e)}`;
      }
      const dur = Math.max(1, Math.round((Date.now() - t0) / 1000));
      const updated = this.getLocalTurns(targetTerm).map((it) =>
        it.id === id ? { ...it, reply, duration_sec: dur, action: "" } : it
      );
      this.localTurnsByTerm.set(targetTerm, updated);
      if (activeContext().terminal === targetTerm) {
        this.stickToBottom = true;
        this.scrollToBottomSoon(cx);
      }
      cx.notify();
    });
  }

  hasAnyActiveWork() {
    if (this.context().status === "working") return true;
    for (const list of this.optimisticByTerm.values()) {
      if (list.length > 0) return true;
    }
    return false;
  }

  startPolling(cx) {
    if (!this.timer) {
      this.timer = cx.timer.every(POLL_MS, (cx) => {
        const hidden = window()?.visible === false;
        // A covered window still owes its queued messages
        if (hidden && !this.pendingTerms().length) {
          this.timer?.cancel();
          this.timer = null;
          return;
        }
        if (!hidden) this.refresh(cx, false);
        this.pollPending(cx);
        this.flushAllQueues(cx);
      });
    }
    if (!this.tickTimer) {
      this.tickTimer = cx.timer.every(1000, (cx) => {
        if (window()?.visible === false) {
          this.tickTimer?.cancel();
          this.tickTimer = null;
          return;
        }
        if (this.hasAnyActiveWork()) {
          this.nowSec = Math.floor(Date.now() / 1000);
          cx.notify();
        }
      });
    }
  }

  scheduleReveal(ids, cx) {
    if (!ids.length) return;
    cx.timer.after(20, (cx) => {
      for (const id of ids) this.revealedIds.add(id);
      cx.notify();
    });
  }

  getTermData(termAddr) {
    return this.dataByTerm.get(termAddr || "") ?? { source: "none", session_id: "", model: "", turns: [] };
  }

  refresh(cx, forceScroll = false) {
    const ctx = activeContext();
    const progKey = ctx.program?.key || ctx.program?.name || "";
    const reqTerm = ctx.terminal || "";
    const reqKey = `${reqTerm}|${ctx.cwd}|${progKey}`;
    const slashKey = `${progKey}|${ctx.cwd}`;
    this.slashCommands = this.slashByContext.get(slashKey) ?? DEFAULT_SLASH_COMMANDS;
    const switching = reqKey !== this.lastKey;
    // Skip redundant background polls for the SAME terminal, but NEVER drop a tab switch
    if (!switching && !forceScroll && this.inflightTerm === reqTerm) return;
    this.lastKey = reqKey;
    const seq = ++this.reqSeq;
    this.inflightTerm = reqTerm;
    const shouldStick = forceScroll || switching || this.stickToBottom || this.isNearBottom();

    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/frosted-chat/transcript.py`;
        const args = [
          script,
          "--terminal",
          reqTerm,
          "--cwd",
          ctx.cwd || "",
          "--program",
          progKey,
          "--limit",
          "8",
        ];
        if (!this.slashByContext.has(slashKey)) args.push("--with-commands");
        const res = await exec("python3", args, { timeout: 6000 });
        if (res.code === 0 && res.stdout.trim()) {
          // Guard against out-of-order async responses after switching tabs
          if (seq !== this.reqSeq || this.lastKey !== reqKey) return;
          const next = JSON.parse(res.stdout.trim());
          if (Array.isArray(next.slash_commands) && next.slash_commands.length > 0) {
            this.slashCommands = next.slash_commands;
            this.slashByContext.set(slashKey, next.slash_commands);
          }
          const prevData = this.getTermData(reqTerm);
          const prevLast = prevData?.turns?.at(-1);
          const nextLast = next?.turns?.at(-1);
          const changed =
            switching ||
            forceScroll ||
            prevData?.session_id !== next?.session_id ||
            (next?.turns?.length ?? 0) !== (prevData?.turns?.length ?? 0) ||
            prevData?.question?.id !== next?.question?.id ||
            prevLast?.id !== nextLast?.id ||
            prevLast?.reply !== nextLast?.reply ||
            prevLast?.trace !== nextLast?.trace ||
            prevLast?.action !== nextLast?.action ||
            prevLast?.last_cmd !== nextLast?.last_cmd;
          this.dataByTerm.set(reqTerm, next);
          if (next.source === "claude") this.setLive(reqTerm, next);
          else this.liveByTerm.delete(reqTerm);
          this.reconcileOptimistic(reqTerm, next.turns ?? []);
          const loadedTurns = next.turns ?? [];
          if (!this.initializedReveal || switching) {
            for (const tr of loadedTurns) this.revealedIds.add(`${reqTerm}:${tr.id}`);
            this.initializedReveal = true;
          } else {
            const fresh = loadedTurns
              .map((tr) => `${reqTerm}:${tr.id}`)
              .filter((id) => !this.revealedIds.has(id));
            if (fresh.length) this.scheduleReveal(fresh, cx);
          }
          this.nowSec = Math.floor(Date.now() / 1000);
          if (changed && shouldStick) {
            this.stickToBottom = true;
            this.scrollToBottomSoon(cx);
          }
        }
      } catch {
        // Keep last good transcript for this terminal on transient errors
      } finally {
        if (seq === this.reqSeq) this.inflightTerm = "";
        cx.notify();
      }
    });
  }

  send(cx) {
    const text = this.draft.trim();
    if (!text) return;
    this.showPalette = false;
    this.draft = "";
    this.input.set_value("");
    const question = this.openQuestion();
    if (takesOwnWords(question) && !text.startsWith("/")) {
      this.answerQuestion(question, { text }, cx);
      return;
    }
    this.dispatchOrQueue(text, cx, false);
  }

  sendQuick(answer, cx) {
    const ctx = activeContext();
    if (!ctx.terminal) return;
    this.stickToBottom = true;
    cx.spawn(async (cx) => {
      try {
        await hc(["send", "--force", ctx.terminal, "--", answer]);
        await cx.sleep(300);
        this.refresh(cx, true);
      } catch {}
    });
  }

  reuseLost(item, cx) {
    this.draft = [this.draft.trim(), item.text].filter(Boolean).join(" ");
    this.input.set_value(this.draft);
    this.input.focus();
    this.removeLost(item.id, cx);
  }

  // The question the active agent is waiting on, if its transcript has it
  openQuestion() {
    const ctx = this.context();
    return ctx.status === "blocked" ? this.getTermData(ctx.terminal).question ?? null : null;
  }

  picksFor(question) {
    return this.choice.id === question.id ? this.choice.picks : question.questions.map(() => []);
  }

  pick(question, qIdx, optIdx, cx) {
    const { multi } = question.questions[qIdx];
    const picks = this.picksFor(question).map((mine, i) => {
      if (i !== qIdx) return mine;
      if (!multi) return [optIdx];
      return mine.includes(optIdx) ? mine.filter((n) => n !== optIdx) : [...mine, optIdx];
    });
    this.choice = { id: question.id, picks };
    if (takesOwnWords(question)) this.answerQuestion(question, { picks }, cx);
    cx.notify();
  }

  // answer: { picks } for options, { text } for the person's own words, {} to dismiss it
  answerQuestion(question, answer, cx) {
    const ctx = this.context();
    const { terminal } = ctx;
    const giveBack = () => {
      if (!answer.text || this.draft) return;
      this.draft = answer.text;
      this.input.set_value(answer.text);
    };
    if (!terminal || this.answeringId) {
      giveBack();
      return;
    }
    this.answeringId = question.id;
    this.stickToBottom = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // Look again first: it may have been answered in the PTY, and the keys would go elsewhere
        const script = `${appHome()}/mods/frosted-chat/transcript.py`;
        const program = ctx.program?.key || ctx.program?.name || "";
        const args = [script, "--terminal", terminal, "--cwd", ctx.cwd || "", "--program", program];
        const now = JSON.parse((await exec("python3", args, { timeout: 6000 })).stdout);
        if (now.question?.id !== question.id) {
          giveBack();
        } else if (answer.text) {
          await hc(["keys", terminal, String(question.questions[0].options.length + 1)]);
          await cx.sleep(400);
          await hc(["send", "--force", terminal, "--", answer.text]);
        } else {
          const keys = answer.picks ? answerKeys(now.source, question.questions, answer.picks) : ["esc"];
          await hc(["keys", terminal, ...keys]);
        }
        await cx.sleep(800);
      } catch {
        giveBack(); // The question stays on screen, to be answered again
      } finally {
        this.answeringId = "";
        this.refresh(cx, true);
        cx.notify();
      }
    });
  }

  // Claude Code's dialogs take keys, not text: a pasted "y" or "n" is kept as the next prompt.
  answerClaude(key, cx) {
    const { terminal, waitingFor } = this.context();
    if (!terminal) return;
    this.stickToBottom = true;
    cx.spawn(async (cx) => {
      try {
        // Look again first: the dialog may be gone or another one by now
        await this.fetchLive([terminal]);
        const live = this.liveByTerm.get(terminal);
        if (live?.status === "blocked" && live.waitingFor === waitingFor) await hc(["keys", terminal, key]);
        await cx.sleep(300);
        this.refresh(cx, true);
      } catch {}
    });
  }

  toggleTrace(id, cx) {
    const detKey = `det-${id}`;
    if (this.expanded.has(id)) {
      this.expanded.delete(id);
      this.revealedIds.delete(detKey);
    } else {
      this.expanded.add(id);
      this.revealedIds.delete(detKey);
      this.scheduleReveal([detKey], cx);
    }
    cx.notify();
  }

  render(cx) {
    if (!checking() && window()?.visible !== false && (!this.timer || !this.tickTimer)) {
      this.startPolling(cx);
    }
    const ctx = this.context();
    const progKey = ctx.program?.key || ctx.program?.name || "";
    const curTerm = ctx.terminal || "";
    const curKey = `${curTerm}|${ctx.cwd}|${progKey}`;
    if (!checking() && curKey !== this.lastKey) {
      this.refresh(cx, true);
    }

    const t = theme();
    const fontFamily = CHAT_FONT;
    const curData = this.getTermData(curTerm);
    const baseTurns = curData?.turns ?? [];
    const curLocal = this.getLocalTurns(curTerm);
    const curOptimistic = this.getOptimistic(curTerm);
    const curQueue = this.getQueue(curTerm);
    // Local /usage answers sit where they were asked, not under every later turn
    const turns = [
      ...[...baseTurns, ...curLocal].sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0)),
      ...curOptimistic,
    ];
    const lastTurn = turns.at(-1) ?? null;
    const isWorking = ctx.status === "working" || curOptimistic.length > 0;
    const prog = ctx.program;
    const progIcon = prog?.icon
      ? prog.tint
        ? svg(prog.icon).size(14).flex_none().text_color(prog.color ?? t.foreground)
        : image(prog.icon).size(14).flex_none()
      : null;
    const modelLabel = curData?.model || prog?.name || "Agent";
    const canSend = Boolean(this.draft.trim() && ctx.terminal);
    const matches = this.showPalette ? this.matchingCommands() : [];

    const streamChildren = [];
    if (turns.length === 0) {
      streamChildren.push(
        v_flex()
          .id("m1-empty")
          .pt(32)
          .gap(8)
          .child(div().text_size(14).font_medium().text_color(t.foreground).child("Quiet Editorial Chat"))
          .child(
            div()
              .text_size(12.5)
              .text_color(t.dim)
              .child(curTerm.includes("/")
              ? "원격 터미널의 대화 기록은 아직 표시할 수 없습니다. 메시지는 아래에서 보낼 수 있고, 답변은 위의 PTY 화면에서 확인해 주세요."
              : "Claude Code 또는 Antigravity 세션이 시작되면 대화가 여기에 표시됩니다. 아래에서 / 를 입력하거나 클릭해 명령어 미리보기를 열 수 있습니다.")
          )
      );
    } else {
      for (let i = 0; i < turns.length; i++) {
        streamChildren.push(renderTurn(this, turns[i], i, t, curTerm));
      }
    }
    if (isWorking) {
      streamChildren.push(renderLiveProgress(this, t, lastTurn));
    }
    const question = this.openQuestion();
    if (question) {
      streamChildren.push(renderQuestion(this, t, question));
    } else if (ctx.status === "blocked") {
      streamChildren.push(renderBlockedBar(this, t, ctx, curData));
    }
    streamChildren.push(div().id("m1-bottom-anchor").h(4).flex_none());
    this.childCount = streamChildren.length;

    const showJumpBottom = !this.stickToBottom && !this.isNearBottom();

    return v_flex()
      .id("frosted-chat-root")
      .relative()
      .size_full()
      .min_h(0)
      .font_family(fontFamily)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (!this.showPalette) return;
        if (e.key === "escape") {
          this.showPalette = false;
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "down" && matches.length > 0) {
          this.paletteIdx = (this.paletteIdx + 1) % matches.length;
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "up" && matches.length > 0) {
          this.paletteIdx = (this.paletteIdx - 1 + matches.length) % matches.length;
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "tab" && matches.length > 0) {
          this.pickCommand(matches[this.paletteIdx] ?? matches[0], false, cx);
          cx.stop_propagation();
        }
      })
      .text_color(t.foreground)
      // Seamless frosted glass header
      .child(
        h_flex()
          .h(34)
          .flex_none()
          .px(16)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color("#ffffff10")
          .text_size(12.5)
          .when(Boolean(progIcon), (el) => el.child(progIcon))
          .child(div().font_semibold().text_color(t.foreground).child(prog?.name || "Chat"))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11.5)
              .text_color(t.dim)
              .child(ctx.branch ? `${shortFolder(ctx.cwd)} · ${ctx.branch}` : shortFolder(ctx.cwd))
          )
          .when(curQueue.length > 0, (el) =>
            el.child(
              div()
                .px(6)
                .py(2)
                .rounded(5)
                .bg("#e5a54b22")
                .text_size(10.5)
                .font_medium()
                .text_color(AMBER)
                .child(`Queue ${curQueue.length}`)
            )
          )
          .when(isWorking, (el) =>
            el.child(
              h_flex()
                .gap(6)
                .items_center()
                .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(AMBER).spin(900))
                .when(typeof lastTurn?.started_at === "number", (row) =>
                  row.child(
                    div()
                      .text_size(11)
                      .font_medium()
                      .text_color(AMBER)
                      .child(fmtElapsed(Math.max(0, this.nowSec - lastTurn.started_at)))
                  )
                )
            )
          )
          .child(
            h_flex()
              .id("m1-refresh")
              .size(22)
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
              .tooltip("Refresh chat transcript")
              .on_click((_e, cx) => this.refresh(cx, true))
              .child(div().text_size(12).child("↻"))
          )
      )
      // Editorial scrollable chat stream
      .child(
        v_flex()
          .id("m1-chat-stream")
          .flex_1()
          .min_h(0)
          .px(44)
          .py(26)
          .gap(20)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .on_scroll_wheel((_e, cx) => {
            cx.timer.after(80, (cx) => {
              const near = this.isNearBottom();
              if (near !== this.stickToBottom) {
                this.stickToBottom = near;
                cx.notify();
              }
            });
          })
          .children(streamChildren)
      )
      // Subtle jump-to-bottom pill only when user scrolled up
      .when(showJumpBottom, (el) =>
        el.child(
          h_flex()
            .w_full()
            .pb(6)
            .justify_center()
            .child(
              h_flex()
                .id("m1-jump-bottom")
                .h(24)
                .px(11)
                .gap(5)
                .items_center()
                .rounded(12)
                .bg("#1b1e29e6")
                .border_1()
                .border_color("#ffffff1c")
                .text_size(11)
                .text_color(t.muted)
                .hover((s) => s.bg("#242836f2").text_color(t.foreground))
                .cursor_pointer()
                .on_click((_e, cx) => {
                  this.stickToBottom = true;
                  this.scroll.scroll_to_item(Math.max(0, this.childCount - 1));
                  cx.notify();
                })
                .child("↓ 최신 메시지로")
            )
        )
      )
      // Interactive Message Queue strip (shown only for the currently viewed terminal)
      .when(curQueue.length > 0, (el) => el.child(renderQueue(this, t, curTerm, curQueue)))
      .when(this.lost.length > 0, (el) => el.child(renderLost(this, t)))
      // Live Slash Command Preview Popover
      .when(this.showPalette && matches.length > 0, (el) => el.child(renderCommandPreview(this, t, matches)))
      // MIN-1 whisper-quiet flat bottom composer (no redundant %/h, D2Coding font)
      .child(
        h_flex()
          .h(52)
          .flex_none()
          .px(44)
          .gap(10)
          .items_center()
          .border_t(1)
          .border_color("#ffffff12")
          .child(
            h_flex()
              .id("m1-slash-toggle")
              .h(24)
              .px(7)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(6)
              .bg(this.showPalette ? "#ffffff1a" : "#ffffff0a")
              .border_1()
              .border_color(this.showPalette ? "#ffffff26" : "#ffffff12")
              .text_size(11.5)
              .font_semibold()
              .text_color(this.showPalette ? AMBER : t.muted)
              .hover((s) => s.bg("#ffffff16").text_color(t.foreground))
              .cursor_pointer()
              .tooltip("명령어 미리보기 (/)")
              .on_click((_e, cx) => {
                this.showPalette = !this.showPalette;
                this.paletteIdx = 0;
                if (this.showPalette) {
                  this.paletteOpenAnim = false;
                  cx.timer.after(18, (cx) => {
                    this.paletteOpenAnim = true;
                    cx.notify();
                  });
                } else {
                  this.paletteOpenAnim = false;
                }
                cx.notify();
              })
              .child("/")
          )
          .child(
            div()
              .id("m1-input-wrap")
              .flex_1()
              .min_w(0)
              .h(32)
              .flex()
              .items_center()
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(
                Input.new(this.input)
                  .h_full()
                  .font_family(fontFamily)
                  .text_size(12.5)
                  .font_weight(400)
                  .text_color(t.foreground)
              )
          )
          .child(div().flex_none().text_size(11).text_color(t.dim).child(modelLabel))
          .child(
            h_flex()
              .id("m1-send")
              .size(28)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(14)
              .bg(canSend ? "#f3f4f6e8" : "#ffffff14")
              .text_color(canSend ? "#111318" : t.dim)
              .opacity(canSend ? 1 : 0.55)
              .transition("opacity", { duration: 160, easing: "ease-out" })
              .when(canSend, (btn) => btn.cursor_pointer())
              .tooltip(ctx.status === "working" ? "대기열에 추가 (완료 시 자동 전송)" : "전송")
              .on_click((_e, cx) => this.send(cx))
              .child(div().text_size(13).font_bold().child(ctx.status === "working" ? "+" : "↑"))
          )
      );
  }
}
