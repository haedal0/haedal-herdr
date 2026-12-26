import "./herdr-stub.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { clip, conclusion, withoutStatus, ago, everyText, collectAgents, foldersOf, pickTarget, waitingAt, plainLine, sortIntoSections } = await import("../herdr-app/mods/frosted-flow/sections.js");

const claude = { key: "claude", name: "Claude Code", agent: true };
const shell = { key: "zsh", name: "zsh" };
const space = { id: "s1", tabs: [{ id: "a" }, { id: "b" }] };
const pane = (terminal, tab, program = claude) => ({ pane: `p-${terminal}`, terminal, tab, program });

test("collects the agents of this space only, Claude Code without a status included", () => {
  const panes = [pane("t1", "a"), pane("t2", "b", shell), pane("t3", "elsewhere")];
  const got = collectAgents(space, panes, [], []);
  assert.deepEqual(got.map((a) => [a.terminal, a.status]), [["t1", null]]);
});

test("agents started by an agent are listed too, other helpers aren't", () => {
  const terminals = [
    { address: "t5", parent: "t1", state: "live", program: { key: "antigravity", agent: true }, name: "review", status: "working" },
    { address: "t6", parent: "t1", state: "live", program: shell },
  ];
  const got = collectAgents(space, [pane("t1", "a")], [], terminals);
  assert.deepEqual(got.map((a) => [a.terminal, a.parent, a.pane, a.name]), [["t1", null, "p-t1", ""], ["t5", "t1", null, "review"]]);
});

test("a helper with its own tab is listed once", () => {
  const terminals = [{ address: "t2", parent: "t1", state: "live", program: claude }];
  const got = collectAgents(space, [pane("t1", "a"), pane("t2", "b")], [], terminals);
  assert.deepEqual(got.map((a) => a.terminal), ["t1", "t2"]);
});

const ids = (list) => list.map((a) => a.terminal);

test("sorts agents by what they need from the person", () => {
  const agents = ["ask", "work", "rest", "mystery"].map((terminal) => ({ terminal, status: null }));
  const info = { ask: { status: "blocked" }, work: { status: "working" }, rest: { status: "idle" } };
  const got = sortIntoSections(agents, info);
  assert.deepEqual([ids(got.needs), ids(got.working), ids(got.recent)], [["ask"], ["work"], ["rest", "mystery"]]);
  assert.equal(got.recent[1].status, null);
});

test("Herdr's status counts when the session has none", () => {
  const got = sortIntoSections([{ terminal: "a", status: "working" }, { terminal: "b", status: "done" }], { a: { status: null } });
  assert.deepEqual([ids(got.working), ids(got.recent), got.recent[0].status], [["a"], ["b"], "idle"]);
});

test("the longest wait and the newest result come first", () => {
  const agents = ["w1", "w2", "r1", "r2"].map((terminal) => ({ terminal, status: null }));
  const got = sortIntoSections(agents, {
    w1: { status: "blocked", action_at: 50 }, w2: { status: "blocked", action_at: 20 },
    r1: { status: "idle", ended_at: 10 }, r2: { status: "idle", ended_at: 90 },
  });
  assert.deepEqual([ids(got.needs), ids(got.recent)], [["w2", "w1"], ["r2", "r1"]]);
});

test("a reply is cut to one plain line", () => {
  assert.equal(plainLine("\n## 결과\n\n- a"), "결과");
  assert.equal(plainLine("**Fixed** the `login` [page](http://x)."), "Fixed the login page.");
  assert.equal(plainLine("```\ncode\n```\nAfter"), "After");
  assert.equal(plainLine("| a |\n| - |"), "");
  assert.equal(plainLine(undefined), "");
});

test("ages read naturally", () => {
  assert.deepEqual([5, 480, 7200, 200000].map((s) => ago(s)), ["방금", "8분 전", "2시간 전", "2일 전"]);
  assert.equal(ago(-3), "방금");
});

