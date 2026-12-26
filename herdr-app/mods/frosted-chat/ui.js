import { home } from "herdr";

export const CORAL = "#d97757";
export const AMBER = "#e5a54b";
export const ROSE = "#e05d6f";
export const SAGE = "#8ec49e";
export const CHAT_FONT = "D2Coding Nerd Font";

export function shortFolder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export function fmtElapsed(sec) {
  if (typeof sec !== "number" || sec < 0) return "";
  const s = Math.floor(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
