"use strict";
const {
  ItemView,
  MarkdownRenderer,
  Notice,
  parseYaml,
  setIcon,
} = require("obsidian");
const {
  connection,
  providers,
  selectModel,
  setReadAccess,
  setEffort,
} = require("./model");
const { createRunner, runAgent, pages } = require("./agent");
const { messageReader, replyStream } = require("./reply");
const { followKeyboard, avoidStatusBar } = require("./keyboard");
const { profile, effort, labels } = require("./reasoning");
const {
  loadSession,
  saveSession,
  clearSession,
  startNewSession,
  switchSession,
  deleteSession,
  formatSessionMarkdown,
} = require("./history");
const { isExcluded, activeMemory } = require("./privacy");
const { MAX_IMAGES, compressImageFile } = require("./media");
const { attachSuggest } = require("./ui-suggest");
const { HistoryModal, SaveNoteModal } = require("./ui-history");
const {
  askConnected,
  el,
  button,
  setButtonVisual,
  fail,
  showVersion,
  reviewMeta,
  renderPreview,
} = require("./ui-dom");
const { automatic, skillSession } = require("./skill-runtime");
const { SkillPicker } = require("./ui-skills");
const { turnProgress } = require("./ui-turn");
const { Providers, Connect } = require("./ui-connect");

const VIEW = "vaultmind-assistant-chat";
const MODES = [
  ["ask", "请求批准"],
  ["append", "帮我批准"],
  ["full", "完全授权"],
];
const hints = {
  ask: "每次写入前先预览",
  append: "仅自动追加到当前笔记",
  full: "当前笔记可自动追加和替换",
};
const presets = [
  [
    "book-open",
    "让长文更好读",
    "正文 18px，行距 1.7",
    () => [{ tool: "set_style", values: { fontSize: 18, lineHeight: 1.7 } }],
  ],
  [
    "pencil-line",
    "边写边预览",
    "实时预览，自动补齐括号",
    () => [
      {
        tool: "change_settings",
        values: {
          livePreview: true,
          defaultViewMode: "source",
          autoPairBrackets: true,
          autoPairMarkdown: true,
        },
      },
    ],
  ],
  [
    "folder-open",
    "收好新附件",
    "新图片和文件放进「附件」",
    (app) => [
      ...(!app.vault.getAbstractFileByPath("附件")
        ? [{ tool: "create_folder", path: "附件" }]
        : []),
      { tool: "change_settings", values: { attachmentFolderPath: "附件" } },
    ],
  ],
  [
    "list-checks",
    "看看我的设置",
    "查看本库能调整的选项",
    () => [{ tool: "inspect_settings" }, { tool: "view_style" }],
  ],
];
const EXAMPLES = [
  "把新笔记放进收件箱，移动文件时自动更新链接",
  "读一下当前笔记，把第二段整理成要点清单，保留原链接",
  "搜索标题或正文包含「周计划」的笔记并列出来，先不要改",
];

