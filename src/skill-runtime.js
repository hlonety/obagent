"use strict";

const { builtins, readSkill } = require("./skills");
const { pathAllowed } = require("./notes");
const { isExcluded = () => false } = require("./privacy");
const trustKey = "obagent.skills.trusted.v1";
const autoKey = "obagent.skills.auto";

function automatic(app) {
  return app.loadLocalStorage(autoKey) !== false;
}
function trusted(app) {
  const entries = app.loadLocalStorage(trustKey);
  return Array.isArray(entries)
    ? entries.filter(
        (item) =>
          typeof item?.path === "string" &&
          /^obagent-skills\/[^/]+\/SKILL\.md$/i.test(item.path),
      )
    : [];
}

async function fingerprint({ name, description, body, manualOnly }) {
  if (!globalThis.crypto?.subtle) return null;
  const data = new TextEncoder().encode(
    JSON.stringify([name, description, body, manualOnly]),
  );
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function enableSkill(app, skill, enabled) {
  const { path, name, description, mtime } = skill;
  if (!path) throw Error("请选择库内 Skill。");
  if (enabled) {
    if (skill.manualOnly) throw Error("此 Skill 声明仅允许手动调用。");
    if (
      !description ||
      description.length > 300 ||
      !/^[^\s/$]{1,64}$/u.test(name)
    )
      throw Error(
        "请在 YAML 属性中填写 name（最多 64 字，无空格、/ 或 $）和 description（1 至 300 字）。",
      );
  }
  const hash = enabled ? await fingerprint(skill) : null;
  const entries = trusted(app).filter(
    (item) => item.path !== path && app.vault.getAbstractFileByPath(item.path),
  );
  if (enabled) {
    if ([...builtins, ...entries].some((item) => item.name === name))
      throw Error("已有同名 Skill，请修改 name。");
    if (entries.length >= 30) throw Error("最多开启 30 个自定义 Skill。");
    entries.push({ path, name, description, mtime, hash });
  }
  app.saveLocalStorage(trustKey, entries);
}

function resources(app, skill) {
  if (!skill.path) return [];
  const vault = app.vault || app;
  const prefix = skill.path.slice(0, skill.path.lastIndexOf("/") + 1);
  return vault
    .getMarkdownFiles()
    .filter(
      (f) =>
        f.path.startsWith(prefix) &&
        pathAllowed(vault, f.path) &&
        !isExcluded(app, f.path),
    )
    .map((f) => f.path.slice(prefix.length))
    .filter(
      (path) =>
        /^(references|assets|templates)\/.+\.md$/i.test(path) &&
        path.length <= 180,
    )
    .sort()
    .slice(0, 30);
}

function skillChanged(entry, skill, hash) {
  if (!entry || !skill) return false;
  return Boolean(
    skill.manualOnly ||
      skill.name !== entry.name ||
      skill.description !== entry.description ||
      skill.mtime !== entry.mtime ||
      (hash && entry.hash && hash !== entry.hash),
  );
}

// A session belongs to one user turn. Only descriptors cross the wire before activation.
function skillSession(app, selection, parseYaml, report, confirmSkill) {
  const vault = app.vault;
  const active = new Map();
  const used = new Set();
  let remaining = 24000;
  const choices =
    selection || !automatic(app)
      ? []
      : [
          ...builtins,
          ...trusted(app).filter((item) => {
            if (isExcluded(app, item.path)) return false;
            const file = vault.getAbstractFileByPath(item.path);
            return file?.path === item.path && file.stat?.mtime === item.mtime;
          }),
        ];
  const catalog = choices.map(({ name, description }) => ({
    name,
    description,
  }));
  function activate(skill) {
    if (skill.path && isExcluded(app, skill.path))
      throw Error("该 Skill 位于私密排除目录，已禁止使用。");
    if (active.size >= 3) throw Error("本轮最多组合 3 个 Skill。");
    const paths = resources(app, skill);
    const result = {
      name: skill.name,
      instructions: skill.body,
      resources: paths,
    };
    const cost = JSON.stringify(result).length;
    if (cost > remaining) throw Error("本轮 Skill 内容已达上限，请拆分任务。");
    remaining -= cost;
    active.set(skill.name, { skill, paths });
    report("使用 Skill · " + skill.name);
    return result;
  }
  async function load(name) {
    const choice = choices.find((i) => i.name === name);
    if (!choice) throw Error("只能调用本轮目录中的 Skill。");
    if (active.has(name)) throw Error("该 Skill 已加载，请使用已有内容。");
    if (!choice.path) return activate(choice);
    const file = vault.getAbstractFileByPath(choice.path);
    if (
      !file ||
      file.path !== choice.path ||
      !trusted(app).some(
        (i) => i.path === choice.path && i.hash === choice.hash,
      )
    )
      throw Error("该 Skill 已移除或停用。");
    const skill = await readSkill(vault, file, parseYaml);
    const hash = await fingerprint(skill);
    if (skillChanged(choice, skill, hash))
      throw Error("Skill 已变更，请预览后重新开启。");
    if (!hash || !choice.hash) {
      if (!confirmSkill) throw Error("无法验证 Skill，请手动选择。");
      await confirmSkill({
        risk: "skill",
        title: "确认使用 Skill · " + skill.name,
        preview:
          "此设备无法自动核验内容。批准后会将以下正文发给当前模型。\n" +
          skill.body,
      });
    }
    return activate(skill);
  }
  async function start(input) {
    if (selection?.body) return activate(selection);
    const command = input.match(/^[/\$]([^\s/]+)(?:\s|$)/u);
    if (command && choices.some((i) => i.name === command[1]))
      return load(command[1]);
  }
  async function read({ name, path }, confirm, signal) {
    const item = active.get(name);
    if (!item?.paths.includes(path))
      throw Error("只能读取已加载 Skill 列出的参考资料。");
    const full =
      item.skill.path.slice(0, item.skill.path.lastIndexOf("/") + 1) + path;
    if (isExcluded(app, full)) throw Error("该资料位于私密排除目录，已禁止读取。");
    if (used.has(full)) throw Error("已经读取该资料。");
    await confirm({
      risk: "read",
      title: "读取 Skill 参考资料",
      preview: full + "\n正文将发送给当前模型。",
    });
    if (signal.aborted) throw Error("任务已停止");
    const file = vault.getAbstractFileByPath(full);
    if (!file || file.path !== full || file.stat.size > 65536)
      throw Error("参考资料不存在或超过 64 KB。");
    const text = await vault.read(file);
    if (signal.aborted) throw Error("任务已停止");
    if (file.path !== full || text.length > 12000 || text.length > remaining)
      throw Error("资料已移动或过长，请拆分后重试。");
    remaining -= text.length;
    used.add(full);
    report("已读取资料 · " + path);
    return text;
  }
  return { catalog, load, read, start };
}
module.exports = {
  automatic,
  autoKey,
  trusted,
  fingerprint,
  skillChanged,
  enableSkill,
  skillSession,
};
