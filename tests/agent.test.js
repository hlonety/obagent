"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runAgent, createRunner, allowed } = require("../src/agent");
const {
  saveConnection,
  ask,
  endpoint,
  listModels,
  parseAnswer,
} = require("../src/model");

function setup() {
  const secrets = new Map(),
    local = new Map(),
    settings = { showLineNumber: false };
  const app = {
    loadLocalStorage: (k) => local.get(k),
    saveLocalStorage: (k, v) => local.set(k, v),
    secretStorage: {
      getSecret: (k) => secrets.get(k),
      setSecret: (k, v) => secrets.set(k, v),
    },
    vault: {
      getConfig: (k) => settings[k],
      setConfig: (k, v) => (settings[k] = v),
    },
  };
  const ctrl = new AbortController();
  const requests = [],
    changes = [],
    log = [];
  const options = {
    app,
    current: null,
    signal: ctrl.signal,
    style: { textContent: "" },
    mode: "full",
    confirm: async (c) => requests.push(c),
    report: (m) => log.push(m),
    undoStack: changes,
  };
  return { app, local, settings, ctrl, requests, changes, options };
}
test("model tools are chosen by structured responses, changes need approval even in full mode", async () => {
  const { settings, requests, changes, options } = setup();
  const runner = createRunner(options);
  let i = 0;
  const request = async (messages) => {
    if (i++ === 0) return { tool: "inspect_settings" };
    if (i === 2) {
      assert.match(messages.at(-1).content, /showLineNumber/);
      return { tool: "change_settings", values: { showLineNumber: true } };
    }
    assert.match(messages.at(-1).content, /核对/);
    return { tool: "finish", message: "完成", page: "editor" };
  };
  const result = await runAgent({
    ...options,
    runner,
    request,
    input: "左边想看到每行的数字",
    history: [],
  });
  assert.equal(result.page, "editor");
  assert.equal(requests.length, 1);
  assert.equal(settings.showLineNumber, true);
  assert.equal(runner.count, 1);
  await changes.pop().undo();
  assert.equal(settings.showLineNumber, false);
});
test("stop during approval prevents a write", async () => {
  const { ctrl, settings, options } = setup();
  const runner = createRunner({
    ...options,
    confirm: async () => ctrl.abort(),
  });
  await assert.rejects(
    runner.step({ tool: "change_settings", values: { showLineNumber: true } }),
    /停止/,
  );
  assert.equal(settings.showLineNumber, false);
});
test("deduplicates a successful change and catches invalid styling", async () => {
  const { options, changes } = setup();
  const runner = createRunner(options);
  const task = { tool: "set_style", values: { fontSize: 20, rubySize: 0.8 } };
  await runner.step(task);
  assert.match(options.style.textContent, /20px/);
  await assert.rejects(runner.step(task), /重复/);
  await changes.pop().undo();
  assert.equal(options.style.textContent, "");
  await assert.rejects(
    runner.step({ tool: "set_style", values: { fontSize: "url(x)" } }),
  );
});
test("rejects unsupported tools, incomplete edits and unapproved data reads", async () => {
  const { options } = setup();
  const runner = createRunner({
    ...options,
    confirm: async () => {
      throw Error("denied");
    },
  });
  await assert.rejects(runner.step({ tool: "run_script" }), /未提供/);
  await assert.rejects(
    runner.step({ tool: "edit_note", content: "new" }),
    /先读取/,
  );
  await assert.rejects(
    runner.step({ tool: "search_notes", query: "x" }),
    /denied/,
  );
});
test("sensitive, foreign and non-append operations are not silently executed", () => {
  const file = { path: "A.md" };
  assert.ok(
    allowed("append", { risk: "append" }, { tool: "append_note" }, file),
  );
  assert.ok(
    !allowed("full", { risk: "sensitive" }, { tool: "move_note" }, file),
  );
  assert.ok(!allowed("full", { risk: "append" }, { path: "B.md" }, file));
  assert.ok(
    !allowed("append", { risk: "write" }, { tool: "replace_text" }, file),
  );
  assert.ok(!allowed("ask", { risk: "append" }, { tool: "append_note" }, file));
});
test("key is kept out of preferences, scoped to one endpoint and never sent on redirecting settings", async () => {
  const { app, local, ctrl } = setup();
  const config = saveConnection(
    app,
    "https://model.example/v1/",
    "test",
    "private-demo",
  );
  assert.equal(config.url, "https://model.example/v1/chat/completions");
  assert.doesNotMatch(JSON.stringify([...local]), /private-demo/);
  assert.throws(() => saveConnection(app, "https://other.example", "test", ""));
  for (const url of [
    "http://model.example",
    "file:///demo",
    "https://model.example?key=a",
    "https://name:secret@model.example",
  ])
    assert.throws(() => endpoint(url));
  await assert.rejects(
    ask(
      app,
      { ...config, url: "https://other.example/chat/completions" },
      [],
      ctrl.signal,
      () => assert.fail("unexpected call"),
    ),
    /服务地址/,
  );
  const ids = await listModels(app, config.url, "", async (r) => {
    assert.equal(r.url, "https://model.example/v1/models");
    return { status: 200, json: { data: [{ id: "B" }, { id: "A" }] } };
  });
  assert.deepEqual(ids, ["A", "B"]);
  const response = await ask(app, config, [], ctrl.signal, async (r) => {
    assert.equal(r.headers.Authorization, "Bearer private-demo");
    return {
      status: 200,
      json: {
        choices: [
          { message: { content: '{"tool":"finish","message":"完成"}' } },
        ],
      },
    };
  });
  assert.equal(response.message, "完成");
  assert.throws(() => parseAnswer('{"tool":'));
  await assert.rejects(
    ask(app, config, [], ctrl.signal, async () => ({ status: 401 })),
    /密钥无效/,
  );
});
test("mobile-like bundle can load with only Obsidian imports", () => {
  const fs = require("node:fs"),
    vm = require("node:vm"),
    module = { exports: {} };
  vm.runInNewContext(fs.readFileSync("main.js", "utf8"), {
    module,
    require: (name) => {
      assert.equal(name, "obsidian");
      return {
        Plugin: class {},
        Modal: class {},
        ItemView: class {},
        PluginSettingTab: class {},
      };
    },
  });
  assert.equal(module.exports.name, "obagent");
  const manifest = require("../manifest.json");
  assert.equal(manifest.name, "obagent");
  assert.equal(manifest.id, "vaultmind-assistant");
  assert.equal(manifest.version, require("../package.json").version);
});

