const runsAgent = (pane) => Boolean(pane.program?.agent) || /^(claude|antigravity|agy)/.test(pane.program?.key ?? "");

// The sidebar rows of one tab: one per agent, so none is hidden behind the first one. Claude Code
// reports no status, so Herdr leaves it out of agents(): its pane tells. A tab without agents has one row.
export function tabRows(tab, tabAgents, lead, panes) {
  const listed = new Set(tabAgents.map((a) => a.address));
  const found = [
    ...tabAgents.map((agent) => ({ address: agent.address, agent, pane: panes.find((p) => p.pane === agent.pane) ?? null })),
    ...panes
      .filter((p) => p.tab === tab.id && p.terminal && !listed.has(p.terminal) && runsAgent(p))
      .map((pane) => ({ address: pane.terminal, agent: null, pane })),
  ];
  if (found.length < 2) return [{ key: tab.id, agent: tabAgents[0] ?? null, pane: lead, split: false }];
  return found.map(({ address, agent, pane }) => ({ key: `${tab.id}-${address}`, agent, pane, split: true }));
}