// Herdr doesn't let a mod import another mod's files, so Flow has copies
test("files shared with other mods are the same", () => {
  const read = (path) => readFileSync(new URL(`../herdr-app/mods/${path}`, import.meta.url), "utf8");
  assert.equal(read("frosted-flow/tree.js"), read("frosted-side/tree.js"));
  assert.equal(read("frosted-flow/ui.js"), read("frosted-chat/ui.js"));
});

test("a space covers its own folder and those its agents work in", () => {
  assert.deepEqual(foldersOf({ folder: "/a" }, [{ cwd: "/b" }, { cwd: "/a" }, { cwd: "" }]), ["/a", "/b"]);
  assert.deepEqual(foldersOf({ folder: "" }, []), []);
});

test("instructions go to the chosen agent, else to the one in view", () => {
  const agents = [{ terminal: "a" }, { terminal: "b" }, { terminal: "c" }];
  assert.equal(pickTarget(agents, "c", "b").terminal, "c");
  assert.equal(pickTarget(agents, "", "b").terminal, "b");
  assert.equal(pickTarget(agents, "", "elsewhere").terminal, "a");
  assert.equal(pickTarget([], "", "b"), null);
});

test("no other agent gets an instruction meant for one that closed", () => {
  assert.equal(pickTarget([{ terminal: "a" }], "closed", "a"), null);
});

test("shows what waits at an agent: queued in Chat, then just handed over", () => {
  const queues = { a: [{ text: "one", error: "boom" }] };
  const outbox = [{ terminal: "a", text: "two" }, { terminal: "b", text: "x" }];
  assert.deepEqual(waitingAt("a", queues, outbox), [{ text: "one", error: "boom" }, { text: "two", error: "" }]);
  assert.deepEqual(waitingAt("z", undefined, undefined), []);
});

const { crewNote, crewOf, gatherStreams, buildStream, pastWindow, layoutFor } = await import("../herdr-app/mods/frosted-flow/river.js");
const turn = (id, user = id) => ({ id, user, reply: "", files: [], ended_at: 1 });
const step = (title, status) => ({ title, status });

test("a working agent's last request is now, the ones before it are past", () => {
  const got = buildStream({ status: "working", info: { turns: [turn("a"), turn("/model"), turn("b")] } }, []);
  assert.deepEqual([idsOf(got.past), got.current.id], [["a"], "b"]);
});

test("a resting agent has everything behind it", () => {
  const got = buildStream({ status: "idle", info: { turns: [turn("a"), turn("b")], steps: [step("x", "pending")] } }, []);
  assert.deepEqual([idsOf(got.past), got.current, got.left], [["a", "b"], null, []]);
});

test("the plan is split at now, with the step in progress between", () => {
  const steps = [step("x", "done"), step("y", "in_progress"), step("z", "pending")];
  const got = buildStream({ status: "working", info: { turns: [turn("a")], steps } }, []);
  assert.deepEqual([got.done, got.step, got.left].map((v) => (Array.isArray(v) ? v.map((s) => s.title) : v)), [["x"], "y", ["z"]]);
});

test("waiting instructions lie ahead and keep their id when an earlier one is delivered", () => {
  const agent = { status: "working", info: { turns: [turn("a")] } };
  const wait = (...texts) => buildStream(agent, texts.map((text) => ({ text, error: "" }))).orders.map((o) => o.id);
  assert.equal(new Set(wait("same", "same")).size, 2);
  assert.equal(wait("first", "second")[1], wait("second")[0]);
});

test("an agent nothing was read from has an empty stream", () => {
  const got = buildStream({ status: null, info: {} }, []);
  assert.deepEqual([got.past, got.done, got.left, got.orders, got.step], [[], [], [], [], ""]);
});

test("pages through the past from the newest and stops at the oldest", () => {
  const past = ["1", "2", "3", "4", "5"];
  assert.deepEqual(pastWindow(past, 0, 3), { items: ["3", "4", "5"], start: 2, newer: 0 });
  assert.deepEqual(pastWindow(past, 3, 3), { items: ["1", "2", "3"], start: 0, newer: 2 });
  assert.deepEqual(pastWindow([], 0, 3), { items: [], start: 0, newer: 0 });
});

