"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SESSION_KEY,
  loadSession,
  saveSession,
  clearSession,
} = require("../src/history");

function mockApp(initial = null) {
  const store = new Map();
  if (initial !== null) store.set(SESSION_KEY, initial);
  return {
    store,
    loadLocalStorage: (k) => store.get(k),
    saveLocalStorage: (k, v) => {
      if (v === null) store.delete(k);
      else store.set(k, v);
    },
  };
}

test("session persistence saves, trims over 32KB, rejects malformed data, and clears cleanly", () => {
  const app = mockApp();
  assert.equal(loadSession(app), null);

  saveSession(app, {
    destination: '["id","https://example.invalid/v1","gpt"]',
    messages: [{ role: "user", content: "你好" }],
    lastSkillPath: "obagent-skills/reading/SKILL.md",
    entries: [
      { role: "user", text: "你好" },
      {
        role: "reply",
        text: "你好，有什么可以帮你？",
        page: "editor",
        skillPath: "obagent-skills/reading/SKILL.md",
      },
      {
        role: "reply",
        text: "普通回复",
        skillPath: "私人/SKILL.md",
      },
    ],
  });
  const loaded = loadSession(app);
  assert.equal(loaded.entries.length, 3);
  assert.equal(loaded.entries[1].page, "editor");
  assert.equal(loaded.entries[1].skillPath, "obagent-skills/reading/SKILL.md");
  assert.equal(loaded.entries[2].skillPath, undefined);
  assert.equal(loaded.lastSkillPath, "obagent-skills/reading/SKILL.md");

  saveSession(app, {
    destination: "dest",
    messages: [],
    lastSkillPath: "私人/SKILL.md",
    entries: [{ role: "user", text: "测试" }],
  });
  assert.equal(loadSession(app).lastSkillPath, null);

  const hugeEntries = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "reply",
    text: `第${i}条：` + "长文本内容".repeat(1200),
  }));
  saveSession(app, {
    destination: "dest",
    messages: [],
    entries: hugeEntries,
  });
  const rawSize = JSON.stringify(app.store.get(SESSION_KEY)).length;
  assert.ok(rawSize <= 32000, `Expected <= 32000, got ${rawSize}`);
  assert.ok(loadSession(app).entries.length >= 1);

  clearSession(app);
  assert.equal(loadSession(app), null);

  const corrupt = mockApp({ entries: [{ role: "invalid", text: 123 }] });
  assert.equal(loadSession(corrupt), null);
});
