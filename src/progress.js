"use strict";

// Only fields explicitly returned for display. Never treat them as tool JSON.
function reportThought(message, report) {
  if (!report) return;
  for (const part of [message?.reasoning_content, message?.reasoning]) {
    if (typeof part === "string" && part) {
      report("thought", part);
      return;
    }
  }
  const summary = message?.reasoning_summary;
  if (typeof summary === "string" && summary) report("summary", summary);
}

function progressEvent(event, report) {
  const delta = event?.choices?.[0]?.delta;
  reportThought(delta, report);
  if (typeof delta?.content === "string" && delta.content)
    report("answer", delta.content);
}

// The WebView may not allow a direct cross-origin stream. Check without
// credentials or conversation data before choosing a transport. Never replay POST.
const direct = new Map();
const FAIL_COOLDOWN_MS = 180000;
function resetStreamCache() {
  direct.clear();
}
async function canStream(url, fetcher) {
  const cached = direct.get(url);
  if (cached) {
    if (cached.ok || Date.now() < cached.until) return cached.ok;
    direct.delete(url);
  }
  const probe = new AbortController();
  const timer = setTimeout(() => probe.abort(), 1800);
  let ok = false;
  try {
    const response = await fetcher(url, {
      method: "OPTIONS",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json", Authorization: "" },
      signal: probe.signal,
    });
    ok = response.ok;
  } catch {
    // Use Obsidian's buffered transport.
  } finally {
    clearTimeout(timer);
  }
  direct.set(
    url,
    ok
      ? { ok: true, until: Infinity }
      : { ok: false, until: Date.now() + FAIL_COOLDOWN_MS },
  );
  return ok;
}

async function requestProgress(
  options,
  fallback,
  signal,
  report,
  fetcher = globalThis.fetch,
) {
  if (
    !fetcher ||
    typeof ReadableStream === "undefined" ||
    !(await canStream(options.url, fetcher))
  ) {
    if (signal.aborted) throw Error("已停止");
    return fallback(options);
  }
  if (signal.aborted) throw Error("已停止");
  try {
    const response = await fetcher(options.url, {
      method: options.method,
      headers: { ...options.headers, "Content-Type": options.contentType },
      body: options.body,
      signal,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return { status: response.status };
    const reader = response.body?.getReader();
    if (!reader)
      return {
        status: response.status,
        text: await response.text(),
        get json() {
          return JSON.parse(this.text);
        },
      };
    const decoder = new TextDecoder();
    let text = "",
      pending = "";
    let observed = false;
    while (true) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw Error("已停止");
      const part = decoder.decode(value, { stream: !done });
      text += part;
      pending += part;
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop();
      if (done && pending) frames.push(pending);
      for (const frame of frames) {
        const data = eventData(frame);
        if (!data || data === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        observed = true;
        progressEvent(chunk, report);
      }
      if (done) break;
    }
    // completion() still validates the entire stream before any tool runs.
    return {
      status: response.status,
      text,
      observed,
      get json() {
        return JSON.parse(text);
      },
    };
  } catch (e) {
    if (!signal.aborted)
      direct.set(options.url, {
        ok: false,
        until: Date.now() + FAIL_COOLDOWN_MS,
      });
    throw e;
  }
}

function eventData(block) {
  return block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
    .trim();
}
module.exports = {
  reportThought,
  progressEvent,
  requestProgress,
  eventData,
  resetStreamCache,
};
