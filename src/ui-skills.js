"use strict";
const { Modal, Notice, parseYaml } = require("obsidian");
const { button, el } = require("./ui-dom");
const { builtins, files, readSkill } = require("./skills");
const { trusted, automatic, enableSkill } = require("./skill-runtime");

class SkillPicker extends Modal {
  constructor(app, selected, choose) {
    super(app);
    this.selected = selected;
    this.choose = choose;
  }
  onOpen() {
    const root = this.contentEl;
    root.classList.add("vm-connect");
    this.titleEl.textContent = "技能 · Skills";
    const auto = automatic(this.app);
    const select = el(root, "select", "vm-skill-select");
    select.setAttribute("aria-label", "选择技能");
    const items = [...builtins, ...files(this.app.vault)];
    const options = items.map(() => el(select, "option"));
    const update = () => {
      const entries = trusted(this.app);
      items.forEach((item, index) => {
        const entry = entries.find((e) => e.path === item.path);
        options[index].textContent = item.path
          ? (entry
              ? item.stat.mtime === entry.mtime
                ? "已开启 · "
                : "已变更 · "
              : "") + item.path.split("/")[1]
          : "内置 · " + item.name;
      });
    };
    update();
    const description = el(root, "p", "vm-sub");
    const preview = el(root, "div", "vm-skill-preview");
    const refresh = button(
      root,
      "确认新版本并重新开启",
      async () => {
        refresh.disabled = true;
        try {
          await enableSkill(this.app, this.choice, true);
          update();
          await show();
          new Notice(
            auto
              ? "已更新自动匹配的技能。"
              : "已更新，请在设置中打开自动匹配。",
          );
        } catch (e) {
          new Notice(e.message);
        } finally {
          refresh.disabled = false;
        }
      },
      "vm-skill-trust mod-cta",
    );
    const toggle = button(
      root,
      "",
      async () => {
        const choice = this.choice;
        const wasEnabled = trusted(this.app).some(
          (e) => e.path === choice.path,
        );
        toggle.disabled = true;
        try {
          await enableSkill(this.app, choice, !wasEnabled);
          update();
          await show();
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
          toggle.disabled = false;
        }
      },
      "vm-skill-trust",
    );
    el(
      root,
      "p",
      "vm-sub",
      auto
        ? "自动模式会将已开启技能的名称和用途发给当前模型，匹配时再发送正文。仅开启可信技能。"
        : "自动匹配已关闭。手动选用后，正文会随本轮消息发送给当前模型。",
    );
    const actions = el(root, "div", "vm-row");
    const pick = (skill) => {
      this.choose(skill);
      this.close();
    };
    if (auto) button(actions, "自动", () => pick(null));
    button(actions, "本轮不用", () => pick(auto ? { off: true } : null));
    const use = button(actions, "本轮使用", () => pick(this.choice), "mod-cta");
    let revision = 0;
    const show = async () => {
      const id = ++revision;
      const item = items[select.selectedIndex];
      use.disabled = true;
      refresh.hidden = true;
      toggle.hidden = true;
      description.textContent = item.path || "";
      preview.textContent = "正在读取…";
      const entry = trusted(this.app).find((e) => e.path === item.path);
      if (entry) {
        this.choice = entry;
        toggle.textContent = "移出自动匹配";
        toggle.hidden = false;
      }
      try {
        const skill = item.path
          ? await readSkill(this.app.vault, item, parseYaml)
          : item;
        if (revision !== id) return;
        this.choice = skill;
        const help = skill.manualOnly
          ? "仅允许手动调用"
          : skill.description || "补充 YAML description 后可自动匹配";
        refresh.hidden = !(
          entry &&
          entry.mtime !== skill.mtime &&
          !skill.manualOnly &&
          skill.description
        );
        description.textContent =
          skill.name +
          " · " +
          help +
          (entry && entry.mtime !== skill.mtime
            ? "（文件已变更，自动匹配已暂停）"
            : "");
        preview.textContent = skill.body;
        use.disabled = false;
        if (item.path && !entry && !skill.manualOnly && skill.description) {
          toggle.textContent = "允许自动匹配此技能";
          toggle.hidden = false;
        }
      } catch (e) {
        if (revision === id) preview.textContent = e.message;
      }
    };
    select.onchange = show;
    if (this.selected)
      select.selectedIndex = Math.max(
        0,
        items.findIndex(
          (i) =>
            (i.path || i.name) === (this.selected.path || this.selected.name),
        ),
      );
    void show();
  }
}
module.exports = { SkillPicker };
