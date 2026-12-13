"use strict";

const { Modal, Notice, setIcon } = require("obsidian");
const { button, el } = require("./ui-dom");
const { listSessions } = require("./history");
const { isExcluded } = require("./privacy");

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay
    ? "今天 " + pad(d.getHours()) + ":" + pad(d.getMinutes())
    : pad(d.getMonth() + 1) +
        "-" +
        pad(d.getDate()) +
        " " +
        pad(d.getHours()) +
        ":" +
        pad(d.getMinutes());
}

class HistoryModal extends Modal {
  constructor(app, { onSelect, onDelete, onExport, onNew, hasCurrent }) {
    super(app);
    this.onSelect = onSelect;
    this.onDelete = onDelete;
    this.onExport = onExport;
    this.onNew = onNew;
    this.hasCurrent = hasCurrent;
  }
  onOpen() {
    const root = this.contentEl;
    root.classList.add("vm-connect");
    this.titleEl.textContent = "历史对话";
    this.render();
  }
  render() {
    const root = this.contentEl;
    root.replaceChildren();
    const sessions = listSessions(this.app);

    const topRow = el(root, "div", "vm-row vm-history-toolbar");
    button(
      topRow,
      "新对话",
      () => {
        this.close();
        this.onNew?.();
      },
      "vm-btn-secondary",
    );
    if (this.hasCurrent) {
      button(
        topRow,
        "导出当前对话为笔记",
        () => {
          this.close();
          this.onExport?.();
        },
        "vm-btn-secondary",
      );
    }

    if (!sessions.length) {
      el(
        root,
        "p",
        "vm-sub vm-history-empty",
        "暂无历史对话记录，开始聊天后会自动保存在本机。",
      );
      return;
    }

    const list = el(root, "div", "vm-history-list");
    for (const item of sessions) {
      const row = el(
        list,
        "div",
        "vm-history-item" + (item.active ? " is-active" : ""),
      );
      const main = button(
        row,
        "",
        () => {
          this.close();
          this.onSelect?.(item.id);
        },
        "vm-history-main",
      );
      const titleRow = el(main, "div", "vm-row vm-history-head");
      el(titleRow, "strong", "vm-history-title", item.title);
      if (item.active) el(titleRow, "span", "vm-history-badge", "当前");
      el(
        main,
        "span",
        "vm-sub vm-history-meta",
        item.count + " 条消息 · " + formatTime(item.updatedAt),
      );

      const del = button(
        row,
        "删除对话",
        (e) => {
          e.stopPropagation();
          this.onDelete?.(item.id);
          this.render();
        },
        "vm-history-delete",
        "trash-2",
      );
      setIcon(del, "trash-2");
    }
  }
}

class SaveNoteModal extends Modal {
  constructor(app, defaultPath, title, onConfirm) {
    super(app);
    this.defaultPath = defaultPath;
    this.modalTitle = title || "保存为新笔记";
    this.onConfirm = onConfirm;
  }
  onOpen() {
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("vm-connect");
    this.titleEl.textContent = this.modalTitle;
    el(
      root,
      "p",
      "vm-sub",
      "确认文件路径后将生成预览卡片，批准后才写入笔记库，支持随时撤销。",
    );
    const label = el(root, "label", "vm-field", "笔记路径（相对当前库）");
    const input = el(label, "input");
    input.type = "text";
    input.value = this.defaultPath || "obagent-笔记.md";
    input.autocomplete = "off";
    input.spellcheck = false;

    const actions = el(root, "div", "vm-row vm-modal-actions");
    button(actions, "取消", () => this.close(), "vm-btn-secondary");
    const submit = () => {
      let path = input.value.trim().replace(/^\/+/, "");
      if (!path) return new Notice("请输入文件名或路径。");
      if (!/\.md$/i.test(path)) path += ".md";
      if (isExcluded(this.app, path)) {
        return new Notice("该路径位于私密排除目录，已禁止写入。");
      }
      if (this.app.vault?.getAbstractFileByPath?.(path)) {
        return new Notice("该路径已存在笔记，请换一个文件名。");
      }
      this.close();
      this.onConfirm?.(path);
    };
    button(actions, "生成预览", submit, "mod-cta");
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    };
    setTimeout(() => {
      input.focus();
      input.select();
    }, 10);
  }
}

module.exports = { HistoryModal, SaveNoteModal };
