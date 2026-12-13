"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { ask, saveConnection, connection } = require("../src/model");
const { completion, transportError } = require("../src/completion");
const { runAgent } = require("../src/agent");

function fixture(url = "https://demo.example/v1") {
  const map = new Map();
  const app = {
    loadLocalStorage: (k) => map.get(k),
    saveLocalStorage: (k, v) => map.set(k, v),
    secretStorage: {
      getSecret: (k) => map.get(k),
      setSecret: (k, v) => map.set(k, v),
    },
  };
  const config = saveConnection(app, url, "test-model", "fixture");
  const ctrl = new AbortController();
  return {
    app,
    config,
    ctrl,
    send: (request) => ask(app, config, [], ctrl.signal, request),
  };
}
const event = (data) => "data: " + JSON.stringify(data) + "\r\n\r\n";
const delta = (content, finish_reason = null) =>
  event({ choices: [{ index: 0, delta: { content }, finish_reason }] });
const end =
  delta("", "stop") +
  event({ choices: [], usage: {} }) +
  "data: [DONE]\r\n\r\n";
const finish = JSON.stringify({ tool: "finish", message: "ok" });

test("local HTTP stream handles a long post-read action once, without forwarding reasoning", async (t) => {
  const long = "长文段落，带有标点和换行。\n".repeat(1800);
  const actions = [
    { tool: "read_note" },
    { tool: "append_note", content: long },
    { tool: "finish", message: "done" },
  ];
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const text = JSON.stringify(actions[bodies.length]);
    bodies.push(JSON.parse(raw));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      ": keepalive\r\n\r\n" +
        event({
          choices: [{ delta: { reasoning_content: "not-for-history" } }],
        }),
    );
    for (let i = 0; i < text.length; i += 137)
      res.write(delta(text.slice(i, i + 137)));
    res.end(end);
  });
  await new Promise((resolve, reject) =>
    server.on("error", reject).listen(0, "127.0.0.1", resolve),
  );
  t.after(() => server.close());
  const { app, config, ctrl } = fixture(
    "http://127.0.0.1:" + server.address().port + "/v1",
  );
  const calls = [];
  const result = await runAgent({
    input: "写入长文",
    current: { path: "demo.md" },
    history: [],
    signal: ctrl.signal,
    runner: {
      step: async (a) => {
        calls.push(a);
        return "ok";
      },
    },
    report: () => {},
    request: (messages, signal) =>
      ask(app, config, messages, signal, async (options) => {
        const response = await fetch(options.url, options);
        return { status: response.status, text: await response.text() };
      }),
  });
  assert.equal(result.text, "done");
  assert.deepEqual(calls, actions.slice(0, 2));
  assert.equal(bodies.length, 3);
  assert.ok(bodies.every((b) => b.stream && !("reasoning_effort" in b)));
  assert.doesNotMatch(JSON.stringify(bodies), /not-for-history/);
});

test("no partial, rejected or truncated action reaches a tool, even with valid JSON", async () => {
  const action = delta(
    JSON.stringify({ tool: "append_note", content: "example" }),
  );
  for (const suffix of [
    "",
    "data: [DONE]\n\n",
    "data: {",
    'data: {"error":{}}\n\n',
    delta("", "length"),
    delta("", "content_filter"),
    delta("", "tool_calls"),
  ]) {
    const { send, ctrl } = fixture();
    let writes = 0,
      requests = 0;
    await assert.rejects(
      runAgent({
        input: "write",
        history: [],
        signal: ctrl.signal,
        report: () => {},
        runner: { step: () => writes++ },
        request: () =>
          send(async () => {
            requests++;
            return { status: 200, text: action + suffix };
          }),
      }),
    );
    assert.equal(writes, 0);
    assert.equal(requests, 1);
  }
});

test("JSON gateways and non-streaming providers keep working", async () => {
  const { app, config } = fixture();
  const json = {
    choices: [{ message: { content: finish }, finish_reason: "stop" }],
  };
  assert.equal(completion({ json, text: JSON.stringify(json) }), finish);
  saveConnection(
    app,
    config.url,
    config.model,
    "",
    config.name,
    config.id,
    [],
    false,
  );
  const result = await ask(
    app,
    connection(app),
    [],
    new AbortController().signal,
    async (options) => {
      assert.equal(JSON.parse(options.body).stream, false);
      assert.equal(options.headers.Accept, undefined);
      return { status: 200, json };
    },
  );
  assert.equal(result.message, "ok");
  assert.throws(
    () => completion({ json: { choices: [{ finish_reason: "length" }] } }),
    /上限/,
  );
});

test("transport diagnostics distinguish causes without disclosing payloads or retrying", async () => {
  for (const [code, msg] of [
    [-1001, /超时/],
    [-1005, /中断/],
    ["ENOTFOUND", /域名/],
    ["ECONNRESET", /中断/],
    ["TLS", /安全连接/],
    [-1009, /网络不可用/],
  ]) {
    const err = transportError({ code, message: "private-key private-note" });
    assert.match(err.message, msg);
    assert.doesNotMatch(err.message, /private/);
  }
  const { send } = fixture();
  let count = 0;
  await assert.rejects(
    send(async () => {
      count++;
      throw { status: 504, message: "private" };
    }),
    /504/,
  );
  assert.equal(count, 1);
});

test("slow generation survives 90 seconds, remains cancellable and stops at five minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { send, ctrl } = fixture();
  const slow = send(
    () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ status: 200, text: delta(finish) + end }),
          115000,
        ),
      ),
  );
  await Promise.resolve();
  t.mock.timers.tick(115000);
  assert.equal((await slow).message, "ok");
  const wait = () => new Promise(() => {});
  const timeout = send(wait);
  t.mock.timers.tick(300000);
  await assert.rejects(timeout, /300 秒/);
  const cancelled = send(wait);
  ctrl.abort();
  await assert.rejects(cancelled, /停止/);
});
