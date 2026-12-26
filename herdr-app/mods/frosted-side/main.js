// Modified from Herdr's sheet-side mod (github.com/herdrdev/herdr-app, Apache-2.0). See NOTICE.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  focused,
  keys,
  layout,
  layoutOptions,
  machines,
  openOverlay,
  panes,
  props,
  run,
  setAgentOrder,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
  updates,
  window,
} from "herdr";
import { AgentList } from "./agents.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { SpaceList, markFill } from "./spaces.js";
import { tabRows } from "./tree.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

const SAGE = "#8ec49e";
const ROSE = "#e05d6f";
const AMBER = "#e5a54b";
const REMOTE_BLUE = "#8ab4f8";

const cleanTitle = (s) =>
  (s ?? "")
    .replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "")
    .trim();

function ageShort(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(program.color ?? t.foreground)
    : image(program.icon).size(size).flex_none();
}

function statusMark(t, status) {
  if (status === "blocked") {
    return h_flex()
      .h(18)
      .px(6)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .bg("#e05d6f29")
      .border_1()
      .border_color("#e05d6f40")
      .text_color(ROSE)
      .text_size(10)
      .font_semibold()
      .child("Needs you");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") {
    return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  }
  if (status === "done") {
    return slot.child(div().size(7).rounded(4).bg(SAGE));
  }
  return slot; // idle: nothing to show, but the times beside it stay aligned
}

