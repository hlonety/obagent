"use strict";
const { Plugin, Notice } = require("obsidian");
const { renderStyle } = require("./appearance");
const { VIEW, Assistant } = require("./ui-view");
const { Providers } = require("./ui-connect");
const { Settings } = require("./ui-settings");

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
    this.addRibbonIcon("sparkles", "obagent", () => this.openAssistant());
    this.addCommand({
      id: "open",
      name: "打开 obagent",
      callback: () => this.openAssistant(),
    });
    this.addCommand({
      id: "connect",
      name: "连接模型",
      callback: () => new Providers(this).open(),
    });
    this.addSettingTab(new Settings(this));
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
  }
};
