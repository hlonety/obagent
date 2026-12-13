"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ask,
  connection,
  modelCatalog,
  saveConnection,
  selectModel,
  setEffort,
} = require("../src/model");
const {
  profile,
  effort,
  parameters,
  catalogLevels,
} = require("../src/reasoning");
const { askChatGPT, listChatGPT } = require("../src/chatgpt-api");

function fixture() {
  const data = new Map();
  return {
    loadLocalStorage: (k) => structuredClone(data.get(k)),
    saveLocalStorage: (k, v) => data.set(k, structuredClone(v)),
    secretStorage: {
      getSecret: (k) => data.get(k),
      setSecret: (k, v) => data.set(k, v),
    },
  };
}
const url = "https://open.bigmodel.cn/api/paas/v4";
const signal = new AbortController().signal;

test("GLM-5.4 defaults to no override, and only sends supported effort on each request", async () => {
  const app = fixture();
  saveConnection(app, url, ["glm-5.4", "unknown"], "fixture");
  const calls = [];
  const send = () =>
    ask(app, connection(app), [], signal, async (r) => {
      calls.push(JSON.parse(r.body));
      return {
        status: 200,
        json: {
          choices: [
            { message: { content: '{"tool":"finish","message":"ok"}' } },
          ],
        },
      };
    });
  await send();
  assert.deepEqual(profile(connection(app)).levels, ["low", "high", "max"]);
  assert.throws(() => setEffort(app, "none"));
  setEffort(app, "high");
  await send();
  await send();
  setEffort(app, "");
  await send();
  assert.deepEqual(
    calls.map((c) => c.reasoning_effort),
    [undefined, "high", "high", undefined],
  );
  assert.ok(calls.every((c) => !c.thinking));
});

test("preferences follow the provider and model, including edits and endpoint changes", () => {
  const app = fixture();
  const c = saveConnection(app, url, ["glm-5.4", "unknown"], "fake", "A");
  setEffort(app, "max");
  selectModel(app, c.id, "unknown");
  assert.deepEqual(profile(connection(app)).levels, []);
  assert.deepEqual(parameters(connection(app)), {});
  saveConnection(app, url, "glm-5.4", "other", "B");
  assert.equal(effort(connection(app)), "");
  selectModel(app, c.id, "glm-5.4");
  const edited = saveConnection(app, url, c.models, "", "renamed", c.id);
  assert.equal(effort(edited), "max");
  const moved = saveConnection(
    app,
    "https://example.org",
    c.models,
    "new",
    "renamed",
    c.id,
  );
  assert.equal(effort(moved), "");
});

test("switch-only models and DeepSeek use provider-specific options", () => {
  const app = fixture();
  saveConnection(app, url, "glm-4.7-flash", "fixture");
  setEffort(app, "none");
  assert.deepEqual(parameters(connection(app)), {
    thinking: { type: "disabled" },
  });
  saveConnection(app, "https://api.deepseek.com", "deepseek-v4-pro", "fixture");
  setEffort(app, "low");
  assert.deepEqual(parameters(connection(app)), {
    thinking: { type: "enabled" },
    reasoning_effort: "low",
  });
  saveConnection(
    app,
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "qwen3.6-plus",
    "fixture",
  );
  setEffort(app, "enabled");
  assert.deepEqual(parameters(connection(app)), { enable_thinking: true });
});

test("OpenRouter catalog restricts levels, excludes disabled for mandatory models and uses nested parameters", async () => {
  const app = fixture();
  const base = "https://openrouter.ai/api/v1";
  const catalog = await modelCatalog(app, base, "test", async () => ({
    status: 200,
    json: {
      data: [
        {
          id: "test/id",
          reasoning: {
            supported_efforts: ["high", "none", "low", "other"],
            mandatory: true,
          },
        },
      ],
    },
  }));
  saveConnection(app, base, "test/id", "test", "Router", null, catalog);
  assert.deepEqual(profile(connection(app)).levels, ["low", "high"]);
  setEffort(app, "low");
  assert.deepEqual(parameters(connection(app)), {
    reasoning: { effort: "low" },
  });
  assert.deepEqual(catalogLevels({ reasoning: { supported_efforts: [] } }), []);
});

test("ChatGPT honors account-specific levels and sends Responses reasoning", async () => {
  const [item] = await listChatGPT("test", async () => ({
    status: 200,
    json: {
      models: [
        {
          visibility: "list",
          slug: "custom",
          supported_reasoning_levels: [
            { effort: "medium" },
            { effort: "high" },
          ],
        },
      ],
    },
  }));
  const config = {
    kind: "chatgpt",
    model: item.id,
    url: "https://api.openai.com/v1/responses",
    reasoning: { custom: { levels: item.levels, value: "medium" } },
  };
  assert.deepEqual(profile(config).levels, ["medium", "high"]);
  let body;
  await askChatGPT(
    "test",
    config.model,
    [],
    async (r) => {
      body = JSON.parse(r.body);
      return {
        status: 200,
        text: 'data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed"}\n\n',
      };
    },
    signal,
    parameters(config).reasoning,
  );
  assert.deepEqual(body.reasoning, { effort: "medium" });
  assert.ok(!("reasoning_effort" in body));
});
