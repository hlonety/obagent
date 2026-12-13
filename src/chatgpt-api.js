"use strict";

const { transportError } = require("./completion");
const { catalogLevels } = require("./reasoning");

function failure(status, code) {
  const limits = {
    subscription_sharing_invalid_user: 401,
    subscription_sharing_user_not_eligible: 403,
    subscription_sharing_usage_limit_exceeded: 429,
    subscription_sharing_usage_unavailable: 503,
    subscription_sharing_user_unavailable: 503,
    subscription_sharing_unsupported_capability: 400,
  };
  const mapped = Object.hasOwn(limits, code) ? limits[code] : undefined;
  const state = status || mapped;
  const reasons = {
    400: "当前请求或模型不受支持，请核对模型选择。",
    401: "ChatGPT 授权失效，请检查登录状态。",
    403: "当前账号、工作区或地区未获准使用这项功能。",
    429: "已达到 ChatGPT 用量或请求限制，请在 ChatGPT 设置的「用量」中查看。",
    503: "暂时无法确认 ChatGPT 服务或用量，请稍后再试。",
  };
  const error = Error(
    reasons[state] || "ChatGPT 暂时无法完成请求，请稍后再试。",
  );
  if (state) error.status = state;
  if (mapped) error.code = code;
  return error;
}

async function send(token, request, signal, body) {
  if (signal?.aborted) throw Error("已停止");
  if (typeof token !== "string" || !token || /\s/.test(token))
    throw failure(401);
  let timer;
  let cancel;
  try {
    const timeout = new Promise((_, reject) => {
      cancel = () => reject(Error("已停止"));
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(
        () => reject(Error("ChatGPT 请求超时，请稍后再试。")),
        body ? 300000 : 120000,
      );
    });
    const http = Promise.resolve()
      .then(() =>
        request({
          url: body
            ? "https://api.openai.com/v1/responses"
            : "https://api.openai.com/v1/models",
          method: body ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + token,
            Accept: body ? "text/event-stream" : "application/json",
          },
          throw: false,
          ...(body
            ? { contentType: "application/json", body: JSON.stringify(body) }
            : {}),
        }),
      )
      .catch((e) => {
        if (Number.isInteger(e?.status)) throw failure(e.status);
        if (body) throw transportError(e);
        throw Error("无法连接 ChatGPT，请检查网络。");
      });
    const response = await Promise.race([http, timeout]);
    if (signal?.aborted) throw Error("已停止");
    if (response.status < 200 || response.status >= 300) {
      let code;
      try {
        code = response.json?.error?.code;
      } catch {
        /* HTTP errors need not be JSON. */
      }
      throw failure(response.status, code);
    }
    return response;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

async function listChatGPT(token, request, signal) {
  const response = await send(token, request, signal);
  let models;
  try {
    models = response.json.models;
  } catch {
    /* Handled below. */
  }
  if (!Array.isArray(models)) throw Error("ChatGPT 模型列表格式不正确。");
  const items = models
    .filter(
      (m) =>
        m?.visibility === "list" && typeof m.slug === "string" && m.slug.trim(),
    )
    .map((m) => {
      const levels = catalogLevels(m);
      return {
        id: m.slug,
        ...(levels && { levels }),
        name:
          typeof m.display_name === "string" && m.display_name.trim()
            ? m.display_name
            : m.slug,
      };
    });
  if (!items.length) throw Error("此 ChatGPT 账号没有可选模型。");
  return items;
}

function readStream(text, report) {
  let summary = "";
  if (typeof text !== "string") throw Error("ChatGPT 没有返回事件流。");
  let output = "";
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n\n+/)) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    if (data === "[DONE]") break;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      throw Error("ChatGPT 返回的事件不完整，已停止。");
    }
    switch (event?.type) {
      case "response.reasoning_summary_text.delta":
        if (typeof event.delta === "string") summary += event.delta;
        break;
      case "response.output_text.delta":
        if (typeof event.delta !== "string")
          throw Error("ChatGPT 返回了无效的文字片段。");
        output += event.delta;
        break;
      case "response.failed":
      case "error":
        throw failure(
          null,
          event.response?.error?.code ?? event.error?.code ?? event.code,
        );
      case "response.incomplete":
        throw Error("ChatGPT 未生成完整回复，请缩短任务后重试。");
      case "response.refusal.delta":
      case "response.refusal.done":
        throw Error("ChatGPT 拒绝了当前请求。");
      case "response.completed": {
        const final = event.response;
        if (final?.error || (final?.status && final.status !== "completed"))
          throw failure(null, final?.error?.code);
        const parts = Array.isArray(final?.output)
          ? final.output
              .filter(
                (item) =>
                  item?.type === "message" && Array.isArray(item.content),
              )
              .flatMap((item) => item.content)
          : [];
        if (parts.some((p) => p?.type === "refusal"))
          throw Error("ChatGPT 拒绝了当前请求。");
        const result =
          parts
            .filter(
              (p) => p?.type === "output_text" && typeof p.text === "string",
            )
            .map((p) => p.text)
            .join("") || output;
        if (!result.trim()) throw Error("ChatGPT 没有返回文字。");
        const notes = Array.isArray(final?.output)
          ? final.output
              .filter(
                (item) =>
                  item?.type === "reasoning" && Array.isArray(item.summary),
              )
              .flatMap((item) => item.summary)
              .filter(
                (part) =>
                  part?.type === "summary_text" &&
                  typeof part.text === "string",
              )
              .map((part) => part.text)
              .join("\n")
          : "";
        if (notes || summary) report?.("summary", notes || summary);
        return result;
      }
    }
  }
  throw Error("ChatGPT 回复中断，未收到完成事件。");
}

function formatInputContent(content) {
  if (!Array.isArray(content)) return content;
  return content
    .map((part) => {
      if (part?.type === "text") return { type: "input_text", text: part.text };
      if (part?.type === "image_url" && part?.image_url?.url) {
        return { type: "input_image", image_url: part.image_url.url };
      }
      return null;
    })
    .filter(Boolean);
}

async function askChatGPT(
  token,
  model,
  messages,
  request,
  signal,
  reasoning,
  report,
) {
  if (typeof model !== "string" || !model.trim())
    throw Error("请选择 ChatGPT 模型。");
  const input = messages.map(({ role, content }) => ({
    role,
    content: formatInputContent(content),
  }));
  const response = await send(token, request, signal, {
    model,
    input,
    ...(reasoning && { reasoning }),
    store: false,
    stream: true,
  });
  return readStream(response.text, report);
}

module.exports = { listChatGPT, askChatGPT };
