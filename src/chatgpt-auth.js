"use strict";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const tokenURL = issuer + "/api/accounts/oauth/token";
const entry = "dynamic_agent_client";
const direct = "chatgpt.tokens.use.direct";
const scope = "openid profile email offline_access resource.invoke " + direct;
const renewals = new Map();

function requireValue(ok, message = "ChatGPT 身份验证未通过，请重新登录。") {
  if (!ok) throw Error(message);
}
function validClient(id) {
  return (
    typeof id === "string" && /^[A-Za-z0-9._-]{1,256}$/.test(id) && id !== entry
  );
}
function encode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function decode(part) {
  requireValue(/^[A-Za-z0-9_-]+$/.test(part));
  return Uint8Array.from(
    atob(part.replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
}
function random() {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}
async function hash(value) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

async function http(request, url, fields, signal) {
  let timer, abort;
  try {
    const timeout = new Promise((_, reject) => {
      abort = () => reject(Error("已取消 ChatGPT 登录。"));
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(
        () => reject(Error("ChatGPT 认证服务超时，请重试。")),
        30000,
      );
    });
    const response = await Promise.race([
      timeout,
      Promise.resolve()
        .then(() => {
          if (signal?.aborted) throw Error();
          return request(
            fields
              ? {
                  url,
                  method: "POST",
                  throw: false,
                  contentType: "application/x-www-form-urlencoded",
                  body: new URLSearchParams(fields).toString(),
                }
              : { url, method: "GET", throw: false },
          );
        })
        .catch(() => {
          throw Error("无法连接 ChatGPT 认证服务，请检查网络。");
        }),
    ]);
    if (response.status !== 200) {
      let reason;
      try {
        const error = response.json?.error;
        reason = typeof error === "string" ? error : error?.code;
      } catch {}
      if (
        fields?.grant_type === "refresh_token" &&
        [
          "invalid_grant",
          "invalid_refresh_token",
          "token_expired",
          "refresh_token_expired",
          "refresh_token_invalidated",
          "refresh_token_reused",
        ].includes(reason)
      )
        throw Object.assign(Error("ChatGPT 登录已失效，请重新登录。"), {
          reauth: true,
        });
      throw Object.assign(
        Error(
          "ChatGPT 认证请求未成功（" + Number(response.status) + "），请重试。",
        ),
        { status: response.status },
      );
    }
    return response;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

async function verify(tokens, clientId, nonce, request, signal, code) {
  try {
    const parts = tokens.id_token.split(".");
    requireValue(parts.length === 3);
    const read = (p) =>
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(p)));
    const header = read(parts[0]);
    requireValue(
      header.alg === "RS256" &&
        typeof header.kid === "string" &&
        !!header.kid &&
        !header.crit,
    );
    const keys = (
      await http(request, issuer + "/.well-known/jwks.json", null, signal)
    ).json.keys;
    const valid = keys.filter(
      (k) =>
        k.kid === header.kid &&
        k.kty === "RSA" &&
        (!k.alg || k.alg === "RS256") &&
        (!k.use || k.use === "sig"),
    );
    requireValue(valid.length === 1);
    const key = await crypto.subtle.importKey(
      "jwk",
      valid[0],
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signed = new TextEncoder().encode(parts[0] + "." + parts[1]);
    requireValue(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        key,
        decode(parts[2]),
        signed,
      ),
    );
    const payload = read(parts[1]);
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const now = Date.now() / 1000;
    requireValue(
      payload.iss === issuer &&
        aud.includes(clientId) &&
        ((aud.length === 1 && payload.azp === undefined) ||
          payload.azp === clientId),
    );
    requireValue(
      typeof payload.sub === "string" &&
        payload.sub.trim() &&
        payload.sub.length <= 255,
    );
    requireValue(
      Number.isFinite(payload.iat) &&
        payload.iat <= now + 60 &&
        Number.isFinite(payload.exp) &&
        payload.exp > now &&
        payload.exp > payload.iat,
    );
    if (payload.nbf !== undefined)
      requireValue(Number.isFinite(payload.nbf) && payload.nbf <= now);
    if (nonce) requireValue(payload.nonce === nonce);
    if (payload.at_hash !== undefined)
      requireValue(
        payload.at_hash ===
          encode((await hash(tokens.access_token)).slice(0, 16)),
      );
    if (code && payload.c_hash !== undefined)
      requireValue(payload.c_hash === encode((await hash(code)).slice(0, 16)));
    return payload;
  } catch {
    throw Error(
      signal?.aborted
        ? "已取消 ChatGPT 登录。"
        : "未能验证 ChatGPT 身份签名或令牌声明，请重新登录。",
    );
  }
}

async function issue({ request, fields, previous, hostId, nonce, signal }) {
  requireValue(validClient(fields.client_id));
  const response = await http(
    request,
    tokenURL,
    { ...fields, resource },
    signal,
  );
  let tokens;
  try {
    tokens = response.json;
  } catch {
    throw Error("ChatGPT 返回的凭据格式无效。");
  }
  const initial = fields.grant_type === "authorization_code";
  const renewable =
    tokens?.refresh_token ?? (!initial && previous.refresh_token);
  requireValue(
    typeof tokens?.access_token === "string" &&
      tokens.access_token &&
      typeof renewable === "string" &&
      renewable &&
      Number.isFinite(tokens.expires_in) &&
      tokens.expires_in > 0 &&
      /^bearer$/i.test(tokens.token_type),
  );
  const identity =
    initial || tokens.id_token
      ? await verify(
          tokens,
          fields.client_id,
          nonce,
          request,
          signal,
          fields.code,
        )
      : null;
  if (previous && identity)
    requireValue(
      identity.sub === previous.subject,
      "返回的 ChatGPT 账号与选中的账号不同。",
    );
  const scopes =
    typeof tokens.scope === "string"
      ? tokens.scope.split(/\s+/).filter(Boolean)
      : initial
        ? []
        : previous.scopes || [];
  requireValue(!signal?.aborted, "已取消 ChatGPT 登录。");
  const saved = Date.now();
  return {
    issuer,
    client_id: fields.client_id,
    ext_agent_host_id: hostId,
    subject: identity?.sub ?? previous.subject,
    email:
      typeof identity?.email === "string"
        ? identity.email
        : previous?.email || "",
    id_token: tokens.id_token ?? previous?.id_token,
    access_token: tokens.access_token,
    refresh_token: renewable,
    token_type: "Bearer",
    expires_in: tokens.expires_in,
    expires_at: saved + tokens.expires_in * 1000,
    saved_at: new Date(saved).toISOString(),
    scopes,
    plan_enabled: scopes.includes(direct),
  };
}

async function login({ hostId, previous, signal, open, request }) {
  const loader = globalThis.window?.require;
  requireValue(
    typeof loader === "function",
    "请在桌面版 Obsidian 中登录 ChatGPT。",
  );
  requireValue(
    typeof hostId === "string" && hostId.trim(),
    "请先设置登录设备标识。",
  );
  if (previous)
    requireValue(
      validClient(previous.client_id) &&
        previous.subject &&
        (!previous.ext_agent_host_id || previous.ext_agent_host_id === hostId),
    );
  const state = random(),
    nonce = random(),
    verifier = random();
  const challenge = encode(await hash(verifier));
  const receipt = await new Promise((resolve, reject) => {
    const server = loader("node:http").createServer();
    let uri,
      finished = false;
    const cancel = () => finish(Error("已取消 ChatGPT 登录。"));
    const timer = setTimeout(
      () => finish(Error("ChatGPT 登录超时，请重试。")),
      300000,
    );
    function finish(error, data) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      server.close();
      server.closeIdleConnections?.();
      if (error) reject(error);
      else resolve(data);
    }
    server.on("error", () => finish(Error("无法启动本机登录回调服务。")));
    server.on("request", (req, res) => {
      const send = (status, text) => {
        res.writeHead(status, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          Connection: "close",
        });
        res.end(text);
      };
      let callback;
      try {
        callback = new URL(req.url, uri);
      } catch {
        return send(400, "Invalid request");
      }
      if (
        finished ||
        req.method !== "GET" ||
        callback.origin + callback.pathname !== uri ||
        req.headers.host !== callback.host
      )
        return send(404, "Not found");
      const args = callback.searchParams;
      if (args.getAll("state").length !== 1 || args.get("state") !== state)
        return send(400, "Invalid state");
      const code = args.get("code");
      const id = args.get("client_id") ?? previous?.client_id;
      if (
        args.has("error") ||
        args.getAll("code").length !== 1 ||
        !code ||
        args.getAll("client_id").length > 1 ||
        !validClient(id) ||
        (previous && id !== previous.client_id)
      ) {
        send(400, "登录未完成。请返回 Obsidian。");
        return finish(
          Error(
            args.get("error") === "access_denied"
              ? "未授权 ChatGPT 登录。"
              : "登录回调无效，请重新开始。",
          ),
        );
      }
      send(
        200,
        "已收到登录信息，请回到 Obsidian 查看验证结果。此页面可以关闭。",
      );
      finish(null, { client_id: id, code, redirect_uri: uri });
    });
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    server.listen(0, "127.0.0.1", () => {
      if (finished) return server.close();
      uri = "http://127.0.0.1:" + server.address().port + "/auth/callback";
      const args = new URLSearchParams({
        client_id: previous?.client_id ?? entry,
        ext_agent_host_id: hostId,
        response_type: "code",
        redirect_uri: uri,
        scope,
        resource,
        state,
        nonce,
        code_challenge_method: "S256",
        code_challenge: challenge,
      });
      if (!previous) args.set("agent_name_hint", "VaultMind 智库助手");
      if (previous?.id_token) args.set("id_token_hint", previous.id_token);
      if (previous?.email) args.set("login_hint", previous.email);
      Promise.resolve()
        .then(() => open(issuer + "/api/accounts/authorize?" + args))
        .catch(() => finish(Error("无法打开系统浏览器，请重新登录。")));
    });
  });
  return issue({
    request,
    previous,
    hostId,
    nonce,
    signal,
    fields: {
      grant_type: "authorization_code",
      ...receipt,
      code_verifier: verifier,
    },
  });
}