export default class FrostedSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) {
      this.menu = new SidebarMenu(options, cx);
      return;
    }
    this.part = options?.part ?? "tree";
    const persist = !checking();
    this.servers = [];
    this.serversLoading = false;
    this.titles = {};
    this.titlesLoading = false;

    if (this.part === "tree" || this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.agents = new AgentList(cx, persist);
      this.scroll = ScrollHandle.new();
      if (persist) {
        this.startTitlePolling(cx);
      }
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
    } else if (this.part === "servers" && persist) {
      this.refreshServers(cx);
      this.serverTimer = cx.timer.every(8000, (cx) => {
        if (window()?.visible === false) {
          this.serverTimer?.cancel();
          this.serverTimer = null;
          return;
        }
        this.refreshServers(cx);
      });
    }
  }

  // Stops while the window is hidden; render starts it again
  startTitlePolling(cx) {
    if (checking() || this.titleTimer || window()?.visible === false) return;
    this.refreshTitles(cx);
    this.titleTimer = cx.timer.every(6000, (cx) => {
      if (window()?.visible === false) {
        this.titleTimer?.cancel();
        this.titleTimer = null;
        return;
      }
      this.refreshTitles(cx);
    });
  }

  refreshTitles(cx) {
    if (this.titlesLoading) return;
    const allSpaces = spaces();
    const allPanes = panes();
    const allAgents = agents();
    const paneByTab = new Map();
    for (const p of allPanes) {
      const prev = paneByTab.get(p.tab);
      if (!prev || (!prev.program?.agent && p.program?.agent) || (!prev.focused && p.focused)) {
        paneByTab.set(p.tab, p);
      }
    }
    // Resolve titles for ALL tabs across ALL spaces (including Claude Code tabs before first OSC status!)
    const req = [];
    for (const s of allSpaces) {
      for (const tb of s.tabs ?? []) {
        const p = paneByTab.get(tb.id);
        const app = p?.program?.key || p?.program?.name || "";
        const low = app.toLowerCase();
        if (!low.includes("claude") && !low.includes("antigravity") && low !== "agy") continue;
        req.push({
          key: tb.id,
          terminal: p?.terminal || "",
          app,
          cwd: p?.cwd || s.folder || "",
        });
        // A split tab lists each agent, so each needs its own title
        const inTab = allAgents.filter((a) => a.tab === tb.id);
        for (const row of tabRows(tb, inTab, p, allPanes)) {
          const address = row.agent?.address ?? row.pane?.terminal;
          if (!row.split || !address) continue;
          const program = row.agent?.program ?? row.pane?.program;
          req.push({ key: address, terminal: address, app: program?.key || "", cwd: row.pane?.cwd || s.folder || "" });
        }
      }
    }
    if (!req.length) return;
    this.titlesLoading = true;
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/frosted-side/titles.py`;
        const res = await exec("python3", [script, JSON.stringify(req)], { timeout: 3000 });
        if (res.code === 0 && res.stdout.trim()) {
          const parsed = JSON.parse(res.stdout.trim());
          if (parsed && typeof parsed === "object") {
            this.titles = parsed;
            setShared("frosted.titles", parsed);
          }
        }
      } catch {
        // Keep last titles
      } finally {
        this.titlesLoading = false;
        cx.notify();
      }
    });
  }

  refreshServers(cx) {
    if (this.serversLoading) return;
    this.serversLoading = true;
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/frosted-side/servers.py`;
        const res = await exec("python3", [script], { timeout: 4000 });
        if (res.code === 0 && res.stdout.trim()) {
          const parsed = JSON.parse(res.stdout.trim());
          if (Array.isArray(parsed)) this.servers = parsed;
        }
      } catch {
        // Keep previous server list on transient error
      } finally {
        this.serversLoading = false;
        cx.notify();
      }
    });
  }

  button(t, id, glyph, label, action) {
    return h_flex()
      .id(id)
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.dim)
      .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
      .cursor_pointer()
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(icon(glyph, 15));
  }

  search(t, mac, width) {
    const hint = formatShortcut(
      keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys,
      mac
    );
    return h_flex()
      .id("sheet-search")
      .h(30)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(10)
      .gap(8)
      .rounded(9)
      .bg("#0b0c105c")
      .border_1()
      .border_color("#ffffff14")
      .text_color(t.dim)
      .hover((s) => s.bg("#0b0c1082").border_color("#ffffff22").text_color(t.foreground))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(15).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12).child("Search or run"))
      .when(Boolean(hint) && width >= 210, (el) =>
        el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(hint))
      );
  }

  top(t, narrow, mac, width) {
    const label = narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar";
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label, toggleSidebar);
    const hasLights = mac && !window()?.fullscreen;
    if (narrow) {
      const rail = h_flex().size_full().justify_center();
      return hasLights && window()?.titlebar === "none" ? rail : rail.pt(10).items_center().child(toggle);
    }
    if (hasLights) {
      return h_flex()
        .size_full()
        .pt(8)
        .pr(10)
        .gap(6)
        .items_center()
        .justify_end()
        .child(div().text_size(12.5).font_semibold().text_color("#d8dde6").mr(2).child("Herdr"))
        .child(toggle);
    }
    return h_flex().size_full().pt(8).pl(10).pr(8).gap(4).items_center().child(this.search(t, mac, width)).child(toggle);
  }

  heading(t, title) {
    return h_flex()
      .h(28)
      .flex_none()
      .px(8)
      .items_center()
      .justify_between()
      .text_size(11)
      .font_medium()
      .text_color(t.dim)
      .child(title);
  }

  // Opens and closes a space's windows. Closed, it tells how many there are and what needs a look.
  foldButton(t, space, isFolded, count) {
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .when(isFolded && Boolean(space.status) && space.status !== "idle", (el) => el.child(statusMark(t, space.status)))
      .when(isFolded, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(count))))
      .child(
        h_flex()
          .id(`space-fold-${space.id}`)
          .size(20)
          .items_center()
          .justify_center()
          .rounded(5)
          .text_color(t.dim)
          .hover((s) => s.bg("#ffffff16").text_color(t.foreground))
          .cursor_pointer()
          .tooltip(isFolded ? "펼치기" : "접기")
          // Keeps the row from taking the press: it would select the space on release
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.spaces.toggleSpace(space.id, cx);
          })
          .child(icon(`chevron-${isFolded ? "right" : "down"}`, 11))
      );
  }

  // Unified Spaces -> Agents -> Helpers tree (matching Image 1!)
  unifiedTree(t, narrow, mac, width) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = spaces();
    const allAgents = agents();
    const allTerminals = terminals();
    const allPanes = panes();
    const now = Date.now();
    this.agents?.track(allAgents, now);

    if (narrow) {
      return v_flex()
        .size_full()
        .min_h(0)
        .text_size(13)
        .child(
          this.heading(t, "")
            .justify_center()
            .px(0)
            .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new")))
        )
        .child(
          v_flex()
            .id("sheet-spaces")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .mode("hover")
            .children(this.spaces.rows(t, true, allSpaces))
        )
        // On macOS the top toggle gives way to the window buttons, so the rail opens from here.
        .child(
          h_flex()
            .h(28)
            .flex_none()
            .items_center()
            .justify_center()
            .child(
              div()
                .id("sheet-rail-expand")
                .px(6)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .cursor_pointer()
                .tooltip("Expand sidebar")
                .on_click(toggleSidebar)
                .child("»")
            )
        );
    }

    // This tree draws every space at once; checkNew redraws 4x a second until they're marked shown.
    for (const s of allSpaces) this.spaces.shown.add(s.id);

    // Build helper lookup (sub-agents whose parent is an agent)
    const listed = new Map(allAgents.map((a) => [a.address, a.status]));
    const families = new Map();
    for (const k of allTerminals) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const buildHelpers = (parent) =>
      (families.get(parent) ?? []).map((k) => ({
        terminal: k,
        status: listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status),
      }));
    const nestedSet = new Set();
    for (const a of allAgents) {
      for (const h of buildHelpers(a.address)) nestedSet.add(h.terminal.address);
    }

    // Collect agent navigation order across spaces
    const agentsByTab = new Map();
    const navOrder = [];
    for (const s of allSpaces) {
      const mine = allAgents.filter((a) => a.space === s.id && (a.pinned || !nestedSet.has(a.address)));
      for (const a of mine) {
        navOrder.push(a.address);
        if (!agentsByTab.has(a.tab)) agentsByTab.set(a.tab, []);
        agentsByTab.get(a.tab).push(a);
      }
    }
    setAgentOrder(navOrder);

    const leadsByTab = new Map();
    for (const p of allPanes) {
      if (!p.terminal) continue;
      const prev = leadsByTab.get(p.tab);
      if (!prev || (!prev.program?.agent && p.program?.agent) || (!prev.focused && p.focused)) {
        leadsByTab.set(p.tab, p);
      }
    }

    const autoTitles = this.titles ?? shared("frosted.titles") ?? {};
    const windowLabel = (tb, lead, ag, split) => {
      const prog = lead?.program?.name || ag?.program?.name;
      const rawTitle = lead?.title || ag?.title || "";
      const live = cleanTitle(rawTitle);
      const isPath = /^[~/]|^[A-Za-z]:\\/.test(rawTitle.replace(/^[^\p{L}\p{N}~/]+/u, ""));
      const lowLive = (live || "").toLowerCase();
      const addr = lead?.terminal || ag?.address || "";
      const isGeneric =
        !live ||
        live === addr ||
        live === prog ||
        isPath ||
        live.includes("@") ||
        lowLive === "agy" ||
        lowLive === "claude" ||
        lowLive === "antigravity" ||
        lowLive === (lead?.program?.key || ag?.program?.key || "").toLowerCase();
      // 1) Explicit user-given tab name always wins
      // (the agents of a split tab would all get that same name)
      if (!split && tb?.named && tb.name) return tb.name;
      // 2) Live session title resolved from Antigravity / Claude metadata
      const sessionTitle = (!split && autoTitles[tb?.id]) || autoTitles[ag?.address ?? lead?.terminal];
      if (sessionTitle) return sessionTitle;
      // 3) Descriptive terminal OSC title
      if (!isGeneric) return live;
      // 4) Program name (e.g. zsh, Claude Code, nvim) or fallback tab name
      return prog || tb?.name || addr || "Terminal";
    };

    const colors = this.spaces.getColors?.(allSpaces) ?? {};
    const gitMap = this.spaces.git ?? {};
    const shownAgent = focused()?.agent;
    const ms = machines();
    const coreMs = this.spaces.machines ?? [];
    const remoteSet = new Set([
      ...ms.map((m) => m.name).filter(Boolean),
      ...coreMs.map((m) => m.name).filter(Boolean),
      ...allSpaces.map((s) => s.machine).filter(Boolean),
    ]);
    const remoteNames = [...remoteSet].sort((a, b) => a.localeCompare(b));
    const machineOrder = remoteNames.length > 0 ? [null, ...remoteNames] : [null];
    const showMachineHeaders = remoteNames.length > 0;
    const foldedMachines = this.spaces.folded ?? new Set();

    const rows = [];

    for (let mIdx = 0; mIdx < machineOrder.length; mIdx++) {
      const m = machineOrder[mIdx];
      const isRemote = m !== null;
      const machineSpaces = allSpaces.filter((s) => (s.machine ?? null) === m);
      const folded = foldedMachines.has(m);

      if (showMachineHeaders) {
        const mInfo = ms.find((x) => x.name === m);
        const coreInfo = coreMs.find((x) => x.name === m);
        const connected = !isRemote || coreInfo?.state === "connected" || mInfo?.layout === "ready";
        const loading = isRemote && mInfo?.layout === "loading";
        const dotColor = loading ? AMBER : t.dim;
        const statusText = !isRemote
          ? "Local"
          : connected
            ? "SSH"
            : loading
              ? "Connecting"
              : (coreInfo?.state ?? "offline").replace(/_/g, " ");

        rows.push(
          h_flex()
            .id(`tree-machine-${m ?? "local"}`)
            .h(26)
            .px(6)
            .gap(6)
            .flex_none()
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .when(mIdx > 0, (el) => el.mt(8))
            .hover((st) => st.bg("#ffffff0c"))
            .on_click((_e, cx) => {
              if (foldedMachines.has(m)) foldedMachines.delete(m);
              else foldedMachines.add(m);
              this.spaces.save?.("machines.folded", [...foldedMachines]);
              cx.notify();
            })
            .child(
              svg(`mods/workspace-chrome/${isRemote ? "server" : "monitor"}.svg`)
                .size(12.5)
                .flex_none()
                .text_color(isRemote ? REMOTE_BLUE : t.muted)
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(11.5)
                .font_medium()
                .text_color(isRemote ? "#c7d8fa" : t.muted)
                .child(isRemote ? m : "This computer")
            )
            .child(
              h_flex()
                .h(16)
                .px(5)
                .flex_none()
                .items_center()
                .rounded(4)
                .when(isRemote, (pill) =>
                  pill
                    .bg("#8ab4f81a")
                    .border_1()
                    .border_color("#8ab4f833")
                    .text_color(REMOTE_BLUE)
                )
                .when(!isRemote, (pill) =>
                  pill
                    .bg("#ffffff0c")
                    .border_1()
                    .border_color("#ffffff14")
                    .text_color(t.dim)
                )
                .text_size(9.5)
                .font_semibold()
                .child(statusText)
            )
            .when(connected, (el) =>
              el.child(
                h_flex()
                  .id(`tree-machine-add-${m ?? "local"}`)
                  .size(18)
                  .flex_none()
                  .items_center()
                  .justify_center()
                  .rounded(4)
                  .text_size(12)
                  .text_color(t.dim)
                  .hover((st) => st.bg("#ffffff16").text_color(t.foreground))
                  .tooltip(`New space on ${m ?? "This computer"}`)
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("space.new", { machine: m ?? "" });
                  })
                  .child("+")
              )
            )
            .when(!connected, (el) => el.child(div().size(6).rounded(3).flex_none().bg(dotColor)))
            .child(
              svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
                .size(11)
                .flex_none()
                .text_color(t.dim)
            )
        );
      }

      if (folded) continue;

      if (machineSpaces.length === 0 && showMachineHeaders) {
        rows.push(
          h_flex()
            .id(`tree-empty-${m ?? "local"}`)
            .h(26)
            .ml(8)
            .px(8)
            .gap(6)
            .flex_none()
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .text_size(11.5)
            .text_color(t.dim)
            .hover((st) => st.bg("#ffffff0a").text_color(t.foreground))
            .on_click(() => run("space.new", { machine: m ?? "" }))
            .child(svg("mods/workspace-chrome/plus.svg").size(11))
            .child("New space")
        );
        continue;
      }

      for (let idx = 0; idx < machineSpaces.length; idx++) {
        const s = machineSpaces[idx];
        const globalIdx = allSpaces.findIndex((x) => x.id === s.id);
        const spaceTabs = s.tabs ?? [];
        const fill = markFill(t, colors[s.id]);
        const loc = allPanes.find((p) => spaceTabs.some((tb) => tb.id === p.tab) && p.cwd)?.cwd || s.folder;
        const gKey = JSON.stringify([s.machine ?? null, loc]);
        const g = gitMap[gKey] ?? null;

        // Space row (indented subtly under its machine header)
        const visibleTabs = spaceTabs.filter((tb) => !tb.settled);
        const isFolded = this.spaces.foldedSpaces.has(s.id);
        const tail = visibleTabs.length > 0 ? this.foldButton(t, s, isFolded, visibleTabs.length) : null;
        const spaceRow = this.spaces.row({ w: s, i: globalIdx, g, tree: false, tail }, t, fill, -1, allSpaces);
        if (showMachineHeaders) spaceRow.ml(4);
        rows.push(spaceRow);

        // List ALL windows/tabs under this Space (both AI Agents AND regular shell/terminal tabs!)
        if (!isFolded) {
          for (const tb of visibleTabs) {
            const tabAgents = agentsByTab.get(tb.id) ?? [];
            for (const { key, agent: ag, pane: lead, split } of tabRows(tb, tabAgents, leadsByTab.get(tb.id) ?? null, allPanes)) {
              const prog = ag?.program ?? lead?.program ?? null;
              const pic = appIcon(prog, 14, t);
              const st = ag?.status ?? lead?.status ?? tb.status ?? null;
              const changedAt = ag ? (this.agents?.changed?.[ag.address]?.at ?? now) : null;
              const dur = changedAt !== null ? ageShort(now - changedAt) : "";
              const active = split
                ? Boolean(ag?.focused || lead?.focused)
                : Boolean((s.active && tb.active) || ag?.focused || lead?.focused);
              const title = windowLabel(tb, lead, ag, split);

              rows.push(
                h_flex()
                  .id(`tree-tab-${key}`)
                  .relative()
                  .h(30)
                  .ml(showMachineHeaders ? 12 : 8)
                  .pl(active ? 8 : 9) // the border takes the other pixel
                  .pr(9)
                  .gap(8)
                  .flex_none()
                  .items_center()
                  .rounded(8)
                  .cursor_pointer()
                  // The selected window has a warm tint, apart from the neutral grey of its space
                  .when(active, (el) => el.bg("#d9775726").border_1().border_color("#d9775759"))
                  .when(!active, (el) => el.hover((hov) => hov.bg("#ffffff0b")))
                  .tooltip(`${title} (더블클릭으로 이름 변경)`)
                  .on_mouse_down("left", (e) => {
                    if (e.click_count === 2) run("tab.rename", { id: tb.id });
                  })
                  .on_mouse_down("right", (_e, cx) => {
                    cx.stop_propagation();
                    openOverlay({
                      mod: "menu",
                      kind: "popup",
                      width: 200,
                      props: { tab: "tab", target: { id: tb.id, space: s.id } },
                    });
                  })
                  .on_click(() => {
                    if (!s.active) run("space.select", { id: s.id });
                    run("tab.select", { id: tb.id });
                    if (ag?.pane) run("pane.focus", { pane: ag.pane });
                    else if (lead?.pane) run("pane.focus", { pane: lead.pane });
                  })
                  .when(Boolean(pic), (el) => el.child(pic))
                  .when(!pic, (el) =>
                    el.child(svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(t.dim))
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .text_size(12.5)
                      .when(active, (el) => el.font_medium().text_color(t.foreground))
                      .when(!active, (el) => el.text_color(st === "idle" || !st ? t.muted : "#d6dce6"))
                      .child(title)
                  )
                  .when(Boolean(dur) && st !== "blocked", (el) =>
                    el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur))
                  )
                  .when(Boolean(st), (el) => el.child(statusMark(t, st)))
              );

              // Nested sub-agents / helpers under this agent
              for (const a of ag ? [ag] : []) {
                const kids = buildHelpers(a.address);
                for (const kid of kids) {
                  const k = kid.terminal;
                  const kPic = appIcon(k.program, 13, t);
                  const kActive = k.address === shownAgent;
                  rows.push(
                    h_flex()
                      .id(`tree-helper-${a.address}-${k.address}`)
                      .h(26)
                      .ml(showMachineHeaders ? 24 : 20)
                      .px(8)
                      .gap(7)
                      .flex_none()
                      .items_center()
                      .rounded(7)
                      .cursor_pointer()
                      .when(kActive, (el) => el.bg("#ffffff12"))
                      .when(!kActive, (el) => el.hover((hov) => hov.bg("#ffffff09")))
                      .on_click(() =>
                        run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address })
                      )
                      .child(div().text_size(11).text_color(t.dim).child("└"))
                      .when(Boolean(kPic), (el) => el.child(kPic))
                      .child(
                        div()
                          .flex_1()
                          .min_w(0)
                          .truncate()
                          .text_size(12)
                          .text_color(kActive ? t.foreground : t.muted)
                          .child(k.name || k.template || k.program?.name || k.address)
                      )
                      .child(statusMark(t, kid.status))
                  );
                }
              }
            }
          }
        }

        if (idx < machineSpaces.length - 1) {
          rows.push(div().h(4).flex_none());
        }
      }
    }

    return v_flex()
      .size_full()
      .min_h(0)
      .text_size(13)
      .when(searchRow, (el) => el.child(h_flex().flex_none().px(10).pb(4).child(this.search(t, mac, width))))
      .child(
        this.heading(t, "Spaces")
          .mx(6)
          .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new")))
      )
      .child(
        v_flex()
          .id("sheet-tree")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(8)
          .gap(2)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .children(rows)
      );
  }

  // Live Servers section (matching Image 2!)
  serversPanel(t, narrow, cx) {
    if (!checking() && !this.serverTimer && window()?.visible !== false) {
      this.serverTimer = cx.timer.every(8000, (cx) => {
        if (window()?.visible === false) {
          this.serverTimer?.cancel();
          this.serverTimer = null;
          return;
        }
        this.refreshServers(cx);
      });
    }
    if (narrow) return div().size_full();
    const list = this.servers ?? [];

    return v_flex()
      .id("frosted-servers")
      .size_full()
      .min_h(0)
      .px(10)
      .py(8)
      .gap(4)
      .border_t(1)
      .border_color("#ffffff12")
      .child(
        h_flex()
          .h(20)
          .px(4)
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(11.5).font_medium().text_color(t.muted).child("Servers"))
              .child(div().text_size(11).text_color(t.dim).child(String(list.length)))
          )
          .child(
            h_flex()
              .id("servers-refresh")
              .size(18)
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
              .tooltip("Refresh local servers")
              .on_click((_e, cx) => this.refreshServers(cx))
              .child(div().text_size(11).child("↻"))
          )
      )
      .child(
        v_flex()
          .id("servers-list")
          .flex_1()
          .min_h(0)
          .gap(2)
          .overflow_y_scrollbar()
          .mode("hover")
          .when(list.length === 0, (el) =>
            el.child(div().px(4).py(2).text_size(11.5).text_color(t.dim).child("No local dev servers"))
          )
          .children(
            list.map((srv) =>
              h_flex()
                .id(`srv-${srv.port}`)
                .h(24)
                .px(4)
                .gap(7)
                .flex_none()
                .items_center()
                .rounded(6)
                .cursor_pointer()
                .hover((s) => s.bg("#ffffff0c"))
                .tooltip(`Open http://localhost:${srv.port}`)
                .on_click((_e, cx) => {
                  cx.spawn(async () => {
                    try {
                      await exec("open", [`http://localhost:${srv.port}`]);
                    } catch {}
                  });
                })
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(12)
                    .text_color("#d6dce6")
                    .child(srv.name)
                )
                .child(
                  div()
                    .flex_none()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(`${srv.tool} :${srv.port}`)
                )
            )
          )
      );
  }

  // Footer matching Image 2 ("This computer · N agents       ⌘,")
  footer(t, narrow) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const count = agents().length;
    const hostLabel = machine ?? "This computer";
    const summary = `${hostLabel} · ${count} ${count === 1 ? "agent" : "agents"}`;
    const openMachines = () =>
      openOverlay({
        mod: "frosted-side",
        kind: "popup",
        width: 220,
        height: 320,
        props: { menu: "machines" },
      });
    const { app, mode } = updates();
    const hasUpdate = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));

    if (narrow) {
      return h_flex()
        .size_full()
        .items_center()
        .justify_center()
        .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", hostLabel, openMachines).w(22))
        .child(this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings")).w(22));
    }

    return h_flex()
      .size_full()
      .px(10)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color("#ffffff12")
      .child(
        h_flex()
          .id("sheet-machines")
          .h(24)
          .min_w(0)
          .px(4)
          .gap(6)
          .items_center()
          .rounded(6)
          .text_size(11.5)
          .text_color(t.muted)
          .hover((s) => s.bg("#ffffff0e").text_color(t.foreground))
          .cursor_pointer()
          .on_click(openMachines)
          .child(div().min_w(0).truncate().child(summary))
      )
      .child(
        h_flex()
          .id("sheet-settings")
          .relative()
          .h(24)
          .px(6)
          .items_center()
          .justify_center()
          .rounded(6)
          .text_size(11.5)
          .text_color(t.dim)
          .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
          .cursor_pointer()
          .tooltip("Settings (⌘,)")
          .on_click(() => run("app.settings"))
          .child("⌘,")
          .when(hasUpdate, (el) =>
            el.child(div().absolute().top(3).right(2).size(5).rounded_full().bg(AMBER))
          )
      );
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top") rememberWidth(root, node);
    switch (this.part) {
      case "top":
        return this.top(t, narrow, window()?.platform === "macos", width);
      case "servers":
        return this.serversPanel(t, narrow, cx);
      case "foot":
        return this.footer(t, narrow);
      case "agents":
        return this.agents ? v_flex().size_full().children(this.agents.rows(t, narrow)) : div().size_full();
      default:
        if (this.spaces) this.startTitlePolling(cx);
        return this.spaces ? this.unifiedTree(t, narrow, window()?.platform === "macos", width) : div().size_full();
    }
  }
}
