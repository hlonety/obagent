"use strict";
const { Notice, PluginSettingTab, setIcon } = require("obsidian");
const { listBackups, clearBackups } = require("./notes");
const { el, button, showVersion } = require("./ui-dom");
const { automatic, autoKey, trusted } = require("./skill-runtime");
const { builtins, files, createExample } = require("./skills");
const {
  MEMORY_PATH,
  excludedFolders,
  saveExcludedFolders,
  memoryConfig,
  readMemory,
  saveMemory,
  setMemoryEnabled,
} = require("./privacy");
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
    const label = el(skills, "label", "vm-row vm-skill-toggle");
    const toggle = el(label, "input");
    toggle.type = "checkbox";
    toggle.checked = automatic(this.app);
    label.append("自动匹配 Skill");
    toggle.onchange = () => {
      this.app.saveLocalStorage(autoKey, toggle.checked);
      this.plugin.refresh();
    };
    const customFiles = files(this.app.vault);
    const fileMap = new Map(customFiles.map((f) => [f.path, f]));
    const trustedEntries = trusted(this.app).filter((e) => fileMap.has(e.path));
    const enabledEntries = [];
    let staleCount = 0;
    for (const entry of trustedEntries) {
      const f = fileMap.get(entry.path);
      if (f.stat?.mtime === entry.mtime) enabledEntries.push(entry);
      else staleCount++;
    }
    const enabledNames = enabledEntries.map((e) => e.name);
    const summaryParts = [
      "内置 " + builtins.length + " 个",
      "库内自定义 " + customFiles.length + " 个",
      "已开启自动匹配 " + enabledNames.length + " 个",
    ];
    if (staleCount) summaryParts.push(staleCount + " 个已变更待确认");
    let summaryText = summaryParts.join(" · ");
    if (enabledNames.length) {
      summaryText +=
        "（" +
        enabledNames.slice(0, 6).join("、") +
        (enabledNames.length > 6 ? " 等" : "") +
        "）";
    }
    el(skills, "p", "vm-sub vm-skill-summary", summaryText);
    if (enabledEntries.length) {
      const chips = el(skills, "div", "vm-row vm-skill-chips");
      for (const entry of enabledEntries.slice(0, 12)) {
        button(
          chips,
          entry.name,
          () => {
            if (this.app.workspace?.openLinkText) {
              this.app.workspace.openLinkText(entry.path, "", false);
              new Notice("已打开 " + entry.path);
            } else {
              new Notice("技能路径：" + entry.path);
            }
          },
          "vm-skill-chip",
        );
      }
    }
    el(
      skills,
      "p",
      "vm-sub",
      "模型会收到内置和已开启技能的名称与用途，按需加载正文。库内技能需先在聊天页预览并允许自动匹配。关闭后仍可手动选择。",
    );
    const skillActions = el(skills, "div", "vm-row vm-settings-actions");
    const example = button(
      skillActions,
      "创建学习卡片示例",
      async () => {
        example.disabled = true;
        try {
          const file = await createExample(this.app.vault);
          new Notice("已创建 " + file.path);
          this.display();
        } catch (e) {
          new Notice(e.message);
        } finally {
          example.disabled = false;
        }
      },
      "vm-btn-secondary",
    );

    const memCard = el(root, "div", "vm-settings-card");
    el(memCard, "h3", "", "库级长期规则");
    el(
      memCard,
      "p",
      "vm-sub",
      "保存至 " +
        MEMORY_PATH +
        "（限 2000 字符）。开启后每次对话都会附带，用于约定写作风格、标签习惯或格式要求。",
    );
    const memToggleLabel = el(memCard, "label", "vm-row vm-skill-toggle");
    const memToggle = el(memToggleLabel, "input");
    memToggle.type = "checkbox";
    memToggle.checked = memoryConfig(this.app).enabled;
    memToggleLabel.append("每次对话附带库级规则");
    const memNotice = el(memCard, "div", "vm-settings-warn");
    memNotice.hidden = true;
    const memInput = el(memCard, "textarea", "vm-settings-textarea");
    memInput.rows = 4;
    memInput.placeholder =
      "例如：回复默认使用简洁简体中文；整理笔记时标签统一用 #主题/子类；总结先给一句话结论。";
    const memActions = el(memCard, "div", "vm-row vm-settings-actions");
    const saveMemBtn = button(
      memActions,
      "保存规则",
      async () => {
        saveMemBtn.disabled = true;
        try {
          const hasText = Boolean(memInput.value.trim());
          const saved = await saveMemory(
            this.app,
            memInput.value,
            hasText ? memToggle.checked || !memoryConfig(this.app).mtime : false,
          );
          memToggle.checked = saved.enabled;
          memNotice.hidden = true;
          new Notice(
            saved.enabled
              ? "已保存并启用库级规则。"
              : "已保存库级规则（未启用）。",
          );
          this.display();
        } catch (e) {
          new Notice(e.message);
        } finally {
          saveMemBtn.disabled = false;
        }
      },
      "mod-cta",
    );
    const openMemBtn = button(
      memActions,
      "打开文件",
      () => {
        this.app.workspace?.openLinkText?.(MEMORY_PATH, "", false);
      },
      "vm-btn-secondary",
    );
    openMemBtn.hidden = true;

    memToggle.onchange = async () => {
      try {
        await setMemoryEnabled(this.app, memToggle.checked);
        memNotice.hidden = true;
        new Notice(memToggle.checked ? "已开启库级规则。" : "已暂停库级规则。");
      } catch (e) {
        memToggle.checked = !memToggle.checked;
        new Notice(e.message);
      }
    };
    void readMemory(this.app).then((res) => {
      if (!memInput.isConnected) return;
      memInput.value = res.text || "";
      openMemBtn.hidden = !res.exists;
      const cfg = memoryConfig(this.app);
      const changed =
        cfg.enabled &&
        res.exists &&
        (Boolean(res.error) ||
          cfg.mtime !== res.mtime ||
          (res.hash && cfg.hash && res.hash !== cfg.hash));
      if (changed) {
        memNotice.replaceChildren();
        el(
          memNotice,
          "span",
          "vm-sub",
          res.error || "MEMORY.md 已在外部修改，确认后才会继续发送给模型。",
        );
        if (!res.error) {
          button(
            memNotice,
            "确认新版本",
            async () => {
              try {
                await setMemoryEnabled(this.app, true);
                memNotice.hidden = true;
                new Notice("已确认新版库级规则。");
              } catch (e) {
                new Notice(e.message);
              }
            },
            "vm-btn-secondary",
          );
        }
        memNotice.hidden = false;
      }
    });

    const privCard = el(root, "div", "vm-settings-card");
    el(privCard, "h3", "", "隐私保护 · 排除目录");
    el(
      privCard,
      "p",
      "vm-sub",
      "即便已允许「总是同意读取」，以下目录中的笔记与 Skill 也绝不被搜索、读取或写入（每行一个相对目录名）。",
    );
    const currentExcluded = excludedFolders(this.app);
    const privSummary = el(
      privCard,
      "p",
      "vm-sub vm-skill-summary",
      currentExcluded.length
        ? "当前已保护 " + currentExcluded.length + " 个目录"
        : "当前未设置排除目录",
    );
    const privInput = el(privCard, "textarea", "vm-settings-textarea");
    privInput.rows = 3;
    privInput.placeholder = "日记/私密\n财务\n个人证件";
    privInput.value = currentExcluded.join("\n");
    const privActions = el(privCard, "div", "vm-row vm-settings-actions");
    button(
      privActions,
      "保存排除目录",
      () => {
        const saved = saveExcludedFolders(this.app, privInput.value);
        privInput.value = saved.join("\n");
        privSummary.textContent = saved.length
          ? "当前已保护 " + saved.length + " 个目录"
          : "当前未设置排除目录";
        this.plugin.refresh();
        new Notice(
          saved.length
            ? "已更新隐私排除目录（共 " + saved.length + " 个）。"
            : "已清空排除目录。",
        );
      },
      "vm-btn-secondary",
    );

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
