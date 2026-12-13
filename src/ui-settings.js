"use strict";
const { Notice, PluginSettingTab, setIcon } = require("obsidian");
const { listBackups, clearBackups } = require("./notes");
const { el, button, showVersion } = require("./ui-dom");
const { automatic, autoKey } = require("./skill-runtime");
const { createExample } = require("./skills");
const { providerList } = require("./ui-connect");

class Settings extends PluginSettingTab {
  display() {
    const root = this.containerEl;
    root.replaceChildren();
    root.classList.add("vm-settings");
    const header = el(root, "div", "vm-row vm-settings-header");
    el(header, "strong", "", this.plugin.manifest.name);
    showVersion(header, this.plugin);
    const card = el(root, "div", "vm-settings-card");
    el(card, "h3", "", "模型供应商");
    providerList(card, this.plugin, () => this.display());

    const skills = el(root, "div", "vm-settings-card");
    el(skills, "h3", "", "技能 · Skills");
    el(
      skills,
      "p",
      "vm-sub",
      "在库中添加 obagent-skills/技能名/SKILL.md，或创建示例后编辑。点聊天输入框上方的 Skill 即可预览和选用。",
    );
    const label = el(skills, "label", "vm-row");
    const toggle = el(label, "input");
    toggle.type = "checkbox";
    toggle.checked = automatic(this.app);
    label.append("自动匹配 Skill");
    toggle.onchange = () => {
      this.app.saveLocalStorage(autoKey, toggle.checked);
      this.plugin.refresh();
    };
    el(
      skills,
      "p",
      "vm-sub",
      "模型会收到内置和已开启技能的名称与用途，按需加载正文。库内技能需先在聊天页预览并允许自动匹配。关闭后仍可手动选择。",
    );
    const example = button(skills, "创建学习卡片示例", async () => {
      example.disabled = true;
      try {
        const file = await createExample(this.app.vault);
        new Notice("已创建 " + file.path);
      } catch (e) {
        new Notice(e.message);
      } finally {
        example.disabled = false;
      }
    });

    const notes = el(root, "div", "vm-settings-notes");
    const backupNote = el(notes, "div", "vm-settings-note");
    setIcon(el(backupNote, "span", "vm-settings-note-icon"), "history");
    const backupBody = el(backupNote, "div", "vm-settings-note-body");
    el(backupBody, "strong", "", "备份与撤销");
    const backupText = el(backupBody, "p", "vm-sub");
    backupText.append(
      "笔记修改前的明文备份位于 ",
      el(
        backupText,
        "code",
        "",
        this.app.vault.configDir + "/vaultmind-backups/",
      ),
      "（自动保留 14 天内最多 50 份）。请保护好配置目录。最近 30 步可在本次运行中逐步撤销，重载后不保留撤销列表。",
    );
    const backupRow = el(backupBody, "div", "vm-row vm-backup-row");
    const backupCount = el(backupRow, "span", "vm-sub", "正在检查备份…");
    void listBackups(this.app.vault).then((items) => {
      if (!backupRow.isConnected) return;
      if (!items.length) {
        backupCount.textContent = "当前没有明文备份";
        return;
      }
      backupCount.textContent = "当前备份：" + items.length + " 份";
      const clearBtn = button(
        backupRow,
        "清理全部备份",
        async () => {
          if (!clearBtn.dataset.confirm) {
            clearBtn.dataset.confirm = "yes";
            clearBtn.textContent = "确认清理 " + items.length + " 份备份";
            return;
          }
          clearBtn.disabled = true;
          const removed = await clearBackups(this.app.vault);
          new Notice("已清理 " + removed + " 份明文备份。");
          this.display();
        },
        "vm-backup-clear",
      );
    });

    const guardNote = el(notes, "div", "vm-settings-note");
    setIcon(el(guardNote, "span", "vm-settings-note-icon"), "shield-check");
    const guardBody = el(guardNote, "div", "vm-settings-note-body");
    el(guardBody, "strong", "", "权限边界");
    el(
      guardBody,
      "p",
      "vm-sub",
      "权限只影响当前笔记的追加和精确替换。设置、全文重写、目录及其他笔记的改动始终单独确认。可点供应商卡片撤销读取授权。",
    );
  }
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }
}

module.exports = { Settings };
