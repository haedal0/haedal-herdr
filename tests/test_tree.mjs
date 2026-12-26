// Run: node --test tests/*.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { tabRows } from "../herdr-app/mods/frosted-side/tree.js";

const AGY = { key: "antigravity", agent: true };
const CLAUDE = { key: "claude", agent: true };
const ZSH = { key: "shell", agent: false };
const tab = { id: "tb1" };
const pane = (n, program) => ({ pane: `p${n}`, terminal: `t${n}`, tab: "tb1", program });
const agent = (n, status) => ({ address: `t${n}`, pane: `p${n}`, status });

test("a tab without agents has one row", () => {
  const panes = [pane(1, ZSH), pane(2, ZSH)];
  assert.deepEqual(tabRows(tab, [], panes[0], panes), [{ key: "tb1", agent: null, pane: panes[0], split: false }]);
});

test("one agent beside a shell takes the tab's row", () => {
  const panes = [pane(1, AGY), pane(2, ZSH)];
  const a = agent(1, "idle");
  assert.deepEqual(tabRows(tab, [a], panes[0], panes), [{ key: "tb1", agent: a, pane: panes[0], split: false }]);
});

test("every agent of a split tab has its own row and pane", () => {
  const panes = [pane(1, AGY), pane(2, AGY)];
  const [a, b] = [agent(1, "working"), agent(2, "blocked")];
  assert.deepEqual(tabRows(tab, [a, b], panes[0], panes), [
    { key: "tb1-t1", agent: a, pane: panes[0], split: true },
    { key: "tb1-t2", agent: b, pane: panes[1], split: true },
  ]);
});

test("Claude Code gets a row though Herdr doesn't list it as an agent", () => {
  const panes = [pane(1, AGY), pane(2, CLAUDE), { ...pane(3, CLAUDE), tab: "other" }];
  const a = agent(1, "idle");
  assert.deepEqual(tabRows(tab, [a], panes[0], panes), [
    { key: "tb1-t1", agent: a, pane: panes[0], split: true },
    { key: "tb1-t2", agent: null, pane: panes[1], split: true },
  ]);
});
