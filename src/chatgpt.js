"use strict";

const { preferences, parameters } = require("./reasoning");
const auth = require("./chatgpt-auth");
const { listChatGPT, askChatGPT } = require("./chatgpt-api");
const {
  providers,
  storeProviders,
  removeProvider,
  parseAnswer,
} = require("./model");
const hostKey = "vaultmind.chatgpt.host.v1";
const endpoint = "https://api.openai.com/v1/responses";
const hostPattern =
  /^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function store(app) {
  const load = globalThis.window?.require;
  if (!load) throw Error("ChatGPT 订阅登录需要桌面版 Obsidian。");
  let host = app.loadLocalStorage(hostKey);
  if (!hostPattern.test(host)) {
    host = "urn:uuid:" + crypto.randomUUID();
    app.saveLocalStorage(hostKey, host);
  }
  const fs = load("node:fs"),
    path = load("node:path");
  const dir = path.join(load("node:os").homedir(), ".vaultmind", host.slice(9));
  const filename = path.join(dir, "sessions.json");
  const cipher = load("node:crypto");
  const Bytes = load("node:buffer").Buffer;
  function deviceKey(create) {
    const keyId = "vaultmind-gpt-" + host.slice(9);
    let key = app.secretStorage.getSecret(keyId);
    if (!key && create) {
      app.secretStorage.setSecret(
        keyId,
        cipher.randomBytes(32).toString("hex"),
      );
      key = app.secretStorage.getSecret(keyId);
    }
    if (!/^[0-9a-f]{64}$/.test(key || "")) throw Error("本机密钥不可用。");
    return Bytes.from(key, "hex");
  }
  function read() {
    try {
      if (!fs.existsSync(filename)) return [];
      const packet = JSON.parse(fs.readFileSync(filename, "utf8"));
      const dec = cipher.createDecipheriv(
        "aes-256-gcm",
        deviceKey(false),
        Bytes.from(packet.iv, "base64"),
      );
      dec.setAuthTag(Bytes.from(packet.tag, "base64"));
      const rows = JSON.parse(
        Bytes.concat([
          dec.update(Bytes.from(packet.data, "base64")),
          dec.final(),
        ]).toString("utf8"),
      );
      if (
        !Array.isArray(rows) ||
        rows.some(
          (r) =>
            r.ext_agent_host_id !== host || typeof r.client_id !== "string",
        )
      )
        throw Error();
      return rows;
    } catch {
      throw Error("无法读取 ChatGPT 本机账户文件，请检查文件权限。");
    }
  }
  function put(row) {
    const rows = read();
    const index = rows.findIndex((r) => r.client_id === row.client_id);
    if (index >= 0 && rows[index].subject !== row.subject)
      throw Error("登录身份与原账户不一致。");
    if (index < 0) rows.push(row);
    else rows[index] = row;
    const tmp = path.join(dir, crypto.randomUUID() + ".tmp");
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const iv = cipher.randomBytes(12);
      const enc = cipher.createCipheriv("aes-256-gcm", deviceKey(true), iv);
      const data = Bytes.concat([
        enc.update(JSON.stringify(rows), "utf8"),
        enc.final(),
      ]);
      const packet = {
        iv: iv.toString("base64"),
        tag: enc.getAuthTag().toString("base64"),
        data: data.toString("base64"),
      };
      fs.writeFileSync(tmp, JSON.stringify(packet), {
        mode: 0o600,
        flag: "wx",
      });
      fs.renameSync(tmp, filename);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      throw Error("无法保存本机 ChatGPT 账户。");
    }
  }
  return {
    host,
    read,
    put,
    get: (id) => read().find((r) => r.client_id === id),
  };
}

function accounts(app) {
  return store(app)
    .read()
    .map((r) => ({
      id: r.client_id,
      label: (r.email || "ChatGPT") + " · " + r.client_id.slice(-6),
      signedIn: !!r.refresh_token,
    }));
}

async function signIn(app, id, signal, open, request) {
  const db = store(app);
  const previous = id ? db.get(id) : undefined;
  if (id && !previous) throw Error("无法找到原账户。");
  const record = await auth.login({
    hostId: db.host,
    previous,
    signal,
    open,
    request,
  });
  if (signal.aborted) throw Error("已取消登录。");
  db.put(record);
  return record.client_id;
}

function clearRecord(db, r) {
  const { client_id, subject, email, ext_agent_host_id } = r;
  db.put({ client_id, subject, email, ext_agent_host_id });
}
async function signOut(app, id, request) {
  const db = store(app),
    r = db.get(id);
  if (!r) return;
  clearRecord(db, r);
  removeProvider(app, id);
  if (r.refresh_token) await auth.revoke(r, request);
}

async function authorized(app, id, request, fn) {
  const db = store(app);
  let r = db.get(id);
  if (!r?.refresh_token) throw Error("请先用 ChatGPT 登录。");
  const renew = async () => {
    const original = r.refresh_token;
    try {
      const next = await auth.refresh(r, request);
      const latest = db.get(id);
      if (latest?.refresh_token === original) db.put(next);
      else if (latest?.refresh_token !== next.refresh_token)
        throw Error("账户已切换，请重新选择。");
      r = next;
    } catch (e) {
      if (e.reauth && db.get(id)?.refresh_token === original)
        clearRecord(db, r);
      throw e;
    }
  };
  if (r.expires_at <= Date.now() + 90000) await renew();
  const invoke = () => {
    if (!r.plan_enabled)
      throw Error("此账户未授权 ChatGPT 套餐用量，请检查资格或重新登录。");
    return fn(r.access_token);
  };
  try {
    return await invoke();
  } catch (e) {
    if (e.status !== 401) throw e;
    await renew();
    return invoke();
  }
}
function catalog(app, id, request, signal) {
  return authorized(app, id, request, (token) =>
    listChatGPT(token, request, signal),
  );
}
function selectAccount(app, id, selection, catalog) {
  const record = store(app).get(id);
  const models = [
    ...new Set(Array.isArray(selection) ? selection : [selection]),
  ].filter(Boolean);
  if (!record?.plan_enabled || !models.length)
    throw Error("请登录并选择已授权的模型。");
  const entries = providers(app);
  const prev = entries.find((p) => p.kind === "chatgpt" && p.id === id);
  storeProviders(app, [
    {
      id,
      kind: "chatgpt",
      url: endpoint,
      models,
      name: "ChatGPT 订阅 · " + id.slice(-6),
      model: models.includes(prev?.model) ? prev.model : models[0],
      reasoning: preferences(prev, models, catalog),
      allowReads: prev?.allowReads === true,
    },
    ...entries.filter((p) => p.id !== id),
  ]);
}
async function respond(app, c, messages, signal, request, report) {
  if (c.url !== endpoint) throw Error("ChatGPT 地址无效，请重新授权。");
  const text = await authorized(app, c.id, request, (token) =>
    askChatGPT(
      token,
      c.model,
      messages,
      request,
      signal,
      parameters(c).reasoning,
      report,
    ),
  );
  return parseAnswer(text);
}
module.exports = { accounts, signIn, signOut, catalog, selectAccount, respond };
