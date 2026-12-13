"use strict";

// Only preview a top-level finish message in the order used by the agent.
// All other shapes wait for normal JSON and action validation.
function messageReader() {
  let prefix = "",
    started = false,
    done = false,
    tail = "";
  const header =
    /^\s*(?:```(?:[Jj][Ss][Oo][Nn])?\s*)?\{\s*"tool"\s*:\s*"finish"\s*,\s*"message"\s*:\s*"/;
  return (piece) => {
    if (done || typeof piece !== "string") return "";
    if (!started) {
      prefix += piece;
      const match = header.exec(prefix);
      if (!match) {
        if (prefix.length > 256) done = true;
        return "";
      }
      piece = prefix.slice(match[0].length);
      prefix = "";
      started = true;
    }
    const input = tail + piece;
    tail = "";
    let i = 0;
    for (; i < input.length; i++) {
      if (input[i] === '"') {
        done = true;
        break;
      }
      if (input[i] === "\\") {
        const size = input[i + 1] === "u" ? 6 : 2;
        if (input.length - i < size) {
          tail = input.slice(i);
          break;
        }
        i += size - 1;
      }
    }
    try {
      let value = JSON.parse('"' + input.slice(0, i) + '"');
      if (/[\uD800-\uDBFF]$/.test(value)) {
        tail = value.slice(-1) + tail;
        value = value.slice(0, -1);
      }
      return value;
    } catch {
      done = true;
      return "";
    }
  };
}

// Pace bursts, including responses buffered by the mobile host. Preview text
// never becomes chat history or a tool call. The final validated reply wins.
function replyStream(log, signal) {
  const reduced = log.ownerDocument.defaultView.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  let block,
    body,
    timer,
    resolve,
    final,
    shown = 0,
    stride = 1;
  let chars = [];
  const nearEnd = () =>
    log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  function draw() {
    timer = null;
    if (!block) return;
    const follow = nearEnd();
    const count = reduced
      ? chars.length
      : Math.max(stride, Math.ceil((chars.length - shown) / 30));
    const next = Math.min(chars.length, shown + count);
    if (next > shown) body.appendData(chars.slice(shown, next).join(""));
    shown = next;
    if (follow) log.scrollTop = log.scrollHeight;
    if (shown < chars.length) timer = setTimeout(draw, 28);
    else if (final) reveal();
  }
  function push(value) {
    if (!value || signal.aborted) return;
    if (!block) {
      const follow = nearEnd();
      block = log.ownerDocument.createElement("div");
      block.className = "vm-reply-block is-streaming";
      const node = log.ownerDocument.createElement("div");
      node.className = "vm-reply";
      body = node.appendChild(log.ownerDocument.createTextNode(""));
      block.appendChild(node);
      log.appendChild(block);
      if (follow) log.scrollTop = log.scrollHeight;
    }
    for (const char of value) chars.push(char);
    if (timer == null) timer = setTimeout(draw, 16);
  }
  function reveal() {
    clearTimeout(timer);
    signal.removeEventListener("abort", reveal);
    if (block) {
      const follow = nearEnd();
      body.data = final;
      block.classList.remove("is-streaming");
      if (follow) log.scrollTop = log.scrollHeight;
    }
    resolve?.(block);
  }
  function discard() {
    clearTimeout(timer);
    timer = null;
    block?.remove();
    block = null;
    shown = 0;
    chars = [];
  }
  function finish(text) {
    const preview = chars.join("");
    if (!text.startsWith(preview)) discard();
    const missing = text.slice(block ? preview.length : 0);
    push(missing);
    final = text;
    stride = Math.max(1, Math.ceil((chars.length - shown) / 48));
    return new Promise((done) => {
      resolve = done;
      if (signal.aborted || shown === chars.length || reduced) reveal();
      else signal.addEventListener("abort", reveal, { once: true });
    });
  }
  return { push, finish, discard };
}
module.exports = { messageReader, replyStream };
