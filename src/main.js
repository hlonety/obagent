"use strict";
const {
  Plugin,
  ItemView,
  Modal,
  PluginSettingTab,
  Notice,
  requestUrl,
  setIcon,
} = require("obsidian");
const {
  connection,
  saveConnection,
  ask,
  configKey,
  listModels,
} = require("./model");
const { createRunner, runAgent, pages } = require("./agent");
const { renderStyle } = require("./appearance");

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

function el(parent, tag, cls, text) {
  const node = parent.ownerDocument.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
}
function button(parent, text, onClick, cls = "", icon = "") {
  const b = el(parent, "button", cls, text);
  b.type = "button";
  b.onclick = onClick;
  if (icon) {
    b.textContent = "";
    b.setAttribute("aria-label", text);
    b.title = text;
    setIcon(b, icon);
  }
  return b;
}
function field(parent, title, value, placeholder, type = "text") {
  const label = el(parent, "label", "vm-field", title);
  const input = el(label, "input", "");
  input.type = type;
  input.value = value || "";
  input.placeholder = placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.autocapitalize = "none";
  return input;
}
function fail(message) {
  new Notice(message, 6000);
}

class Connect extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
  }
  onOpen() {
    this.titleEl.textContent = "连接你的模型";
    const root = this.contentEl;
    root.classList.add("vm-connect");
    const current = connection(this.app);
    el(
      root,
      "p",
      "vm-sub",
      "使用兼容 OpenAI Chat Completions 的服务。填写服务商给你的地址、模型 ID 和 API 密钥，不要把密钥发到聊天里。",
    );
    const url = field(
      root,
      "服务地址",
      current?.url,
      "https://服务地址/v1",
      "url",
    );
    const key = field(
      root,
      "API 密钥",
      "",
      current ? "留空沿用同地址的密钥" : "仅保存在 Obsidian 密钥管理中",
      "password",
    );
    const picker = el(root, "div", "vm-row vm-picker");
    const model = field(
      root,
      "模型 ID",
      current?.model,
      "从服务商复制或从列表选择",
    );
    const fetchButton = button(picker, "获取可用模型", async () => {
      fetchButton.disabled = true;
      info.textContent = "正在向上方地址请求模型列表…";
      const target = url.value;
      try {
        const ids = await listModels(this.app, target, key.value, requestUrl);
        if (url.value !== target || this.controller.signal.aborted) return;
        const list = el(picker, "select", "");
        list.setAttribute("aria-label", "可用模型");
        el(list, "option", "", "选择聊天模型").value = "";
        for (const id of ids) el(list, "option", "", id).value = id;
        list.onchange = () => {
          if (list.value) model.value = list.value;
        };
        fetchButton.hidden = true;
        info.textContent = "请选择支持聊天和 JSON 输出的模型。";
      } catch (e) {
        info.textContent = e.message;
      } finally {
        fetchButton.disabled = false;
      }
    });
    url.oninput = () => {
      picker.querySelector("select")?.remove();
      fetchButton.hidden = false;
    };
    el(
      root,
      "p",
      "vm-sub",
      "测试只发送一条问候。正式对话会发送当前笔记路径、近期对话和工具结果（含查询的设置），可能产生费用。只连接你信任的服务。",
    );
    const info = el(root, "div", "vm-info");
    info.setAttribute("role", "status");
    const row = el(root, "div", "vm-row");
    const save = () => {
      const c = saveConnection(this.app, url.value, model.value, key.value);
      this.plugin.refresh();
      return c;
    };
    const test = button(
      row,
      "保存并测试",
      async () => {
        test.disabled = true;
        try {
          const config = save();
          key.value = "";
          key.placeholder = "留空沿用同地址的密钥";
          info.textContent = "测试中…";
          const result = await ask(
            this.app,
            config,
            [
              {
                role: "user",
                content: '请仅输出 JSON {"tool":"finish","message":"你好"}',
              },
            ],
            this.controller.signal,
            requestUrl,
          );
          if (result.tool !== "finish" || !result.message)
            throw Error("模型未按指定格式回复。");
          info.textContent = "连接成功，可以开始对话。";
        } catch (e) {
          info.textContent = e.message;
        } finally {
          test.disabled = false;
        }
      },
      "mod-cta",
    );
    button(row, "仅保存", () => {
      try {
        save();
        this.close();
      } catch (e) {
        info.textContent = e.message;
      }
    });
    this.controller = new AbortController();
  }
  onClose() {
    this.controller?.abort();
    this.contentEl.replaceChildren();
  }
}

