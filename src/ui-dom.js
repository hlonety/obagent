"use strict";
const { Notice, requestUrl, setIcon } = require("obsidian");
const { ask } = require("./model");
const chatgpt = require("./chatgpt");

function askConnected(app, config, messages, signal, report) {
  if (config.kind === "chatgpt")
    return chatgpt.respond(app, config, messages, signal, requestUrl, report);
  return ask(app, config, messages, signal, requestUrl, report);
}

function openBrowser(url) {
  if (new URL(url).origin !== "https://auth.openai.com")
    throw Error("授权地址不正确。");
  const load = window.require;
  return load("electron").shell.openExternal(url);
}

function el(parent, tag, cls, text) {
  const node = parent.ownerDocument.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
}

function button(parent, text, onClick, cls = "", icon = "") {
  const b = el(parent, "button", cls, text);
  b.type = "button";
  b.onclick = onClick;
  if (icon) {
    b.textContent = "";
    b.setAttribute("aria-label", text);
    b.title = text;
    setIcon(b, icon);
  }
  return b;
}

function setButtonVisual(b, icon, text) {
  b.replaceChildren();
  if (icon) setIcon(el(b, "span", "vm-btn-icon"), icon);
  if (text !== undefined) el(b, "span", "vm-btn-text", text);
}

function field(parent, title, value, placeholder, type = "text") {
  const label = el(parent, "label", "vm-field", title);
  const input = el(label, "input", "");
  input.type = type;
  input.value = value || "";
  input.placeholder = placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.autocapitalize = "none";
  return input;
}

function fail(message) {
  new Notice(message, 6000);
}

function showVersion(parent, plugin) {
  const version = plugin.manifest.version;
  const label = el(parent, "span", "vm-version", "v" + version);
  label.setAttribute("aria-label", "当前版本 " + version);
}

function reviewMeta(change) {
  if (change.title === "撤销上一步")
    return { badge: "撤销确认", icon: "rotate-ccw", tone: "neutral" };
  if (change.risk === "skill")
    return { badge: "技能确认", icon: "sparkles", tone: "sensitive" };
  if (change.risk === "sensitive")
    return { badge: "敏感变更", icon: "shield-alert", tone: "sensitive" };
  if (change.risk === "write" || change.risk === "append")
    return { badge: "写入确认", icon: "pencil-line", tone: "write" };
  return { badge: "读取授权", icon: "eye", tone: "read" };
}

function splitDiffLeft(left) {
  for (const sep of [" · ", "　"]) {
    const idx = left.lastIndexOf(sep);
    if (idx > 0) return [left.slice(0, idx), left.slice(idx + sep.length)];
  }
  return [null, left];
}

function renderPreview(container, text, diff) {
  const lines = String(text || "").split(/\r?\n/);
  if (Array.isArray(diff) && diff.length) {
    if (lines[0]) el(container, "div", "vm-preview-line vm-preview-lead", lines[0]);
    for (const section of diff) {
      if (section.title) el(container, "div", "vm-preview-section", section.title);
      const block = el(container, "div", "vm-diff-block");
      for (const row of section.rows || []) {
        if (row.type === "skip") {
          el(block, "div", "vm-diff-skip", "⋯ 省略 " + row.count + " 行未改动内容 ⋯");
          continue;
        }
        const line = el(block, "div", "vm-diff-line is-" + row.type);
        el(
          line,
          "span",
          "vm-diff-gutter",
          row.type === "add" ? "+" : row.type === "del" ? "−" : " ",
        );
        const body = el(line, "span", "vm-diff-text");
        if (Array.isArray(row.parts) && row.parts.length) {
          for (const part of row.parts) {
            el(body, "span", part.changed ? "vm-diff-mark" : "", part.text);
          }
        } else {
          body.textContent = row.text;
        }
      }
    }
    return;
  }
  for (const line of lines) {
    if (line === "原文片段" || line === "新稿片段") {
      el(container, "div", "vm-preview-section", line);
      continue;
    }
    const parts = line.split(" → ");
    if (parts.length === 2 && line.length <= 160) {
      const [key, oldVal] = splitDiffLeft(parts[0]);
      const row = el(
        container,
        "div",
        key ? "vm-diff-row" : "vm-diff-row is-plain",
      );
      if (key) el(row, "span", "vm-diff-key", key);
      const vals = el(row, "span", "vm-diff-values");
      el(vals, "span", "vm-diff-old", oldVal);
      el(vals, "span", "vm-diff-arrow", "→");
      el(vals, "span", "vm-diff-new", parts[1]);
      continue;
    }
    el(
      container,
      "div",
      line ? "vm-preview-line" : "vm-preview-line is-empty",
      line,
    );
  }
}

module.exports = {
  askConnected,
  openBrowser,
  el,
  button,
  setButtonVisual,
  field,
  fail,
  showVersion,
  reviewMeta,
  renderPreview,
};
