"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { login, refresh, revoke } = require("../src/chatgpt-auth");
const issuer = "https://auth.openai.com",
  hostId = "urn:uuid:" + crypto.randomUUID();
const client = "oaiapp_demo";
const keys = crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
async function signature(q, claims) {
  const now = Math.floor(Date.now() / 1000);
  const input =
    encode({ kid: "one", alg: "RS256" }) +
    "." +
    encode({
      iss: issuer,
      sub: "person",
      aud: client,
      email: "sample@example.org",
      nonce: q.get("nonce"),
      iat: now,
      exp: now + 3600,
      ...claims,
    });
  const signed = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    (await keys).privateKey,
    Buffer.from(input),
  );
  return input + "." + Buffer.from(signed).toString("base64url");
}
async function run(
  t,
  {
    claims = {},
    previous,
    scope = "openid chatgpt.tokens.use.direct",
    denied = false,
    badClient = false,
    corrupt = false,
  } = {},
) {
  const win = global.window;
  global.window = { require };
  t.after(() => (global.window = win));
  let q,
    exchanged = false;
  const open = async (address) => {
    const url = new URL(address);
    q = url.searchParams;
    if (url.origin !== issuer || q.get("ext_agent_host_id") !== hostId)
      throw Error("wrong auth");
    const redirect = new URL(q.get("redirect_uri"));
    if (
      redirect.hostname !== "127.0.0.1" ||
      redirect.pathname !== "/auth/callback"
    )
      throw Error("wrong callback");
    redirect.searchParams.set("state", "unrelated");
    if ((await fetch(redirect)).status !== 400)
      throw Error("state not checked");
    redirect.searchParams.set("state", q.get("state"));
    if (denied) redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("code", "example-code");
    if (!previous || badClient)
      redirect.searchParams.set("client_id", badClient ? "wrong" : client);
    await fetch(redirect);
  };
  const request = async ({ url, body }) => {
    if (url === issuer + "/.well-known/jwks.json")
      return {
        status: 200,
        json: {
          keys: [
            {
              kid: "one",
              ...(await crypto.subtle.exportKey("jwk", (await keys).publicKey)),
            },
          ],
        },
      };
    const fields = new URLSearchParams(body);
    const hash = await crypto.subtle.digest(
      "SHA-256",
      Buffer.from(fields.get("code_verifier")),
    );
    if (
      url !== issuer + "/api/accounts/oauth/token" ||
      fields.get("client_id") !== client ||
      fields.get("redirect_uri") !== q.get("redirect_uri") ||
      fields.get("resource") !== "https://api.openai.com/v1" ||
      q.get("code_challenge") !== Buffer.from(hash).toString("base64url")
    )
      throw Error("bad exchange");
    exchanged = true;
    const token = await signature(q, claims);
    return {
      status: 200,
      json: {
        scope,
        expires_in: 3600,
        token_type: "Bearer",
        id_token: corrupt ? token.slice(0, -6) + "bad" : token,
        access_token: "demo",
        refresh_token: "renew",
      },
    };
  };
  const record = await login({ hostId, previous, open, request });
  assert.ok(exchanged);
  return { record, q };
}
test("first-time OAuth validates a loopback callback, PKCE, signature and plan scope", async (t) => {
  const { record, q } = await run(t);
  assert.equal(q.get("client_id"), "dynamic_agent_client");
  assert.ok(q.get("agent_name_hint"));
  assert.equal(record.client_id, client);
  assert.equal(record.subject, "person");
  assert.equal(record.ext_agent_host_id, hostId);
  assert.ok(record.plan_enabled && record.expires_at > Date.now());
});
test("reauthorization honors saved registration and does not assume plan consent", async (t) => {
  const previous = {
    subject: "person",
    client_id: client,
    email: "sample@example.org",
    id_token: "hint",
  };
  const { record, q } = await run(t, { previous, scope: "openid" });
  assert.equal(q.get("id_token_hint"), "hint");
  assert.equal(q.get("client_id"), client);
  assert.equal(q.has("agent_name_hint"), false);
  assert.equal(record.plan_enabled, false);
});
for (const [name, options] of Object.entries({
  denied: { denied: true },
  changedClient: {
    badClient: true,
    previous: { subject: "person", client_id: client },
  },
  changedSubject: { previous: { subject: "another", client_id: client } },
  issuer: { claims: { iss: "https://example.org" } },
  audience: { claims: { aud: "other" } },
  azp: { claims: { azp: "other" } },
  nonce: { claims: { nonce: "wrong" } },
  expired: { claims: { exp: 1 } },
  future: { claims: { nbf: Date.now() } },
  signature: { corrupt: true },
})) {
  test(
    "rejects " + name,
    async (t) => await assert.rejects(run(t, options), /验证|授权|选中|回调/),
  );
}
test("cancellation closes the listener, browser errors never expose URLs", async (t) => {
  global.window = { require };
  t.after(() => delete global.window);
  const c = new AbortController();
  let uri;
  await assert.rejects(
    login({
      hostId,
      signal: c.signal,
      open: (url) => {
        uri = new URL(url).searchParams.get("redirect_uri");
        c.abort();
      },
    }),
    /取消/,
  );
  await assert.rejects(fetch(uri));
  await assert.rejects(
    login({
      hostId,
      open: (url) => {
        throw Error(url);
      },
    }),
    (e) => !e.message.includes("https"),
  );
});
const record = {
  client_id: client,
  subject: "person",
  id_token: "prior",
  scopes: ["openid", "chatgpt.tokens.use.direct"],
  refresh_token: "once",
  access_token: "old",
  ext_agent_host_id: hostId,
};
test("refresh shares an in-flight request and uses the latest replacement", async () => {
  let calls = 0;
  const request = async ({ body }) => {
    calls++;
    const args = new URLSearchParams(body);
    assert.equal(args.get("scope"), null);
    assert.equal(args.get("client_id"), client);
    assert.equal(args.get("grant_type"), "refresh_token");
    return {
      status: 200,
      json: {
        access_token: "new",
        refresh_token: "rotated",
        expires_in: 3600,
        token_type: "bearer",
      },
    };
  };
  const [a, b] = await Promise.all([
    refresh(record, request),
    refresh(record, request),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.ok(a.plan_enabled);
  assert.equal(a.refresh_token, "rotated");
  assert.equal(a.id_token, "prior");
});
test("invalid grants require login and network failures never reveal tokens", async () => {
  await assert.rejects(
    refresh(record, async () => ({
      status: 400,
      json: { error: "invalid_grant" },
    })),
    (e) => e.reauth,
  );
  await assert.rejects(
    refresh(record, async () => {
      throw Error("secret-token");
    }),
    (e) => !e.reauth && !e.message.includes("secret-token"),
  );
});
test("revoke posts the refresh token to the discovered endpoint and accepts empty 200", async () => {
  const urls = [];
  const request = async ({ url, body }) => {
    urls.push(url);
    if (!body)
      return {
        status: 200,
        json: {
          issuer,
          revocation_endpoint: issuer + "/api/accounts/oauth/revoke",
        },
      };
    const args = new URLSearchParams(body);
    assert.equal(args.get("token_type_hint"), "refresh_token");
    assert.equal(args.get("token"), "once");
    return { status: 200 };
  };
  assert.equal(await revoke(record, request), true);
  assert.equal(urls.length, 2);
});
