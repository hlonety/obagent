"use strict";

const appearanceHelp = `{"tool":"view_style"} 查看本设备本库的插件显示选项。
{"tool":"set_style","values":{"fontSize":18,"lineHeight":1.7,"rubySize":0.8}} 调整笔记正文字号(12-32px)、行距(1.2-2.5)、拼音注音字号(0.5-1.5em)，仅传要改的项。null 恢复主题默认。仅插件启用期间生效，所有笔记共用，不改原文。`;
const key = "vaultmind.display.v1";
const ranges = {
  fontSize: [12, 32, "正文字号", "px"],
  lineHeight: [1.2, 2.5, "行距", ""],
  rubySize: [0.5, 1.5, "拼音字号", "em"],
};

function validate(values) {
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw Error("请输入有效的显示选项。");
  for (const [name, value] of Object.entries(values)) {
    if (!Object.hasOwn(ranges, name)) throw Error("不支持这个显示选项。");
    const [min, max, label] = ranges[name];
    if (
      value !== null &&
      (!Number.isFinite(value) || value < min || value > max)
    )
      throw Error(label + "应在 " + min + " 至 " + max + " 之间。");
  }
  return values;
}

function read(app) {
  return validate(app.loadLocalStorage(key) ?? {});
}
function css({ fontSize, lineHeight, rubySize }) {
  const font = fontSize
    ? "font-size:" +
      fontSize +
      "px!important;--font-text-size:" +
      fontSize +
      "px!important;"
    : "";
  const line = lineHeight
    ? "line-height:" +
      lineHeight +
      "!important;--line-height-normal:" +
      lineHeight +
      ";"
    : "";
  const target = ".workspace-leaf-content[data-type=markdown] ";
  const rules =
    font || line
      ? target +
        ".markdown-reading-view .markdown-preview-view," +
        target +
        ".markdown-source-view .cm-content{" +
        font +
        line +
        "}"
      : "";
  return (
    rules +
    (rubySize ? target + "ruby rt{font-size:" + rubySize + "em!important}" : "")
  );
}

function renderStyle(app, style) {
  style.textContent = css(read(app));
}

function appearanceTool(app, a, style) {
  if (a.tool === "view_style") return { result: JSON.stringify(read(app)) };
  if (a.tool !== "set_style") return null;
  const before = read(app);
  const after = { ...before, ...validate(a.values) };
  const rows = [];
  for (const k of Object.keys(a.values)) {
    if (after[k] == null) delete after[k];
    if (before[k] === after[k]) continue;
    const [, , label, unit] = ranges[k];
    const show = (v) => (v == null ? "主题默认" : v + unit);
    rows.push(label + "　" + show(before[k]) + " → " + show(after[k]));
  }
  if (!rows.length) return { result: "显示设置已符合要求。" };
  function write(expected, next) {
    if (JSON.stringify(read(app)) !== JSON.stringify(expected))
      throw Error("显示选项已被改动，请重新检查。");
    app.saveLocalStorage(key, next);
    renderStyle(app, style);
    if (
      JSON.stringify(read(app)) !== JSON.stringify(next) ||
      style.textContent !== css(next)
    )
      throw Error("显示设置未能保存。");
  }
  return {
    title: "调整本库的阅读和编辑样式",
    preview:
      rows.join("\n") + "\n仅本设备生效，不修改笔记。停用插件即恢复主题样式。",
    risk: "sensitive",
    async apply() {
      write(before, after);
      return {
        result: "已保存显示样式并加载规则。" + rows.join("；"),
        async undo() {
          write(after, before);
        },
      };
    },
  };
}
module.exports = { appearanceHelp, appearanceTool, renderStyle };
