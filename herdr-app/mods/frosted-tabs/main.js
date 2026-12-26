import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { agents, layout, openOverlay, panes, run, shared, spaces, theme, window } from "herdr";

const ROSE = "#e05d6f";

const clean = (s) =>
  (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function tabLabel(tab, lead, autoTitles) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (tab.named && tab.name) return tab.name;
  const resolved = autoTitles?.[tab.id];
  if (resolved) return resolved;
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const isPath = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== lead.terminal &&
    live !== prog &&
    !isPath &&
    !live.includes("@") &&
    live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

export default class FrostedTabs extends View {
  init() {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
  }

  render() {
    const t = theme();
    const root = layout();
    const allSpaces = spaces();
    const space = allSpaces.find((s) => s.active) ?? allSpaces[0];
    const shown = space?.tabs ?? [];
    const allPanes = panes();
    const allAgents = agents();
    const w = window();
    const stop = (_e, cx) => cx.stop_propagation();

    const workingCount = allAgents.filter((a) => a.status === "working").length;
    const blockedCount = allAgents.filter((a) => a.status === "blocked").length;

    const sidebar = findNode(root, "sidebar");
    const mainStack = findNode(root, "main-stack");
    const activeView = mainStack?.active ?? "pty";
    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const panelOpen = Boolean(panel && !panel.hidden);
    const activeStack = body?.active ?? "files";

    const selectMainView = (viewId) => {
      run("layout.select", { stack: "main-stack", child: viewId });
    };

    const selectRightTab = (childId) => {
      if (panelOpen && activeStack === childId) {
        run("layout.hide", { id: "panel" });
      } else {
        run("layout.select", { stack: "panel-body", child: childId });
        run("layout.show", { id: "panel" });
      }
    };

    const autoTitles = shared("frosted.titles") ?? {};
    const tabItem = (tab, idx) => {
      const lead =
        allPanes.find((p) => p.tab === tab.id && p.program?.agent) ??
        allPanes.find((p) => p.tab === tab.id);
      const program = lead?.program;
      const name = tabLabel(tab, lead, autoTitles);
      const ink = tab.active ? t.foreground : t.muted;

      return h_flex()
        .id(`ftab-${tab.id}`)
        .h(28)
        .px(10)
        .gap(6)
        .flex_none()
        .items_center()
        .rounded(8)
        .text_size(12.5)
        .cursor_pointer()
        .when(tab.active, (el) =>
          el
            .bg("#ffffff16")
            .border_1()
            .border_color("#ffffff1c")
            .font_medium()
        )
        .when(!tab.active, (el) => el.hover((s) => s.bg("#ffffff0c").text_color(t.foreground)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = tab.id;
          if (e.click_count === 2) run("tab.rename", { id: tab.id });
        })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== tab.id && shown.some((x) => x.id === from)) {
            run("tab.move", { id: from, index: idx + 1 });
          } else {
            run("tab.select", { id: tab.id });
          }
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({
            mod: "menu",
            kind: "popup",
            width: 200,
            props: { tab: "tab", target: { id: tab.id, space: space.id } },
          });
        })
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(tab.active ? 1 : 0.65)
              .child(
                program.tint
                  ? svg(program.icon).size(13).text_color(program.color ?? ink)
                  : image(program.icon).size(13)
              )
          )
        )
        .child(div().min_w(0).max_w(160).truncate().child(name))
        .when(tab.status === "working", (el) =>
          el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
        )
        .when(tab.status === "blocked" || tab.status === "done", (el) =>
          el.child(div().size(6).rounded(3).bg(t[tab.status]))
        )
        .when(tab.active, (el) =>
          el.child(
            div()
              .id(`ftab-close-${tab.id}`)
              .flex_none()
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Close tab")
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                run("tab.close", { id: tab.id });
              })
              .child(svg("mods/pane/close.svg").size(11))
          )
        );
    };

    const segItem = (id, label, iconPath) => {
      const on = panelOpen && activeStack === id;
      return h_flex()
        .id(`fp-${id}`)
        .h(22)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(11.5)
        .when(on, (el) => el.bg("#ffffff1c").text_color(t.foreground).font_medium())
        .when(!on, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_mouse_down("left", stop)
        .on_click(() => selectRightTab(id))
        .child(svg(iconPath).size(12))
        .child(label);
    };

    return h_flex()
      .id("frosted-tabs-root")
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .on_window_mouse_move((e) => {
        if (e.pressed_button !== "left") this.pressed = null;
      })
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      // Restore sidebar if hidden
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .id("ft-show-sidebar")
            .size(26)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(7)
            .cursor_pointer()
            .text_color(t.muted)
            .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
            .tooltip("Show sidebar")
            .on_mouse_down("left", stop)
            .on_click(() => run("layout.show", { id: "sidebar" }))
            .child(svg("mods/workspace-chrome/sidebar.svg").size(14))
        )
      )
      // Tab strip
      .child(
        h_flex()
          .id("ft-scroll")
          .flex_initial()
          .min_w(0)
          .h_full()
          .gap(4)
          .items_center()
          .overflow_x_scroll()
          .track_scroll(this.scroll)
          .children(shown.map(tabItem))
      )
      // New tab button
      .child(
        h_flex()
          .id("ft-new-tab")
          .size(26)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(7)
          .cursor_pointer()
          .text_color(t.muted)
          .hover((s) => s.bg("#ffffff12").text_color(t.foreground))
          .tooltip("New tab")
          .on_mouse_down("left", stop)
          .on_click(() => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))
          .child(svg("mods/workspace-chrome/plus.svg").size(14))
      )
      .child(div().flex_1())
      // Live status pill (clean working count only — %/h stays exclusively in Accounts)
      .when(workingCount > 0, (el) =>
        el.child(
          h_flex()
            .h(26)
            .px(10)
            .gap(6)
            .flex_none()
            .items_center()
            .rounded(13)
            .bg("#0b0c1066")
            .border_1()
            .border_color("#ffffff14")
            .text_size(11.5)
            .child(div().size(6).rounded(3).bg(t.working))
            .child(div().text_color(t.muted).child(`${workingCount} working`))
        )
      )
      // Muted rose attention badge ONLY when blocked > 0
      .when(blockedCount > 0, (el) =>
        el.child(
          h_flex()
            .id("ft-blocked")
            .h(26)
            .px(9)
            .gap(4)
            .flex_none()
            .items_center()
            .rounded(8)
            .cursor_pointer()
            .bg("#e05d6f2b")
            .border_1()
            .border_color("#e05d6f4d")
            .text_size(11.5)
            .font_semibold()
            .text_color(ROSE)
            .tooltip("Jump to agent needing you")
            .on_mouse_down("left", stop)
            .on_click(() => run("agent.next"))
            .child(`! ${blockedCount}`)
        )
      )
      // Segmented Chat | PTY mode pill (MIN-1 Quiet Editorial Chat <-> Live PTY)
      .child(
        h_flex()
          .h(26)
          .p(2)
          .gap(2)
          .flex_none()
          .items_center()
          .rounded(8)
          .bg("#0b0c1066")
          .border_1()
          .border_color("#ffffff14")
          .child(
            h_flex()
              .id("fp-mode-chat")
              .h(22)
              .px(9)
              .flex_none()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_size(11.5)
              .when(activeView === "chat", (el) => el.bg("#ffffff1c").text_color(t.foreground).font_semibold())
              .when(activeView !== "chat", (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
              .on_mouse_down("left", stop)
              .on_click(() => selectMainView("chat"))
              .child("Chat")
          )
          .child(
            h_flex()
              .id("fp-mode-pty")
              .h(22)
              .px(9)
              .flex_none()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_size(11.5)
              .when(activeView !== "chat", (el) => el.bg("#ffffff1c").text_color(t.foreground).font_semibold())
              .when(activeView === "chat", (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
              .on_mouse_down("left", stop)
              .on_click(() => selectMainView("pty"))
              .child("PTY")
          )
      )
      // Segmented Files | Changes pill matching Figma V2 top-right control
      .child(
        h_flex()
          .h(26)
          .p(2)
          .gap(2)
          .flex_none()
          .items_center()
          .rounded(8)
          .bg("#0b0c1066")
          .border_1()
          .border_color("#ffffff14")
          .child(segItem("files", "Files", "mods/files/file.svg"))
          .child(segItem("changes", "Changes", "mods/changes/changes.svg"))
      )
      // Non-macOS window controls if needed
      .when(Boolean(w?.buttons), (el) =>
        el.child(
          h_flex()
            .ml(6)
            .gap(4)
            .flex_none()
            .child(
              div()
                .id("ft-min")
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg("#ffffff12"))
                .on_mouse_down("left", stop)
                .on_click(() => run("window.minimize"))
                .child(svg("mods/tabs/win-min.svg").size(13))
            )
            .child(
              div()
                .id("ft-max")
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg("#ffffff12"))
                .on_mouse_down("left", stop)
                .on_click(() => run("window.maximize"))
                .child(svg(`mods/tabs/win-${w.maximized ? "restore" : "max"}.svg`).size(13))
            )
            .child(
              div()
                .id("ft-close")
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg("#e05d6f33"))
                .on_mouse_down("left", stop)
                .on_click(() => run("window.close"))
                .child(svg("mods/tabs/win-close.svg").size(13))
            )
        )
      );
  }
}
