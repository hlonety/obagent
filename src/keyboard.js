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

// Keep the desktop composer clear of Obsidian's floating .status-bar overlay.
function avoidStatusBar(root, log) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  let frame;
  let observedBar = null;
  const size = win.ResizeObserver ? new win.ResizeObserver(schedule) : null;
  const style = win.MutationObserver
    ? new win.MutationObserver(schedule)
    : null;
  const observeBar = (bar) => {
    if (bar === observedBar) return;
    observedBar = bar;
    if (!bar) return;
    size?.observe(bar);
    style?.observe(bar, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  };
  const update = () => {
    const bar = doc.querySelector?.(".status-bar") || null;
    observeBar(bar);
    let clearance = 0;
    if (bar) {
      const barStyle = win.getComputedStyle(bar);
      const visible =
        barStyle.display !== "none" &&
        barStyle.visibility !== "hidden" &&
        parseFloat(barStyle.opacity || "1") > 0;
      const barRect = bar.getBoundingClientRect();
      if (visible && barRect.height > 0 && barRect.width > 0) {
        const rootRect = root.getBoundingClientRect();
        const horizOverlap =
          rootRect.right > barRect.left + 1 &&
          rootRect.left < barRect.right - 1;
        const vertOverlap =
          rootRect.bottom > barRect.top && rootRect.top < barRect.bottom;
        if (horizOverlap && vertOverlap) {
          clearance = Math.min(
            120,
            Math.max(0, Math.ceil(rootRect.bottom - barRect.top)),
          );
        }
      }
    }
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    root.style.setProperty("--vm-status-clearance", clearance + "px");
    if (pinned) log.scrollTop = log.scrollHeight;
  };
  function schedule() {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(update);
  }
  size?.observe(root);
  if (doc.body) {
    style?.observe(doc.body, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }
  win.addEventListener("resize", schedule);
  schedule();
  return {
    refresh: schedule,
    stop() {
      size?.disconnect();
      style?.disconnect();
      win.removeEventListener("resize", schedule);
      win.cancelAnimationFrame(frame);
      root.style.removeProperty("--vm-status-clearance");
    },
  };
}

module.exports = { followKeyboard, avoidStatusBar };
