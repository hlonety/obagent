"use strict";

const options = {
  showLineNumber: "编辑时显示行号",
  readableLineLength: "限制正文行宽，长行更易阅读",
  spellcheck: "拼写检查",
  strictLineBreaks: "严格换行，单次回车不另起一行",
  showIndentGuide: "显示列表缩进参考线",
  foldHeading: "允许折叠标题下的内容",
  foldIndent: "允许折叠缩进列表",
  autoPairBrackets: "自动补齐括号和引号",
  autoPairMarkdown: "自动补齐 Markdown 格式符号",
  tabSize: "缩进宽度（空格数）",
  useTab: "缩进使用制表符，关闭后使用空格",
  livePreview: "编辑时实时预览，关闭后显示源码",
  defaultViewMode: "打开笔记时的默认模式",
  showInlineTitle: "在正文上方显示笔记标题",
  propertiesInDocument: "笔记顶部的属性显示方式",
  alwaysUpdateLinks: "重命名或移动文件时自动更新内部链接",
  useMarkdownLinks: "新链接使用 Markdown 格式，关闭后使用双链",
  newLinkFormat: "新建内部链接的路径格式",
  newFileFolderPath: "新笔记的指定文件夹",
  newFileLocation: "新笔记的默认位置",
  attachmentFolderPath: "新附件的默认位置",
};
const choices = {
  defaultViewMode: { source: "编辑", preview: "阅读" },
  propertiesInDocument: { visible: "显示", hidden: "隐藏", source: "显示源码" },
  newLinkFormat: {
    shortest: "最短路径",
    relative: "相对当前笔记",
    absolute: "从库根目录开始",
  },
  newFileLocation: {
    root: "库根目录",
    current: "与当前笔记同目录",
    folder: "指定文件夹",
  },
};
const folderKeys = new Set(["attachmentFolderPath", "newFileFolderPath"]);
const keys = Object.keys(options);
const active = new WeakSet();
const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const settingsHelp = [
  '{"tool":"inspect_settings"} 查看可用设置。',
  '{"tool":"change_settings","values":{"showLineNumber":true,"alwaysUpdateLinks":true}} 批量修改当前库设置。仅传明确要求的字段。',
  "布尔值 true 开启、false 关闭。路径必须是已存在的普通文件夹，若缺少先创建。附件位置 / 为库根目录，./ 为跟随笔记。设新笔记目录同时传 newFileLocation=folder 与 newFileFolderPath。位置设置不移动已有文件。",
  ...keys.map((key) => {
    const spec = choices[key]
      ? Object.entries(choices[key])
          .map(([k, v]) => k + "=" + v)
          .join("、")
      : key === "tabSize"
        ? "整数1至8"
        : folderKeys.has(key)
          ? "库内路径"
          : "布尔";
    return key + " " + options[key] + "（" + spec + "）";
  }),
].join("\n");

function valid(key, value) {
  if (choices[key])
    return typeof value === "string" && owns(choices[key], value);
  if (folderKeys.has(key)) return typeof value === "string";
  if (key === "tabSize")
    return Number.isInteger(value) && value >= 1 && value <= 8;
  return typeof value === "boolean";
}

function display(key, value) {
  if (choices[key]) return choices[key][value];
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (value === "/") return "库根目录";
  if (value === "./") return "与笔记同目录";
  return value === "" ? "未指定" : String(value);
}

