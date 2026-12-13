"use strict";
const { setIcon } = require("obsidian");
const { el } = require("./ui-dom");

function turnProgress(log, local) {
  const card = el(log, "details", "vm-turn");
  const head = el(card, "summary", "");
  const icon = el(head, "span", "vm-pulse");
  const phase = el(
    head,
    "span",
    "vm-turn-phase",
    local ? "正在检查" : "等待响应",
  );
  const time = el(head, "span", "vm-turn-time", "0 秒");
  setIcon(el(head, "span", "vm-turn-chevron"), "chevron-down");
  const list = el(card, "div", "vm-turn-list");
  const started = Date.now();
  const tick = () => {
    time.textContent = Math.floor((Date.now() - started) / 1000) + " 秒";
  };
  const clock = setInterval(tick, 1000);
  let round = 0,
    requestTitle,
    thought,
    steps = 0,
    latest = "";
  const status = (text) => {
    if (phase.textContent !== text) phase.textContent = text;
  };
  function entry(cls, text) {
    const follow =
      card.open && list.scrollHeight - list.clientHeight - list.scrollTop < 24;
    const node = el(list, "div", cls, text);
    if (follow) list.scrollTop = list.scrollHeight;
    return node;
  }
  function step(text) {
    steps++;
    latest = text;
    entry("vm-turn-step", text);
    status(text);
  }
  function begin() {
    round++;
    thought = null;
    const label = "第 " + round + " 次请求";
    requestTitle = entry("vm-turn-request", label);
    status(latest ? latest + " · 等待响应" : "等待响应");
    return label;
  }
  function note(type, text) {
    const label = type === "summary" ? "思考摘要" : "思考过程";
    if (!thought) {
      requestTitle.textContent += " · " + label;
      thought = entry("vm-turn-thought", "");
    }
    status(type === "summary" ? "正在接收摘要" : "正在思考");
    const follow =
      card.open && list.scrollHeight - list.clientHeight - list.scrollTop < 24;
    if (!thought.firstChild) thought.textContent = text;
    else thought.firstChild.appendData(text);
    if (follow) list.scrollTop = list.scrollHeight;
  }
  function finish(outcome, count) {
    clearInterval(clock);
    tick();
    card.open = false;
    icon.className = "vm-turn-result";
    setIcon(icon, outcome === "已完成" ? "check" : "alert-circle");
    const changes = count ? " · " + count + " 处改动" : "";
    status(outcome + (steps ? " · " + steps + " 步" : "") + changes);
    entry(
      "vm-turn-step",
      count ? "已完成 " + count + " 步改动，可从顶部撤销" : "本次没有执行写入",
    );
  }
  return { list, status, step, begin, note, finish };
}

module.exports = { turnProgress };
