// One agent's work as a stream: what is behind it, what is at now, what is still ahead. And where that goes.
import { conclusion, plainLine } from "./sections.js";

const isCommand = (turn) => /^[/!]/.test(turn.user);
const isBusy = (status) => status === "working" || status === "blocked";
const isCurrentStep = (step) => /progress|running|active/.test(step.status);

// The same text can wait twice; its place in the queue changes when an earlier one is delivered
function orderItems(waiting) {
  return waiting.map((w, i) => {
    const nth = waiting.slice(0, i).filter((other) => other.text === w.text).length;
    return { kind: "order", id: `order-${nth}-${w.text}`, label: plainLine(w.text), text: w.text, error: w.error };
  });
}

// A loop goes round at one place: its rounds so far behind now, the one in progress at now, the next one ahead
function placeLoop(loop) {
  if (!loop) return { behind: null, next: null, round: "" };
  const { count, changed, is_alive: isAlive, is_running: isRunning } = loop;
  const finished = isRunning ? count - 1 : count;
  const item = (id, label) => ({ kind: "loop", id, label, loop });
  return {
    behind: finished > 0
      ? { ...item("loop-behind", isAlive ? `${finished}바퀴` : `${finished}바퀴 돌고 끝남`), note: changed === null ? "" : `변화 ${changed}번` }
      : null,
    next: isAlive && loop.next_at ? { ...item("loop-next", "다음 바퀴"), at: loop.next_at } : null,
    round: isAlive ? (isRunning ? `${count}바퀴째` : count ? `${count}바퀴` : "첫 바퀴 전") : "",
  };
}

// How the last work ended, for an agent at rest
function resultOf(status, loop, past) {
  if (status !== "idle") return null;
  const round = loop?.is_alive ? loop.rounds.at(-1) : null;
  const last = round ?? past.at(-1)?.turn;
  if (!last) return null;
  return { text: conclusion(last.reply) || "답 없이 끝났습니다.", endedAt: last.ended_at, files: last.files?.length ?? 0 };
}

// Everything ahead is known: steps the agent planned and instructions waiting for it. Nothing is guessed.
export function buildStream({ info, status }, waiting) {
  const turns = info.turns ?? [];
  const loop = info.loop ?? null;
  const isInRound = Boolean(isBusy(status) && loop?.is_running);
  const current = isBusy(status) && !isInRound ? turns.at(-1) ?? null : null;
  const steps = current || isInRound ? info.steps ?? [] : [];
  const step = steps.find(isCurrentStep);
  const { behind, next, round } = placeLoop(loop);
  const past = (current ? turns.slice(0, -1) : turns)
    .filter((turn) => !isCommand(turn))
    .map((turn) => ({ kind: "turn", id: turn.id, label: plainLine(turn.user), turn }));
  // A loop still going is the nearest thing behind now; a finished one lies where it ended
  const later = behind && !loop.is_alive ? past.filter((p) => (p.turn.ended_at ?? 0) > (loop.ended_at ?? 0)) : [];
  return {
    past: behind ? [...past.filter((p) => !later.includes(p)), behind, ...later] : past,
    result: resultOf(status, loop, past),
    loop: loop?.is_alive ? loop : null,
    next,
    round,
    current,
    steps,
    step: step?.title ?? (isInRound ? plainLine(loop.prompt) : ""),
    done: steps.filter((s) => s.status === "done"),
    left: steps.filter((s) => s.status !== "done" && s !== step),
    orders: orderItems(waiting),
  };
}

// The agent of the list whose stream this one joins, through the helpers in between
function rootOf(agent, agents) {
  const parent = agent.parent && agents.find((a) => a.terminal === agent.parent);
  return parent ? rootOf(parent, agents) : agent;
}

// A stream for each agent the person started, with those it started. Streams with an open question come first.
export function gatherStreams(agents) {
  const streams = agents
    .filter((agent) => rootOf(agent, agents) === agent)
    .map((agent) => ({ agent, helpers: agents.filter((a) => a !== agent && rootOf(a, agents) === agent) }));
  const isAsking = ({ agent, helpers }) => [agent, ...helpers].some((a) => a.status === "blocked");
  return [...streams.filter(isAsking), ...streams.filter((s) => !isAsking(s))];
}

const CREW_ORDER = ["blocked", "working", null, "idle"];

// Everyone working for an agent: subagents inside its session, and agents in terminals of their own
export function crewOf(agent, helpers) {
  const inside = (agent.info.subagents ?? []).map((s) => ({ ...s, id: `sub-${s.id}`, agent: null, text: s.reply }));
  const started = helpers.map((h) => ({
    id: `helper-${h.terminal}`, name: h.name || h.title, status: h.status, agent: h,
    text: { blocked: h.info.question, working: h.info.action, idle: h.info.reply }[h.status],
    started_at: h.info.started_at, ended_at: h.info.ended_at,
  }));
  const rank = (member) => CREW_ORDER.indexOf(member.status);
  return [...inside, ...started].sort((a, b) => rank(a) - rank(b) || (b.ended_at ?? 0) - (a.ended_at ?? 0));
}

export function crewNote(crew) {
  const count = (status) => crew.filter((member) => member.status === status).length;
  if (count("blocked")) return { text: `${count("blocked")}개 답을 기다림`, status: "blocked" };
  if (count("working")) return { text: `${count("working")}개 일하는 중`, status: "working" };
  return count("idle") === crew.length ? { text: "모두 끝남", status: "idle" } : { text: "상태 모름", status: null };
}

// `size` items, `offset` items back from the newest; `start` older ones and `newer` ones are out of view
export function pastWindow(past, offset, size) {
  const end = Math.max(Math.min(size, past.length), past.length - offset);
  const start = Math.max(0, end - size);
  return { items: past.slice(start, end), start, newer: past.length - end };
}

export const LANE_H = 180;
const MID_Y = 86;
const WAVE = 9;
const GAP = 8;

export const waveY = (x, width, seed) => MID_Y + WAVE * Math.sin((x / width) * Math.PI * 2.4 + seed);

// Points across, in pixels. Neighbouring labels go above and below, so each has two gaps of room.
export function layoutFor(width) {
  const cardW = Math.min(260, Math.max(170, Math.round(width * 0.285)));
  const now = width / 2;
  const side = (width - cardW) / 2;
  const past = [0.14, 0.42, 0.71].map((part) => part * side);
  const labelW = Math.min(156, 2 * 0.29 * side - 4);
  const todoW = Math.min(130, side * 0.4);
  return {
    width, now, cardW, past, labelW, todoW,
    future: [0.29, 0.57, 0.85].map((part) => now + cardW / 2 + part * side),
    // The oldest point is too near the edge for a centred label
    firstLabel: [Math.max(0, past[0] - 6), past[2] - labelW / 2 - GAP],
  };
}
