"use strict";

const { providerFor, custom } = require("./providers");
const {
  profile,
  catalogLevels,
  preferences,
  parameters,
  effort,
} = require("./reasoning");
const { completion, transportError } = require("./completion");
const { requestProgress } = require("./progress");
const configKey = "vaultmind.connection.v1";

function endpoint(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw Error("请填写服务商提供的完整 API 地址。");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw Error("请使用 HTTPS 地址，不要在地址中放入密钥、参数或密码。");
  const base = url.href.replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : base + "/chat/completions";
}

function providers(app) {
  const data = app.loadLocalStorage(configKey);
  if (Array.isArray(data?.providers)) return data.providers;
  // Read the original single connection without moving its secret.
  if (
    !data?.id ||
    typeof data.model !== "string" ||
    typeof data.url !== "string"
  )
    return [];
  const preset = providerFor(data.url);
  const name =
    data.kind === "chatgpt"
      ? "ChatGPT 订阅 · " + data.id.slice(-6)
      : preset && preset !== custom
        ? preset.name
        : new URL(data.url).host;
  return [{ ...data, name, models: [data.model] }];
}

function connection(app) {
  return providers(app)[0] || null;
}

function storeProviders(app, entries) {
  // The first entry is active. Each provider remembers its last model.
  app.saveLocalStorage(
    configKey,
    entries.length ? { providers: entries } : null,
  );
}

function selectModel(app, id, model) {
  const entries = providers(app);
  const selected = entries.find((p) => p.id === id);
  if (!selected?.models.includes(model))
    throw Error("模型已移除，请重新选择。");
  storeProviders(app, [
    { ...selected, model },
    ...entries.filter((p) => p.id !== id),
  ]);
}

function setEffort(app, value) {
  const [config, ...rest] = providers(app);
  if (!config || (value && !profile(config).levels.includes(value)))
    throw Error("当前模型不支持该思考强度。");
  const reasoning = {
    ...config.reasoning,
    [config.model]: { ...config.reasoning?.[config.model], value },
  };
  storeProviders(app, [{ ...config, reasoning }, ...rest]);
}

function removeProvider(app, id) {
  storeProviders(
    app,
    providers(app).filter((p) => p.id !== id),
  );
}

function setReadAccess(app, config, allow) {
  const entries = providers(app);
  const index = entries.findIndex(
    (p) => p.id === config.id && p.url === config.url,
  );
  if (index < 0) throw Error("供应商已变更，请重新选择。");
  entries[index] = { ...entries[index], allowReads: allow };
  storeProviders(app, entries);
}

function credentials(app, config) {
  const target = endpoint(config.url);
  if (!config.model.trim() || config.model.length > 180)
    throw Error("请在连接设置中填写正确的模型 ID。");
  if (!/^vaultmind-[a-f0-9]{24}$/.test(config.id) || config.url !== target)
    throw Error("请重新保存模型连接。");
  const secret = app.secretStorage?.getSecret(config.id);
  if (!secret) throw Error("找不到密钥，请在模型连接中重新填写。");
  const value = JSON.parse(secret);
  if (value.url !== target || typeof value.key !== "string")
    throw Error("服务地址发生变化，请重新填写密钥。");
  return value.key;
}

function resolveKey(app, target, key, prev) {
  if (!key.trim() && prev?.url === target) key = credentials(app, prev);
  if (!key.trim() || /\s/.test(key.trim()))
    throw Error("请输入 API 密钥。切换服务地址时需要重新填写。");
  return key.trim();
}

async function modelCatalog(app, url, key, request, prev = connection(app)) {
  const target = endpoint(url);
  const token = resolveKey(app, target, key, prev);
  let data;
  try {
    const response = await request({
      url: target.replace(/\/chat\/completions$/, "/models"),
      method: "GET",
      headers: { Authorization: "Bearer " + token },
      throw: false,
    });
    if (response.status === 200) data = response.json.data;
  } catch {
    throw Error("读取模型列表失败，请检查网络或手动填写。");
  }
  if (!Array.isArray(data))
    throw Error("无法获取列表，请检查密钥或手动填写模型 ID。");
  const models = new Map();
  for (const item of data) {
    const id = item?.id;
    if (typeof id === "string" && id.trim() && id.length <= 180)
      models.set(id, catalogLevels(item));
  }
  if (!models.size) throw Error("没有可选模型，请手动填写。");
  return [...models.keys()]
    .sort()
    .map((id) => ({ id, levels: models.get(id) }));
}

async function listModels(...args) {
  return (await modelCatalog(...args)).map((item) => item.id);
}

