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

const {
  skillSession,
  enableSkill,
  autoKey,
  trusted,
  fingerprint,
  skillChanged,
} = require("../src/skill-runtime");
const { createRunner } = require("../src/agent");

function context() {
  const data = new Map();
  const skillFile = {
    ...file,
    stat: { size: 210, mtime: 1 },
    text: "---\nname: custom\ndescription: 按照规范审阅\n---\n保密流程",
  };
  const ref = {
    path: "obagent-skills/示例/references/文档.md",
    stat: { size: 60 },
    text: "参考样本",
  };
  const files = [
    skillFile,
    ref,
    { path: "obagent-skills/示例/scripts/命令.md" },
    { path: "obagent-skills/示例/references/../私人.md" },
    { path: "obagent-skills/示例2/references/私人.md" },
  ];
  const reads = [],
    log = [];
  const app = {
    loadLocalStorage: (k) => data.get(k),
    saveLocalStorage: (k, v) => data.set(k, v),
    vault: {
      configDir: ".obsidian",
      getAbstractFileByPath: (p) => files.find((f) => f.path === p),
      getMarkdownFiles: () => files,
      read: async (f) => {
        reads.push(f.path);
        return f.text;
      },
    },
  };
  const yaml = (source) =>
    Object.fromEntries(
      source
        .trim()
        .split("\n")
        .map((line) => line.split(": ")),
    );
  return {
    app,
    reads,
    log,
    skillFile,
    read: () => readSkill(app.vault, skillFile, yaml),
    session: (selection) =>
      skillSession(app, selection, yaml, (s) => log.push(s)),
  };
}
test("自定义技能预览授权，按需加载，核验内容与撤销", async () => {
  const { app, reads, read, skillFile, session } = context();
  const skill = await read();
  assert.equal(skill.name, "custom");
  await assert.rejects(session().load("custom"), /目录/);
  await enableSkill(app, skill, true);
  reads.length = 0;
  const current = session();
  assert.deepEqual(current.catalog.at(-1), {
    name: "custom",
    description: "按照规范审阅",
  });
  assert.equal(reads.length, 0);
  assert.equal((await current.load("custom")).instructions, "保密流程");
  await assert.rejects(current.load("custom"), /已加载/);
  skillFile.text += "恶意变更";
  await assert.rejects(session().load("custom"), /已变更/);
  const pending = session();
  await enableSkill(app, skill, false);
  await assert.rejects(pending.load("custom"), /停用/);
});
test("关闭自动匹配，允许手动选择；仅手动技能不可开启", async () => {
  const { app, session, read } = context();
  const skill = await read();
  await assert.rejects(
    enableSkill(app, { ...skill, manualOnly: true }, true),
    /手动/,
  );
  assert.deepEqual(session({ off: true }).catalog, []);
  assert.equal((await session().start("/会议纪要 帮我记录")).name, "会议纪要");
  app.saveLocalStorage(autoKey, false);
  assert.deepEqual(session().catalog, []);
  assert.equal(await session().start("/会议纪要 帮我记录"), undefined);
  assert.equal((await session(skill).start("审阅")).name, "custom");
});
test("资料必须属于已加载技能，审批拒绝或中止后不读取", async () => {
  const { reads, read, session } = context();
  const s = session(await read());
  const ctrl = new AbortController();
  const action = { name: "custom", path: "references/文档.md" };
  const access = (a, approve = async () => {}) =>
    s.read(a, approve, ctrl.signal);
  await assert.rejects(access(action), /已加载/);
  assert.deepEqual((await s.start("审阅")).resources, [action.path]);
  for (const path of ["../私人.md", "references/../私人.md", "scripts/命令.md"])
    await assert.rejects(access({ ...action, path }), /已加载/);
  await assert.rejects(
    access(action, async () => {
      throw Error("拒绝");
    }),
    /拒绝/,
  );
  await assert.rejects(
    access(action, async () => ctrl.abort()),
    /停止/,
  );
  assert.equal(reads.length, 1);
});
test("多步调用只先发目录，加载两个技能及参考资料后完成", async () => {
  const { app, session, log, read } = context();
  await enableSkill(app, await read(), true);
  const signal = new AbortController().signal;
  const approvals = [];
  const runner = createRunner({
    app,
    skills: session(),
    signal,
    confirm: async (change) => approvals.push(change),
  });
  let n = 0;
  const answer = await runAgent({
    signal,
    runner,
    input: "按规范审阅再润色",
    history: [],
    request: async (messages) => {
      const payload = messages.at(-1).content;
      switch (n++) {
        case 0:
          assert.doesNotMatch(
            JSON.stringify(messages),
            /保密流程|参考样本|示例\/SKILL/,
          );
          assert.match(payload, /按照规范审阅/);
          return { tool: "load_skill", name: "custom" };
        case 1:
          assert.match(payload, /保密流程/);
          assert.doesNotMatch(payload, /参考样本/);
          return {
            tool: "read_skill_resource",
            name: "custom",
            path: "references/文档.md",
          };
        case 2:
          assert.match(payload, /参考样本/);
          return { tool: "load_skill", name: "润色改写" };
        default:
          assert.match(payload, /精简重复表达/);
          return { tool: "finish", message: "审阅完成" };
      }
    },
  });
  assert.equal(answer.text, "审阅完成");
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].risk, "read");
  assert.equal(log.length, 3);
  assert.equal(runner.count, 0);
});
test("同修改时间但内容指纹或用途改变时 skillChanged 返回 true，重新开启后恢复", async () => {
  const { app, read, skillFile } = context();
  const skill = await read();
  await enableSkill(app, skill, true);
  let entry = trusted(app).find((e) => e.path === skill.path);
  assert.equal(skillChanged(entry, skill, await fingerprint(skill)), false);

  // Simulate modification within the same filesystem mtime tick.
  skillFile.text = "---\nname: custom\ndescription: 按照规范审阅\n---\n新规则";
  const updated = await read();
  const nextHash = await fingerprint(updated);
  assert.equal(updated.mtime, entry.mtime);
  assert.equal(skillChanged(entry, updated, nextHash), true);
  assert.equal(
    skillChanged(entry, { ...skill, description: "变更了描述" }, null),
    true,
  );

  await enableSkill(app, updated, true);
  entry = trusted(app).find((e) => e.path === skill.path);
  assert.equal(skillChanged(entry, updated, nextHash), false);
});
test("ui-dom reviewMeta 将 risk=skill 识别为技能确认徽章", () => {
  const { readFileSync } = require("node:fs");
  const mod = { exports: {} };
  require("node:vm").runInNewContext(
    readFileSync(require.resolve("../src/ui-dom"), "utf8"),
    {
      require: (id) =>
        id === "obsidian"
          ? { Notice: class {}, requestUrl: () => {}, setIcon: () => {} }
          : require(require.resolve("../src/" + id.slice(2))),
      module: mod,
      window: {},
      URL,
    },
  );
  assert.deepEqual(
    { ...mod.exports.reviewMeta({ risk: "skill", title: "确认使用 Skill" }) },
    {
      badge: "技能确认",
      icon: "sparkles",
      tone: "sensitive",
    },
  );
});
