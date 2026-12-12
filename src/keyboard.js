"use strict";

// Obsidian can resize the workspace while the drawer keeps its full height.
// Measure the unmodified shell so that moving the footer never feeds back.
function followKeyboard(root, log) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const viewport = win.visualViewport;
  let frame;
  const update = () => {
    const rect = root.getBoundingClientRect();
    const visualBottom = viewport
      ? viewport.offsetTop + viewport.height
      : win.innerHeight;
    const keyboard =
      parseFloat(
        win.getComputedStyle(root).getPropertyValue("--keyboard-height"),
      ) || 0;
    const bottom = Math.min(visualBottom, win.innerHeight - keyboard);
    const overlap = Math.max(0, Math.ceil(rect.bottom - bottom));
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    root.style.setProperty("--vm-overlap", overlap + "px");
    root.classList.toggle("vm-typing", keyboard > 0 || overlap > 0);
    if (pinned) log.scrollTop = log.scrollHeight;
  };
  const schedule = () => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(update);
  };
  const size = new win.ResizeObserver(schedule);
  size.observe(root);
  const style = new win.MutationObserver(schedule);
  for (const node of [doc.documentElement, doc.body])
    style.observe(node, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  const events = [
    [viewport, "resize"],
    [viewport, "scroll"],
    [win, "resize"],
    [win, "keyboardDidShow"],
    [win, "keyboardDidHide"],
    [root, "focusin"],
    [root, "focusout"],
  ];
  for (const [node, event] of events) node?.addEventListener(event, schedule);
  schedule();
  return () => {
    size.disconnect();
    style.disconnect();
    for (const [node, event] of events)
      node?.removeEventListener(event, schedule);
    win.cancelAnimationFrame(frame);
    root.style.removeProperty("--vm-overlap");
    root.classList.remove("vm-typing");
  };
}
module.exports = { followKeyboard };
