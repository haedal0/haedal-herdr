import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, ScrollHandle } from "gpui-base";
import { agents, appHome, checking, exec, focused, hc, home, panes, run, spaces, terminals, theme, window } from "herdr";

const CORAL = "#d97757";
const AMBER = "#e5a54b";
const ROSE = "#e05d6f";
const SAGE = "#8ec49e";
const CHAT_FONT = "D2Coding Nerd Font";

const DEFAULT_SLASH_COMMANDS = [
  { cmd: "/usage", desc: "계정 사용량 · 5h/7d 한도 확인" },
  { cmd: "/cost", desc: "현재 세션 비용 · 토큰 확인" },
  { cmd: "/status", desc: "에이전트 및 세션 상태 확인" },
  { cmd: "/context", desc: "현재 컨텍스트 윈도우 사용량 확인" },
  { cmd: "/model", desc: "사용 모델 전환" },
  { cmd: "/clear", desc: "새 대화 시작 (컨텍스트 초기화)" },
  { cmd: "/compact", desc: "대화 요약 및 컨텍스트 압축" },
  { cmd: "/plan", desc: "단계별 구현 계획 먼저 수립" },
  { cmd: "/resume", desc: "이전 대화 세션 이어서 열기" },
  { cmd: "/rename", desc: "현재 세션 이름 변경" },
  { cmd: "/review", desc: "변경사항 코드 리뷰" },
  { cmd: "/diff", desc: "현재 변경된 파일 diff 확인" },
  { cmd: "/mcp", desc: "MCP 서버 연결 상태 관리" },
  { cmd: "/memory", desc: "메모리 · 지침 파일 관리" },
  { cmd: "/config", desc: "에이전트 설정 확인 · 변경" },
  { cmd: "/permissions", desc: "도구 실행 권한 설정" },
  { cmd: "/fast", desc: "Fast 모드 토글" },
  { cmd: "/effort", desc: "추론 강도(effort) 조절" },
  { cmd: "/tasks", desc: "백그라운드 작업 목록 확인" },
  { cmd: "/agents", desc: "에이전트 목록 · 관리" },
  { cmd: "/skills", desc: "사용 가능한 스킬 목록" },
  { cmd: "/doctor", desc: "환경 및 설치 상태 점검" },
  { cmd: "/goal", desc: "목표 완료까지 자율 실행" },
  { cmd: "/grill-me", desc: "설계 결정 인터뷰 진행" },
  { cmd: "/boost", desc: "심층 추론 · 다각도 검증 모드" },
  { cmd: "/browser", desc: "웹 탐색 · 브라우저 작업 모드" },
  { cmd: "/schedule", desc: "타이머 · 반복 작업 예약" },
  { cmd: "/teamwork", desc: "멀티 에이전트 협업 실행" },
  { cmd: "/learn", desc: "규칙 및 패턴 영구 학습" },
  { cmd: "/help", desc: "명령어 도움말 표시" },
];

const POLL_MS = 1800;
// A polled Claude status older than this says nothing about now.
const LIVE_STATUS_TTL_MS = 6000;
// How long a sent message waits to show up in the transcript: while the agent works, and otherwise
// (dialog commands such as /model, and /clear, never show up).
const SENT_WAIT_WORKING_SEC = 180;
const SENT_WAIT_IDLE_SEC = 6;
const PERMISSION_PROMPT = "permission prompt";

// The keys that answer a question dialog. A number picks an option: it moves a single-choice
// question on, and toggles a multiple-choice one, which needs a key of its own to move on.
// ponytail: assumes the dialog is as it opened; choices half-made in the PTY would be toggled back.
function answerKeys(source, questions, picks) {
  const isClaude = source === "claude";
  const keys = questions.flatMap((q, i) => {
    const numbers = [...picks[i]].sort((a, b) => a - b).map((n) => String(n + 1));
    return q.multi ? [...numbers, isClaude ? "right" : "enter"] : numbers;
  });
  // Claude Code ends on a Submit row, except after one single-choice question
  return isClaude && (questions.length > 1 || questions[0].multi) ? [...keys, "enter"] : keys;
}

const takesOwnWords = (question) =>
  Boolean(question?.answerable && question.questions.length === 1 && !question.questions[0].multi);

const QUEUE_STORAGE_KEY = "frosted-chat.queues.v1";