class Settings extends PluginSettingTab {
  display() {
    const root = this.containerEl;
    root.replaceChildren();
    el(root, "h3", "", "智库助手");
    const c = connection(this.app);
    el(
      root,
      "p",
      "",
      c ? "当前模型 · " + c.model : "未连接模型。可以先使用本地快捷方案。",
    );
    button(root, "模型连接", () => new Connect(this.plugin).open(), "mod-cta");
    if (c)
      button(root, "断开连接", () => {
        this.app.saveLocalStorage(configKey, null);
        this.plugin.refresh();
        this.display();
        new Notice("已断开。可在 Obsidian 密钥管理中移除 " + c.id);
      });
    el(
      root,
      "p",
      "",
      "笔记修改前的明文备份位于 " +
        this.app.vault.configDir +
        "/vaultmind-backups/。请保护好配置目录。最近 30 步可在本次运行中逐步撤销，重载后不保留撤销列表。",
    );
    el(
      root,
      "p",
      "",
      "权限只影响当前笔记的追加和精确替换。设置、全文重写、目录、其他笔记及向模型发送笔记资料始终单独确认。",
    );
  }
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }
}

class Assistant extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.messages = [];
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "智库助手";
  }
  getIcon() {
    return "sparkles";
  }
  async onOpen() {
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("vm-shell");
    const bar = el(root, "div", "vm-row vm-header");
    el(bar, "strong", "vm-brand", "VaultMind");
    this.connect = button(
      bar,
      "连接模型",
      () => new Connect(this.plugin).open(),
      "vm-connect-btn",
    );
    this.undo = button(
      bar,
      "撤销上一步",
      () => this.restore(),
      "vm-icon",
      "undo-2",
    );
    this.reset = button(
      bar,
      "新对话",
      () => this.welcome(),
      "vm-icon",
      "message-square-plus",
    );
    this.log = el(root, "div", "vm-log");
    this.log.setAttribute("role", "log");
    const foot = el(root, "div", "vm-foot");
    this.target = el(foot, "div", "vm-target");
    this.input = el(foot, "textarea", "vm-input");
    this.input.rows = 2;
    this.input.placeholder = "想让 Obsidian 帮你做什么？";
    this.input.setAttribute("aria-label", "输入要求");
    this.input.onkeydown = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    };
    const controls = el(foot, "div", "vm-row vm-controls");
    this.mode = el(controls, "select", "vm-mode");
    this.mode.setAttribute("aria-label", "改稿权限");
    for (const [value, label] of MODES)
      el(this.mode, "option", "", label).value = value;
    this.mode.value =
      MODES.find(
        ([m]) => m === this.app.loadLocalStorage("vaultmind.mode"),
      )?.[0] || "ask";
    this.hint = el(controls, "span", "vm-sub");
    this.mode.onchange = () => {
      this.app.saveLocalStorage("vaultmind.mode", this.mode.value);
      this.refresh();
    };
    this.send = button(
      controls,
      "发送",
      () => (this.controller ? this.controller.abort() : this.submit()),
      "mod-cta vm-send",
    );
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (file?.extension === "md") {
          this.plugin.current = file;
          this.refresh();
        }
      }),
    );
    this.welcome();
  }
  onClose() {
    this.controller?.abort();
    this.contentEl.replaceChildren();
    return Promise.resolve();
  }
  welcome() {
    if (this.controller) return;
    this.messages = [];
    this.log.replaceChildren();
    const home = el(this.log, "div", "vm-home");
    el(home, "div", "vm-kicker", "本地快捷方案");
    el(home, "h2", "", "先从哪一步开始？");
    el(
      home,
      "p",
      "vm-sub",
      "下面四项无需连接模型。点开看一看，确认后才会改动。",
    );
    for (const [icon, title, note, actions] of presets) {
      const b = button(
        home,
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
    el(
      home,
      "p",
      "vm-example",
      "连接模型后试试说「把新笔记放进收件箱，以后移动文件时自动更新链接」。",
    );
    this.log.scrollTop = 0;
    this.refresh();
  }
  refresh() {
    if (!this.connect) return;
    const config = connection(this.app);
    this.connect.textContent = config?.model || "连接模型";
    this.connect.title = config ? "模型连接 · " + config.model : "连接模型";
    this.hint.textContent = hints[this.mode.value];
    this.target.textContent =
      "当前笔记 · " +
      (this.controller
        ? this.pinned?.path || "未打开"
        : this.plugin.current?.path || "未打开");
    this.target.title = this.target.textContent;
    this.undo.disabled = !this.plugin.stack.length || this.plugin.busy;
    this.mode.disabled =
      this.reset.disabled =
      this.connect.disabled =
        !!this.controller;
    this.send.textContent = this.controller ? "停止" : "发送";
  }
  line(message, cls = "vm-reply") {
    const node = el(this.log, "div", cls, message);
    this.log.scrollTop = this.log.scrollHeight;
    return node;
  }
  confirm(change, signal) {
    if (signal.aborted) throw Error("已停止。");
    return new Promise((resolve, reject) => {
      const card = this.line("", "vm-review");
      el(card, "strong", "", change.title);
      const preview = el(card, "div", "vm-preview", change.preview);
      const row = el(card, "div", "vm-row");
      const end = (ok) => {
        signal.removeEventListener("abort", cancel);
        row.remove();
        preview.remove();
        el(card, "small", "vm-sub", ok ? "已批准" : "已取消");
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
      button(row, "取消", cancel);
      button(row, "批准", () => end(true), "mod-cta");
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
    const text = this.input.value.trim();
    if (!text) return;
    if (!connection(this.app)) {
      new Connect(this.plugin).open();
      return;
    }
    if (this.plugin.busy) return;
    this.input.value = "";
    void this.start(text);
  }
  async start(text, local) {
    const p = this.plugin;
    if (p.busy) {
      new Notice("请先完成正在进行的任务。");
      return;
    }
    p.busy = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const current = p.current;
    this.pinned = current;
    this.log.querySelector(".vm-home")?.remove();
    this.line(text, "vm-user");
    p.refresh();
    const status = this.line(local ? "正在检查…" : "等待模型…", "vm-status");
    const runner = createRunner({
      app: this.app,
      current,
      mode: this.mode.value,
      style: p.style,
      signal,
      undoStack: p.stack,
      report: (s) => this.line(s, "vm-step"),
      confirm: async (change) => {
        status.textContent = "等待你的批准";
        await this.confirm(change, signal);
        status.textContent = "正在执行…";
      },
    });
    try {
      if (local) {
        for (const action of local) {
          const result = await runner.step(action);
          if (action.tool === "inspect_settings") this.line(result);
          if (action.tool === "view_style")
            this.line(
              "插件显示选项 · " + (result === "{}" ? "跟随主题" : result),
            );
        }
      } else {
        const config = connection(this.app);
        const destination = JSON.stringify([
          config.id,
          config.url,
          config.model,
        ]);
        if (destination !== this.destination) this.messages = [];
        this.destination = destination;
        const answer = await runAgent({
          input: text,
          current,
          history: this.messages,
          signal,
          runner,
          request: (messages, s) => {
            status.textContent = "等待模型…";
            return ask(this.app, config, messages, s, requestUrl);
          },
          report: (s) => this.line(s, "vm-step"),
        });
        this.messages.push(
          { role: "user", content: text },
          { role: "assistant", content: answer.text },
        );
        this.messages = this.messages.slice(-6);
        this.line(answer.text);
        if (answer.page)
          button(this.log, "打开「" + pages[answer.page] + "」", () => {
            const panel = this.app.setting;
            if (!panel?.openTabById) {
              fail("请打开设置 → " + pages[answer.page]);
              return;
            }
            panel.open();
            panel.openTabById(answer.page);
          });
      }
    } catch (e) {
      this.line(e.message, "vm-error");
    } finally {
      status.remove();
      this.line(
        runner.count
          ? "本次已完成 " + runner.count + " 步改动 · 可用顶部箭头撤销"
          : "本次没有执行写入",
        "vm-status",
      );
      this.controller = null;
      p.busy = false;
      p.refresh();
    }
  }
}

module.exports = class VaultMind extends Plugin {
  onload() {
    this.stack = [];
    this.busy = false;
    this.style = document.head.appendChild(document.createElement("style"));
    this.register(() => this.style.remove());
    try {
      renderStyle(this.app, this.style);
    } catch {
      new Notice("智库助手未能恢复本地显示选项。");
    }
    const active = this.app.workspace.getActiveFile();
    this.current = active?.extension === "md" ? active : null;
    this.registerView(VIEW, (leaf) => new Assistant(leaf, this));
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (this.current === file) {
          this.current = null;
          this.refresh();
        }
      }),
    );
    this.registerEvent(this.app.vault.on("rename", () => this.refresh()));
    this.addRibbonIcon("sparkles", "智库助手", () => this.openAssistant());
    this.addCommand({
      id: "open",
      name: "打开智库助手",
      callback: () => this.openAssistant(),
    });
    this.addCommand({
      id: "connect",
      name: "连接模型",
      callback: () => new Connect(this).open(),
    });
    this.addSettingTab(new Settings(this));
  }
  refresh() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW))
      leaf.view.refresh?.();
  }
  async openAssistant() {
    const ws = this.app.workspace;
    const file = ws.getActiveFile();
    if (file?.extension === "md") this.current = file;
    const leaf =
      ws.getLeavesOfType(VIEW)[0] ||
      ws.getRightLeaf(false) ||
      ws.getLeaf("tab");
    if (leaf.getViewState().type !== VIEW)
      await leaf.setViewState({ type: VIEW, active: true });
    await ws.revealLeaf(leaf);
    this.refresh();
  }
};
