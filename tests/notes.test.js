"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { noteTool } = require("../src/notes");

function fixture(content = "正文") {
  const files = new Map(),
    store = new Map();
  function add(path, text) {
    assert.ok(!files.has(path));
    const file =
      text === undefined
        ? { path, children: [] }
        : { path, text, extension: "md", stat: { size: text.length } };
    files.set(path, file);
    return file;
  }
  const current = add("当前.md", content);
  let dirty;
  const vault = {
    configDir: "配置",
    getAbstractFileByPath: (p) => files.get(p),
    getMarkdownFiles: () =>
      [...files.values()].filter((f) => f.extension === "md"),
    read: async (f) => f.text,
    cachedRead: async (f) => f.text,
    process: async (f, transform) => {
      f.text = transform(f.text);
    },
    create: async (p, text) => add(p, text),
    createFolder: async (p) => add(p),
    trash: async (f, system) => {
      assert.equal(system, false);
      files.delete(f.path);
    },
    adapter: {
      exists: async (p) => store.has(p),
      mkdir: async (p) => store.set(p, null),
      write: async (p, data) => store.set(p, data),
      read: async (p) => store.get(p),
      list: async (p) => ({
        files: [...files.keys()].filter((k) => k.startsWith(p + "/")),
        folders: [],
      }),
    },
  };
  const app = {
    vault,
    workspace: {
      getLeavesOfType: () => [
        {
          view: {
            file: current,
            getMode: () => "source",
            editor: { getValue: () => dirty ?? current.text },
          },
        },
      ],
    },
    fileManager: {
      renameFile: async (f, p) => {
        files.delete(f.path);
        f.path = p;
        files.set(p, f);
      },
    },
  };
  return {
    app,
    current,
    add,
    files,
    store,
    vault,
    unsaved: (t) => {
      dirty = t;
    },
    tool: (tool, args = {}) => noteTool(app, { tool, ...args }, current),
  };
}

test("lists only accessible Markdown and paginates note reads", async () => {
  const { tool, add } = fixture("a".repeat(8000) + "文本");
  add("配置/权限.md", "文本");
  add(".hidden/权限.md", "文本");
  add("另一个.md", "内容");
  assert.deepEqual(JSON.parse((await tool("list_notes")).result).paths, [
    "当前.md",
    "另一个.md",
  ]);
  assert.deepEqual(
    JSON.parse((await tool("search_notes", { query: "文本" })).result).paths,
    ["当前.md"],
  );
  assert.equal(JSON.parse((await tool("read_note")).result).next, 8000);
  assert.equal(
    JSON.parse((await tool("read_note", { offset: 8000 })).result).text,
    "文本",
  );
  assert.equal(await tool("not_a_tool"), null);
});

test("denies traversal, reserved names, hidden/config paths and foreign current file handles", async () => {
  const { tool, app, current } = fixture();
  for (const path of [
    "/绝对.md",
    "C:/xx.md",
    "x/../foo.md",
    "..\\a.md",
    "x/.private.md",
    "配置/秘密.md",
    "%2e%2e/test.md",
    "NUL.md",
    "data.json",
    "a//b.md",
    ".x.md",
    "./a.md",
  ]) {
    await assert.rejects(tool("create_note", { path }), /路径/);
  }
  await assert.rejects(
    noteTool(app, { tool: "read_note" }, { ...current }),
    /变化/,
  );
});

test("validates before write, snapshots, and verifies undo", async () => {
  const original = "---\r\n讲义: 甲\r\n---\r\n原文";
  const { tool, current, store } = fixture(original);
  const plan = await tool("append_note", { content: "补充" });
  assert.equal(plan.risk, "append");
  assert.equal(current.text, original);
  assert.equal(store.size, 0);
  const { undo } = await plan.apply();
  assert.equal(current.text, original + "\r\n补充");
  assert.ok(
    [...store.values()].some((v) => v && JSON.parse(v).content === original),
  );
  await undo();
  assert.equal(current.text, original);
});

