// What Flow shows and in which order, apart from how it is drawn.
import { helperTree, runsAgent } from "./tree.js";

// The agents of a space: those in its tabs, and the ones they started in the background
export function collectAgents(space, panes, agents, terminals) {
  const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
  const statuses = new Map(agents.map((a) => [a.address, a.status]));
  const shown = panes
    .filter((p) => p.terminal && tabs.has(p.tab) && (runsAgent(p) || statuses.has(p.terminal)))
    .map((p) => ({
      terminal: p.terminal, pane: p.pane, tab: p.tab, cwd: p.cwd, program: p.program, name: "", parent: null,
      status: statuses.get(p.terminal) ?? null,
    }));
  const inPanes = new Set(panes.map((p) => p.terminal));
  const helpersOf = helperTree(terminals);
  const helpers = shown.flatMap((agent) =>
    helpersOf(agent.terminal)
      .map((h) => h.terminal)
      .filter((k) => runsAgent(k) && !inPanes.has(k.address))
      .map((k) => ({
        terminal: k.address, pane: null, tab: null, cwd: k.cwd, program: k.program, name: k.name ?? "", parent: k.parent,
        status: statuses.get(k.address) ?? k.status ?? null,
      }))
  );
  return [...shown, ...helpers];
}

// A space's agents may work outside the folder it was made for
export function foldersOf(space, agents) {
  return [...new Set([space.folder, ...agents.map((a) => a.cwd)])].filter(Boolean);
}

// Who gets an instruction: the chosen agent, or before a choice the one in view. When the chosen
// one has closed there is no target, so nobody else gets what was meant for it.
export function pickTarget(agents, chosen, inView) {
  const find = (terminal) => agents.find((a) => a.terminal === terminal) ?? null;
  return chosen ? find(chosen) : find(inView) ?? agents[0] ?? null;
}

// Instructions not delivered yet: those in the chat's queue, then those it hasn't taken over
export function waitingAt(terminal, queues, outbox) {
  const handedOver = (outbox ?? []).filter((o) => o.terminal === terminal).map((o) => ({ text: o.text, error: "" }));
  return [...(queues?.[terminal] ?? []), ...handedOver];
}

// What was read earlier still tells the past, but no longer what an agent does now
export function withoutStatus(info) {
  return Object.fromEntries(Object.entries(info).map(([terminal, read]) => [terminal, { ...read, status: null }]));
}

const STATUSES = { working: "working", blocked: "blocked", error: "blocked", done: "idle", idle: "idle" };

// info: terminal -> what flow.py read. An agent whose status nobody knows is never shown as working.
export function sortIntoSections(agents, info) {
  const items = agents.map((agent) => {
    const read = info[agent.terminal] ?? {};
    return { ...agent, info: read, status: read.status ?? STATUSES[agent.status] ?? null };
  });
  const by = (key) => (a, b) => (a.info[key] ?? 0) - (b.info[key] ?? 0);
  const withStatus = (status) => items.filter((a) => a.status === status);
  return {
    needs: withStatus("blocked").sort(by("action_at")),
    working: withStatus("working").sort(by("started_at")),
    recent: [...withStatus("idle").sort(by("ended_at")).reverse(), ...withStatus(null)],
  };
}

// The first line of a Markdown reply that says something, without the markup
export function plainLine(markdown) {
  const lines = String(markdown ?? "").replace(/```[\s\S]*?(```|$)/g, "").split("\n");
  const line = lines.map((l) => l.trim()).find((l) => l && !l.startsWith("|") && !/^[-*_]{3,}$/.test(l)) ?? "";
  return line
    .replace(/^(#+|[-*>]|\d+\.)\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "");
}

// How a reply sums itself up: agents put the outcome in the first paragraph
export function conclusion(markdown) {
  const blocks = String(markdown ?? "").replace(/```[\s\S]*?(```|$)/g, "").split(/\n\s*\n/);
  let text = "";
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => !/^\s*#/.test(l)).map(plainLine).filter(Boolean);
    text = [text, ...lines].filter(Boolean).join(" ");
    if (text && !text.endsWith(":")) return text;
  }
  return text || plainLine(markdown);
}

const widthOf = (letter) => (/[\u1100-\u11ff\u2e80-\ud7ff\uff00-\uff60]/.test(letter) ? 2 : 1);

// `width` counts Latin letters
export function clip(text, width) {
  const letters = [...text];
  if (letters.reduce((sum, l) => sum + widthOf(l), 0) <= width) return text;
  let used = 1; // the ellipsis
  const end = letters.findIndex((l) => (used += widthOf(l)) > width);
  return `${letters.slice(0, end).join("").trimEnd()}…`;
}

export function ago(sec) {
  if (sec < 60) return "방금";
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`;
  return `${Math.floor(sec / 86400)}일 전`;
}

// Claude Code names a regular schedule in English: "Every 5 minutes". Others stay as they are.
export function everyText(schedule) {
  const [, count = "1", unit] = /^Every (?:(\d+) )?(minute|hour)s?$/.exec(schedule) ?? [];
  if (!unit) return schedule;
  return `${count}${unit === "hour" ? "시간" : "분"}마다`;
}