test("labels keep clear of each other, the card and the edges at any width", () => {
  for (const width of [480, 620, 888, 1400]) {
    const l = layoutFor(width);
    const box = (x, w) => [x - w / 2, x + w / 2];
    const card = [l.now - l.cardW / 2, l.now + l.cardW / 2];
    const near = box(l.past[2], l.labelW);
    assert.ok(near[1] <= card[0] && l.firstLabel[0] >= 0 && l.firstLabel[1] <= near[0], `past at ${width}`);
    assert.ok(l.firstLabel[1] <= card[0] - l.todoW, `todo at ${width}`);
    assert.ok(box(l.future[0], l.labelW)[0] >= card[1] && box(l.future[1], l.labelW)[1] <= width, `future at ${width}`);
  }
});

const agentAt = (terminal, status, extra = {}) => ({ terminal, status, title: terminal, name: "", parent: null, info: {}, ...extra });

test("agents started by an agent join its stream, through the helpers in between", () => {
  const all = [agentAt("a", "working"), agentAt("b", "idle"), agentAt("a1", "working", { parent: "a" }), agentAt("a2", "idle", { parent: "a1" })];
  const got = gatherStreams(all).map(({ agent, helpers }) => [agent.terminal, helpers.map((h) => h.terminal)]);
  assert.deepEqual(got, [["a", ["a1", "a2"]], ["b", []]]);
});

test("a stream whose helper waits for an answer moves up", () => {
  const all = [agentAt("h", "blocked", { parent: "b" }), agentAt("a", "working"), agentAt("b", "working")];
  assert.deepEqual(gatherStreams(all).map((s) => s.agent.terminal), ["b", "a"]);
});

test("a helper whose starter isn't listed keeps its own stream", () => {
  assert.deepEqual(gatherStreams([agentAt("h", "working", { parent: "gone" })]).map((s) => s.agent.terminal), ["h"]);
});

test("the crew lists who waits for an answer first and what finished last, newest first", () => {
  const sub = (id, status, ended_at = null) => ({ id, name: id, status, ended_at });
  const agent = agentAt("a", "working", { info: { subagents: [sub("old", "idle", 5), sub("new", "idle", 9), sub("busy", "working")] } });
  const crew = crewOf(agent, [agentAt("t8", null), agentAt("t9", "blocked", { name: "docs", info: { question: "Which?" } })]);
  assert.deepEqual(crew.map((c) => c.name), ["docs", "busy", "t8", "new", "old"]);
  assert.deepEqual([crew[0].agent.terminal, crew[0].text, crew[1].agent], ["t9", "Which?", null]);
});

test("the crew is summed up by what matters most", () => {
  const crew = (...statuses) => statuses.map((status) => ({ status }));
  assert.deepEqual(crewNote(crew("blocked", "working", "idle")), { text: "1개 답을 기다림", status: "blocked" });
  assert.deepEqual(crewNote(crew("working", "working", null)), { text: "2개 일하는 중", status: "working" });
  assert.deepEqual(crewNote(crew(null, "idle")), { text: "상태 모름", status: null });
  assert.deepEqual(crewNote(crew("idle", "idle")), { text: "모두 끝남", status: "idle" });
});

const loopAt = (extra) => ({ prompt: "check", count: 3, changed: 1, schedule: "", next_at: 200, ended_at: 90, is_alive: true, is_running: false, rounds: [], ...extra });

test("a waiting loop has its rounds behind now and the next one ahead", () => {
  const got = buildStream({ status: "idle", info: { turns: [turn("a")], loop: loopAt() } }, []);
  assert.deepEqual(got.past.map((p) => [p.kind, p.label]), [["turn", "a"], ["loop", "3바퀴"]]);
  assert.deepEqual([got.next.at, got.round], [200, "3바퀴"]);
});