test("rejects executable text and oversized replacements before taking any action", async () => {
  const { tool, store } = fixture("abc".repeat(3000));
  await assert.rejects(
    tool("create_note", { path: "新.md", content: "<% foo %>" }),
    /脚本/,
  );
  await assert.rejects(
    tool("append_note", { content: "```dataviewjs\nnoop()\n```" }),
    /脚本/,
  );
  await assert.rejects(
    tool("replace_text", { find: "a", replace: "b".repeat(1000), all: true }),
    /过长/,
  );
  assert.equal(store.size, 0);
});

test("whole edits protect YAML and replacements are exact", async () => {
  const { tool, current } = fixture("---\nkey: 1\n---\n一一");
  await assert.rejects(
    tool("replace_text", { find: "一", replace: "二" }),
    /多次/,
  );
  await (
    await tool("replace_text", { find: "一", replace: "二", all: true })
  ).apply();
  assert.equal(current.text, "---\nkey: 1\n---\n二二");
  const { undo } = await (await tool("edit_note", { content: "编辑" })).apply();
  assert.equal(current.text, "---\nkey: 1\n---\n编辑");
  current.text = "作者后续保存";
  await assert.rejects(undo(), /变动/);
  assert.equal(current.text, "作者后续保存");
});

test("backup failure, unsaved edits and concurrent updates block replacement", async () => {
  const { tool, vault, current, unsaved } = fixture();
  const p = await tool("append_note", { content: "内容" });
  unsaved("正在改稿");
  await assert.rejects(p.apply(), /未保存/);
  unsaved(undefined);
  vault.adapter.read = async () => "corrupt";
  await assert.rejects(p.apply(), /备份/);
  assert.equal(current.text, "正文");
  const b = fixture();
  const q = await b.tool("append_note", { content: "内容" });
  b.vault.process = async (f, fn) => {
    f.text = "异地更新";
    f.text = fn(f.text);
  };
  await assert.rejects(q.apply(), /变动/);
  assert.equal(b.current.text, "异地更新");
});

test("create, link, rename, and trash only unchanged creations", async () => {
  const { tool, files, current } = fixture();
  const dir = await (await tool("create_folder", { path: "书" })).apply();
  const file = await (
    await tool("create_note", { path: "书/甲.md", content: "甲" })
  ).apply();
  await assert.rejects(dir.undo(), /非空/);
  await (await tool("add_link", { target: "书/甲.md" })).apply();
  assert.equal(current.text, "正文\n[[书/甲]]");
  const moved = await (
    await tool("move_note", { path: "书/甲.md", to: "乙.md" })
  ).apply();
  assert.ok(files.has("乙.md"));
  await moved.undo();
  await file.undo();
  await dir.undo();
  assert.deepEqual([...files.keys()], ["当前.md"]);
});

function notesWithYaml() {
  const { readFileSync } = require("node:fs");
  const module = { exports: {} };
  const parseYaml = (yaml) =>
    Object.fromEntries(
      yaml
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const i = line.indexOf(": ");
          return [line.slice(0, i), JSON.parse(line.slice(i + 2))];
        }),
    );
  require("node:vm").runInNewContext(
    readFileSync(require.resolve("../src/notes"), "utf8"),
    {
      require: (id) =>
        id === "obsidian"
          ? { parseYaml }
          : require(require.resolve("../src/" + id.slice(2))),
      module,
      TextEncoder,
    },
  );
  return module.exports;
}
test("Skill 触发条件与新增规则合并审批，保留旧正文和其他属性且不重复展示中间正文", async () => {
  const { app, add } = fixture();
  const path = "obagent-skills/模板/SKILL.md";
  const middle = Array.from(
    { length: 12 },
    (_, i) => "中间固定规则" + (i + 1),
  ).join("\n");
  const before =
    '---\nname: "sample"\ndescription: "旧条件"\ndisable-model-invocation: true\n---\n' +
    middle +
    "\n原步骤";
  const file = add(path, before);
  const change = await notesWithYaml().noteTool(app, {
    tool: "update_skill",
    path,
    description: "新条件",
    append: "新增步骤",
  });
  assert.equal(file.text, before);
  assert.match(change.preview, /属性区/);
  assert.match(change.preview, /旧条件/);
  assert.match(change.preview, /新条件/);
  assert.match(change.preview, /正文/);
  assert.match(change.preview, /新增步骤/);
  assert.doesNotMatch(change.preview, /中间固定规则/);
  const saved = await change.apply();
  assert.equal(file.text, before.replace("旧条件", "新条件") + "\n新增步骤");
  await saved.undo();
  assert.equal(file.text, before);
});
test("metadata preserves body, merges tags and blocks dangerous keys", async () => {
  const notes = notesWithYaml();
  const { app, current } = fixture();
  const edit = (a) => notes.noteTool(app, a, current);
  await (
    await edit({ tool: "set_property", key: "复习", value: true })
  ).apply();
  await (await edit({ tool: "add_tags", tags: ["#文史", "读书"] })).apply();
  await (await edit({ tool: "add_tags", tags: ["读书", "唐诗"] })).apply();
  assert.equal(
    current.text,
    '---\n复习: true\ntags: ["文史","读书","唐诗"]\n---\n正文',
  );
  await assert.rejects(
    edit({ tool: "set_property", key: "__proto__", value: true }),
    /属性名/,
  );
});