function checkFolder(vault, key, path) {
  if (key === "attachmentFolderPath" && (path === "/" || path === "./")) return;
  const parts = path.split("/");
  if (
    path.length > 512 ||
    /[\\:*?"<>|\u0000-\u001f\u007f]|%(?:2e|2f|5c)/i.test(path) ||
    parts.some(
      (p) => !p || p.startsWith(".") || p.endsWith(".") || p !== p.trim(),
    ) ||
    parts[0].toLowerCase() === vault.configDir?.toLowerCase()
  ) {
    throw new Error(
      "请指定当前库中的普通文件夹，不能使用系统目录、隐藏目录或外部路径。",
    );
  }
  const folder = vault.getAbstractFileByPath?.(path);
  if (!Array.isArray(folder?.children) || folder.path !== path) {
    throw new Error("找不到指定的文件夹，请先在当前库中创建它。");
  }
}

function checkDestinations(vault, desired) {
  for (const key of folderKeys) {
    if (desired.has(key)) checkFolder(vault, key, desired.get(key));
  }
  if (
    desired.has("newFileFolderPath") !==
    (desired.get("newFileLocation") === "folder")
  ) {
    throw new Error("请同时指定新笔记位置为 folder 和对应的目标文件夹。");
  }
}

function inspect(vault) {
  const rows = [];
  for (const key of keys) {
    try {
      const value = vault.getConfig(key);
      if (valid(key, value))
        rows.push(key + " " + options[key] + " · " + display(key, value));
    } catch {
      // A different host version may not offer every setting.
    }
  }
  return {
    result: rows.length ? rows.join("\n") : "此版本未提供可读取的设置。",
  };
}

async function commit(vault, changes, expected, desired, validate) {
  if (active.has(vault)) throw new Error("已有设置变更正在进行，请稍后重试。");
  active.add(vault);
  const written = [];
  const stale = "设置已经发生变化，请重新读取后操作。";
  try {
    if ([...expected].some(([key, value]) => vault.getConfig(key) !== value))
      throw new Error(stale);
    validate?.();
    for (const key of changes) {
      if (vault.getConfig(key) !== expected.get(key)) throw new Error(stale);
      written.push(key);
      await vault.setConfig(key, desired.get(key));
      if (vault.getConfig(key) !== desired.get(key))
        throw new Error("设置没有生效。");
    }
    for (const [key, value] of desired) {
      if (vault.getConfig(key) !== value) throw new Error(stale);
    }
  } catch (error) {
    if (!written.length) throw error;
    const incomplete = [];
    for (const key of written.reverse()) {
      try {
        const current = vault.getConfig(key);
        if (current === desired.get(key))
          await vault.setConfig(key, expected.get(key));
        if (vault.getConfig(key) !== expected.get(key))
          incomplete.push(options[key]);
      } catch {
        incomplete.push(options[key]);
      }
    }
    if (incomplete.length)
      throw new Error(
        "未能完成操作。以下设置需要手动核对：" + incomplete.join("、"),
      );
    throw new Error("设置没有全部生效，本次更改已回退。");
  } finally {
    active.delete(vault);
  }
}

async function settingsTool(app, action) {
  if (action.tool !== "inspect_settings" && action.tool !== "change_settings")
    return null;
  const vault = app.vault;
  if (typeof vault?.getConfig !== "function") {
    throw new Error(
      "这个版本无法读取库设置，请到 Obsidian 设置中手动检查「编辑器」或「文件与链接」。",
    );
  }
  if (action.tool === "inspect_settings") return inspect(vault);
  if (typeof vault.setConfig !== "function")
    throw new Error("此版本只支持查看设置，请手动修改。");
  const values = action.values;
  if (
    !values ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    !Object.keys(values).length ||
    Object.keys(values).some((key) => !owns(options, key))
  ) {
    throw new Error("请仅选择支持的编辑器或文件与链接设置。");
  }
  const desired = new Map();
  const expected = new Map();
  for (const key of keys.filter((k) => owns(values, k))) {
    if (!valid(key, values[key]))
      throw new Error(options[key] + "的值不符合要求。");
    const current = vault.getConfig(key);
    if (!valid(key, current))
      throw new Error("当前版本不支持修改「" + options[key] + "」。");
    expected.set(key, current);
    desired.set(key, values[key]);
  }
  const validate = () => checkDestinations(vault, desired);
  validate();
  const changes = [...desired.keys()].filter(
    (key) => expected.get(key) !== desired.get(key),
  );
  if (!changes.length) return { result: "这些设置已经符合要求，无需更改。" };
  return {
    title: "调整当前库的 " + changes.length + " 项设置",
    risk: "sensitive",
    preview: changes
      .map(
        (key) =>
          options[key] +
          " · " +
          display(key, expected.get(key)) +
          " → " +
          display(key, desired.get(key)),
      )
      .join("\n"),
    async apply() {
      await commit(vault, changes, expected, desired, validate);
      return {
        result:
          "已修改并核对 " +
          changes
            .map(
              (key) =>
                options[key] + "（" + display(key, desired.get(key)) + "）",
            )
            .join("、") +
          "。",
        undo: () => commit(vault, changes.slice().reverse(), desired, expected),
      };
    },
  };
}

module.exports = { settingsHelp, settingsTool };
