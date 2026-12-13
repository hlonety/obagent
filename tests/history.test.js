"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SESSION_KEY,
  SESSIONS_KEY,
  loadSession,
  saveSession,
  clearSession,
  startNewSession,
  listSessions,
  switchSession,
  deleteSession,
  formatSessionMarkdown,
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

test("多会话支持新建保留、列表切换、删除、20条上限与导出 Markdown", () => {
  const app = mockApp();
  const id1 = saveSession(app, {
    destination: "d1",
    messages: [],
    entries: [{ role: "user", text: "第一段对话标题" }],
  });
  startNewSession(app);
  assert.equal(loadSession(app), null);

  const id2 = saveSession(app, {
    destination: "d2",
    messages: [],
    entries: [
      { role: "user", text: "第二段对话标题" },
      { role: "reply", text: "好的，已完成整理" },
    ],
  });
  const list = listSessions(app);
  assert.equal(list.length, 2);
  assert.ok(list.some((s) => s.id === id1 && !s.active));
  assert.ok(list.some((s) => s.id === id2 && s.active));

  const switched = switchSession(app, id1);
  assert.equal(switched.id, id1);
  assert.equal(loadSession(app).id, id1);

  const md = formatSessionMarkdown(
    [
      { role: "user", text: "提问内容" },
      { role: "reply", text: "回复内容" },
    ],
    "测试导出",
  );
  assert.match(md, /# 测试导出[\s\S]*## 提问[\s\S]*提问内容[\s\S]*## 回复[\s\S]*回复内容/);

  deleteSession(app, id1);
  assert.equal(listSessions(app).length, 1);

  for (let i = 0; i < 25; i++) {
    startNewSession(app);
    saveSession(app, {
      destination: "d",
      messages: [],
      entries: [{ role: "user", text: "会话" + i }],
    });
  }
  assert.equal(listSessions(app).length, 20);
  assert.ok(Array.isArray(app.store.get(SESSIONS_KEY).sessions));
});
