"use strict";
const { Plugin, Notice } = require("obsidian");
const { renderStyle } = require("./appearance");
const { VIEW, Assistant } = require("./ui-view");
const { Providers } = require("./ui-connect");
const { Settings } = require("./ui-settings");
const { isExcluded } = require("./privacy");

module.exports = class obagent extends Plugin {
  onload() {
    this.register(() => this.connectionModal?.close());
    this.stack = [];
    this.busy = false;
    this.style = document.head.appendChild(document.createElement("style"));
    this.register(() => this.style.remove());
    try {
      renderStyle(this.app, this.style);
    } catch {
      new Notice("obagent 未能恢复本地显示选项。");
    }
    const syncCurrent = () => {
      const active = this.app.workspace?.getActiveFile?.();
      const next = active?.extension === "md" ? active : null;
      if (this.current !== next) {
        this.current = next;
        this.refresh();
      }
    };
    const active = this.app.workspace?.getActiveFile?.();
    this.current = active?.extension === "md" ? active : null;
    this.registerView(VIEW, (leaf) => new Assistant(leaf, this));
    this.registerEvent(this.app.workspace.on("file-open", syncCurrent));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", syncCurrent),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (this.current === file) {
          this.current = null;
          this.refresh();
        }
      }),
    );
    this.registerEvent(this.app.vault.on("rename", () => this.refresh()));
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        if (!editor?.getSelection?.()?.trim()) return;
        menu.addItem((item) =>
          item
            .setTitle("发给 obagent 处理选中内容")
            .setIcon("sparkles")
            .onClick(() => void this.sendSelection(editor, info?.file)),
        );
      }),
    );
    this.addRibbonIcon("sparkles", "obagent", () => this.openAssistant());
    this.addCommand({
      id: "open",
      name: "打开 obagent",
      callback: () => this.openAssistant(),
    });
    this.addCommand({
      id: "send-selection",
      name: "用 obagent 处理选中文字",
      editorCallback: (editor, ctx) => this.sendSelection(editor, ctx?.file),
    });
    this.addCommand({
      id: "open-history",
      name: "查看 obagent 历史对话",
      callback: async () => {
        const view = await this.openAssistant();
        view?.openHistory?.();
      },
    });
    this.addCommand({
      id: "connect",
      name: "连接模型",
      callback: () => new Providers(this).open(),
    });
    this.addSettingTab(new Settings(this));
  }
  async sendSelection(editor, file) {
    const text = editor?.getSelection?.()?.trim();
    if (!text) {
      new Notice("请先在笔记中选中一段文字。");
      return;
    }
    const path = file?.path || this.current?.path || "";
    if (path && isExcluded(this.app, path)) {
      new Notice("该笔记位于私密排除目录，已禁止发送给助手。");
      return;
    }
    const view = await this.openAssistant();
    view?.setSelection?.({ path, text: text.slice(0, 4000) });
  }
  refresh() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW))
      leaf.view.refresh?.();
  }
  async openAssistant() {
    const ws = this.app.workspace;
    const file = ws.getActiveFile();
    if (file?.extension === "md") this.current = file;
    const leaf =
      ws.getLeavesOfType(VIEW)[0] ||
      ws.getRightLeaf(false) ||
      ws.getLeaf("tab");
    if (leaf.getViewState().type !== VIEW)
      await leaf.setViewState({ type: VIEW, active: true });
    await ws.revealLeaf(leaf);
    this.refresh();
    return leaf.view;
  }
};
