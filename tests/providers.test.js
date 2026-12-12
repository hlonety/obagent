"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { providers, providerFor, custom } = require("../src/providers");
const { connection, endpoint, saveConnection, ask } = require("../src/model");
const gpt = require("../src/chatgpt");
const auth = require("../src/chatgpt-auth");

function fixture() {
  const prefs = new Map(),
    secrets = new Map();
  return {
    prefs,
    app: {
      loadLocalStorage: (k) => prefs.get(k),
      saveLocalStorage: (k, v) => prefs.set(k, v),
      secretStorage: {
        getSecret: (k) => secrets.get(k),
        setSecret: (k, v) => secrets.set(k, v),
      },
    },
  };
}

test("preset connections require just a key, preserve the exact destination, and use the selected default", async () => {
  assert.equal(providers.at(-1), custom);
  assert.equal(new Set(providers.map((p) => p.name)).size, providers.length);
  assert.equal(
    providerFor("https://api.openai.com.example/v1/chat/completions"),
    custom,
  );
  assert.equal(
    providerFor("https://gateway.example/custom/chat/completions"),
    custom,
  );
  const { app } = fixture();
  for (const preset of providers.slice(0, -1)) {
    assert.ok(preset.model.trim());
    assert.equal(endpoint(preset.base), preset.url);
    assert.equal(providerFor(preset.url), preset);
    assert.equal(new URL(preset.url).protocol, "https:");
    assert.throws(() => saveConnection(app, preset.base, preset.model, ""));
    const cfg = saveConnection(app, preset.base, preset.model, "demo");
    await ask(app, cfg, [], new AbortController().signal, async (req) => {
      assert.equal(req.url, preset.url);
      assert.equal(JSON.parse(req.body).model, preset.model);
      return {
        status: 200,
        json: {
          choices: [
            { message: { content: '{"tool":"finish","message":"ok"}' } },
          ],
        },
      };
    });
    assert.equal(
      saveConnection(app, preset.url, "user-model", "", cfg.name, cfg.id).model,
      "user-model",
    );
  }
});

test("ChatGPT records are encrypted, scoped to one host, refreshed and cleared even if remote revoke fails", async (t) => {
  const { app, prefs } = fixture();
  const files = new Map();
  const fs = {
    existsSync: (k) => files.has(k),
    readFileSync: (k) => files.get(k),
    mkdirSync() {},
    writeFileSync(k, v, opts) {
      assert.equal(opts.mode, 0o600);
      files.set(k, v);
    },
    renameSync(k, d) {
      files.set(d, files.get(k));
      files.delete(k);
    },
  };
  const old = global.window;
  global.window = {
    require: (name) => (name === "node:fs" ? fs : require(name)),
  };
  t.after(() => {
    global.window = old;
  });
  t.mock.method(auth, "login", async ({ hostId }) => ({
    subject: "user",
    client_id: "demo-id",
    email: "demo@example.test",
    ext_agent_host_id: hostId,
    access_token: "token-one",
    refresh_token: "renew-one",
    plan_enabled: true,
    expires_at: 1,
  }));
  t.mock.method(auth, "refresh", async (record) => ({
    ...record,
    access_token: "token-two",
    expires_at: Date.now() + 3600000,
    refresh_token: "renew-two",
  }));
  t.mock.method(auth, "revoke", async () => {
    throw Error("offline");
  });
  const signal = new AbortController().signal;
  const id = await gpt.signIn(app, "", signal);
  assert.equal(gpt.accounts(app)[0].signedIn, true);
  assert.equal(connection(app), null);
  const models = await gpt.catalog(
    app,
    id,
    async (r) => {
      assert.equal(r.headers.Authorization, "Bearer token-two");
      return {
        status: 200,
        json: { models: [{ visibility: "list", slug: "model-a" }] },
      };
    },
    signal,
  );
  const api = saveConnection(app, "https://demo.example", "demo", "fake");
  gpt.selectAccount(app, id, [models[0].id, "model-b"]);
  assert.deepEqual(connection(app).models, ["model-a", "model-b"]);
  const cfg = connection(app);
  assert.equal(cfg.kind, "chatgpt");
  assert.equal(cfg.model, "model-a");
  assert.doesNotMatch(
    JSON.stringify([...files, ...prefs]),
    /token-one|renew-one|token-two|renew-two|demo@example/,
  );
  await assert.rejects(
    gpt.respond(app, { ...cfg, url: "https://bad.example" }, [], signal, () =>
      assert.fail(),
    ),
    /地址/,
  );
  await assert.rejects(gpt.signOut(app, id), /offline/);
  assert.equal(connection(app).id, api.id);
  assert.equal(gpt.accounts(app)[0].signedIn, false);
  await assert.rejects(
    gpt.catalog(app, id, () => assert.fail(), signal),
    /登录/,
  );
});

test("no desktop storage or callbacks are attempted on mobile", () => {
  const { app } = fixture();
  assert.throws(() => gpt.accounts(app), /桌面/);
});
