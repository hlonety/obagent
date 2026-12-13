"use strict";
const { Modal, Notice, parseYaml, setIcon } = require("obsidian");
const { button, el } = require("./ui-dom");
const { builtins, files, readSkill } = require("./skills");
const {
  trusted,
  automatic,
  fingerprint,
  skillChanged,
  enableSkill,
} = require("./skill-runtime");

class SkillPicker extends Modal {
  constructor(app, selected, choose) {
    super(app);
    this.selected = selected;
    this.choose = choose;
  }
  onOpen() {
    this.closed = false;
    this.revision = 0;
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("vm-connect");
    this.titleEl.textContent = "技能 · Skills";
    const auto = automatic(this.app);
    const selectWrap = el(root, "div", "vm-picker vm-select-wrap");
    const select = el(selectWrap, "select", "vm-skill-select");
    select.setAttribute("aria-label", "选择技能");
    setIcon(el(selectWrap, "span", "vm-mode-chevron"), "chevron-down");
    const items = [...builtins, ...files(this.app.vault)];
    const options = items.map(() => el(select, "option"));
    const changedPaths = new Set();
    const update = () => {
      const entries = trusted(this.app);
      items.forEach((item, index) => {
        const entry = entries.find((e) => e.path === item.path);
        options[index].textContent = item.path
          ? (entry
              ? item.stat.mtime === entry.mtime && !changedPaths.has(item.path)
                ? "已开启 · "
                : "已变更 · "
              : "") + item.path.split("/")[1]
          : "内置 · " + item.name;
      });
    };
    update();
    const description = el(root, "p", "vm-sub vm-skill-desc");
    const preview = el(root, "div", "vm-skill-preview");
    const trustRow = el(root, "div", "vm-row vm-skill-trust-row");
    const refresh = button(
      trustRow,
      "确认新版本并重新开启",
      async () => {
        const choice = this.choice;
        refresh.disabled = true;
        try {
          await enableSkill(this.app, choice, true);
          if (choice?.path) changedPaths.delete(choice.path);
          update();
          await show();
          if (this.closed) return;
          new Notice(
            auto
              ? "已更新自动匹配的技能。"
              : "已更新，请在设置中打开自动匹配。",
          );
        } catch (e) {
          new Notice(e.message);
        } finally {
          if (!this.closed) refresh.disabled = false;
        }
      },
      "mod-cta vm-skill-trust",
    );
    const toggle = button(
      trustRow,
      "",
      async () => {
        const choice = this.choice;
        const wasEnabled = trusted(this.app).some(
          (e) => e.path === choice.path,
        );
        toggle.disabled = true;
        try {
          await enableSkill(this.app, choice, !wasEnabled);
          if (choice?.path) changedPaths.delete(choice.path);
          update();
          await show();
          if (this.closed) return;
          new Notice(
            wasEnabled
              ? "已移出自动匹配"
              : auto
                ? "已加入自动匹配"
                : "已加入目录，请在设置中打开自动匹配。",
          );
        } catch (e) {
          new Notice(e.message);
        } finally {
          if (!this.closed) toggle.disabled = false;
        }
      },
      "vm-btn-secondary vm-skill-trust",
    );
    const syncTrustRow = () => {
      trustRow.hidden = refresh.hidden && toggle.hidden;
    };
    el(
      root,
      "p",
      "vm-sub",
      auto
        ? "自动模式会将已开启技能的名称和用途发给当前模型，匹配时再发送正文。仅开启可信技能。"
        : "自动匹配已关闭。手动选用后，正文会随本轮消息发送给当前模型。",
    );
    const actions = el(root, "div", "vm-row vm-modal-actions");
    const pick = (skill) => {
      this.choose(skill);
      this.close();
    };
    if (auto) button(actions, "自动", () => pick(null), "vm-btn-secondary");
    button(
      actions,
      "本轮不用",
      () => pick(auto ? { off: true } : null),
      "vm-btn-secondary",
    );
    const use = button(actions, "本轮使用", () => pick(this.choice), "mod-cta");
    const show = async () => {
      const id = ++this.revision;
      const item = items[select.selectedIndex];
      use.disabled = true;
      refresh.hidden = true;
      toggle.hidden = true;
      syncTrustRow();
      description.textContent = item.path || "";
      preview.textContent = "正在读取…";
      const entry = trusted(this.app).find((e) => e.path === item.path);
      if (entry) {
        this.choice = entry;
        toggle.textContent = "移出自动匹配";
        toggle.hidden = false;
        syncTrustRow();
      }
      try {
        const skill = item.path
          ? await readSkill(this.app.vault, item, parseYaml)
          : item;
        if (this.closed || this.revision !== id) return;
        const hash = item.path && entry ? await fingerprint(skill) : null;
        if (this.closed || this.revision !== id) return;
        this.choice = skill;
        const changed = Boolean(entry && skillChanged(entry, skill, hash));
        if (item.path && changed !== changedPaths.has(item.path)) {
          if (changed) changedPaths.add(item.path);
          else changedPaths.delete(item.path);
          update();
        }
        const help = skill.manualOnly
          ? "仅允许手动调用"
          : skill.description || "补充 YAML description 后可自动匹配";
        refresh.hidden = !(changed && !skill.manualOnly && skill.description);
        description.textContent =
          skill.name +
          " · " +
          help +
          (changed ? "（文件已变更，自动匹配已暂停）" : "");
        preview.textContent = skill.body;
        use.disabled = false;
        if (item.path && !entry && !skill.manualOnly && skill.description) {
          toggle.textContent = "允许自动匹配此技能";
          toggle.hidden = false;
        }
        syncTrustRow();
      } catch (e) {
        if (!this.closed && this.revision === id) preview.textContent = e.message;
      }
    };
    select.onchange = show;
    if (this.selected) {
      const idx = items.findIndex(
        (i) =>
          (i.path || i.name) === (this.selected.path || this.selected.name),
      );
      if (idx < 0 && this.selected.path)
        new Notice("未在技能目录中找到该文件，已显示可用列表。");
      select.selectedIndex = Math.max(0, idx);
    }
    void show();
  }
  onClose() {
    this.closed = true;
    this.revision = (this.revision || 0) + 1;
    this.contentEl.replaceChildren();
  }
}
module.exports = { SkillPicker };
