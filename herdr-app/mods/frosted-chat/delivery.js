import { View } from "gpui-kit";
import { agents, appHome, checking, exec, focused, hc, panes, setShared, shared, spaces, terminals } from "herdr";

// A polled Claude status older than this says nothing about now.
const LIVE_STATUS_TTL_MS = 6000;
// How long a sent message waits to show up in the transcript: while the agent works, and otherwise
// (dialog commands such as /model, and /clear, never show up).
const SENT_WAIT_WORKING_SEC = 180;
const SENT_WAIT_IDLE_SEC = 6;

const QUEUE_STORAGE_KEY = "frosted-chat.queues.v1";

const LOST_STORAGE_KEY = "frosted-chat.lost.v1";
const LOST_MAX = 20;
// After this many failed sends a message waits for the person instead of being retried
const SEND_TRIES = 3;
// Polls a terminal must be missing for before it counts as closed
const MISSING_POLLS = 6;

// Instructions given in Flow, for this mod to queue; and what waits in the queues, for Flow to show
const OUTBOX = "frosted.outbox";
const QUEUES = "frosted.queues";
// Shared values outlive the app: an older instruction is from an earlier run, whose terminals are gone
const OUTBOX_MAX_AGE_SEC = 60;

const isMessage = (x) => Boolean(x && typeof x.text === "string" && x.text.trim());

function loadStored(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.error(`frosted-chat: could not save ${key}: ${e}`);
  }
}