test("the round in progress is at now, not behind it", () => {
  const got = buildStream({ status: "working", info: { turns: [turn("a")], loop: loopAt({ is_running: true, next_at: null }) } }, []);
  assert.deepEqual(got.past.map((p) => p.label), ["a", "2바퀴"]);
  assert.deepEqual([got.round, got.next, got.step], ["3바퀴째", null, "check"]);
});

test("the first round has nothing behind it, and a finished loop nothing ahead", () => {
  const first = buildStream({ status: "working", info: { turns: [], loop: loopAt({ count: 1, is_running: true }) } }, []);
  assert.deepEqual(first.past, []);
  const over = buildStream({ status: "idle", info: { turns: [], loop: loopAt({ is_alive: false }) } }, []);
  assert.deepEqual([over.past[0].label, over.next, over.round], ["3바퀴 돌고 끝남", null, ""]);
});

test("a loop that ended earlier lies before later requests", () => {
  const later = { ...turn("b"), ended_at: 500 };
  const got = buildStream({ status: "idle", info: { turns: [{ ...turn("a"), ended_at: 50 }, later], loop: loopAt({ is_alive: false }) } }, []);
  assert.deepEqual(got.past.map((p) => p.label), ["a", "3바퀴 돌고 끝남", "b"]);
});

test("regular schedules are told in Korean, others as they are", () => {
  assert.deepEqual(["Every minute", "Every 5 minutes", "Every 2 hours", "Weekdays at 9:00 AM", ""].map(everyText), ["1분마다", "5분마다", "2시간마다", "Weekdays at 9:00 AM", ""]);
});

test("after a failed read nobody is shown as working", () => {
  const got = sortIntoSections([{ terminal: "a", status: null }], withoutStatus({ a: { status: "working", title: "x" } }));
  assert.deepEqual([got.working, got.recent[0].status, got.recent[0].info.title], [[], null, "x"]);
});

test("the conclusion is the first paragraph that says something, without markup", () => {
  assert.equal(conclusion("## 결과\n\n**세 곳**을 고쳤습니다.\n`npm test`도 통과합니다.\n\n- 자세히"), "세 곳을 고쳤습니다. npm test도 통과합니다.");
  assert.equal(conclusion("```\ncode\n```\n\n| a |\n|---|\n\n끝났습니다."), "끝났습니다.");
  assert.equal(conclusion("결과는 다음과 같습니다:\n\n- 속도 2배"), "결과는 다음과 같습니다: 속도 2배");
  assert.deepEqual([conclusion("## 완료"), conclusion(""), conclusion(null)], ["완료", "", ""]);
});

test("long text is cut to a width, Korean letters counting double", () => {
  assert.deepEqual([clip("가나다라", 8), clip("가나다라마", 8), clip("abcdefgh", 8), clip("abc defghi", 8)], ["가나다라", "가나다…", "abcdefgh", "abc def…"]);
});

test("an agent at rest shows how its last request ended", () => {
  const turns = [{ ...turn("a"), reply: "하나." }, { ...turn("b"), reply: "둘.", files: ["x"], ended_at: 7 }, { ...turn("/model"), reply: "Set model" }];
  const at = (status, info = { turns }) => buildStream({ status, info }, []).result;
  assert.deepEqual(at("idle"), { text: "둘.", endedAt: 7, files: 1 });
  assert.deepEqual([at("working"), at("blocked"), at(null), at("idle", {})], [null, null, null, null]);
  assert.equal(at("idle", { turns: [turn("a")] }).text, "답 없이 끝났습니다.");
});

test("a waiting loop shows how its last round ended", () => {
  const rounds = [{ nth: 1, reply: "아직 배포 중입니다.", ended_at: 5 }];
  const got = buildStream({ status: "idle", info: { turns: [turn("a")], loop: loopAt({ rounds }) } }, []);
  assert.deepEqual(got.result, { text: "아직 배포 중입니다.", endedAt: 5, files: 0 });
});

function idsOf(list) {
  return list.map((item) => item.id);
}