function loadPersistedQueues() {
  const map = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [term, list] of Object.entries(raw)) {
        if (Array.isArray(list) && list.length > 0) {
          map.set(term, list.filter((x) => x && typeof x.text === "string" && x.text.trim()));
        }
      }
    }
  } catch {}
  return map;
}

function savePersistedQueues(map) {
  try {
    const obj = {};
    for (const [term, list] of map.entries()) {
      if (list && list.length > 0) obj[term] = list;
    }
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

function normText(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function shortFolder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function fmtElapsed(sec) {
  if (typeof sec !== "number" || sec < 0) return "";
  const s = Math.floor(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function activeContext() {
  const space = spaces().find((s) => s.active) ?? spaces()[0];
  const f = focused();
  const all = panes();
  const activeTab = space?.tabs?.find((t) => t.active) ?? null;
  const tabPanes = activeTab ? all.filter((p) => p.tab === activeTab.id) : [];
  const pane =
    (f?.pane ? tabPanes.find((p) => p.pane === f.pane) : null) ??
    tabPanes.find((p) => p.focused) ??
    tabPanes.find((p) => p.program?.agent) ??
    tabPanes[0] ??
    (f?.pane ? all.find((p) => p.pane === f.pane) : null) ??
    all.find((p) => p.focused) ??
    all[0] ??
    null;
  return {
    space,
    pane,
    terminal: pane?.terminal ?? f?.terminal ?? null,
    cwd: pane?.cwd ?? f?.cwd ?? space?.folder ?? "",
    branch: pane?.branch ?? "",
    program: pane?.program ?? null,
    status: pane?.status ?? null,
  };
}

export default class FrostedChat extends View {
  init(_props, cx) {
    this.dataByTerm = new Map();
    this.slashCommands = DEFAULT_SLASH_COMMANDS;
    this.slashByContext = new Map();
    // Claude Code reports no status to Herdr; transcript.py reads it from Claude's session file.
    this.liveByTerm = new Map(); // terminal -> { status, waitingFor, at }
    this.choice = { id: "", picks: [] }; // options picked so far in the question on screen
    this.answeringId = "";
    this.pollingStatus = false;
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
    // Scoped strictly per terminal address + persisted across reloads so queued tasks never vanish
    this.optimisticByTerm = new Map();
    this.localTurnsByTerm = new Map();
    this.queuesByTerm = checking() ? new Map() : loadPersistedQueues();
    this.sendingTerms = new Set();
    this.idleStreakByTerm = new Map();
    this.missingStreakByTerm = new Map();
    this.lastDispatchAtByTerm = new Map();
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

  // The active pane, with Claude Code's own status where Herdr has none.
  context() {
    const ctx = activeContext();
    const live = this.liveByTerm.get(ctx.terminal);
    return { ...ctx, status: ctx.status ?? live?.status ?? null, waitingFor: live?.waitingFor ?? "" };
  }

  setLive(termAddr, live) {
    this.liveByTerm.set(termAddr, { status: live?.status ?? null, waitingFor: live?.waiting_for ?? "", at: Date.now() });
  }

  terminalStatus(termAddr) {
    if (!termAddr) return null;
    const ag = agents().find((a) => a.address === termAddr);
    if (ag) return ag.status;
    const p = panes().find((x) => x.terminal === termAddr);
    const tm = p ?? terminals().find((x) => x.address === termAddr);
    if (!tm) return "__gone__";
    if (tm.status || !tm.program?.key?.startsWith("claude")) return tm.status ?? null;
    const live = this.liveByTerm.get(termAddr);
    return live && Date.now() - live.at < LIVE_STATUS_TTL_MS ? live.status : "__unknown__";
  }

  // Terminals with a queued or just-sent message: they need looking after even when not in view.
  pendingTerms() {
    return [...new Set([...this.queuesByTerm.keys(), ...this.optimisticByTerm.keys()])].filter(
      (term) => this.getQueue(term).length > 0 || this.getOptimistic(term).length > 0
    );
  }

  async fetchLive(terms) {
    const script = `${appHome()}/mods/frosted-chat/transcript.py`;
    const res = await exec("python3", [script, "--status", ...terms], { timeout: 6000 });
    if (res.code !== 0) return;
    for (const [term, live] of Object.entries(JSON.parse(res.stdout))) this.setLive(term, live);
  }

  pollPending(cx) {
    const terms = this.pendingTerms();
    if (!terms.length || this.pollingStatus) return;
    this.pollingStatus = true;
    cx.spawn(async (cx) => {
      try {
        await this.fetchLive(terms);
      } catch {
        // Stale entries expire, so the queue holds until a poll succeeds
      } finally {
        this.pollingStatus = false;
        for (const term of terms) this.reconcileOptimistic(term, []);
        cx.notify();
      }
    });
  }

  terminalExists(termAddr) {
    if (!termAddr) return false;
    return (
      panes().some((p) => p.terminal === termAddr) ||
      terminals().some((tm) => tm.address === termAddr && tm.state === "live")
    );
  }

  getQueue(termAddr) {
    if (!termAddr) return [];
    return this.queuesByTerm.get(termAddr) ?? [];
  }

  getOptimistic(termAddr) {
    if (!termAddr) return [];
    return this.optimisticByTerm.get(termAddr) ?? [];
  }

  getLocalTurns(termAddr) {
    if (!termAddr) return [];
    return this.localTurnsByTerm.get(termAddr) ?? [];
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

  reconcileOptimistic(termAddr, nextTurns) {
    if (!termAddr) return;
    const list = this.optimisticByTerm.get(termAddr);
    if (!list || !list.length) return;
    const now = Math.floor(Date.now() / 1000);
    const recent = nextTurns.slice(-4);
    const wait = this.terminalStatus(termAddr) === "working" ? SENT_WAIT_WORKING_SEC : SENT_WAIT_IDLE_SEC;
    const kept = list.filter((opt) => {
      // The same words sent earlier ("계속") are another turn
      const landed = recent.some(
        (t) => normText(t.user) === normText(opt.user) && (t.started_at ?? now) >= opt.started_at - 2
      );
      return !landed && now - opt.started_at <= wait;
    });
    if (kept.length) this.optimisticByTerm.set(termAddr, kept);
    else this.optimisticByTerm.delete(termAddr);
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

  dispatchOrQueue(text, cx, forceImmediate = false) {
    const ctx = this.context();
    const targetTerm = ctx.terminal;
    if (!targetTerm) {
      cx.notify();
      return;
    }
    const lowCmd = text.trim().toLowerCase();
    if (lowCmd === "/usage" || lowCmd.startsWith("/usage ")) {
      const progKey = ctx.program?.key || ctx.program?.name || "";
      this.runNativeUsage(targetTerm, progKey, cx);
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    this.nowSec = now;
    this.stickToBottom = true;

    const busy =
      ctx.status === "working" ||
      ctx.status === "blocked" ||
      this.sendingTerms.has(targetTerm) ||
      this.getOptimistic(targetTerm).length > 0 ||
      this.getQueue(targetTerm).length > 0;
    if (!forceImmediate && busy) {
      const list = [...this.getQueue(targetTerm)];
      list.push({
        id: `q-${++this.seq}`,
        terminal: targetTerm,
        text,
        created_at: now,
      });
      this.queuesByTerm.set(targetTerm, list);
      savePersistedQueues(this.queuesByTerm);
      this.idleStreakByTerm.set(targetTerm, 0);
      if (list.length === 1) {
        this.queueOpenAnim = false;
        cx.timer.after(18, (cx) => {
          this.queueOpenAnim = true;
          cx.notify();
        });
      }
      this.scrollToBottomSoon(cx);
      cx.notify();
      return;
    }

    this.dispatchNow(text, targetTerm, cx, forceImmediate, null);
  }

  dispatchNow(text, targetTerm, cx, forceFlag = false, queuedItem = null) {
    if (!targetTerm) return;
    const now = Math.floor(Date.now() / 1000);
    this.nowSec = now;
    this.sendingTerms.add(targetTerm);
    this.idleStreakByTerm.set(targetTerm, 0);
    this.lastDispatchAtByTerm.set(targetTerm, now);

    const optId = `opt-${++this.seq}`;
    const optList = [...this.getOptimistic(targetTerm)];
    optList.push({
      id: optId,
      terminal: targetTerm,
      user: text,
      started_at: now,
      duration_sec: null,
      action: "전송됨 · 응답 준비 중",
      action_at: now,
      steps: [],
      trace: "",
      tool_items: [],
      last_cmd: "",
      commands: [],
      diff: [],
      reply: "",
      optimistic: true,
    });
    this.optimisticByTerm.set(targetTerm, optList);
    this.scheduleReveal([`${targetTerm}:${optId}`], cx);

    if (activeContext().terminal === targetTerm) {
      this.stickToBottom = true;
      this.scrollToBottomSoon(cx);
    }
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        // "--" keeps a message such as "- item" from being read as an option
        const args = ["send", ...(forceFlag ? ["--force"] : []), targetTerm, "--", text];
        const res = await hc(args);
        if (res && typeof res.code === "number" && res.code !== 0) {
          throw new Error(res.stderr || `hc send failed (${res.code})`);
        }
        if (queuedItem) {
          const rest = this.getQueue(targetTerm).filter((q) => q.id !== queuedItem.id);
          if (rest.length) this.queuesByTerm.set(targetTerm, rest);
          else this.queuesByTerm.delete(targetTerm);
          savePersistedQueues(this.queuesByTerm);
        }
        if (activeContext().terminal === targetTerm) {
          await cx.sleep(300);
          this.refresh(cx, true);
          await cx.sleep(700);
          this.refresh(cx, false);
        }
      } catch {
        const keptOpt = this.getOptimistic(targetTerm).filter((o) => o.id !== optId);
        if (keptOpt.length) this.optimisticByTerm.set(targetTerm, keptOpt);
        else this.optimisticByTerm.delete(targetTerm);

        const curQ = this.getQueue(targetTerm);
        const alreadyInQ = queuedItem && curQ.some((q) => q.id === queuedItem.id);
        if (!alreadyInQ) {
          const restored = queuedItem ?? { id: `q-${++this.seq}`, terminal: targetTerm, text, created_at: now };
          this.queuesByTerm.set(targetTerm, [restored, ...curQ]);
          savePersistedQueues(this.queuesByTerm);
        }
        this.idleStreakByTerm.set(targetTerm, 0);
      } finally {
        this.sendingTerms.delete(targetTerm);
        cx.notify();
      }
    });
  }

  flushAllQueues(cx) {
    const now = Math.floor(Date.now() / 1000);
    for (const [termAddr, list] of [...this.queuesByTerm.entries()]) {
      if (!list.length) {
        this.queuesByTerm.delete(termAddr);
        continue;
      }
      if (!this.terminalExists(termAddr)) {
        const miss = (this.missingStreakByTerm.get(termAddr) ?? 0) + 1;
        this.missingStreakByTerm.set(termAddr, miss);
        if (miss >= 6) {
          this.queuesByTerm.delete(termAddr);
          this.missingStreakByTerm.delete(termAddr);
          savePersistedQueues(this.queuesByTerm);
          cx.notify();
        }
        continue;
      }
      this.missingStreakByTerm.set(termAddr, 0);

      if (this.sendingTerms.has(termAddr) || this.getOptimistic(termAddr).length > 0) {
        this.idleStreakByTerm.set(termAddr, 0);
        continue;
      }

      const lastSent = this.lastDispatchAtByTerm.get(termAddr) ?? 0;
      if (now - lastSent < 3) {
        this.idleStreakByTerm.set(termAddr, 0);
        continue;
      }

      const st = this.terminalStatus(termAddr);
      if (st === "working" || st === "blocked" || st === "__gone__" || st === "__unknown__") {
        this.idleStreakByTerm.set(termAddr, 0);
        continue;
      }

      const streak = (this.idleStreakByTerm.get(termAddr) ?? 0) + 1;
      this.idleStreakByTerm.set(termAddr, streak);
      if (streak < 2) continue;

      const next = list[0];
      if (next) {
        this.dispatchNow(next.text, next.terminal, cx, false, next);
      }
    }
  }

  sendQueuedNow(termAddr, id, cx) {
    const list = this.getQueue(termAddr);
    const item = list.find((q) => q.id === id);
    if (!item || this.sendingTerms.has(termAddr)) return;
    if (this.terminalExists(item.terminal)) {
      this.dispatchNow(item.text, item.terminal, cx, true, item);
    }
    cx.notify();
  }

  removeQueued(termAddr, id, cx) {
    const rest = this.getQueue(termAddr).filter((q) => q.id !== id);
    if (rest.length) this.queuesByTerm.set(termAddr, rest);
    else this.queuesByTerm.delete(termAddr);
    savePersistedQueues(this.queuesByTerm);
    cx.notify();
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

  renderTurn(turn, idx, t, curTerm) {
    const scopeId = `${curTerm}:${turn.id}`;
    const isOpen = this.expanded.has(scopeId);
    const revealed = this.revealedIds.has(scopeId) || checking();
    const detRevealed = this.revealedIds.has(`det-${scopeId}`) || checking();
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
                .on_click((_e, cx) => this.toggleTrace(scopeId, cx))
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

  renderOption(t, question, qIdx, optIdx, on, canPick) {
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
          .on_click((_e, cx) => this.pick(question, qIdx, optIdx, cx))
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

  renderQuestion(t, question) {
    const picks = this.picksFor(question);
    const busy = this.answeringId === question.id;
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
                this.renderOption(t, question, qIdx, optIdx, picks[qIdx].includes(optIdx), canPick)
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
              .child(textButton("m1-question-skip", "건너뛰기", (_e, cx) => this.answerQuestion(question, {}, cx)))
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
                .on_click((_e, cx) => this.answerQuestion(question, { picks }, cx))
                .child("답변 보내기")
            )
          )
      );
  }

  renderLiveProgress(t, lastTurn) {
    const rawAction = (lastTurn?.action || "작업 진행 중").replace(/\.+$/, "");
    const turnElapsed =
      typeof lastTurn?.started_at === "number" ? fmtElapsed(Math.max(0, this.nowSec - lastTurn.started_at)) : "";
    const stepElapsed =
      typeof lastTurn?.action_at === "number" && lastTurn.action_at !== lastTurn.started_at
        ? fmtElapsed(Math.max(0, this.nowSec - lastTurn.action_at))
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

  // Interactive Message Queue strip scoped strictly to the currently viewed terminal (smooth spring reveal)
  renderQueue(t, termAddr, queue) {
    if (!queue.length) return null;
    const open = this.queueOpenAnim || checking();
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
          .child(div().text_size(10).text_color(t.dim).child("이 창 작업 완료 시 자동 전송"))
      )
      .children(
        queue.map((q, idx) =>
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
                .on_click((_e, cx) => this.sendQueuedNow(termAddr, q.id, cx))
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
                .on_click((_e, cx) => this.removeQueued(termAddr, q.id, cx))
                .child("×")
            )
        )
      );
  }

  renderCommandPreview(t, matches) {
    if (!this.showPalette || matches.length === 0) return null;
    const open = this.paletteOpenAnim || checking();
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
          const active = idx === this.paletteIdx;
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
            .on_click((_e, cx) => this.pickCommand(item, false, cx))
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
                  this.pickCommand(item, true, cx);
                })
                .child("실행 ↵")
            );
        })
      );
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
              .child("Claude Code 또는 Antigravity 세션이 시작되면 대화가 여기에 표시됩니다. 아래에서 / 를 입력하거나 클릭해 명령어 미리보기를 열 수 있습니다.")
          )
      );
    } else {
      for (let i = 0; i < turns.length; i++) {
        streamChildren.push(this.renderTurn(turns[i], i, t, curTerm));
      }
    }
    if (isWorking) {
      streamChildren.push(this.renderLiveProgress(t, lastTurn));
    }
    const question = this.openQuestion();
    if (question) {
      streamChildren.push(this.renderQuestion(t, question));
    } else if (ctx.status === "blocked") {
      const isClaude = curData?.source === "claude";
      // Only a permission prompt has a yes and a no; questions and /model-like dialogs are answered in the PTY
      const canAllow = isClaude ? ctx.waitingFor === PERMISSION_PROMPT : curData?.waiting_for !== "question";
      streamChildren.push(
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
              .on_click((_e, cx) => (isClaude ? this.answerClaude("1", cx) : this.sendQuick("y", cx)))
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
              .on_click((_e, cx) => (isClaude ? this.answerClaude("esc", cx) : this.sendQuick("n", cx)))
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
      .when(curQueue.length > 0, (el) => el.child(this.renderQueue(t, curTerm, curQueue)))
      // Live Slash Command Preview Popover
      .when(this.showPalette && matches.length > 0, (el) => el.child(this.renderCommandPreview(t, matches)))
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