function defaultNoteName(prefix, text = "") {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp =
    String(d.getFullYear()) +
    p(d.getMonth() + 1) +
    p(d.getDate()) +
    "-" +
    p(d.getHours()) +
    p(d.getMinutes());
  const head = String(text || "")
    .replace(/^#+\s*/m, "")
    .split(/\r?\n/)
    .find((l) => l.trim())
    ?.trim()
    .replace(/[\\/:*?"<>|#^\[\]`]+/g, " ")
    .trim()
    .slice(0, 18)
    .trim();
  return (head || prefix + "-" + stamp) + ".md";
}

class Assistant extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.sessionId = null;
    this.messages = [];
    this.entries = [];
    this.targetLocked = false;
    this.lockedFile = null;
    this.selection = null;
    this.attachments = [];
    this.images = [];
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "obagent";
  }
  getIcon() {
    return "sparkles";
  }
  currentDestination() {
    const config = connection(this.app);
    return config ? JSON.stringify([config.id, config.url, config.model]) : "";
  }
  activeTargetFile() {
    if (this.controller) return this.pinned;
    if (this.targetLocked && this.lockedFile) {
      const stillExists =
        !this.app.vault?.getAbstractFileByPath ||
        this.app.vault.getAbstractFileByPath(this.lockedFile.path);
      if (stillExists) return this.lockedFile;
      this.targetLocked = false;
      this.lockedFile = null;
    }
    return this.plugin.current;
  }
  toggleLock() {
    if (this.controller) return;
    if (this.targetLocked) {
      this.targetLocked = false;
      this.lockedFile = null;
    } else if (this.plugin.current) {
      this.targetLocked = true;
      this.lockedFile = this.plugin.current;
    } else {
      new Notice("请先打开一篇笔记再锁定。");
      return;
    }
    this.refresh();
  }
  setSelection(sel) {
    if (!sel?.text) return;
    this.selection = {
      path: sel.path || this.activeTargetFile()?.path || "",
      text: String(sel.text).slice(0, 4000),
    };
    this.renderContextBar();
    this.input?.focus();
  }
  addAttachment(item) {
    if (!item?.path) return;
    if (isExcluded(this.app, item.path)) {
      new Notice("该路径位于私密排除目录，已禁止附带。");
      return;
    }
    if (this.attachments.some((a) => a.path === item.path)) return;
    if (this.attachments.length >= 5) {
      new Notice("单轮最多附带 5 项参考资料。");
      return;
    }
    this.attachments.push({ path: item.path, kind: item.kind || "file" });
    this.renderContextBar();
  }
  async addImages(fileList) {
    for (const file of Array.from(fileList || [])) {
      if (this.images.length >= MAX_IMAGES) {
        new Notice("单轮最多上传 " + MAX_IMAGES + " 张图片。");
        break;
      }
      try {
        const img = await compressImageFile(file);
        this.images.push(img);
      } catch (e) {
        fail(e.message);
      }
    }
    this.renderContextBar();
  }
  grabEditorSelection() {
    const ws = this.app.workspace;
    let found = null;
    const activeEd = ws?.activeEditor;
    const activeSel = activeEd?.editor?.getSelection?.()?.trim();
    if (activeSel) {
      found = {
        path: activeEd.file?.path || this.activeTargetFile()?.path || "",
        text: activeSel,
      };
    }
    if (!found && ws?.getLeavesOfType) {
      for (const leaf of ws.getLeavesOfType("markdown")) {
        const text = leaf?.view?.editor?.getSelection?.()?.trim();
        if (text) {
          found = { path: leaf.view.file?.path || "", text };
          break;
        }
      }
    }
    if (!found) {
      new Notice("请先在笔记中选中一段文字，再点此抓取。");
      return;
    }
    if (found.path && isExcluded(this.app, found.path)) {
      new Notice("该笔记位于私密排除目录，已禁止发送。");
      return;
    }
    this.setSelection(found);
    new Notice("已抓取 " + found.text.length + " 字选区。");
  }
  renderContextBar() {
    if (!this.contextBar) return;
    this.contextBar.replaceChildren();
    const hasAny =
      Boolean(this.selection) ||
      this.attachments.length > 0 ||
      this.images.length > 0;
    this.contextBar.hidden = !hasAny;
    if (!hasAny) return;

    if (this.selection) {
      const chip = el(this.contextBar, "span", "vm-context-chip is-selection");
      setIcon(el(chip, "span", "vm-context-chip-icon"), "scissors");
      el(
        chip,
        "span",
        "vm-context-chip-text",
        "选区 · " + this.selection.text.length + " 字",
      );
      chip.title = this.selection.path || "选中内容";
      button(
        chip,
        "移除选区",
        () => {
          this.selection = null;
          this.renderContextBar();
        },
        "vm-context-chip-remove",
        "x",
      );
    }

    for (const att of this.attachments) {
      const chip = el(this.contextBar, "span", "vm-context-chip");
      setIcon(
        el(chip, "span", "vm-context-chip-icon"),
        att.kind === "folder" ? "folder-open" : "file-text",
      );
      const shortName = att.path.split("/").pop() || att.path;
      el(
        chip,
        "span",
        "vm-context-chip-text",
        (att.kind === "pdf" ? "PDF · " : "") + shortName,
      );
      chip.title = att.path;
      button(
        chip,
        "移除 " + att.path,
        () => {
          this.attachments = this.attachments.filter((x) => x.path !== att.path);
          this.renderContextBar();
        },
        "vm-context-chip-remove",
        "x",
      );
    }

    this.images.forEach((img, idx) => {
      const chip = el(this.contextBar, "span", "vm-context-chip is-image");
      const thumb = el(chip, "img", "vm-image-thumb");
      thumb.src = img.dataUrl;
      thumb.alt = img.name;
      el(chip, "span", "vm-context-chip-text", img.name);
      button(
        chip,
        "移除图片",
        () => {
          this.images.splice(idx, 1);
          this.renderContextBar();
        },
        "vm-context-chip-remove",
        "x",
      );
    });
  }
  openHistory() {
    if (this.plugin.busy) return;
    new HistoryModal(this.app, {
      hasCurrent: this.entries.length > 0,
      onSelect: (id) => {
        const s = switchSession(this.app, id);
        if (s) this.restoreSession(s);
      },
      onDelete: (id) => {
        const next = deleteSession(this.app, id);
        if (this.sessionId === id) {
          if (next) this.restoreSession(next);
          else this.welcome(false);
        }
      },
      onNew: () => this.welcome(true, true),
      onExport: () => {
        if (!this.entries.length) return;
        const firstUser =
          this.entries.find((e) => e.role === "user")?.text || "";
        const title = firstUser.replace(/^◆ [^\n]*\n?/, "").split(/\r?\n/)[0];
        const md = formatSessionMarkdown(this.entries, title);
        new SaveNoteModal(
          this.app,
          defaultNoteName("对话记录", title),
          "导出对话为新笔记",
          (path) => {
            void this.start("导出对话到 " + path, [
              { tool: "create_note", path, content: md },
            ]);
          },
        ).open();
      },
    }).open();
  }
  persistSession() {
    const id = saveSession(this.app, {
      id: this.sessionId || undefined,
      destination: this.destination || this.currentDestination(),
      messages: this.messages,
      entries: this.entries,
      lastSkillPath: this.lastSkillPath || null,
    });
    if (id) this.sessionId = id;
  }
  syncActiveFile() {
    const file = this.app.workspace?.getActiveFile?.();
    const next = file?.extension === "md" ? file : null;
    if (this.plugin.current !== next) {
      this.plugin.current = next;
      this.refresh();
    }
  }
  resizeInput() {
    if (!this.input) return;
    const isMobile =
      this.contentEl.ownerDocument.body.classList.contains("is-mobile");
    const maxPx = isMobile ? 120 : 160;
    this.input.style.height = "auto";
    const next = Math.min(this.input.scrollHeight, maxPx);
    if (next > 0) this.input.style.height = next + "px";
  }
  renderReplyBody(node, message, sourcePath) {
    node.dataset.source = sourcePath || "";
    if (!MarkdownRenderer?.render) {
      node.classList.remove("is-markdown");
      node.textContent = message;
      return;
    }
    node.classList.add("is-markdown");
    node.replaceChildren();
    Promise.resolve(
      MarkdownRenderer.render(this.app, message, node, sourcePath || "", this),
    ).catch(() => {
      node.classList.remove("is-markdown");
      node.textContent = message;
    });
  }
  async onOpen() {
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("vm-shell");

    const bar = el(root, "div", "vm-row vm-header");
    const brandWrap = el(bar, "div", "vm-brand-wrap");
    setIcon(el(brandWrap, "span", "vm-brand-icon"), "sparkles");
    const brand = el(brandWrap, "div", "vm-brand-text");
    el(brand, "strong", "vm-brand", this.plugin.manifest.name);
    showVersion(brand, this.plugin);

    this.connect = el(bar, "div", "vm-connect-btn");
    el(this.connect, "span", "vm-dot");
    this.connectLabel = el(this.connect, "span", "vm-connect-label");
    setIcon(el(this.connect, "span", "vm-switch-icon"), "chevron-down");
    this.switcher = el(this.connect, "select", "vm-switch");
    this.switcher.setAttribute("aria-label", "切换模型或管理供应商");
    this.addConnection = button(
      this.connect,
      "连接模型",
      () => new Connect(this.plugin).open(),
      "vm-switch",
    );
    this.switcher.onchange = () => {
      const value = this.switcher.value;
      this.switcher.selectedIndex = 0;
      if (this.plugin.busy) return;
      try {
        if (value === "manage") new Providers(this.plugin).open();
        else if (value === "add") new Connect(this.plugin).open();
        else {
          const [id, model] = JSON.parse(value);
          selectModel(this.app, id, model);
        }
      } catch (e) {
        fail(e.message);
      }
      this.plugin.refresh();
    };

    const headerActions = el(bar, "div", "vm-row vm-header-actions");
    this.undo = button(
      headerActions,
      "撤销上一步",
      () => this.restore(),
      "vm-icon vm-undo-btn",
    );
    this.undo.replaceChildren();
    this.undo.setAttribute("aria-label", "撤销上一步");
    this.undo.title = "撤销上一步";
    setIcon(el(this.undo, "span", "vm-icon-glyph"), "undo-2");
    this.undoBadge = el(this.undo, "span", "vm-badge");
    this.undoBadge.hidden = true;

    this.historyBtn = button(
      headerActions,
      "历史对话",
      () => this.openHistory(),
      "vm-icon",
      "history",
    );

    this.reset = button(
      headerActions,
      "新对话",
      () => this.welcome(true, true),
      "vm-icon",
      "message-square-plus",
    );

    this.log = el(root, "div", "vm-log");
    this.log.setAttribute("role", "log");
    this.log.addEventListener("click", (e) => {
      const link = e.target?.closest?.("a.internal-link");
      if (!link) return;
      e.preventDefault();
      const href = link.getAttribute("data-href") || link.getAttribute("href");
      if (!href) return;
      const source =
        link.closest(".vm-reply")?.dataset.source ||
        this.plugin.current?.path ||
        "";
      this.app.workspace?.openLinkText?.(href, source, false);
    });

    const foot = el(root, "div", "vm-foot");
    const targetBar = el(foot, "div", "vm-target-bar");
    this.target = button(
      targetBar,
      "",
      () => this.toggleLock(),
      "vm-target",
    );
    this.targetIcon = el(this.target, "span", "vm-target-icon");
    setIcon(this.targetIcon, "file-text");
    this.targetText = el(this.target, "span", "vm-target-text");

    this.skillButton = button(
      targetBar,
      "Skill",
      () => {
        new SkillPicker(this.app, this.skill, (skill) =>
          this.selectSkill(skill),
        ).open();
      },
      "vm-skill-button",
    );

    this.selectSkill(null);
    this.contextBar = el(foot, "div", "vm-row vm-context-bar");
    this.contextBar.hidden = true;
    const composer = el(foot, "div", "vm-composer");
    this.input = el(composer, "textarea", "vm-input");
    this.input.rows = 1;
    this.input.placeholder = "想做什么？可用 @ 附带笔记，/ 选技能";
    this.input.setAttribute("aria-label", "输入要求");
    this.suggest = attachSuggest(this.app, this.input, composer, {
      onPickAttachment: (item) => this.addAttachment(item),
      onPickSkill: (skill) => this.selectSkill(skill),
    });
    this.input.oninput = () => {
      this.resizeInput();
      this.suggest?.evaluate();
    };
    this.input.onkeydown = (e) => {
      if (this.suggest?.onKeyDown(e)) return;
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    };

    const imagePicker = el(composer, "input");
    imagePicker.type = "file";
    imagePicker.accept = "image/*";
    imagePicker.multiple = true;
    imagePicker.hidden = true;
    imagePicker.onchange = () => {
      if (imagePicker.files?.length) void this.addImages(imagePicker.files);
      imagePicker.value = "";
    };

    const controls = el(composer, "div", "vm-row vm-controls");
    const modeWrap = el(controls, "div", "vm-row vm-mode-wrap");
    const selectWrap = el(modeWrap, "div", "vm-mode-select-wrap");
    this.mode = el(selectWrap, "select", "vm-mode");
    this.mode.setAttribute("aria-label", "改稿权限");
    for (const [value, label] of MODES)
      el(this.mode, "option", "", label).value = value;
    this.mode.value =
      MODES.find(
        ([m]) => m === this.app.loadLocalStorage("vaultmind.mode"),
      )?.[0] || "ask";
    setIcon(el(selectWrap, "span", "vm-mode-chevron"), "chevron-down");
    this.thinking = el(modeWrap, "div", "vm-mode-select-wrap vm-thinking");
    this.level = el(this.thinking, "select", "vm-mode");
    this.level.setAttribute("aria-label", "思考强度");
    setIcon(el(this.thinking, "span", "vm-mode-chevron"), "chevron-down");
    this.level.onchange = () => {
      if (!this.plugin.busy) setEffort(this.app, this.level.value);
      this.plugin.refresh();
    };
    this.hint = el(modeWrap, "span", "vm-sub vm-hint");
    this.mode.onchange = () => {
      this.app.saveLocalStorage("vaultmind.mode", this.mode.value);
      this.refresh();
    };

    const sendWrap = el(controls, "div", "vm-row vm-send-wrap");
    const toolsRow = el(sendWrap, "div", "vm-row vm-composer-tools");
    this.atBtn = button(
      toolsRow,
      "附带笔记、PDF 或目录 (@)",
      () => this.suggest?.openFilePicker(),
      "vm-tool-icon",
      "at-sign",
    );
    this.imgBtn = button(
      toolsRow,
      "添加图片",
      () => {
        if (!this.plugin.busy) imagePicker.click();
      },
      "vm-tool-icon",
      "image",
    );
    this.selBtn = button(
      toolsRow,
      "抓取当前笔记选中文字",
      () => {
        if (!this.plugin.busy) this.grabEditorSelection();
      },
      "vm-tool-icon",
      "scissors",
    );
    el(sendWrap, "span", "vm-kbd-hint", "⌘/Ctrl ↵");
    this.send = button(
      sendWrap,
      "发送",
      () => (this.controller ? this.controller.abort() : this.submit()),
      "mod-cta vm-send",
    );
    setButtonVisual(this.send, "arrow-up", "发送");
    this.sendState = "idle";

    this.registerEvent(
      this.app.workspace.on("file-open", () => this.syncActiveFile()),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.syncActiveFile()),
    );
    this.syncActiveFile();
    this.restoreSession();
    if (root.ownerDocument.body.classList.contains("is-mobile")) {
      this.stopKeyboard = followKeyboard(root, this.log);
    } else {
      this.statusAvoid = avoidStatusBar(root, this.log);
      this.registerEvent(
        this.app.workspace.on("layout-change", () =>
          this.statusAvoid?.refresh?.(),
        ),
      );
    }
  }
  onClose() {
    this.suggest?.destroy();
    this.stopKeyboard?.();
    this.statusAvoid?.stop?.();
    this.statusAvoid = null;
    this.controller?.abort();
    this.contentEl.replaceChildren();
    return Promise.resolve();
  }
  restoreSession(target = null) {
    const saved = target || loadSession(this.app);
    if (!saved) {
      this.welcome(false);
      return;
    }
    this.log.replaceChildren();
    this.sessionId = saved.id || null;
    this.entries = saved.entries;
    const currentDest = this.currentDestination();
    this.destination = currentDest;
    const sameDest = Boolean(
      saved.destination && saved.destination === currentDest,
    );
    this.messages = sameDest ? saved.messages : [];
    this.lastSkillPath = sameDest ? saved.lastSkillPath || null : null;
    el(this.log, "div", "vm-session-banner", "已恢复上次对话");
    for (const item of saved.entries) {
      if (item.role === "user") {
        this.line(item.text, "vm-user");
      } else {
        this.reply(item.text, item.page || null, null, {
          skipSave: true,
          skillPath: item.skillPath || undefined,
        });
      }
    }
    this.refresh();
  }
  selectSkill(skill) {
    this.skill = skill;
    this.skillButton.textContent = skill?.body
      ? "◆ " + skill.name
      : skill?.off
        ? "Skill · 关"
        : automatic(this.app)
          ? "Skill · 自动"
          : "Skill ＋";
    this.skillButton.title = skill?.body
      ? skill.name + " · 点击更换或取消"
      : "选择本轮 Skill";
    this.skillButton.classList.toggle("is-active", !!skill);
  }
  welcome(clearSaved = true, archiveCurrent = false) {
    if (this.controller) return;
    this.selectSkill(null);
    this.sessionId = null;
    this.lastSkillPath = null;
    this.selection = null;
    this.attachments = [];
    this.images = [];
    this.renderContextBar();
    this.messages = [];
    this.entries = [];
    if (archiveCurrent) startNewSession(this.app);
    else if (clearSaved) clearSession(this.app);
    this.log.replaceChildren();
    const home = el(this.log, "div", "vm-home");
    const hero = el(home, "div", "vm-hero");
    el(hero, "div", "vm-kicker", "本地快捷方案");
    el(hero, "h2", "", "先从哪一步开始？");
    el(hero, "p", "vm-sub", "下面四项无需连接模型，点开预览确认后才会改动。");
    const group = el(home, "div", "vm-preset-group");
    for (const [icon, title, note, actions] of presets) {
      const b = button(
        group,
        "",
        () => this.start(title, actions(this.app)),
        "vm-preset",
      );
      setIcon(el(b, "span", "vm-symbol"), icon);
      const label = el(b, "span", "vm-label");
      el(label, "strong", "", title);
      el(label, "small", "vm-sub", note);
      setIcon(el(b, "span", "vm-next"), "chevron-right");
    }
    const examples = el(home, "div", "vm-examples");
    el(examples, "div", "vm-examples-title", "连接模型后可以试试这样说");
    const chips = el(examples, "div", "vm-chip-list");
    for (const text of EXAMPLES) {
      button(
        chips,
        text,
        () => {
          this.input.value = text;
          this.resizeInput();
          this.input.focus();
        },
        "vm-prompt-chip",
      );
    }
    this.log.scrollTop = 0;
    this.refresh();
  }
  refresh() {
    if (!this.connect) return;
    if (
      this.plugin.current &&
      this.app.vault?.getAbstractFileByPath &&
      !this.app.vault.getAbstractFileByPath(this.plugin.current.path)
    ) {
      this.plugin.current = null;
    }
    const config = connection(this.app);
    this.connectLabel.textContent = config?.model || "连接模型";
    this.connect.classList.toggle("is-connected", Boolean(config));
    this.connect.title = config
      ? config.name + " · " + config.model
      : "连接模型";
    const list = this.switcher;
    list.hidden = !config;
    this.addConnection.hidden = Boolean(config);
    this.addConnection.disabled = list.disabled = this.plugin.busy;
    list.replaceChildren();

    for (const entry of providers(this.app)) {
      const group = el(list, "optgroup");
      group.label = entry.name;
      for (const model of entry.models) {
        const option = el(group, "option", "", model);
        option.value = JSON.stringify([entry.id, model]);
        option.selected = entry.id === config.id && model === config.model;
      }
    }
    if (config) el(list, "option", "", "管理供应商").value = "manage";
    el(list, "option", "", "添加供应商").value = "add";

    const { levels } = profile(config);
    this.thinking.hidden = !levels.length;
    this.level.disabled = this.plugin.busy;
    this.level.replaceChildren();
    el(this.level, "option", "", "思考·默认").value = "";
    for (const value of levels)
      el(this.level, "option", "", "思考·" + labels[value]).value = value;
    this.level.value = effort(config);
    this.level.title = this.level.value
      ? "思考强度 · " + labels[this.level.value]
      : "由供应商决定思考强度";
    this.hint.textContent = hints[this.mode.value];
    this.mode.title = this.hint.textContent;

    const rawTarget = this.activeTargetFile();
    const excludedTarget = Boolean(
      rawTarget && isExcluded(this.app, rawTarget.path),
    );
    const activePath = rawTarget?.path || "";
    this.target.classList.toggle("is-active", Boolean(activePath) && !excludedTarget);
    this.target.classList.toggle(
      "is-locked",
      Boolean(this.targetLocked && rawTarget),
    );
    if (this.targetIcon) {
      setIcon(
        this.targetIcon,
        this.targetLocked && rawTarget ? "pin" : "file-text",
      );
    }
    this.targetText.textContent =
      "当前笔记 · " +
      (activePath
        ? excludedTarget
          ? activePath + "（受隐私保护）"
          : activePath
        : "未打开");
    this.target.title = this.targetLocked
      ? this.targetText.textContent + " · 点击取消锁定"
      : this.targetText.textContent + " · 点击锁定当前笔记";

    const stackCount = this.plugin.stack.length;
    this.undo.disabled = !stackCount || this.plugin.busy;
    this.undoBadge.textContent = stackCount > 99 ? "99+" : String(stackCount);
    this.undoBadge.hidden = stackCount === 0;

    this.selectSkill(this.skill);
    this.skillButton.disabled = this.plugin.busy;
    this.mode.disabled = this.reset.disabled = !!this.controller;
    if (this.historyBtn) this.historyBtn.disabled = this.plugin.busy;
    if (this.atBtn) this.atBtn.disabled = this.plugin.busy;
    if (this.imgBtn) this.imgBtn.disabled = this.plugin.busy;
    if (this.selBtn) this.selBtn.disabled = this.plugin.busy;

    const running = Boolean(this.controller);
    this.send.classList.toggle("is-running", running);
    const nextState = running ? "running" : "idle";
    if (this.sendState !== nextState) {
      this.sendState = nextState;
      setButtonVisual(
        this.send,
        running ? "square" : "arrow-up",
        running ? "停止" : "发送",
      );
    }
  }
  line(message, cls = "vm-reply") {
    const node = el(this.log, "div", cls);
    if (cls === "vm-step") {
      setIcon(el(node, "span", "vm-step-icon"), "check");
      el(node, "span", "vm-step-text", message);
    } else if (cls === "vm-error") {
      setIcon(el(node, "span", "vm-error-icon"), "alert-circle");
      el(node, "span", "vm-error-text", message);
    } else if (message) {
      node.textContent = message;
    }
    this.log.scrollTop = this.log.scrollHeight;
    return node;
  }
  errorCard(message, { skill, context, retryText = "", canRetry = false } = {}) {
    const card = el(this.log, "div", "vm-error");
    setIcon(el(card, "span", "vm-error-icon"), "alert-circle");
    const body = el(card, "div", "vm-error-body");
    el(body, "div", "vm-error-text", message);
    if (retryText) {
      const actions = el(body, "div", "vm-row vm-error-actions");
      if (canRetry) {
        const retryBtn = button(
          actions,
          "重试",
          () => {
            if (this.plugin.busy) return;
            actions.remove();
            void this.start(retryText, null, skill, context);
          },
          "vm-reply-action vm-retry-btn",
        );
        setButtonVisual(retryBtn, "rotate-ccw", "重试");
      }
      const refillBtn = button(
        actions,
        "填回输入框",
        () => {
          this.selectSkill(skill);
          if (context) {
            this.selection = context.selection || null;
            this.attachments = [...(context.attachments || [])];
            this.images = [...(context.images || [])];
            this.renderContextBar();
          }
          this.input.value = retryText;
          this.resizeInput();
          this.input.focus();
        },
        "vm-reply-action",
      );
      setButtonVisual(refillBtn, "pencil-line", "填回输入框");
    }
    this.log.scrollTop = this.log.scrollHeight;
    return card;
  }
  reply(message, page = null, existing = null, options = {}) {
    const follow =
      !existing ||
      this.log.scrollHeight - this.log.clientHeight - this.log.scrollTop < 40;
    const block = existing || el(this.log, "div", "vm-reply-block");
    const body =
      existing?.querySelector(".vm-reply") || el(block, "div", "vm-reply");
    const sourcePath =
      options.sourcePath ??
      this.pinned?.path ??
      this.plugin.current?.path ??
      "";
    this.renderReplyBody(body, message, sourcePath);
    const tools = el(block, "div", "vm-row vm-reply-tools");
    const copy = button(
      tools,
      "复制",
      async () => {
        try {
          if (this.contentEl.ownerDocument.defaultView?.navigator?.clipboard) {
            await this.contentEl.ownerDocument.defaultView.navigator.clipboard.writeText(
              message,
            );
            setButtonVisual(copy, "check", "已复制");
            setTimeout(() => setButtonVisual(copy, "copy", "复制"), 1500);
          }
        } catch {
          fail("未能复制内容。");
        }
      },
      "vm-reply-action",
    );
    setButtonVisual(copy, "copy", "复制");
    if (message.trim()) {
      const appendBtn = button(
        tools,
        "追加到笔记",
        () => {
          if (this.plugin.busy) return;
          const target = this.activeTargetFile();
          if (!target) return fail("请先打开一篇要追加的笔记。");
          if (isExcluded(this.app, target.path))
            return fail("当前笔记位于私密排除目录，已禁止写入。");
          void this.start("将回复追加到 " + target.path, [
            { tool: "append_note", path: target.path, content: message },
          ]);
        },
        "vm-reply-action",
      );
      setButtonVisual(appendBtn, "plus-circle", "追加到笔记");

      const saveNewBtn = button(
        tools,
        "存为新笔记",
        () => {
          if (this.plugin.busy) return;
          new SaveNoteModal(
            this.app,
            defaultNoteName("AI笔记", message),
            "保存为新笔记",
            (path) => {
              void this.start("保存回复到 " + path, [
                { tool: "create_note", path, content: message },
              ]);
            },
          ).open();
        },
        "vm-reply-action",
      );
      setButtonVisual(saveNewBtn, "file-plus", "存为新笔记");
    }
    if (options.skillPath) {
      const open = button(
        tools,
        "查看技能",
        () => {
          if (this.plugin.busy) return;
          if (!this.app.vault.getAbstractFileByPath(options.skillPath))
            return fail("技能文件已移动或撤销。");
          new SkillPicker(this.app, { path: options.skillPath }, (skill) =>
            this.selectSkill(skill),
          ).open();
        },
        "vm-reply-action vm-saved-skill",
      );
      setButtonVisual(open, "book-open", "查看技能");
    }
    if (page && pages[page]) {
      const openPage = button(
        tools,
        "打开「" + pages[page] + "」",
        () => {
          const panel = this.app.setting;
          if (!panel?.openTabById) {
            fail("请打开设置 → " + pages[page]);
            return;
          }
          panel.open();
          panel.openTabById(page);
        },
        "vm-reply-action vm-page-btn",
      );
      setButtonVisual(openPage, "external-link", "打开「" + pages[page] + "」");
    }
    if (!options.skipSave) {
      this.entries.push({
        role: "reply",
        text: message,
        ...(page ? { page } : {}),
        ...(options.skillPath ? { skillPath: options.skillPath } : {}),
      });
      this.persistSession();
    }
    if (follow) this.log.scrollTop = this.log.scrollHeight;
    return block;
  }
  confirm(change, signal, config, archive) {
    if (signal.aborted) throw Error("已停止。");
    return new Promise((resolve, reject) => {
      const meta = reviewMeta(change);
      const card = this.line("", "vm-review");
      card.dataset.tone = meta.tone;

      const head = el(card, "div", "vm-review-head");
      const metaRow = el(head, "div", "vm-row vm-review-meta");
      const badge = el(metaRow, "span", "vm-review-badge");
      setIcon(el(badge, "span", "vm-review-badge-icon"), meta.icon);
      el(badge, "span", "", meta.badge);
      const stateSlot = el(metaRow, "span", "vm-review-state");
      stateSlot.hidden = true;
      el(head, "strong", "vm-review-title", change.title);

      const preview = el(card, "div", "vm-preview");
      renderPreview(preview, change.preview, change.diff);

      const read = change.risk === "read" && config;
      if (read)
        el(
          card,
          "p",
          "vm-sub",
          "总是同意后，" +
            config.name +
            " 的所有模型均可读取本库笔记正文、属性和搜索结果。可在供应商设置中撤销。",
        );
      const row = el(card, "div", "vm-row vm-review-actions");
      const end = (ok) => {
        signal.removeEventListener("abort", cancel);
        row.remove();
        card.classList.add("is-settled", ok ? "is-approved" : "is-declined");
        stateSlot.textContent = ok ? "已批准" : "已取消";
        stateSlot.hidden = false;
        const details = el(card, "details", "vm-review-details");
        el(details, "summary", "", "查看变更详情");
        details.appendChild(preview);
        archive?.appendChild(card);
        if (ok) resolve();
        else
          reject(
            Object.assign(
              Error("本次请求已停止，先前完成的步骤可以逐项撤销。"),
              { declined: true },
            ),
          );
      };
      const cancel = () => end(false);
      button(row, "取消", cancel, "vm-btn-secondary");
      if (read)
        button(
          row,
          "总是同意",
          () => {
            try {
              setReadAccess(this.app, config, true);
              end(true);
              stateSlot.textContent = "已总是同意";
            } catch (e) {
              fail(e.message);
            }
          },
          "vm-btn-secondary",
        );
      const approve = button(
        row,
        "批准",
        () => end(true),
        "mod-cta vm-btn-approve",
      );
      setButtonVisual(approve, read ? "" : "check", read ? "仅本次" : "批准");
      signal.addEventListener("abort", cancel, { once: true });
      this.log.scrollTop = this.log.scrollHeight;
    });
  }
  async restore() {
    const p = this.plugin;
    if (p.busy || !p.stack.length) return;
    p.busy = true;
    p.refresh();
    const change = p.stack.at(-1);
    this.controller = new AbortController();
    this.pinned = p.current;
    p.refresh();
    try {
      await this.confirm(
        {
          title: "撤销上一步",
          preview: change.title + "\n仅在目标没有后续改动时恢复。",
        },
        this.controller.signal,
      );
      await change.undo();
      p.stack.pop();
      this.line("已撤销 · " + change.title, "vm-step");
    } catch (e) {
      this.line(e.message, "vm-error");
    } finally {
      this.controller = null;
      p.busy = false;
      p.refresh();
    }
  }
  submit() {
    const raw = this.input.value.trim();
    const text = raw || (this.images.length ? "请查看图片并说明重点" : "");
    if (!text) return;
    if (!connection(this.app)) {
      new Connect(this.plugin).open();
      return;
    }
    if (this.plugin.busy) return;
    this.suggest?.close();
    this.input.value = "";
    this.resizeInput();
    const skill = this.skill;
    const context = {
      selection: this.selection,
      attachments: [...this.attachments],
      images: [...this.images],
    };
    this.selectSkill(null);
    this.selection = null;
    this.attachments = [];
    this.images = [];
    this.renderContextBar();
    void this.start(text, null, skill, context);
  }
  async start(text, local, skill, context = {}) {
    const p = this.plugin;
    if (p.busy) {
      new Notice("请先完成正在进行的任务。");
      return;
    }
    const rawCurrent = this.activeTargetFile();
    const current =
      rawCurrent && !isExcluded(this.app, rawCurrent.path) ? rawCurrent : null;
    this.pinned = rawCurrent;
    p.busy = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.log.querySelector(".vm-home")?.remove();
    const tags = [];
    if (skill?.body) tags.push("◆ " + skill.name);
    if (context.selection?.text)
      tags.push("✂ 选区(" + context.selection.text.length + "字)");
    for (const att of context.attachments || []) {
      tags.push("@" + (att.path.split("/").pop() || att.path));
    }
    if (context.images?.length) tags.push("🖼 " + context.images.length + "张图");
    const display = tags.length ? tags.join(" · ") + "\n" + text : text;
    this.line(display, "vm-user");
    if (!local) {
      const last = this.entries.at(-1);
      if (last?.role !== "user" || last?.text !== display) {
        this.entries.push({ role: "user", text: display });
        this.persistSession();
      }
    }
    p.refresh();
    const turn = turnProgress(this.log, local);
    const stream = replyStream(this.log, signal);
    this.log.scrollTop = this.log.scrollHeight;
    let outcome = "已完成";
    let failureMessage = "";
    const config = local ? null : connection(this.app);
    const confirm = async (change) => {
      if (
        change.risk === "read" &&
        config &&
        providers(this.app).some(
          (p) =>
            p.id === config.id && p.url === config.url && p.allowReads === true,
        )
      )
        return;
      turn.status("等待你的批准");
      await this.confirm(change, signal, config, turn.list);
      turn.status("正在执行");
    };
    const runner = createRunner({
      skills: local
        ? null
        : skillSession(this.app, skill, parseYaml, turn.step, confirm),
      app: this.app,
      current,
      mode: this.mode.value,
      style: p.style,
      signal,
      undoStack: p.stack,
      report: turn.step,
      confirm,
    });
    try {
      if (local) {
        for (const action of local) {
          const result = await runner.step(action);
          if (action.tool === "inspect_settings")
            this.reply(result, null, null, { skipSave: true });
          if (action.tool === "view_style")
            this.reply(
              "插件显示选项 · " + (result === "{}" ? "跟随主题" : result),
              null,
              null,
              { skipSave: true },
            );
        }
      } else {
        const destination = JSON.stringify([
          config.id,
          config.url,
          config.model,
        ]);
        if (destination !== this.destination) {
          this.messages = [];
          this.lastSkillPath = null;
        }
        this.destination = destination;
        const mem = await activeMemory(this.app);
        if (mem.stale && mem.reason) {
          this.line(mem.reason, "vm-step");
        }
        const answer = await runAgent({
          input: text,
          skill,
          selection: context.selection,
          attachments: context.attachments,
          images: context.images,
          memory: mem.text,
          current,
          history: this.messages,
          lastSkillPath:
            this.lastSkillPath &&
            this.app.vault.getAbstractFileByPath(this.lastSkillPath)
              ? this.lastSkillPath
              : undefined,
          signal,
          runner,
          request: async (messages, s) => {
            const started = Date.now();
            const step = turn.begin();
            const read = messageReader();
            const report = (type, part) => {
              if (s.aborted) return;
              if (type === "answer") {
                turn.status("正在接收回复");
                stream.push(read(part));
              } else turn.note(type, part);
            };
            try {
              const action = await askConnected(
                this.app,
                config,
                messages,
                s,
                report,
              );
              if (action.tool !== "finish") stream.discard();
              return action;
            } catch (e) {
              if (s.aborted) throw e;
              const elapsed = Math.floor((Date.now() - started) / 1000);
              throw Error(step + "（" + elapsed + " 秒）" + e.message);
            }
          },
          report: turn.step,
        });
        this.messages.push(
          { role: "user", content: text },
          { role: "assistant", content: answer.text },
        );
        this.messages = this.messages.slice(-6);
        turn.status("已接收 · 正在显示");
        const block = await stream.finish(answer.text);
        this.reply(answer.text, answer.page, block, {
          sourcePath: current?.path || "",
          skillPath: runner.savedSkillPath,
        });
      }
    } catch (e) {
      stream.discard();
      outcome = signal.aborted || e.declined ? "已停止" : "未完成";
      if (outcome === "未完成") failureMessage = e.message;
    } finally {
      if (runner.savedSkillPath) {
        this.lastSkillPath = runner.savedSkillPath;
        this.persistSession();
      }
      turn.finish(outcome, runner.count);
      if (outcome === "未完成") {
        this.errorCard(failureMessage, {
          skill,
          context,
          retryText: local ? "" : text,
          canRetry: !local && runner.count === 0,
        });
      } else if (outcome === "已停止" && !local && runner.count === 0) {
        const bar = el(this.log, "div", "vm-row vm-restore-input");
        const refill = button(
          bar,
          "将刚才的问题填回输入框",
          () => {
            this.selectSkill(skill);
            this.selection = context.selection || null;
            this.attachments = [...(context.attachments || [])];
            this.images = [...(context.images || [])];
            this.renderContextBar();
            this.input.value = text;
            this.resizeInput();
            this.input.focus();
          },
          "vm-reply-action",
        );
        setButtonVisual(refill, "pencil-line", "将刚才的问题填回输入框");
      }
      this.controller = null;
      p.busy = false;
      p.refresh();
    }
  }
}

module.exports = { VIEW, Assistant };
