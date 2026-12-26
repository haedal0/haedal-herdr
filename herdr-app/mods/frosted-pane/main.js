// Modified from Herdr's sheet-pane mod (github.com/herdrdev/herdr-app, Apache-2.0). See NOTICE.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { home, panes, props, run, theme } from "herdr";

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programIcon(p, size, fallbackColor) {
  if (!p?.icon) return null;
  if (p.tint) {
    return svg(p.icon).size(size).flex_none().text_color(p.color ?? fallbackColor);
  }
  return image(p.icon).w(size).h(size).flex_none();
}

export default class FrostedPane extends View {
  init() {
    this.hovered = false;
  }

  actionBtn(t, id, iconName, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(5)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg("#ffffff14").text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(13));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find((x) => x.pane === pane);
    if (!p) return div();
    const t = theme();

    const title =
      p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name =
      p.name ||
      ((p.program?.agent || p.program?.shell) && p.program.name) ||
      title ||
      p.program?.name ||
      "Terminal";
    const pic = programIcon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;

    return h_flex()
      .id(`fpane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color("#ffffff10")
      .text_size(12.5)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) =>
        el.child(div().flex_none().opacity(p.focused ? 1 : 0.65).child(pic))
      )
      .child(
        div()
          .flex_none()
          .truncate()
          .max_w(220)
          .font_semibold()
          .text_color(p.focused ? t.foreground : t.muted)
          .child(name)
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(12)
          .text_color(t.dim)
          .child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd))
      )
      .when(p.zoomed, (el) =>
        el.child(
          h_flex()
            .id(`fph-zoomed-${pane}`)
            .flex_none()
            .h(20)
            .px(7)
            .gap(5)
            .items_center()
            .rounded(6)
            .bg("#ffffff16")
            .text_size(11)
            .font_medium()
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg("#ffffff24"))
            .tooltip("Show all panes")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("pane.zoom", { pane });
            })
            .child(svg("mods/pane/unzoom.svg").size(11))
            .child(`Zoomed · ${all.filter((o) => o.tab === p.tab).length}`)
        )
      )
      .when(st === "working", (el) =>
        el.child(
          svg("mods/workspace-chrome/spinner.svg")
            .size(12)
            .flex_none()
            .text_color(t.working)
            .spin(900)
        )
      )
      .when(st === "blocked", (el) =>
        el.child(
          div()
            .flex_none()
            .px(7)
            .h(18)
            .flex()
            .items_center()
            .rounded(5)
            .bg("#e05d6f29")
            .text_size(10.5)
            .font_semibold()
            .text_color("#e05d6f")
            .child("Needs you")
        )
      )
      .when(st === "done", (el) =>
        el.child(div().size(7).flex_none().rounded(4).bg(t.done))
      )
      .when(this.hovered, (el) =>
        el
          .child(this.actionBtn(t, `fph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.actionBtn(t, `fph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
          .child(this.actionBtn(t, `fph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
          .child(this.actionBtn(t, `fph-x-${pane}`, "close", "pane.close", { pane }))
      );
  }
}
