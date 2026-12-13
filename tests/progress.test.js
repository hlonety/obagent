"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { requestProgress, resetStreamCache } = require("../src/progress");
const { completion } = require("../src/completion");
const { askChatGPT } = require("../src/chatgpt-api");

const signal = new AbortController().signal;
function options(key) {
  return {
    url: "https://example.invalid/" + key,
    method: "POST",
    body: "conversation",
    headers: { Authorization: "Bearer fixture" },
    contentType: "application/json",
  };
}
const frame = (delta, finish_reason = null) =>
  "data: " +
  JSON.stringify({ choices: [{ delta, finish_reason }] }) +
  "\r\n\r\n";
const thought = frame({ reasoning_content: "示例文字" });
const reply =
  frame({ content: "answer" }) + frame({}, "stop") + "data: [DONE]\n\n";

test("live UTF-8 chunks arrive before the final answer and do not duplicate when validated", async () => {
  const events = [];
  const report = (...args) => events.push(args);
  let deliver;
  const fetcher = async (url, request) => {
    if (request.method === "OPTIONS") {
      assert.equal(request.headers.Authorization, "");
      assert.equal(request.body, undefined);
      return { ok: true };
    }
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
    return new Response(
      new ReadableStream({
        start(controller) {
          const bytes = new TextEncoder().encode(thought);
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          deliver = () => {
            controller.enqueue(new TextEncoder().encode(reply));
            controller.close();
          };
        },
      }),
    );
  };
  const result = requestProgress(
    options("live"),
    assert.fail,
    signal,
    report,
    fetcher,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [["thought", "示例文字"]]);
  deliver();
  assert.equal(completion(await result, report), "answer");
  assert.deepEqual(events, [
    ["thought", "示例文字"],
    ["answer", "answer"],
  ]);
});

test("unsupported browser streams use Obsidian once, including buffered thought text", async () => {
  const seen = [];
  const report = (...args) => seen.push(args);
  let requests = 0;
  const data = await requestProgress(
    options("fallback"),
    async () => {
      requests++;
      return { text: thought + reply };
    },
    signal,
    report,
    async () => {
      throw Error("cors");
    },
  );
  assert.equal(requests, 1);
  assert.equal(completion(data, report), "answer");
  assert.deepEqual(seen, [
    ["thought", "示例文字"],
    ["answer", "answer"],
  ]);
});

test("a failed direct POST never gets replayed through the fallback", async () => {
  let posts = 0,
    fallbacks = 0;
  await assert.rejects(
    requestProgress(
      options("failure"),
      () => fallbacks++,
      signal,
      () => {},
      async (_, req) => {
        if (req.method === "OPTIONS") return { ok: true };
        posts++;
        throw Error("network");
      },
    ),
    /network/,
  );
  assert.equal(posts, 1);
  assert.equal(fallbacks, 0);
});

test("plain responses separate provider reasoning from executable content and never invent it", () => {
  const reports = [];
  const handle = (message) =>
    completion({ json: { choices: [{ message }] } }, (...args) =>
      reports.push(args),
    );
  assert.equal(handle({ content: "ok" }), "ok");
  assert.equal(handle({ content: "ok", reasoning: "outside" }), "ok");
  assert.equal(handle({ content: "ok", reasoning_content: "example" }), "ok");
  assert.deepEqual(reports, [
    ["thought", "outside"],
    ["thought", "example"],
  ]);
});

test("ChatGPT only shows the returned summary once, ignoring encrypted content", async () => {
  const reports = [];
  const events = [
    { type: "response.reasoning_summary_text.delta", delta: "summary" },
    {
      type: "response.completed",
      response: {
        output: [
          {
            type: "reasoning",
            encrypted_content: "private",
            summary: [{ type: "summary_text", text: "summary" }],
          },
          {
            type: "message",
            content: [{ type: "output_text", text: "answer" }],
          },
        ],
      },
    },
  ];
  const request = async () => ({
    status: 200,
    text: events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
  });
  const text = await askChatGPT(
    "demo",
    "model",
    [],
    request,
    signal,
    undefined,
    (...args) => reports.push(args),
  );
  assert.equal(text, "answer");
  assert.deepEqual(reports, [["summary", "summary"]]);
});

test("stream probe failures cool down briefly and recover after TTL", async (t) => {
  resetStreamCache();
  t.mock.timers.enable({ apis: ["Date"] });
  let allow = false;
  let probes = 0,
    fallbacks = 0;
  const fetcher = async (_, req) => {
    if (req.method === "OPTIONS") {
      probes++;
      if (!allow) throw Error("temporary");
      return { ok: true };
    }
    return { text: thought + reply };
  };
  await requestProgress(
    options("cooldown"),
    async () => {
      fallbacks++;
      return { text: thought + reply };
    },
    signal,
    () => {},
    fetcher,
  );
  assert.equal(probes, 1);
  assert.equal(fallbacks, 1);

  allow = true;
  await requestProgress(
    options("cooldown"),
    async () => {
      fallbacks++;
      return { text: thought + reply };
    },
    signal,
    () => {},
    fetcher,
  );
  assert.equal(probes, 1);
  assert.equal(fallbacks, 2);

  t.mock.timers.tick(180001);
  await requestProgress(
    options("cooldown"),
    () => assert.fail("should probe again after cooldown"),
    signal,
    () => {},
    fetcher,
  );
  assert.equal(probes, 2);
});
