"use strict";

// Obsidian requestUrl buffers the response. SSE lets the provider send data
// during generation, but no partial action is ever returned to the runner.
function completion(response) {
  const text = response.text;
  if (typeof text === "string" && /^(?:data:|event:|:)/m.test(text.trimStart()))
    return streamContent(text.trimStart());
  let choice;
  try {
    choice = response.json.choices[0];
  } catch {
    throw Error("服务返回格式不兼容，请检查地址是否为聊天 API。");
  }
  if (!choice) throw Error("模型没有返回候选结果。");
  checkFinish(choice);
  return choice.message?.content;
}

function checkFinish(choice) {
  const reason = choice.finish_reason;
  if (reason === "length")
    throw Error("模型输出达到长度上限，本次回复未执行。请分段生成。");
  if (
    reason === "content_filter" ||
    choice.message?.refusal ||
    choice.delta?.refusal
  )
    throw Error("模型拒绝或过滤了本次回复，已停止。");
  if (reason && reason !== "stop")
    throw Error("模型没有正常结束，本次回复未执行。");
}

function streamContent(text) {
  const parts = [];
  let stopped = false;
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n\n+/)) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
      .trim();
    if (!data) continue;
    if (data === "[DONE]") break;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw Error("模型返回的数据片段不完整，本次回复未执行。");
    }
    if (!chunk || chunk.error || !Array.isArray(chunk.choices))
      throw Error("模型服务在生成中返回错误，本次回复未执行。");
    if (!chunk.choices.length && chunk.usage) continue;
    const choice = chunk.choices[0];
    if (stopped || !choice || (choice.index != null && choice.index !== 0))
      throw Error("模型返回的片段顺序异常，本次回复未执行。");
    checkFinish(choice);
    const piece = choice.delta?.content;
    if (piece != null && typeof piece !== "string")
      throw Error("模型返回了无效的文字片段。");
    if (piece) parts.push(piece);
    stopped = choice.finish_reason === "stop";
  }
  if (!stopped)
    throw Error("模型回复中断，未收到正常结束标记。本次回复未执行。");
  return parts.join("");
}

// Never surface raw errors: native bridges may include URLs, headers and input.
function transportError(error) {
  const status = error?.status;
  if (Number.isInteger(status) && status >= 400 && status <= 599)
    return Error("模型服务返回 HTTP " + status + "，未收到完整回复。");
  const detail = [
    error?.name,
    error?.code,
    error?.message,
    typeof error === "string" ? error : "",
  ].join(" ");
  if (/timed?\s*out|timeout|-1001|超时/i.test(detail))
    return Error(
      "网络请求超时，未收到完整回复。可尝试降低思考强度或分段生成。",
    );
  if (
    /ECONNRESET|socket hang up|connection (?:was )?(lost|reset)|-1005|连接中断/i.test(
      detail,
    )
  )
    return Error("传输途中连接中断，未收到完整回复。");
  if (/ENOTFOUND|EAI_AGAIN|-1003|DNS/i.test(detail))
    return Error("无法解析服务域名，请检查地址和网络。");
  if (/certificate|SSL|TLS|-120[0-6]/i.test(detail))
    return Error("无法建立安全连接，请检查服务证书。");
  if (/offline|-1009|ENETUNREACH/i.test(detail))
    return Error("当前网络不可用，请检查设备联网状态。");
  return Error("未收到完整的模型回复，网络层未提供可识别的原因。");
}

module.exports = { completion, transportError };