test("legacy connection keeps its secret and model across provider switches", async () => {
  const { app, local } = setup();
  const {
    configKey,
    connection,
    providers,
    selectModel,
    removeProvider,
  } = require("../src/model");
  const { id, url, model } = saveConnection(
    app,
    "https://demo.example",
    "A",
    "secret-one",
  );
  local.set(configKey, { id, url, model });
  assert.deepEqual(connection(app).models, ["A"]);
  assert.equal(connection(app).name, "demo.example");
  const first = saveConnection(app, url, ["A", " B ", "B"], "", "First", id);
  assert.deepEqual(first.models, ["A", "B"]);
  assert.throws(() => saveConnection(app, url, ["A"], "", "Other"), /密钥/);
  const second = saveConnection(app, url, ["A"], "secret-two", "Other");
  assert.notEqual(second.id, id);
  assert.equal(providers(app).length, 2);
  assert.throws(() => selectModel(app, second.id, "B"));
  selectModel(app, id, "B");
  assert.equal(connection(app).model, "B");
  for (const [entry, key] of [
    [first, "secret-one"],
    [second, "secret-two"],
  ]) {
    await listModels(
      app,
      url,
      "",
      async (r) => {
        assert.equal(r.headers.Authorization, "Bearer " + key);
        return { status: 200, json: { data: [{ id: "A" }] } };
      },
      entry,
    );
  }
  assert.doesNotMatch(JSON.stringify([...local]), /secret-/);
  removeProvider(app, id);
  assert.equal(connection(app).id, second.id);
  removeProvider(app, second.id);
  assert.equal(connection(app), null);
});

