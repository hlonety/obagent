"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { messageReader, replyStream } = require("../src/reply");

test("finish preview handles every split in quoted text, code fences and escaped surrogate pairs", () => {
  const text = '行一\n行二 "引号" 和 \\ 路径 🌿。';
  const source =
    "```json\n" +
    JSON.stringify({ tool: "finish", message: text, page: "editor" }) +
    "\n```";
  for (const raw of [
    source,
    source.replace("🌿", "\\ud83c\\udf3f").replace("行", "\\u884c"),
  ]) {
    for (let i = 0; i <= raw.length; i++) {
      const read = messageReader();
      assert.equal(read(raw.slice(0, i)) + read(raw.slice(i)), text);
    }
    const read = messageReader();
    assert.equal(raw.split("").map(read).join(""), text);
  }
});
test("partial finish message is visible before closing quote; tool JSON is never previewed", () => {
  const read = messageReader();
  assert.equal(read('{"tool":"fi'), "");
  assert.equal(read('nish", "message":"一'), "一");
  assert.equal(read('二","page":"plugins"}'), "二");
  assert.equal(read("trailing"), "");
  for (const raw of [
    '{"tool":"append_note","content":"private"}',
    '{"tool":"read_note","message":"private"}',
    '{"nested":{"tool":"finish","message":"private"}}',
    '{"message":"private","tool":"finish"}',
    '{"tool":"finish","message":"\\z"}',
  ])
    assert.equal(messageReader()(raw), "");
});

function output(reduce = false) {
  const doc = {
    defaultView: { matchMedia: () => ({ matches: reduce }) },
    createTextNode: (data) => ({
      data,
      appendData(s) {
        this.data += s;
      },
    }),
    createElement: () => ({
      classList: { remove() {} },
      appendChild(child) {
        this.child = child;
        return child;
      },
      remove() {
        this.removed = true;
      },
    }),
  };
  const log = {
    ownerDocument: doc,
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 320,
    appendChild(block) {
      this.block = block;
    },
  };
  const ctrl = new AbortController();
  return { stream: replyStream(log, ctrl.signal), log, ctrl };
}
test("a buffered reply is progressively revealed without stealing scroll position", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stream, log } = output();
  const answer = "正文内容".repeat(200);
  const done = stream.finish(answer);
  t.mock.timers.tick(32);
  const node = log.block.child.child;
  assert.ok(node.data.length > 0 && node.data.length < answer.length);
  for (let i = 0; i < 50; i++) t.mock.timers.tick(32);
  assert.equal(await done, log.block);
  assert.equal(node.data, answer);
  assert.equal(log.scrollTop, 0);
});
test("discard drops partial output and reduced motion uses validated text immediately", async () => {
  const { stream, log } = output(true);
  stream.push("未校验");
  stream.discard();
  assert.equal(log.block.removed, true);
  const block = await stream.finish("已校验");
  assert.equal(block.child.child.data, "已校验");
});
