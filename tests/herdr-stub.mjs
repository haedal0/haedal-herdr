// Stands in for the modules Herdr provides, so mod logic runs in plain Node. Tests set globalThis.H.
import { registerHooks } from "node:module";

const names = [
  "agents", "appHome", "checking", "exec", "focused", "hc", "home", "panes", "run", "setShared", "shared", "spaces", "terminals", "theme", "window",
];
const sources = {
  herdr: names.map((n) => `export const ${n} = (...a) => globalThis.H.${n}(...a);`).join("\n"),
  "gpui-kit": "export class View {}",
};

registerHooks({
  resolve(specifier, context, next) {
    if (!(specifier in sources)) return next(specifier, context);
    return { url: `data:text/javascript,${encodeURIComponent(sources[specifier])}`, shortCircuit: true };
  },
});