test("read access follows only the approved provider and can be revoked", () => {
  const { app } = setup();
  const { connection, selectModel, setReadAccess } = require("../src/model");
  const a = saveConnection(
    app,
    "https://demo.example",
    ["A", "B"],
    "one",
    "First",
  );
  setReadAccess(app, a, true);
  selectModel(app, a.id, "B");
  assert.equal(connection(app).allowReads, true);
  saveConnection(app, a.url, "B", "two", "Second");
  assert.equal(connection(app).allowReads, false);
  selectModel(app, a.id, "A");
  setReadAccess(app, a, false);
  assert.equal(connection(app).allowReads, false);
  setReadAccess(app, a, true);
  const changed = saveConnection(
    app,
    "https://other.example",
    "A",
    "three",
    "First",
    a.id,
  );
  assert.equal(changed.allowReads, false);
  assert.throws(() => setReadAccess(app, a, true));
});

test("only note access prompts are marked as reusable reads", async () => {
  const { options, requests, app } = setup();
  app.vault.getMarkdownFiles = () => [];
  const runner = createRunner(options);
  await runner.step({ tool: "list_notes" });
  await runner.step({ tool: "search_notes", query: "demo" });
  await runner.step({
    tool: "change_settings",
    values: { showLineNumber: true },
  });
  assert.deepEqual(
    requests.map((r) => r.risk === "read"),
    [true, true, false],
  );
});

test("parseAnswer extracts single fenced JSON block and runAgent recovers plain prose answers safely", async () => {
  const fenced = parseAnswer(
    '好的，我来先说明一下：\n```json\n{"tool":"finish","message":"已完成说明"}\n```',
  );
  assert.equal(fenced.tool, "finish");
  assert.equal(fenced.message, "已完成说明");

  const { options, app } = setup();
  const runner = createRunner(options);
  const config = saveConnection(
    app,
    "https://model.example/v1",
    "demo",
    "secret",
  );
  const reply = await runAgent({
    ...options,
    runner,
    request: () =>
      ask(app, config, [], options.signal, async () => ({
        status: 200,
        json: {
          choices: [
            {
              message: {
                content: "你可以在左侧边栏打开设置面板查看所有基础选项。",
              },
            },
          ],
        },
      })),
    input: "怎么打开设置",
    history: [],
  });
  assert.equal(
    reply.text,
    "你可以在左侧边栏打开设置面板查看所有基础选项。",
  );
  assert.equal(runner.count, 0);

  await assert.rejects(
    runAgent({
      ...options,
      runner,
      request: () =>
        ask(app, config, [], options.signal, async () => ({
          status: 200,
          json: {
            choices: [{ message: { content: '{"tool":"append_note"' } }],
          },
        })),
      input: "追加内容",
      history: [],
    }),
    /格式不完整/,
  );
});

test("runAgent passes memory, selection, attachments and images without triggering 64k text overflow", async () => {
  const { options } = setup();
  const runner = createRunner(options);
  const bigBase64 = "data:image/jpeg;base64," + "A".repeat(70000);
  const reply = await runAgent({
    ...options,
    runner,
    input: "按图片整理成读书卡片",
    memory: "输出全部使用简体中文",
    selection: { path: "笔记.md", text: "这是一段被选中的引文" },
    attachments: [{ path: "资料/参考.pdf", kind: "pdf" }],
    images: [{ name: "book.jpg", dataUrl: bigBase64 }],
    history: [],
    request: async (messages) => {
      const last = messages.at(-1);
      assert.ok(Array.isArray(last.content));
      assert.equal(last.content[0].type, "text");
      const meta = JSON.parse(last.content[0].text);
      assert.equal(meta.库级规则, "输出全部使用简体中文");
      assert.equal(meta.选中片段.内容, "这是一段被选中的引文");
      assert.deepEqual(meta.附加参考资料, [
        { path: "资料/参考.pdf", kind: "pdf" },
      ]);
      assert.deepEqual(last.content[1], {
        type: "image_url",
        image_url: { url: bigBase64 },
      });
      return { tool: "finish", message: "已整理完毕" };
    },
  });
  assert.equal(reply.text, "已整理完毕");
});
