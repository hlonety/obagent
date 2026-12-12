"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { followKeyboard } = require("../src/keyboard");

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
