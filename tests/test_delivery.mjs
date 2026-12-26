// Run: node --test tests/*.mjs
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./herdr-stub.mjs";

const { ChatDelivery } = await import("../herdr-app/mods/frosted-chat/delivery.js");

const CLAUDE = { key: "claude", name: "Claude Code", agent: true };
const ZSH = { key: "shell", name: "zsh", agent: false, shell: true };
const AGY = { key: "antigravity", name: "Antigravity", agent: true };

let sent, store, world, spawned;
const cx = {
  notify() {},
  sleep: async () => {},
  timer: { after() {} },
  spawn(fn) { spawned.push(fn(cx)); },
};
const settle = async () => { while (spawned.length) await spawned.shift(); };

class Chat extends ChatDelivery {
  seq = 0;
  refresh() {}
  scheduleReveal() {}
  scrollToBottomSoon() {}
}

function chat(queue = []) {
  if (queue.length) store["frosted-chat.queues.v1"] = JSON.stringify({ t1: queue });
  const c = new Chat();
  c.initDelivery();
  return c;
}
const item = (text, id = text) => ({ id, terminal: "t1", text, created_at: 1 });
const texts = (c) => c.getQueue("t1").map((q) => q.text);
// Polls as the timer does; the clock moves so the pause after a send is over
async function flush(c, times = 2) {
  for (let i = 0; i < times; i++) {
    c.lastDispatchAtByTerm.clear();
    c.optimisticByTerm.clear();
    c.flushAllQueues(cx);
    await settle();
  }
}

beforeEach(() => {
  sent = [];
  spawned = [];
  store = {};
  world = { program: AGY, status: "idle", live: null, exists: true, others: true, sendCode: 0 };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const pane = () => ({ pane: "p1", tab: "tb", terminal: "t1", focused: true, program: world.program, status: world.status, cwd: "/x" });
  globalThis.H = {
    agents: () => [],
    appHome: () => "/app",
    checking: () => false,
    exec: async () => ({ code: 0, stdout: JSON.stringify({ t1: world.live }) }),
    focused: () => ({ pane: "p1", terminal: "t1" }),
    hc: async (args) => { sent.push(args); return { code: world.sendCode, stderr: world.sendCode ? "no such terminal" : "" }; },
    panes: () => (world.exists ? [pane()] : []),
    spaces: () => [{ active: true, tabs: [{ id: "tb", active: true }] }],
    terminals: () => (world.others ? [{ address: "t9", state: "live", program: ZSH }] : []),
  };
});

test("sends a queued message once the agent is idle", async () => {
  const c = chat([item("next")]);
  await flush(c);
  assert.deepEqual(sent, [["send", "t1", "--", "next"]]);
  assert.deepEqual(texts(c), []);
});

test("keeps a queued message when the agent has quit to a shell", async () => {
  Object.assign(world, { program: ZSH, status: null });
  const c = chat([item("rm the old files")]);
  await flush(c, 5);
  c.sendQueuedNow("t1", "rm the old files", cx);
  await settle();
  assert.deepEqual(sent, []);
  assert.deepEqual(texts(c), ["rm the old files"]);
});

test("send now waits for an open approval dialog", async () => {
  world.status = "blocked";
  const c = chat([item("next")]);
  c.sendQueuedNow("t1", "next", cx);
  await settle();
  assert.deepEqual(sent, []);
  assert.deepEqual(texts(c), ["next"]);
});

test("running a command from the list queues it behind an open dialog", async () => {
  world.status = "blocked";
  const c = chat();
  c.dispatchOrQueue("/model", cx, true);
  await settle();
  assert.deepEqual(sent, []);
  assert.deepEqual(texts(c), ["/model"]);
});

test("looks again for a Claude dialog that opened since the last poll", async () => {
  Object.assign(world, { program: CLAUDE, status: null, live: { status: "blocked", waiting_for: "permission prompt" } });
  const c = chat();
  c.setLive("t1", { status: "idle" });
  c.dispatchOrQueue("/model", cx, true);
  await settle();
  assert.deepEqual(sent, []);
  assert.deepEqual(texts(c), ["/model"]);
});

test("send now interrupts a working agent without forcing", async () => {
  world.status = "working";
  const c = chat([item("next")]);
  c.sendQueuedNow("t1", "next", cx);
  await settle();
  assert.deepEqual(sent, [["send", "t1", "--", "next"]]);
});

test("a message typed to a plain shell is sent, not queued", async () => {
  Object.assign(world, { program: ZSH, status: null });
  const c = chat();
  c.dispatchOrQueue("ls", cx);
  c.dispatchOrQueue("pwd", cx);
  await settle();
  assert.deepEqual(sent.map((a) => a.at(-1)), ["ls", "pwd"]);
});

test("a failing message shows why and stops retrying after three tries", async () => {
  world.sendCode = 1;
  const c = chat([item("next")]);
  await flush(c, 20);
  assert.equal(sent.length, 3);
  assert.equal(c.getQueue("t1")[0].error, "no such terminal");
  world.sendCode = 0;
  c.sendQueuedNow("t1", "next", cx);
  await settle();
  assert.deepEqual(texts(c), []);
});

test("messages of a closed terminal are kept apart, across reloads", async () => {
  world.exists = false;
  const c = chat([item("a"), item("b")]);
  await flush(c, 10);
  assert.deepEqual(c.lost.map((q) => q.text), ["a", "b"]);
  assert.deepEqual(texts(c), []);
  const again = chat();
  assert.deepEqual(again.lost.map((q) => q.text), ["a", "b"]);
  again.removeLost("a", cx);
  assert.deepEqual(chat().lost.map((q) => q.text), ["b"]);
});

test("a lost connection to Herdr is not a closed terminal", async () => {
  Object.assign(world, { exists: false, others: false });
  const c = chat([item("a")]);
  await flush(c, 10);
  assert.deepEqual(texts(c), ["a"]);
});

test("a dropped remote machine is not a closed terminal", async () => {
  store["frosted-chat.queues.v1"] = JSON.stringify({ "dev/t2": [{ id: "a", terminal: "dev/t2", text: "a" }] });
  const c = chat();
  await flush(c, 10);
  assert.equal(c.getQueue("dev/t2").length, 1);
});
