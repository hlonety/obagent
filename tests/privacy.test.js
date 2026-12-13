"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MEMORY_PATH,
  normalizeFolder,
  excludedFolders,
  saveExcludedFolders,
  isExcluded,
  saveMemory,
  activeMemory,
  setMemoryEnabled,
} = require("../src/privacy");

function mockApp() {
  const store = new Map();
  const files = new Map();
  let mtime = 100;
  return {
    files,
    loadLocalStorage: (k) => store.get(k),
    saveLocalStorage: (k, v) => {
      if (v === null) store.delete(k);
      else store.set(k, v);
    },
    vault: {
      getAbstractFileByPath: (p) => files.get(p) || null,
      createFolder: async (p) => files.set(p, { path: p, children: [] }),
      create: async (p, text) => {
        const f = {
          path: p,
          extension: "md",
          text,
          stat: { size: text.length, mtime: ++mtime },
        };
        files.set(p, f);
        return f;
      },
      process: async (f, fn) => {
        f.text = fn(f.text);
        f.stat.size = f.text.length;
        f.stat.mtime = ++mtime;
      },
      read: async (f) => f.text,
    },
  };
}

test("排除目录规范化、去重并准确匹配目录边界", () => {
  const app = mockApp();
  assert.equal(normalizeFolder(" /日记/私密/ "), "日记/私密");
  assert.equal(normalizeFolder("../越界"), "");
  assert.equal(normalizeFolder("a\\b\\"), "a/b");

  const saved = saveExcludedFolders(app, " /日记/ \n财务\nDIARY\n日记\n../bad");
  assert.deepEqual(saved, ["日记", "财务", "DIARY"]);
  assert.deepEqual(excludedFolders(app), ["日记", "财务", "DIARY"]);

  assert.equal(isExcluded(app, "日记/2026.md"), true);
  assert.equal(isExcluded(app, "日记"), true);
  assert.equal(isExcluded(app, "财务/账单.pdf"), true);
  // 同前缀不同目录不得误伤
  assert.equal(isExcluded(app, "日记本/记录.md"), false);
  assert.equal(isExcluded(app, "普通笔记.md"), false);
});

test("库级长期规则保存、校验上限及外部篡改暂停机制", async () => {
  const app = mockApp();
  await assert.rejects(saveMemory(app, "字".repeat(2001), true), /2000/);
  await assert.rejects(saveMemory(app, "<script>alert(1)</script>", true), /脚本/);

  await saveMemory(app, "回答使用简洁中文。", true);
  assert.equal((await activeMemory(app)).text, "回答使用简洁中文。");

  // 模拟外部编辑（即便 mtime 恰好不变，SHA-256 指纹也会拦住）
  const file = app.files.get(MEMORY_PATH);
  file.text = "已被外部篡改的规则";
  const stale = await activeMemory(app);
  assert.equal(stale.stale, true);
  assert.equal(stale.text, "");

  await setMemoryEnabled(app, true);
  assert.equal((await activeMemory(app)).text, "已被外部篡改的规则");

  await setMemoryEnabled(app, false);
  assert.deepEqual(await activeMemory(app), { text: "", stale: false });
});
