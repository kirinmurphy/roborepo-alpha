// Number and text formatting shared by every Tokens panel. No DOM, so it can be checked directly.

export const fmt = (n) => Number(n || 0).toLocaleString("en-US");

export function tokShort(n) {
  n = Number(n || 0);
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
  if (n >= 1e3) return Math.round(n / 1e3) + "k";
  return String(Math.round(n));
}

export const pct = (n) => Math.round(n * 100);

// A share as a percentage that never rounds a real amount down to zero.
export function shareLabel(share) {
  const value = (share || 0) * 100;
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)}%`;
}

// A session's title is its first prompt, which can open with markup tags; the words read better
// without them.
export function readableTitle(text) {
  return String(text ?? "").replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, " ").replace(/\s+/g, " ").trim();
}

export const esc = (s) => String(s == null ? "" : s).replace(
  /[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
