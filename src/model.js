"use strict";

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

function connection(app) {
  const data = app.loadLocalStorage(configKey);
  if (!data || typeof data.model !== "string" || typeof data.url !== "string")
    return null;
  return data;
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

function resolveKey(app, target, key) {
  const prev = connection(app);
  if (!key.trim() && prev?.url === target) key = credentials(app, prev);
  if (!key.trim() || /\s/.test(key.trim()))
    throw Error("请输入 API 密钥。切换服务地址时需要重新填写。");
  return key.trim();
}

async function listModels(app, url, key, request) {
  const target = endpoint(url);
  const token = resolveKey(app, target, key);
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
  const ids = [
    ...new Set(
      data
        .map((m) => m?.id)
        .filter(
          (id) => typeof id === "string" && id.length <= 180 && id.trim(),
        ),
    ),
  ].sort();
  if (!ids.length) throw Error("没有可选模型，请手动填写。");
  return ids;
}

function saveConnection(app, url, model, key) {
  const target = endpoint(url);
  if (!model.trim() || model.length > 180)
    throw Error("请填写服务商提供的模型 ID。");
  const prev = connection(app);
  key = resolveKey(app, target, key);
  if (!app.secretStorage?.setSecret)
    throw Error("请将 Obsidian 升级到支持密钥管理的版本。");
  const id =
    prev?.url === target && /^vaultmind-[a-f0-9]{24}$/.test(prev.id)
      ? prev.id
      : "vaultmind-" +
        Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("");
  const config = { url: target, model: model.trim(), id };
  app.secretStorage.setSecret(
    id,
    JSON.stringify({ url: target, key: key.trim() }),
  );
  credentials(app, config);
  app.saveLocalStorage(configKey, config);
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
    throw Error("模型回复格式不完整，请换用能输出 JSON 的聊天模型。");
  }
  if (
    typeof action?.tool !== "string" ||
    action.tool.length > 48 ||
    Array.isArray(action)
  )
    throw Error("模型没有返回有效的操作名称。");
  return action;
}

async function ask(app, config, messages, signal, request) {
  const key = credentials(app, config);
  if (signal.aborted) throw Error("已停止");
  let timer, stop;
  try {
    const timeout = new Promise((_, reject) => {
      stop = () => reject(Error("已停止"));
      signal.addEventListener("abort", stop, { once: true });
      timer = setTimeout(
        () => reject(Error("模型超过 90 秒没有响应，请检查网络或缩短任务。")),
        90000,
      );
    });
    const http = Promise.resolve()
      .then(() =>
        request({
          url: config.url,
          method: "POST",
          throw: false,
          contentType: "application/json",
          headers: { Authorization: "Bearer " + key },
          body: JSON.stringify({
            model: config.model,
            stream: false,
            messages,
          }),
        }),
      )
      .catch(() => {
        throw Error("连接失败，请检查服务地址和网络。");
      });
    const response = await Promise.race([timeout, http]);
    if (response.status < 200 || response.status >= 300) {
      const reasons = {
        400: "模型或参数不匹配",
        401: "密钥无效",
        403: "当前密钥无权使用该模型",
        404: "请核对 API 地址和模型 ID",
        429: "请求过快或余额不足",
      };
      throw Error(
        "模型服务 " +
          response.status +
          "，" +
          (reasons[response.status] || "服务暂时不可用") +
          "。",
      );
    }
    let choice;
    try {
      choice = response.json.choices[0];
    } catch {
      throw Error("服务返回格式不兼容，请检查地址是否为聊天 API。");
    }
    if (
      !choice ||
      ["length", "content_filter"].includes(choice.finish_reason) ||
      choice.message?.refusal
    )
      throw Error("模型没有完整返回结果，已停止。");
    return parseAnswer(choice.message?.content);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
module.exports = {
  endpoint,
  connection,
  saveConnection,
  ask,
  parseAnswer,
  configKey,
  listModels,
};
