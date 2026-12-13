"use strict";

const folder = "obagent-skills";
const builtins = [
  {
    name: "笔记摘要",
    description: "总结笔记、提炼长文重点、结论与待确认问题",
    body: "先用一句话概括主旨，再提炼关键事实、结论和待确认的问题。保留重要数字与双链，不补写原文没有的事实。",
  },
  {
    name: "会议纪要",
    description: "整理会议记录、讨论结论、负责人和待办清单",
    body: "按议题整理讨论结论和分歧，用 Markdown 任务列表列出待办、负责人、截止日期。缺失的信息标注待确认。",
  },
  {
    name: "润色改写",
    description: "修改文风、精简文字、优化文章结构并保留原意",
    body: "保留原意、语气、事实、属性、双链和代码块。精简重复表达，调整段落衔接和标题层级。",
  },
];

function files(vault) {
  return vault
    .getMarkdownFiles()
    .filter((f) => /^obagent-skills\/[^/]+\/SKILL\.md$/i.test(f.path))
    .sort((a, b) => a.path.localeCompare(b.path));
}

async function readSkill(vault, file, parseYaml) {
  const path = file.path;
  const mtime = file.stat.mtime;
  if (file.stat.size > 65536)
    throw Error("Skill 文件超过 64 KB，请精简后再试。");
  const source = (await vault.read(file))
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  if (file.path !== path || file.stat.mtime !== mtime)
    throw Error("Skill 已变动，请重新选择。");
  const header = source.match(/^---[ \t]*\n((?:[\s\S]*?\n)?)---[ \t]*(?:\n|$)/);
  const body = source.slice(header?.[0].length || 0).trim();
  if (!body || /^---[ \t]*(?:\n|$)/.test(body))
    throw Error("请检查 Skill 正文和开头的属性分隔符。");
  if (body.length > 12000)
    throw Error("Skill 正文超过 12000 字符，请精简后再试。");
  let meta;
  if (header && parseYaml) {
    try {
      meta = parseYaml(header[1]);
    } catch {
      /* 旧版纯正文技能仍可手动使用 */
    }
  }
  const name =
    typeof meta?.name === "string" && meta.name.trim()
      ? meta.name.trim()
      : path.split("/")[1];
  const description =
    typeof meta?.description === "string"
      ? meta.description.trim().replace(/\s+/g, " ")
      : "";
  return {
    path,
    name,
    description,
    body,
    mtime,
    manualOnly: meta?.["disable-model-invocation"] === true,
  };
}

async function createExample(vault) {
  const dir = folder + "/学习卡片";
  const path = dir + "/SKILL.md";
  for (const name of [folder, dir]) {
    if (!vault.getAbstractFileByPath(name)) await vault.createFolder(name);
  }
  if (vault.getAbstractFileByPath(path))
    throw Error("示例已存在，请在库中打开 " + path + " 编辑。");
  return vault.create(
    path,
    "---\nname: study-cards\ndescription: 把笔记整理为复习卡片\n---\n\n根据用户指定的材料提炼复习卡片。每张只考一个知识点，先写问题，再写简短答案和原文依据。不要编造未提及的内容。\n",
  );
}
module.exports = { builtins, files, readSkill, createExample };
