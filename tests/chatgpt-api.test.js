"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { listChatGPT, askChatGPT } = require("../src/chatgpt-api");

const messages = [
  { role: "system", content: "test" },
  { role: "user", content: "hello" },
];
const response = (text) => async () => ({ status: 200, text });
const event = (type, payload = {}) =>
  "event: " +
  type +
  "\r\ndata: " +
  JSON.stringify({ type, ...payload }) +
  "\r\n\r\n";
const ask = (text) => askChatGPT("fixture", "model", messages, response(text));

test("listChatGPT filters visibility and preserves catalog order and labels", async () => {
  const items = await listChatGPT("fixture", async (options) => {
    assert.equal(options.url, "https://api.openai.com/v1/models");
    assert.equal(options.method, "GET");
    assert.equal(options.headers.Authorization, "Bearer fixture");
    return {
      status: 200,
      json: {
        models: [
          { visibility: "list", slug: "z", display_name: "Model Z" },
          { visibility: "hide", slug: "hidden" },
          { visibility: "list", slug: "a" },
        ],
      },
    };
  });
  assert.deepEqual(items, [
    { id: "z", name: "Model Z" },
    { id: "a", name: "a" },
  ]);
  await assert.rejects(
    listChatGPT("fixture", async () => ({ status: 200, json: { models: [] } })),
    /没有可选/,
  );
});

test("askChatGPT requests stateless Responses and combines deltas after completion", async () => {
  const answer = await askChatGPT(
    "fixture",
    "model",
    messages,
    async (options) => {
      assert.equal(options.url, "https://api.openai.com/v1/responses");
      assert.equal(options.headers.Authorization, "Bearer fixture");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), {
        model: "model",
        input: messages,
        store: false,
        stream: true,
      });
      return {
        status: 200,
        text:
          ": heartbeat\n\n" +
          event("response.output_text.delta", { delta: "{ " }) +
          event("response.output_text.delta", { delta: "}" }) +
          event("response.completed") +
          "data: [DONE]\n\n",
      };
    },
  );
  assert.equal(answer, "{ }");
  const output = [
    { type: "message", content: [{ type: "output_text", text: "final" }] },
  ];
  assert.equal(
    await ask(
      event("response.completed", {
        response: { status: "completed", output },
      }),
    ),
    "final",
  );
});

test("partial streams and refusal events never yield executable text", async () => {
  const partial = event("response.output_text.delta", {
    delta: '{"tool":"finish"}',
  });
  for (const suffix of [
    "",
    "data: [DONE]\n\n",
    "data: {",
    event("response.failed"),
    event("error"),
    event("response.incomplete"),
    event("response.refusal.done"),
  ]) {
    await assert.rejects(ask(partial + suffix));
  }
  await assert.rejects(ask(event("response.completed")), /没有返回文字/);
});

test("HTTP and in-stream errors have safe recovery statuses", async () => {
  const denied = async () => ({
    status: 401,
    get json() {
      throw Error("sensitive");
    },
  });
  await assert.rejects(
    listChatGPT("fixture", denied),
    (e) => e.status === 401 && !e.message.includes("sensitive"),
  );
  await assert.rejects(
    askChatGPT("fixture", "model", messages, denied),
    (e) => e.status === 401,
  );
  for (const [code, status] of [
    ["subscription_sharing_usage_limit_exceeded", 429],
    ["subscription_sharing_usage_unavailable", 503],
    ["subscription_sharing_user_not_eligible", 403],
    ["subscription_sharing_invalid_user", 401],
  ]) {
    await assert.rejects(
      ask(
        event("response.failed", {
          response: { error: { code, message: "sensitive" } },
        }),
      ),
      (e) =>
        e.status === status &&
        e.code === code &&
        !e.message.includes("sensitive"),
    );
  }
  await assert.rejects(
    listChatGPT("fixture", async () => {
      throw Error("sensitive");
    }),
    /无法连接/,
  );
});

test("abort stops waiting and a pre-aborted request is never sent", async () => {
  const controller = new AbortController();
  const request = () => new Promise(() => {});
  const result = askChatGPT(
    "fixture",
    "model",
    messages,
    request,
    controller.signal,
  );
  controller.abort();
  await assert.rejects(result, /停止/);
  await assert.rejects(
    listChatGPT(
      "fixture",
      () => assert.fail("not expected"),
      controller.signal,
    ),
    /停止/,
  );
});

test("model request times out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = listChatGPT("fixture", () => new Promise(() => {}));
  t.mock.timers.tick(120000);
  await assert.rejects(result, /超时/);
});

test("askChatGPT converts multimodal image_url blocks into Responses input_image", async () => {
  let sent;
  await askChatGPT(
    "fixture",
    "gpt-5.4",
    [
      {
        role: "user",
        content: [
          { type: "text", text: "看看图里有什么" },
          {
            type: "image_url",
            image_url: { url: "data:image/jpeg;base64,abc" },
          },
        ],
      },
    ],
    async (opts) => {
      sent = JSON.parse(opts.body);
      return {
        status: 200,
        text: event("response.completed", {
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: '{"tool":"finish","message":"看到一张图"}' }],
              },
            ],
          },
        }),
      };
    },
  );
  assert.deepEqual(sent.input[0].content, [
    { type: "input_text", text: "看看图里有什么" },
    { type: "input_image", image_url: "data:image/jpeg;base64,abc" },
  ]);
});
