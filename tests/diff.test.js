"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { diffLines, diffInline, buildDiffSections } = require("../src/diff");

test("diffLines 计算增删保留，折叠超长上下文，并生成字级 parts", () => {
  const sameBlock = Array.from({ length: 10 }, (_, i) => "固定行" + (i + 1));
  const oldText = ["第1行：保留旧词在这里", ...sameBlock, "末尾原句"].join("\n");
  const newText = ["第1行：保留新词在这里", ...sameBlock, "末尾原句", "新增尾行"].join(
    "\n",
  );
  const rows = diffLines(oldText, newText, 2);

  assert.equal(rows[0].type, "del");
  assert.equal(rows[1].type, "add");
  assert.ok(rows[0].parts.some((p) => p.changed && p.text === "旧"));
  assert.ok(rows[1].parts.some((p) => p.changed && p.text === "新"));
  assert.ok(rows.some((r) => r.type === "skip" && r.count === 7));
  assert.equal(rows.at(-1).type, "add");
  assert.equal(rows.at(-1).text, "新增尾行");
});

test("diffInline 精确切分中英文改动并合并相同片段", () => {
  const parts = diffInline("打开设置并关闭行号功能", "打开设置并开启行号显示");
  assert.ok(parts.some((p) => p.type === "same" && p.text.includes("打开设置并")));
  assert.ok(parts.some((p) => p.type === "del" && p.text === "关闭"));
  assert.ok(parts.some((p) => p.type === "add" && p.text === "开启"));
});

test("diffLines 在超大规模文本下安全降级且 buildDiffSections 可拆分属性与正文", () => {
  const bigA = Array.from({ length: 200 }, (_, i) => "A" + i).join("\n");
  const bigB = Array.from({ length: 200 }, (_, i) => "B" + i).join("\n");
  const rows = diffLines(bigA, bigB, 2);
  assert.equal(rows.filter((r) => r.type === "del").length, 200);
  assert.equal(rows.filter((r) => r.type === "add").length, 200);

  const split = (s) => {
    const i = s.indexOf("---\n", 4);
    const header = i > 0 ? s.slice(0, i + 4) : "";
    return { header, body: s.slice(header.length) };
  };
  const sections = buildDiffSections(
    '---\ndescription: "旧"\n---\n正文1\n正文2',
    '---\ndescription: "新"\n---\n正文1\n正文2\n新增',
    split,
  );
  assert.deepEqual(
    sections.map((s) => s.title),
    ["属性区", "正文"],
  );
});