function loadPersistedQueues() {
  const raw = loadStored(QUEUE_STORAGE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Map();
  return new Map(
    Object.entries(raw)
      .map(([term, list]) => [term, Array.isArray(list) ? list.filter(isMessage) : []])
      .filter(([, list]) => list.length > 0)
  );
}

function loadLost() {
  const raw = loadStored(LOST_STORAGE_KEY);
  return Array.isArray(raw) ? raw.filter(isMessage) : [];
}

const machineOf = (address) => (address.includes("/") ? address.split("/")[0] : "");

// Why a message can't go out right now: it stays queued, and this isn't a failed try
class Held extends Error {}

function normText(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

export function activeContext() {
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

// What a chat needs to deliver messages: live status, the per-terminal queues, and sending.
export class ChatDelivery extends View {
  initDelivery() {
    // Claude Code reports no status to Herdr; transcript.py reads it from Claude's session file.
    this.liveByTerm = new Map(); // terminal -> { status, waitingFor, at }
    this.pollingStatus = false;
    // Scoped strictly per terminal address + persisted across reloads so queued tasks never vanish
    this.optimisticByTerm = new Map();
    this.localTurnsByTerm = new Map();
    this.queuesByTerm = checking() ? new Map() : loadPersistedQueues();
    // Messages whose terminal closed before they were sent, for the person to reuse or drop
    this.lost = checking() ? [] : loadLost();
    this.sendingTerms = new Set();
    this.idleStreakByTerm = new Map();
    this.missingStreakByTerm = new Map();
    this.lastDispatchAtByTerm = new Map();
    if (!checking()) this.publishQueues();
  }

  publishQueues() {
    const waiting = [...this.queuesByTerm].map(([term, list]) => [
      term,
      list.map((q) => ({ text: q.text, error: q.error ?? "" })),
    ]);
    setShared(QUEUES, Object.fromEntries(waiting));
  }

  takeOutbox(cx) {
    const raw = shared(OUTBOX);
    if (!raw || raw.length === 0) return;
    setShared(OUTBOX, []);
    const now = Math.floor(Date.now() / 1000);
    for (const order of Array.isArray(raw) ? raw : []) {
      if (!isMessage(order) || typeof order.terminal !== "string") continue;
      if (now - (order.created_at ?? 0) > OUTBOX_MAX_AGE_SEC) this.setLost([...this.lost, order]);
      else this.setQueue(order.terminal, [...this.getQueue(order.terminal), order]);
    }
    cx.notify();
  }

  // The active pane, with Claude Code's own status where Herdr has none.
  context() {
    const ctx = activeContext();
    const live = this.freshLive(ctx.terminal);
    return { ...ctx, status: ctx.status ?? live?.status ?? null, waitingFor: live?.waitingFor ?? "" };
  }

  // Without this limit an agent whose status can't be read any more would seem to work forever
  freshLive(termAddr) {
    const live = this.liveByTerm.get(termAddr);
    return live && Date.now() - live.at < LIVE_STATUS_TTL_MS ? live : null;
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
    const live = this.freshLive(termAddr);
    return live ? live.status : "__unknown__";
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

  setQueue(termAddr, list) {
    if (list.length) this.queuesByTerm.set(termAddr, list);
    else this.queuesByTerm.delete(termAddr);
    store(QUEUE_STORAGE_KEY, Object.fromEntries(this.queuesByTerm));
    this.publishQueues();
  }

  setLost(list) {
    this.lost = list.slice(-LOST_MAX);
    store(LOST_STORAGE_KEY, this.lost);
  }

  removeLost(id, cx) {
    this.setLost(this.lost.filter((q) => q.id !== id));
    cx.notify();
  }

  programOf(termAddr) {
    const holder = panes().find((p) => p.terminal === termAddr) ?? terminals().find((tm) => tm.address === termAddr);
    return holder?.program ?? null;
  }

  // Whether an agent reads what is typed there. A shell would run it as a command.
  hasAgent(termAddr) {
    const program = this.programOf(termAddr);
    return (
      Boolean(program?.agent) ||
      /^(claude|antigravity|agy)/.test(program?.key ?? "") ||
      agents().some((a) => a.address === termAddr)
    );
  }

  // Throws Held when typing now would answer a dialog, or run a queued message in a shell
  async checkCanSend(termAddr, isQueued) {
    if (this.programOf(termAddr)?.key?.startsWith("claude")) await this.fetchLive([termAddr]);
    const status = this.terminalStatus(termAddr);
    if (status === "blocked") throw new Held("에이전트가 답을 기다리고 있어 보내지 않았습니다");
    if (status === "__unknown__") throw new Held("에이전트 상태를 확인하지 못했습니다");
    if (isQueued && !this.hasAgent(termAddr)) throw new Held("에이전트가 실행 중일 때만 보낼 수 있습니다");
  }

  getOptimistic(termAddr) {
    if (!termAddr) return [];
    return this.optimisticByTerm.get(termAddr) ?? [];
  }

  getLocalTurns(termAddr) {
    if (!termAddr) return [];
    return this.localTurnsByTerm.get(termAddr) ?? [];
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

    // Without an agent nothing would ever finish, so nothing waits
    const busy =
      this.hasAgent(targetTerm) &&
      (ctx.status === "working" ||
        ctx.status === "blocked" ||
        this.sendingTerms.has(targetTerm) ||
        this.getOptimistic(targetTerm).length > 0 ||
        this.getQueue(targetTerm).length > 0);
    if (!forceImmediate && busy) {
      const list = [
        ...this.getQueue(targetTerm),
        { id: `q-${++this.seq}`, terminal: targetTerm, text, created_at: now },
      ];
      this.setQueue(targetTerm, list);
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

    this.dispatchNow(text, targetTerm, cx);
  }

  dispatchNow(text, targetTerm, cx, queuedItem = null) {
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
        await this.checkCanSend(targetTerm, Boolean(queuedItem));
        // "--" keeps a message such as "- item" from being read as an option
        const res = await hc(["send", targetTerm, "--", text]);
        if (res && typeof res.code === "number" && res.code !== 0) {
          throw new Error(res.stderr || `hc send failed (${res.code})`);
        }
        if (queuedItem) {
          this.setQueue(targetTerm, this.getQueue(targetTerm).filter((q) => q.id !== queuedItem.id));
        }
        if (activeContext().terminal === targetTerm) {
          await cx.sleep(300);
          this.refresh(cx, true);
          await cx.sleep(700);
          this.refresh(cx, false);
        }
      } catch (e) {
        const keptOpt = this.getOptimistic(targetTerm).filter((o) => o.id !== optId);
        if (keptOpt.length) this.optimisticByTerm.set(targetTerm, keptOpt);
        else this.optimisticByTerm.delete(targetTerm);

        const failed = {
          ...(queuedItem ?? { id: `q-${++this.seq}`, terminal: targetTerm, text, created_at: now }),
          error: String(e?.message || e).trim().slice(0, 200),
          tries: (queuedItem?.tries ?? 0) + (e instanceof Held ? 0 : 1),
        };
        const curQ = this.getQueue(targetTerm);
        if (!queuedItem) this.setQueue(targetTerm, [failed, ...curQ]);
        // One the person cancelled meanwhile stays cancelled
        else this.setQueue(targetTerm, curQ.map((q) => (q.id === failed.id ? failed : q)));
        this.queueOpenAnim = true;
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
        // Nothing else known on that machine: the connection is gone, not the terminal
        if (!terminals().some((tm) => machineOf(tm.address) === machineOf(termAddr))) continue;
        const miss = (this.missingStreakByTerm.get(termAddr) ?? 0) + 1;
        this.missingStreakByTerm.set(termAddr, miss);
        if (miss >= MISSING_POLLS) {
          this.setLost([...this.lost, ...list]);
          this.setQueue(termAddr, []);
          this.missingStreakByTerm.delete(termAddr);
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
      if (!this.hasAgent(termAddr) || (list[0].tries ?? 0) >= SEND_TRIES) continue;
      if (st === "working" || st === "blocked" || st === "__gone__" || st === "__unknown__") {
        this.idleStreakByTerm.set(termAddr, 0);
        continue;
      }

      const streak = (this.idleStreakByTerm.get(termAddr) ?? 0) + 1;
      this.idleStreakByTerm.set(termAddr, streak);
      if (streak < 2) continue;

      const next = list[0];
      if (next) {
        this.dispatchNow(next.text, next.terminal, cx, next);
      }
    }
  }

  sendQueuedNow(termAddr, id, cx) {
    const list = this.getQueue(termAddr);
    const item = list.find((q) => q.id === id);
    if (!item || this.sendingTerms.has(termAddr)) return;
    if (this.terminalExists(item.terminal)) {
      this.dispatchNow(item.text, item.terminal, cx, item);
    }
    cx.notify();
  }

  removeQueued(termAddr, id, cx) {
    this.setQueue(termAddr, this.getQueue(termAddr).filter((q) => q.id !== id));
    cx.notify();
  }
}
