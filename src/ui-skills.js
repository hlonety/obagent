"use strict";
const { Modal } = require("obsidian");
const { button, el } = require("./ui-dom");
const { builtins, files, readSkill } = require("./skills");

class SkillPicker extends Modal {
  constructor(app, selected, choose) {
    super(app);
    this.selected = selected;
    this.choose = choose;
  }
  onOpen() {
    const root = this.contentEl;
    this.titleEl.textContent = "选择本轮 Skill";
    const select = el(root, "select", "vm-skill-select");
    select.setAttribute("aria-label", "选择技能");
    const local = files(this.app.vault);
    const items = [...builtins, ...local];
    for (const item of items)
      el(select, "option", "", item.path || "内置 · " + item.name);
    const preview = el(root, "div", "vm-skill-preview");
    el(
      root,
      "p",
      "vm-sub",
      "发送消息时，上方正文会随本轮请求发给当前模型。请只使用可信的指令。可在设置中创建自定义 Skill。",
    );
    const actions = el(root, "div", "vm-row");
    button(actions, "不使用", () => {
      this.choose(null);
      this.close();
    });
    const use = button(
      actions,
      "本轮使用",
      () => {
        this.choose(this.choice);
        this.close();
      },
      "mod-cta",
    );
    const show = async () => {
      const item = items[select.selectedIndex];
      use.disabled = true;
      preview.textContent = "正在读取…";
      try {
        const skill = item.path ? await readSkill(this.app.vault, item) : item;
        if (items[select.selectedIndex] !== item) return;
        this.choice = skill;
        preview.textContent = skill.body;
        use.disabled = false;
      } catch (e) {
        if (items[select.selectedIndex] === item)
          preview.textContent = e.message;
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
