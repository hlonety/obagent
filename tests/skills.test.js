"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { files, readSkill, createExample } = require("../src/skills");
const { runAgent } = require("../src/agent");
const file = { path: "obagent-skills/示例/SKILL.md", stat: { size: 200 } };
test("只列出指定目录下的技能文件，列表不读取正文", () => {
  const vault = {
    getMarkdownFiles: () => [
      file,
      { path: "私人/SKILL.md" },
      { path: "obagent-skills/示例/说明.md" },
      { path: "obagent-skills/a/b/SKILL.md" },
    ],
  };
  assert.deepEqual(files(vault), [file]);
});
test("剥离开头的属性，保留正文中的分隔符", async () => {
  const body = "正文\n---\n原文\n---\n结束";
  const skill = await readSkill(
    { read: async () => "\uFEFF---\r\nname: test\r\n---\r\n" + body },
    file,
  );
  assert.equal(skill.name, "示例");
  assert.equal(skill.body, body);
  assert.equal((await readSkill({ read: async () => body }, file)).body, body);
});
test("拒绝空白、属性不完整及过长的技能", async () => {
  for (const source of [
    "  ",
    "---\nname: a\n---\n",
    "---\nname: a",
    "a".repeat(12001),
  ])
    await assert.rejects(readSkill({ read: async () => source }, file), /正文/);
  await assert.rejects(readSkill({}, { stat: { size: 65537 } }), /64 KB/);
});
test("重复创建不会覆盖已有示例", async () => {
  const data = new Map();
  const vault = {
    getAbstractFileByPath: (p) => data.get(p),
    createFolder: (p) => data.set(p, true),
    create: (p, s) => data.set(p, s),
  };
  await createExample(vault);
  const path = "obagent-skills/学习卡片/SKILL.md";
  assert.match(data.get(path), /复习卡片/);
  data.set(path, "我的内容");
  await assert.rejects(createExample(vault), /已存在/);
  assert.equal(data.get(path), "我的内容");
});
test("技能只在当前用户请求里提供，保持系统协议和历史隔离", async () => {
  const history = [];
  for (const skill of [{ body: "特殊模板", path: "私有路径" }, undefined]) {
    await runAgent({
      input: "总结",
      skill,
      signal: new AbortController().signal,
      history,
      request: async (messages) => {
        assert.equal(messages[0].role, "system");
        assert.doesNotMatch(messages[0].content, /特殊模板/);
        assert.doesNotMatch(JSON.stringify(messages), /私有路径/);
        const user = JSON.parse(messages.at(-1).content);
        assert.equal(user.请求, "总结");
        assert.equal(user.本轮技能, skill?.body);
        return { tool: "finish", message: "完成" };
      },
    });
  }
  assert.deepEqual(history, []);
});
