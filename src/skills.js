"use strict";

const folder = "obagent-skills";
const builtins = [
  {
    name: "笔记摘要",
    body: "先用一句话概括主旨，再提炼关键事实、结论和待确认的问题。保留重要数字与双链，不补写原文没有的事实。",
  },
  {
    name: "会议纪要",
    body: "按议题整理讨论结论和分歧，用 Markdown 任务列表列出待办、负责人、截止日期。缺失的信息标注待确认。",
  },
  {
    name: "润色改写",
    body: "保留原意、语气、事实、属性、双链和代码块。精简重复表达，调整段落衔接和标题层级。",
  },
];

function files(vault) {
  return vault
    .getMarkdownFiles()
    .filter((f) => /^obagent-skills\/[^/]+\/SKILL\.md$/i.test(f.path))
    .sort((a, b) => a.path.localeCompare(b.path));
}

async function readSkill(vault, file) {
  if (file.stat.size > 65536)
    throw Error("Skill 文件超过 64 KB，请精简后再试。");
  const source = (await vault.read(file))
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const body = source
    .replace(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/, "")
    .trim();
  if (!body || /^---[ \t]*(?:\n|$)/.test(body))
    throw Error("请检查 Skill 正文和开头的属性分隔符。");
  if (body.length > 12000)
    throw Error("Skill 正文超过 12000 字符，请精简后再试。");
  return { path: file.path, name: file.path.split("/")[1], body };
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