function refresh(record, request) {
  const id = record.refresh_token;
  if (!id)
    return Promise.reject(
      Object.assign(Error("请重新登录 ChatGPT。"), { reauth: true }),
    );
  if (!renewals.has(id)) {
    const task = issue({
      request,
      previous: record,
      hostId: record.ext_agent_host_id,
      fields: {
        grant_type: "refresh_token",
        refresh_token: id,
        client_id: record.client_id,
      },
    }).finally(() => renewals.delete(id));
    renewals.set(id, task);
  }
  return renewals.get(id);
}

async function revoke(record, request) {
  requireValue(validClient(record.client_id) && record.refresh_token);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const config = (
        await http(request, issuer + "/.well-known/openid-configuration")
      ).json;
      requireValue(
        config.issuer === issuer &&
          config.revocation_endpoint === issuer + "/api/accounts/oauth/revoke",
      );
      await http(request, config.revocation_endpoint, {
        client_id: record.client_id,
        token_type_hint: "refresh_token",
        token: record.refresh_token,
      });
      return true;
    } catch (e) {
      if (attempt === 2 || (e.status && e.status < 500)) break;
      await new Promise((done) => setTimeout(done, 300 * 2 ** attempt));
    }
  }
  throw Error("未确认远程注销，请前往 ChatGPT 设置断开此应用。");
}
module.exports = { login, refresh, revoke };