test("backups automatically prune past count and age limits and support clearBackups", async () => {
  const { listBackups, pruneBackups, clearBackups } = require("../src/notes");
  const now = 1_800_000_000_000;
  const store = new Map();
  const dir = "配置/vaultmind-backups";
  store.set(dir, null);
  store.set(dir + "/notes.txt", "keep");
  const old = now - 15 * 24 * 60 * 60 * 1000;
  store.set(`${dir}/${old}-old01.json`, "{}");
  for (let i = 0; i < 55; i++) {
    store.set(`${dir}/${now - i * 1000}-b${i.toString(36)}.json`, "{}");
  }
  const vault = {
    configDir: "配置",
    adapter: {
      exists: async (p) => store.has(p),
      list: async (p) => ({
        files: [...store.keys()].filter((k) => k.startsWith(p + "/")),
        folders: [],
      }),
      remove: async (p) => store.delete(p),
    },
  };
  const removed = await pruneBackups(vault, now);
  assert.equal(removed, 6);
  const remaining = await listBackups(vault);
  assert.equal(remaining.length, 50);
  assert.ok(store.has(dir + "/notes.txt"));
  const cleared = await clearBackups(vault);
  assert.equal(cleared, 50);
  assert.equal((await listBackups(vault)).length, 0);
  assert.ok(store.has(dir + "/notes.txt"));
});

test("生成技能需预览，拒绝覆盖并能撤销新建的父目录", async () => {
  const { tool, files } = fixture();
  const args = {
    name: "review",
    description: "检查材料",
    instructions: "按段落提炼问题。",
  };
  const path = "obagent-skills/review/SKILL.md";
  const change = await tool("create_skill", args);
  assert.equal(change.risk, "sensitive");
  assert.equal(files.has(path), false);
  assert.match(change.preview, /按段落提炼/);
  const result = await change.apply();
  assert.match(files.get(path).text, /name: "review"/);
  await assert.rejects(tool("create_skill", args), /已存在/);
  await result.undo();
  assert.equal(files.has(path), false);
  assert.equal(files.has("obagent-skills"), false);
  for (const name of ["../a", "..", "x/y", ".hidden", "a b"])
    await assert.rejects(tool("create_skill", { ...args, name }));
  await assert.rejects(
    tool("create_skill", { ...args, instructions: "<script>x</script>" }),
  );
});