function saveConnection(
  app,
  url,
  models,
  key,
  name = "",
  previousId = null,
  catalog = [],
  stream,
) {
  const target = endpoint(url);
  const entries = providers(app);
  const prev = entries.find((p) => p.id === previousId);
  if (previousId && !prev) throw Error("供应商已移除，请重新添加。");
  const ids = [
    ...new Set(
      (Array.isArray(models) ? models : [models])
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  ];
  if (!ids.length || ids.some((m) => m.length > 180))
    throw Error("请至少选择或填写一个有效的模型 ID。");
  name = name.trim() || new URL(target).host;
  if (entries.some((p) => p.id !== previousId && p.name === name))
    throw Error("供应商名称已存在，请使用其他名称。");
  key = resolveKey(app, target, key, prev);
  if (!app.secretStorage?.setSecret)
    throw Error("请将 Obsidian 升级到支持密钥管理的版本。");
  const id =
    prev?.url === target && /^vaultmind-[a-f0-9]{24}$/.test(prev.id)
      ? prev.id
      : "vaultmind-" +
        Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("");
  const config = {
    url: target,
    stream: stream ?? prev?.stream ?? true,
    name,
    models: ids,
    model: ids.includes(prev?.model) ? prev.model : ids[0],
    id,
    reasoning: preferences(prev?.id === id ? prev : null, ids, catalog),
    allowReads: prev?.id === id && prev.allowReads === true,
  };
  app.secretStorage.setSecret(
    id,
    JSON.stringify({ url: target, key: key.trim() }),
  );
  credentials(app, config);
  const updated = entries.map((p) => (p.id === previousId ? config : p));
  if (!prev) updated.unshift(config);
  storeProviders(app, updated);
  return config;
}

function parseAnswer(text) {
  if (typeof text !== "string" || !text.trim())
    throw Error("模型没有返回文字，请确认模型支持聊天接口。");
  const trimmed = text
    .trim()
    .replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1");
  let action;
  try {
    action = JSON.parse(trimmed);
  } catch {
    const fenced = [
      ...text.matchAll(/\x60{3}(?:json)?[ \t]*\r?\n?([\s\S]*?)\s*\x60{3}/gi),
    ];
    if (fenced.length === 1) {
      try {
        action = JSON.parse(fenced[0][1].trim());
      } catch {}
    }
    if (!action) {
      const err = Error("模型回复格式不完整，请换用能输出 JSON 的聊天模型。");
      err.formatError = true;
      err.rawText = text.trim();
      throw err;
    }
  }
  if (
    typeof action?.tool !== "string" ||
    action.tool.length > 48 ||
    Array.isArray(action)
  )
    throw Error("模型没有返回有效的操作名称。");
  return action;
}

async function ask(app, config, messages, signal, request, report) {
  const key = credentials(app, config);
  const stream = config.stream !== false;
  const seconds = 300;
  const transfer = new AbortController();
  const send =
    stream && report
      ? (options) => requestProgress(options, request, transfer.signal, report)
      : request;
  if (signal.aborted) throw Error("已停止");
  let timer, stop;
  try {
    const timeout = new Promise((_, reject) => {
      stop = () => reject(Error("已停止"));
      signal.addEventListener("abort", stop, { once: true });
      timer = setTimeout(
        () =>
          reject(
            Error(
              "等待完整回复超过 " +
                seconds +
                " 秒，插件已停止等待。请分段生成或降低思考强度。",
            ),
          ),
        seconds * 1000,
      );
    });
    const http = Promise.resolve()
      .then(() =>
        send({
          url: config.url,
          method: "POST",
          throw: false,
          contentType: "application/json",
          headers: {
            Authorization: "Bearer " + key,
            ...(stream && { Accept: "text/event-stream" }),
          },
          body: JSON.stringify({
            model: config.model,
            ...parameters(config),
            stream,
            messages,
          }),
        }),
      )
      .catch((error) => {
        throw transportError(error);
      });
    const response = await Promise.race([timeout, http]);
    if (signal.aborted) throw Error("已停止");
    if (response.status < 200 || response.status >= 300) {
      const hasImages =
        Array.isArray(messages) &&
        messages.some(
          (m) =>
            Array.isArray(m?.content) &&
            m.content.some((p) => p?.type === "image_url"),
        );
      const reasons = {
        400:
          "模型或参数不匹配" +
          (hasImages ? "（或当前模型不支持图片输入）" : "") +
          (effort(config) ? "，可将思考强度改回默认" : "") +
          (stream ? "，或在供应商设置关闭流式传输" : ""),
        401: "密钥无效",
        403: "当前密钥无权使用该模型",
        404: "请核对 API 地址和模型 ID",
        429: "请求过快或余额不足",
        408: "服务等待请求超时",
        504: "网关等待模型回复超时，请分段生成或降低思考强度",
        524: "网关等待模型回复超时，请分段生成或降低思考强度",
      };
      throw Error(
        "模型服务 " +
          response.status +
          "，" +
          (reasons[response.status] || "服务暂时不可用") +
          "。",
      );
    }
    return parseAnswer(completion(response, report));
  } finally {
    transfer.abort();
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
module.exports = {
  endpoint,
  providers,
  selectModel,
  removeProvider,
  setReadAccess,
  connection,
  saveConnection,
  ask,
  parseAnswer,
  configKey,
  storeProviders,
  listModels,
  modelCatalog,
  setEffort,
};
