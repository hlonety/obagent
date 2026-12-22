"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { followKeyboard, avoidStatusBar } = require("../src/keyboard");

test("drawer tracks only the occluded area and releases keyboard listeners on close", () => {
  let bottom = 760,
    keyboard = 0,
    margin,
    typing;
  class Observer {
    observe() {}
    disconnect() {}
  }
  const viewport = Object.assign(new EventTarget(), {
    height: 844,
    offsetTop: 0,
  });
  const win = Object.assign(new EventTarget(), {
    innerHeight: 844,
    visualViewport: viewport,
    MutationObserver: Observer,
    ResizeObserver: Observer,
    getComputedStyle: () => ({ getPropertyValue: () => keyboard + "px" }),
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame() {},
  });
  const root = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ bottom }),
    style: {
      setProperty: (_, value) => (margin = value),
      removeProperty: () => (margin = null),
    },
    classList: { toggle: (_, value) => (typing = value), remove() {} },
  });
  const log = { scrollHeight: 800, scrollTop: 50, clientHeight: 400 };
  const stop = followKeyboard(root, log);
  assert.equal(typing, false);
  keyboard = 350;
  win.dispatchEvent(new Event("keyboardDidShow"));
  assert.equal(margin, "266px");
  assert.equal(log.scrollTop, 50);
  bottom = 494;
  win.dispatchEvent(new Event("resize"));
  assert.equal(margin, "0px");
  keyboard = 0;
  bottom = 760;
  viewport.height = 450;
  viewport.offsetTop = 20;
  viewport.dispatchEvent(new Event("scroll"));
  assert.equal(margin, "290px");
  viewport.height = 844;
  viewport.offsetTop = 0;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(margin, "0px");
  assert.equal(typing, false);
  stop();
  win.dispatchEvent(new Event("resize"));
  assert.equal(margin, null);
});

test("avoidStatusBar adjusts clearance only when overlapping a visible status bar", () => {
  let rootRect = { left: 600, right: 1000, top: 0, bottom: 720 };
  let barRect = { left: 720, right: 1000, top: 688, bottom: 720, width: 280, height: 32 };
  let barStyle = { display: "flex", visibility: "visible", opacity: "1" };
  let barExists = true;
  let clearance;
  class Observer {
    observe() {}
    disconnect() {}
  }
  const bar = { getBoundingClientRect: () => barRect };
  const win = Object.assign(new EventTarget(), {
    ResizeObserver: Observer,
    MutationObserver: Observer,
    getComputedStyle: () => barStyle,
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame() {},
  });
  const root = {
    ownerDocument: {
      defaultView: win,
      body: {},
      querySelector: (sel) => (sel === ".status-bar" && barExists ? bar : null),
    },
    getBoundingClientRect: () => rootRect,
    style: {
      setProperty: (_, value) => (clearance = value),
      removeProperty: () => (clearance = null),
    },
  };
  const log = { scrollHeight: 800, scrollTop: 398, clientHeight: 400 };
  const handle = avoidStatusBar(root, log);
  assert.equal(clearance, "32px");
  assert.equal(log.scrollTop, 800);

  // 状态栏增高（如插件变多或文字换行）时自动加大避让
  barRect = { left: 700, right: 1000, top: 676, bottom: 720, width: 300, height: 44 };
  handle.refresh();
  assert.equal(clearance, "44px");

  // 面板移到左侧边栏，与右下角状态栏无水平重叠时自动归零
  rootRect = { left: 0, right: 380, top: 0, bottom: 720 };
  win.dispatchEvent(new Event("resize"));
  assert.equal(clearance, "0px");

  // 移回右侧且状态栏隐藏时归零
  rootRect = { left: 600, right: 1000, top: 0, bottom: 720 };
  barStyle = { display: "none", visibility: "visible", opacity: "1" };
  handle.refresh();
  assert.equal(clearance, "0px");

  // 状态栏重新显示后恢复避让，移除后归零
  barStyle = { display: "flex", visibility: "visible", opacity: "1" };
  handle.refresh();
  assert.equal(clearance, "44px");
  barExists = false;
  handle.refresh();
  assert.equal(clearance, "0px");

  handle.stop();
  barExists = true;
  win.dispatchEvent(new Event("resize"));
  assert.equal(clearance, null);
});