test("修改 Skill 需先按顺序读完，必须批准并可撤销，读取后变更会阻止写入", async () => {
  const { createRunner } = require("../src/agent");
  const { app, add } = fixture();
  const path = "obagent-skills/测试/SKILL.md";
  const text = "规则" + "字".repeat(8050);
  const f = add(path, text);
  const approvals = [],
    stack = [];
  const runner = createRunner({
    app,
    current: f,
    signal: new AbortController().signal,
    mode: "full",
    confirm: async (c) => approvals.push(c),
    report: () => {},
    undoStack: stack,
  });
  const edit = { tool: "update_skill", path, append: "补充规则" };
  await assert.rejects(runner.step(edit), /读取/);
  await runner.step({ tool: "read_note", path });
  await assert.rejects(runner.step(edit), /分页/);
  await runner.step({ tool: "read_note", path, offset: 8000 });
  f.text += "变化";
  await assert.rejects(runner.step(edit), /变化/);
  f.text = text;
  await runner.step(edit);
  assert.equal(approvals.length, 2);
  assert.equal(approvals.at(-1).risk, "sensitive");
  assert.match(approvals.at(-1).preview, /补充规则/);
  assert.equal(runner.savedSkillPath, path);
  assert.equal(f.text, text + "\n补充规则");
  await stack.pop().undo();
  assert.equal(f.text, text);
});
test("按 YAML 名称查找技能，只返回名称与路径", async () => {
  const { app, add, tool } = fixture();
  const path = "obagent-skills/学习卡片/SKILL.md";
  add(path, "私密正文");
  add("obagent-skills/学习卡片/references/SKILL.md", "另一个");
  app.metadataCache = {
    getFileCache: () => ({ frontmatter: { name: "study-cards" } }),
  };
  assert.deepEqual(JSON.parse((await tool("list_skills")).result), {
    skills: [{ path, name: "study-cards" }],
    next: null,
  });
});
test("精确替换保留属性和其他段落，拒绝越界、重复匹配和超长内容", async () => {
  const { tool, add } = fixture();
  const path = "obagent-skills/review/SKILL.md";
  const f = add(path, "---\r\nname: review\r\n---\r\n前文\r\nA\r\nA\r\n结尾");
  const edit = (args) => tool("update_skill", { path, ...args });
  for (const args of [
    { path: "当前.md", append: "a" },
    { find: "A", replace: "B" },
    { instructions: "a".repeat(12001) },
    { append: "<script>evil</script>" },
    { append: "x", instructions: "y" },
    { append: "x", disable: true },
  ])
    await assert.rejects(edit(args));
  await (await edit({ find: "A\nA", replace: "A\nB" })).apply();
  assert.equal(f.text, "---\r\nname: review\r\n---\r\n前文\r\nA\r\nB\r\n结尾");
});
test("创建技能拦截内置和已有 YAML 重名，普通笔记工具不能直接修改 SKILL.md", async () => {
  const { app, add, tool } = fixture();
  await assert.rejects(
    tool("create_skill", {
      name: "笔记摘要",
      description: "测试重名",
      instructions: "步骤一",
    }),
    /内置/,
  );
  const skillPath = "obagent-skills/alias/SKILL.md";
  add(skillPath, "---\nname: study-cards\n---\n原有规则");
  app.metadataCache = {
    getFileCache: (f) =>
      f.path === skillPath ? { frontmatter: { name: "study-cards" } } : null,
  };
  await assert.rejects(
    tool("create_skill", {
      name: "study-cards",
      description: "尝试重名",
      instructions: "步骤一",
    }),
    /已有同名/,
  );
  await assert.rejects(
    tool("create_note", {
      path: "obagent-skills/another/SKILL.md",
      content: "内容",
    }),
    /create_skill/,
  );
  for (const act of [
    { tool: "edit_note", path: skillPath, content: "新内容" },
    { tool: "replace_text", path: skillPath, find: "原有规则", replace: "改动" },
    { tool: "append_note", path: skillPath, content: "追加" },
  ])
    await assert.rejects(tool(act.tool, act), /update_skill/);
  await assert.rejects(
    tool("move_note", { path: skillPath, to: "普通笔记.md" }),
    /update_skill/,
  );
  await assert.rejects(
    tool("move_note", { path: "当前.md", to: "obagent-skills/moved/SKILL.md" }),
    /create_skill/,
  );
  const readRes = await tool("read_note", { path: skillPath });
  assert.match(JSON.parse(readRes.result).text, /原有规则/);
});
test("隐私排除目录拦截读写搜索移动，支持 read_pdf 分页读取与输出结构化 diff", async () => {
  const { saveExcludedFolders } = require("../src/privacy");
  const { app, add, files, tool } = fixture("第一行\n旧句在这里\n第三行");
  const storage = new Map();
  app.loadLocalStorage = (k) => storage.get(k);
  app.saveLocalStorage = (k, v) =>
    v === null ? storage.delete(k) : storage.set(k, v);
  saveExcludedFolders(app, ["私密日记", "obagent-skills/秘密"]);

  add("私密日记/今日.md", "秘密内容");
  add("笔记/公开.md", "公开内容");
  add("obagent-skills/秘密/SKILL.md", "---\nname: sec\n---\n步骤");

  assert.deepEqual(JSON.parse((await tool("list_notes")).result).paths, [
    "当前.md",
    "笔记/公开.md",
  ]);
  assert.deepEqual(
    JSON.parse((await tool("search_notes", { query: "内容" })).result).paths,
    ["笔记/公开.md"],
  );
  assert.deepEqual(JSON.parse((await tool("list_skills")).result).skills, []);

  for (const act of [
    { tool: "list_notes", path: "私密日记" },
    { tool: "read_note", path: "私密日记/今日.md" },
    { tool: "edit_note", path: "私密日记/今日.md", content: "改写" },
    { tool: "create_note", path: "私密日记/新.md", content: "新" },
    { tool: "move_note", path: "笔记/公开.md", to: "私密日记/公开.md" },
    { tool: "add_link", target: "私密日记/今日.md" },
  ]) {
    await assert.rejects(tool(act.tool, act), /私密排除目录/);
  }

  // 结构化 diff 校验
  const editChange = await tool("replace_text", {
    find: "旧句",
    replace: "新句",
  });
  assert.ok(Array.isArray(editChange.diff));
  assert.ok(editChange.diff[0].rows.some((r) => r.type === "del"));
  assert.ok(editChange.diff[0].rows.some((r) => r.type === "add"));

  // PDF 文字提取（成功分页 + 纯扫描件提示 + 排除目录拦截）
  const pdfFile = {
    path: "资料/论文.pdf",
    extension: "pdf",
    stat: { size: 1200 },
  };
  const emptyPdf = {
    path: "资料/扫描件.pdf",
    extension: "pdf",
    stat: { size: 800 },
  };
  const excludedPdf = {
    path: "私密日记/财务.pdf",
    extension: "pdf",
    stat: { size: 500 },
  };
  files.set(pdfFile.path, pdfFile);
  files.set(emptyPdf.path, emptyPdf);
  files.set(excludedPdf.path, excludedPdf);
  app.vault.readBinary = async (f) => new Uint8Array(f === pdfFile ? [1] : [0]).buffer;

  let destroyed = false;
  globalThis.loadPdfJs = async () => ({
    getDocument: ({ data }) => ({
      promise: Promise.resolve(
        data[0] === 1
          ? {
              numPages: 10,
              getPage: async (p) => ({
                getTextContent: async () => ({
                  items: [{ str: "PDF第" + p + "页内容", hasEOL: true }],
                }),
              }),
              destroy: async () => {
                destroyed = true;
              },
            }
          : {
              numPages: 2,
              getPage: async () => ({
                getTextContent: async () => ({ items: [] }),
              }),
              destroy: async () => {},
            },
      ),
    }),
  });
  try {
    const pdfRes = JSON.parse(
      (await tool("read_pdf", { path: "资料/论文.pdf", page: 1 })).result,
    );
    assert.equal(pdfRes.fromPage, 1);
    assert.equal(pdfRes.toPage, 8);
    assert.equal(pdfRes.nextPage, 9);
    assert.match(pdfRes.text, /PDF第1页内容/);
    assert.equal(destroyed, true);

    const scanRes = JSON.parse(
      (await tool("read_pdf", { path: "资料/扫描件.pdf" })).result,
    );
    assert.match(scanRes.text, /纯图片扫描件/);

    await assert.rejects(
      tool("read_pdf", { path: "私密日记/财务.pdf" }),
      /私密排除目录/,
    );
  } finally {
    delete globalThis.loadPdfJs;
  }
});
