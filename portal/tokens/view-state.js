// What the user has opened on the Tokens report survives a re-render. Polls and scope changes
// rebuild most panels from scratch when a new report version lands; without this, an opened row,
// All data and every panel opened inside it would snap shut mid-read.
//
//   preserveViewState(root, () => renderEverything(data));
//
// A `<details>` is matched across the rebuild by its `data-sec-key`. Both open and closed are
// restored, so a panel the user collapsed stays collapsed too. Anything without a key keeps the
// state its renderer gives it.

const SELECTOR = "details[data-sec-key]";

export function preserveViewState(root, render) {
  const saved = new Map([...root.querySelectorAll(SELECTOR)].map((node) => [node.dataset.secKey, node.open]));
  const focusKey = focusedSectionKey(root);
  render();
  for (const node of root.querySelectorAll(SELECTOR)) {
    if (saved.has(node.dataset.secKey)) node.open = saved.get(node.dataset.secKey);
  }
  // A rebuilt summary is a new element, so keyboard focus on one would otherwise drop to <body>.
  if (focusKey != null) {
    root.querySelector(`details[data-sec-key="${CSS.escape(focusKey)}"] > summary`)?.focus({ preventScroll: true });
  }
}

function focusedSectionKey(root) {
  const summary = document.activeElement?.closest?.(`${SELECTOR} > summary`);
  return summary && root.contains(summary) ? summary.parentElement.dataset.secKey : null;
}
