"use strict";
const {
  Plugin,
  ItemView,
  Modal,
  PluginSettingTab,
  Notice,
  Platform,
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
const { providers, providerFor, custom } = require("./providers");
const chatgpt = require("./chatgpt");

function askConnected(app, config, messages, signal) {
  if (config.kind === "chatgpt")
    return chatgpt.respond(app, config, messages, signal, requestUrl);
  return ask(app, config, messages, signal, requestUrl);
}

function openBrowser(url) {
  if (new URL(url).origin !== "https://auth.openai.com")
    throw Error("授权地址不正确。");
  const load = window.require;
  return load("electron").shell.openExternal(url);
}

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

function el(parent, tag, cls, text) {
  const node = parent.ownerDocument.createElement(tag);
  if (cls) node.className = cls;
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
function setButtonVisual(b, icon, text) {
  b.replaceChildren();
  if (icon) setIcon(el(b, "span", "vm-btn-icon"), icon);
  if (text !== undefined) el(b, "span", "vm-btn-text", text);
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
function reviewMeta(change) {
  if (change.title === "撤销上一步")
    return { badge: "撤销确认", icon: "rotate-ccw", tone: "neutral" };
  if (change.risk === "sensitive")
    return { badge: "敏感变更", icon: "shield-alert", tone: "sensitive" };
  if (change.risk === "write" || change.risk === "append")
    return { badge: "写入确认", icon: "pencil-line", tone: "write" };
  return { badge: "读取授权", icon: "eye", tone: "read" };
}
function splitDiffLeft(left) {
  for (const sep of [" · ", "　"]) {
    const idx = left.lastIndexOf(sep);
    if (idx > 0)
      return [left.slice(0, idx), left.slice(idx + sep.length)];
  }
  return [null, left];
}
function renderPreview(container, text) {
  const lines = String(text || "").split(/\r?\n/);
  for (const line of lines) {
    if (line === "原文片段" || line === "新稿片段") {
      el(container, "div", "vm-preview-section", line);
      continue;
    }
    const parts = line.split(" → ");
    if (parts.length === 2 && line.length <= 160) {
      const [key, oldVal] = splitDiffLeft(parts[0]);
      const row = el(
        container,
        "div",
        key ? "vm-diff-row" : "vm-diff-row is-plain",
      );
      if (key) el(row, "span", "vm-diff-key", key);
      const vals = el(row, "span", "vm-diff-values");
      el(vals, "span", "vm-diff-old", oldVal);
      el(vals, "span", "vm-diff-arrow", "→");
      el(vals, "span", "vm-diff-new", parts[1]);
      continue;
    }
    el(
      container,
      "div",
      line ? "vm-preview-line" : "vm-preview-line is-empty",
      line,
    );
  }
}

class Connect extends Modal {
  constructor(plugin, changed = () => {}) {
    super(plugin.app);
    this.plugin = plugin;
    this.changed = () => {
      plugin.refresh();
      changed();
    };
  }
  onOpen() {
    this.plugin.connectionModal?.close();
    this.plugin.connectionModal = this;
    this.titleEl.textContent = "连接你的模型";
    const root = this.contentEl;
    root.classList.add("vm-connect");
    const current = connection(this.app);
    const desktop = Platform.isDesktop && typeof window.require === "function";
    const saved =
      current?.kind === "chatgpt" ? "chatgpt" : providerFor(current?.url)?.name;
    el(
      root,
      "p",
      "vm-sub vm-connect-intro",
      "选择供应商，使用预设模型或改用你已开通的模型。请勿把密钥发到聊天里。",
    );
    const section = el(root, "div", "vm-field");
    el(section, "label", "vm-field-label", "模型供应商").htmlFor =
      "vm-provider";
    const wrap = el(section, "div", "vm-picker vm-select-wrap");
    const select = el(wrap, "select", "");
    select.id = "vm-provider";
    const placeholder = el(select, "option", "", "请选择供应商");
    placeholder.value = "";
    placeholder.disabled = true;
    const gpt = el(
      select,
      "option",
      "",
      desktop ? "ChatGPT 订阅 · 登录授权" : "ChatGPT 订阅 · 仅桌面",
    );
    gpt.value = "chatgpt";
    gpt.disabled = !desktop;
    for (const p of providers) el(select, "option", "", p.name).value = p.name;
    select.value = saved || "";
    setIcon(el(wrap, "span", "vm-mode-chevron"), "chevron-down");
    const panel = el(root, "div", "vm-provider-panel");
    const show = () => {
      this.controller?.abort();
      this.controller = new AbortController();
      panel.replaceChildren();
      const selected = select.value;
      if (!selected) {
        el(
          panel,
          "p",
          "vm-sub vm-connect-note",
          desktop
            ? "ChatGPT 可使用订阅登录。其他供应商只需填写 API 密钥，模型可以更换。"
            : "手机上选择供应商后只需填写 API 密钥。ChatGPT 订阅登录需要桌面版。",
        );
        return;
      }
      if (selected === "chatgpt") {
        if (desktop) this.showChatGPT(panel, current, this.controller.signal);
        else
          el(
            panel,
            "p",
            "vm-sub vm-connect-note",
            "此设备不支持本机登录回调，请在桌面登录，或改用 OpenAI API 密钥。",
          );
        return;
      }
      const provider = providers.find((p) => p.name === selected);
      const latest = connection(this.app);
      this.showAPI(
        panel,
        provider,
        latest?.kind !== "chatgpt" && providerFor(latest?.url) === provider
          ? latest
          : null,
        this.controller.signal,
      );
    };
    select.onchange = show;
    show();
  }
  showAPI(root, provider, current, signal) {
    const url = field(
      root,
      "服务地址",
      current?.url || provider.base,
      "https://服务地址/v1",
      "url",
    );
    if (provider !== custom) {
      url.parentElement.remove();
      el(root, "div", "vm-sub vm-server", new URL(provider.base).host);
    }

    const keyLabel = el(root, "div", "vm-field");
    const keyId = "vm-connect-key";
    const keyTitle = el(keyLabel, "label", "vm-field-label", "API 密钥");
    keyTitle.setAttribute("for", keyId);
    const secretWrap = el(keyLabel, "div", "vm-secret-wrap");
    const key = el(secretWrap, "input", "");
    key.id = keyId;
    key.type = "password";
    key.value = "";
    key.placeholder = current
      ? "留空沿用同地址的密钥"
      : "仅保存在 Obsidian 密钥管理中";
    key.autocomplete = "off";
    key.spellcheck = false;
    key.autocapitalize = "none";
    const eye = button(
      secretWrap,
      "显示或隐藏 API 密钥",
      () => {
        const show = key.type === "password";
        key.type = show ? "text" : "password";
        setIcon(eye, show ? "eye-off" : "eye");
      },
      "vm-secret-toggle",
      "eye",
    );
    const modelBlock = el(root, "div", "vm-field");
    const modelHead = el(modelBlock, "div", "vm-field-head");
    const modelId = "vm-connect-model";
    const modelLabel = el(modelHead, "label", "vm-field-label", "模型 ID");
    modelLabel.setAttribute("for", modelId);
    const picker = el(modelBlock, "div", "vm-picker");
    picker.hidden = true;
    const setInfo = (msg, state = "") => {
      info.textContent = msg || "";
      info.hidden = !msg;
      if (state) info.dataset.state = state;
      else delete info.dataset.state;
    };
    const fetchButton = button(
      modelHead,
      "获取可用模型",
      async () => {
        fetchButton.disabled = true;
        setInfo("正在向上方地址请求模型列表…", "loading");
        const target = url.value;
        const attempt = ++revision;
        try {
          const ids = await listModels(this.app, target, key.value, requestUrl);
          if (url.value !== target || signal.aborted || attempt !== revision)
            return;
          picker.replaceChildren();
          const pickerWrap = el(picker, "div", "vm-select-wrap");
          const list = el(pickerWrap, "select", "");
          list.setAttribute("aria-label", "可用模型");
          el(
            list,
            "option",
            "",
            "从列表选择聊天模型（共 " + ids.length + " 项）",
          ).value = "";
          for (const id of ids) el(list, "option", "", id).value = id;
          if (model.value && ids.includes(model.value))
            list.value = model.value;
          list.onchange = () => {
            if (list.value) model.value = list.value;
          };
          setIcon(el(pickerWrap, "span", "vm-mode-chevron"), "chevron-down");
          picker.hidden = false;
          setButtonVisual(fetchButton, "refresh-cw", "刷新列表");
          setInfo("请选择支持聊天和 JSON 输出的模型。", "ok");
        } catch (e) {
          if (!signal.aborted && attempt === revision)
            setInfo(e.message, "err");
        } finally {
          if (attempt === revision) fetchButton.disabled = false;
        }
      },
      "vm-fetch-btn",
    );
    setButtonVisual(fetchButton, "refresh-cw", "获取可用模型");
    const model = el(modelBlock, "input", "");
    model.id = modelId;
    model.type = "text";
    model.value = current?.model || provider.model;
    model.placeholder = "从服务商复制或从列表选择";
    model.autocomplete = "off";
    model.spellcheck = false;
    model.autocapitalize = "none";
    modelBlock.insertBefore(model, picker);
    let revision = 0;
    const resetList = () => {
      revision++;
      fetchButton.disabled = false;
      picker.replaceChildren();
      picker.hidden = true;
      setButtonVisual(fetchButton, "refresh-cw", "获取可用模型");
      setInfo("");
    };
    key.oninput = resetList;
    url.oninput = () => {
      key.value = "";
      key.placeholder = "请填写当前地址的密钥";
      resetList();
    };
    el(
      root,
      "p",
      "vm-sub vm-connect-note",
      "测试只发送一条问候。正式对话会发送当前笔记路径、近期对话和工具结果（含查询的设置），可能产生费用。只连接你信任的服务。",
    );
    const info = el(root, "div", "vm-info");
    info.setAttribute("role", "status");
    info.hidden = true;
    const row = el(root, "div", "vm-row vm-modal-actions");
    const save = () => {
      if (signal.aborted) throw Error("当前连接已切换。");
      const c = saveConnection(this.app, url.value, model.value, key.value);
      this.changed();
      return c;
    };
    button(
      row,
      "仅保存",
      () => {
        try {
          save();
          this.close();
        } catch (e) {
          setInfo(e.message, "err");
        }
      },
      "vm-btn-secondary",
    );
    const test = button(
      row,
      "保存并测试",
      async () => {
        test.disabled = true;
        try {
          const config = save();
          key.value = "";
          key.placeholder = "留空沿用同地址的密钥";
          setInfo("测试连接中…", "loading");
          const result = await ask(
            this.app,
            config,
            [
              {
                role: "user",
                content: '请仅输出 JSON {"tool":"finish","message":"你好"}',
              },
            ],
            signal,
            requestUrl,
          );
          if (result.tool !== "finish" || !result.message)
            throw Error("模型未按指定格式回复。");
          setInfo("连接成功，可以开始对话。", "ok");
        } catch (e) {
          setInfo(e.message, "err");
        } finally {
          test.disabled = false;
        }
      },
      "mod-cta",
    );
  }
  showChatGPT(root, current, signal) {
    el(
      root,
      "p",
      "vm-sub vm-connect-note",
      "仅限符合资格的账户。对话和工具请求会使用 ChatGPT 套餐用量或可用额度，可在 ChatGPT 设置中管理。不会自动转为 API 计费。",
    );
    const accountWrap = el(root, "div", "vm-picker vm-select-wrap");
    const user = el(accountWrap, "select", "");
    user.setAttribute("aria-label", "ChatGPT 账户");
    setIcon(el(accountWrap, "span", "vm-mode-chevron"), "chevron-down");
    const info = el(root, "div", "vm-info");
    info.setAttribute("role", "status");
    info.hidden = true;
    const tell = (msg, state = "loading") => {
      info.textContent = msg;
      info.dataset.state = state;
      info.hidden = !msg;
    };
    const choices = el(root, "div", "vm-picker vm-select-wrap");
    const models = el(choices, "select", "");
    models.setAttribute("aria-label", "ChatGPT 可用模型");
    setIcon(el(choices, "span", "vm-mode-chevron"), "chevron-down");
    const actions = el(root, "div", "vm-row vm-modal-actions");
    const use = button(
      actions,
      "使用此模型",
      () => {
        try {
          chatgpt.selectAccount(this.app, user.value, models.value);
          this.changed();
          this.close();
        } catch (e) {
          tell(e.message, "err");
        }
      },
      "mod-cta",
    );
    const work = async (task) => {
      user.disabled = login.disabled = logout.disabled = use.disabled = true;
      try {
        await task();
      } catch (e) {
        if (!signal.aborted) tell(e.message, "err");
      } finally {
        user.disabled = login.disabled = logout.disabled = false;
        use.disabled = !models.value;
      }
    };
    const refreshUsers = (id) => {
      user.replaceChildren();
      el(user, "option", "", "添加 ChatGPT 账户").value = "";
      for (const a of chatgpt.accounts(this.app))
        el(
          user,
          "option",
          "",
          a.label + (a.signedIn ? "" : " · 已退出"),
        ).value = a.id;
      user.value = id || "";
      if (user.selectedIndex < 0) user.selectedIndex = 0;
      choices.hidden = true;
      models.replaceChildren();
      actions.hidden = true;
      use.disabled = true;
      logout.hidden = !chatgpt
        .accounts(this.app)
        .some((a) => a.id === user.value && a.signedIn);
    };
    const loadModels = async () => {
      const id = user.value;
      if (!id || !chatgpt.accounts(this.app).find((a) => a.id === id)?.signedIn)
        return;
      tell("正在获取你可用的 ChatGPT 模型…");
      const items = await chatgpt.catalog(this.app, id, requestUrl, signal);
      if (signal.aborted) return;
      for (const item of items)
        el(models, "option", "", item.name).value = item.id;
      if (current?.id === id && items.some((m) => m.id === current.model))
        models.value = current.model;
      choices.hidden = false;
      actions.hidden = false;
      tell("已授权，请选择模型。", "ok");
    };
    const login = button(
      root,
      "Continue with ChatGPT",
      () =>
        work(async () => {
          tell("请在系统浏览器完成 ChatGPT 登录。关闭此窗口会取消。");
          const id = await chatgpt.signIn(
            this.app,
            user.value,
            signal,
            openBrowser,
            requestUrl,
          );
          if (signal.aborted) return;
          refreshUsers(id);
          if (!this.app.loadLocalStorage("vaultmind.chatgpt.onboarded")) {
            this.app.saveLocalStorage("vaultmind.chatgpt.onboarded", true);
            new Notice(
              "已登录 ChatGPT。选择模型后，符合条件的请求将使用套餐用量。可在 ChatGPT 设置中管理用量。",
              9000,
            );
          }
          await loadModels();
        }),
      "vm-chatgpt-login",
    );
    const logout = button(
      root,
      "退出所选账户",
      () =>
        work(async () => {
          const id = user.value;
          try {
            await chatgpt.signOut(this.app, id, requestUrl);
            tell("已退出账户。", "ok");
          } finally {
            this.changed();
            refreshUsers(id);
          }
        }),
      "vm-btn-secondary",
    );
    user.onchange = () =>
      work(async () => {
        tell("");
        refreshUsers(user.value);
        await loadModels();
      });
    try {
      refreshUsers(current?.kind === "chatgpt" ? current.id : "");
      if (user.value) void work(loadModels);
    } catch {
      tell("无法打开本机 ChatGPT 账户存储。", "err");
    }
  }
  onClose() {
    if (this.plugin.connectionModal === this)
      this.plugin.connectionModal = null;
    this.controller?.abort();
    this.contentEl.replaceChildren();
  }
}

class Settings extends PluginSettingTab {
  display() {
    const root = this.containerEl;
    root.replaceChildren();
    root.classList.add("vm-settings");
    const c = connection(this.app);

    const card = el(root, "div", "vm-settings-card");
    const head = el(card, "div", "vm-row vm-settings-head");
    const titleWrap = el(head, "div", "vm-settings-title-wrap");
    el(titleWrap, "h3", "", "VaultMind 智库助手");
    el(
      titleWrap,
      "p",
      "vm-sub",
      c
        ? "模型连接已就绪，可通过对话整理笔记与设置。"
        : "未连接外部模型，可在侧边栏先体验 4 项本地快捷方案。",
    );
    el(
      head,
      "span",
      c ? "vm-settings-status is-connected" : "vm-settings-status",
      c ? "已连接" : "未连接",
    );

    if (c) {
      const meta = el(card, "div", "vm-settings-meta");
      const providerRow=el(meta,"div","vm-settings-meta-row");
      el(providerRow,"span","vm-settings-meta-label","供应商");
      let name=providerFor(c.url)?.name;
      if(c.kind==="chatgpt"){
        name="ChatGPT 订阅";
        try{ name+=" · "+(chatgpt.accounts(this.app).find(a=>a.id===c.id)?.label||"请重新登录"); }catch{}
      }
      el(providerRow,"span","vm-settings-meta-value",name);
      const mRow = el(meta, "div", "vm-settings-meta-row");
      el(mRow, "span", "vm-settings-meta-label", "当前模型");
      el(mRow, "code", "vm-settings-meta-value", c.model);
      const uRow = el(meta, "div", "vm-settings-meta-row");
      el(uRow, "span", "vm-settings-meta-label", "服务地址");
      el(uRow, "code", "vm-settings-meta-value", c.url);
    }

    const actions = el(card, "div", "vm-row vm-settings-actions");
    button(
      actions,
      c ? "修改模型连接" : "配置模型连接",
      () => new Connect(this.plugin,()=>this.display()).open(),
      "mod-cta",
    );
    if (c) {
      button(
        actions,
        "断开连接",
        async () => {
          if(c.kind==="chatgpt"){
            try{await chatgpt.signOut(this.app,c.id,requestUrl);new Notice("ChatGPT 已退出");}
            catch(e){fail(e.message);}
            finally{this.plugin.refresh();this.display();}
            return;
          }
          this.app.saveLocalStorage(configKey, null);
          this.plugin.refresh();
          this.display();
          new Notice("已断开。可在 Obsidian 密钥管理中移除 " + c.id);
        },
        "vm-btn-danger-ghost",
      );
    }

    const notes = el(root, "div", "vm-settings-notes");
    const backupNote = el(notes, "div", "vm-settings-note");
    setIcon(el(backupNote, "span", "vm-settings-note-icon"), "history");
    const backupBody = el(backupNote, "div", "vm-settings-note-body");
    el(backupBody, "strong", "", "备份与撤销");
    const backupText = el(backupBody, "p", "vm-sub");
    backupText.append(
      "笔记修改前的明文备份位于 ",
      el(backupText, "code", "", this.app.vault.configDir + "/vaultmind-backups/"),
      "，请保护好配置目录。最近 30 步可在本次运行中逐步撤销，重载后不保留撤销列表。",
    );

    const guardNote = el(notes, "div", "vm-settings-note");
    setIcon(el(guardNote, "span", "vm-settings-note-icon"), "shield-check");
    const guardBody = el(guardNote, "div", "vm-settings-note-body");
    el(guardBody, "strong", "", "权限边界");
    el(
      guardBody,
      "p",
      "vm-sub",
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
  resizeInput() {
    if (!this.input) return;
    const isMobile =
      this.contentEl.ownerDocument.body.classList.contains("is-mobile");
    const maxPx = isMobile ? 120 : 160;
    this.input.style.height = "auto";
    const next = Math.min(this.input.scrollHeight, maxPx);
    if (next > 0) this.input.style.height = next + "px";
  }
  async onOpen() {
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("vm-shell");

    const bar = el(root, "div", "vm-row vm-header");
    const brandWrap = el(bar, "div", "vm-brand-wrap");
    setIcon(el(brandWrap, "span", "vm-brand-icon"), "sparkles");
    el(brandWrap, "strong", "vm-brand", "VaultMind");

    this.connect = button(
      bar,
      "连接模型",
      () => new Connect(this.plugin).open(),
      "vm-connect-btn",
    );
    this.connect.replaceChildren();
    el(this.connect, "span", "vm-dot");
    this.connectLabel = el(this.connect, "span", "vm-connect-label", "连接模型");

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

    this.reset = button(
      headerActions,
      "新对话",
      () => this.welcome(),
      "vm-icon",
      "message-square-plus",
    );

    this.log = el(root, "div", "vm-log");
    this.log.setAttribute("role", "log");

    const foot = el(root, "div", "vm-foot");
    const targetBar = el(foot, "div", "vm-target-bar");
    this.target = el(targetBar, "div", "vm-target");
    setIcon(el(this.target, "span", "vm-target-icon"), "file-text");
    this.targetText = el(this.target, "span", "vm-target-text");

    const composer = el(foot, "div", "vm-composer");
    this.input = el(composer, "textarea", "vm-input");
    this.input.rows = 1;
    this.input.placeholder = "想让 Obsidian 帮你做什么？";
    this.input.setAttribute("aria-label", "输入要求");
    this.input.oninput = () => this.resizeInput();
    this.input.onkeydown = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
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
    this.hint = el(modeWrap, "span", "vm-sub vm-hint");
    this.mode.onchange = () => {
      this.app.saveLocalStorage("vaultmind.mode", this.mode.value);
      this.refresh();
    };

    const sendWrap = el(controls, "div", "vm-row vm-send-wrap");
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
    const hero = el(home, "div", "vm-hero");
    el(hero, "div", "vm-kicker", "本地快捷方案");
    el(hero, "h2", "", "先从哪一步开始？");
    el(
      hero,
      "p",
      "vm-sub",
      "下面四项无需连接模型，点开预览确认后才会改动。",
    );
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
    const config = connection(this.app);
    this.connectLabel.textContent = config?.model || "连接模型";
    this.connect.classList.toggle("is-connected", Boolean(config));
    this.connect.title = config ? "模型连接 · " + config.model : "连接模型";
    this.hint.textContent = hints[this.mode.value];

    const activePath = this.controller
      ? this.pinned?.path
      : this.plugin.current?.path;
    this.target.classList.toggle("is-active", Boolean(activePath));
    this.targetText.textContent = "当前笔记 · " + (activePath || "未打开");
    this.target.title = this.targetText.textContent;

    const stackCount = this.plugin.stack.length;
    this.undo.disabled = !stackCount || this.plugin.busy;
    this.undoBadge.textContent = stackCount > 99 ? "99+" : String(stackCount);
    this.undoBadge.hidden = stackCount === 0;

    this.mode.disabled =
      this.reset.disabled =
      this.connect.disabled =
        !!this.controller;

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
    } else if (cls.split(" ").includes("is-live")) {
      el(node, "span", "vm-pulse");
      node._textEl = el(node, "span", "vm-status-text", message);
    } else if (message) {
      node.textContent = message;
    }
    this.log.scrollTop = this.log.scrollHeight;
    return node;
  }
  reply(message, page = null) {
    const block = el(this.log, "div", "vm-reply-block");
    el(block, "div", "vm-reply", message);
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
    if (page) {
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
    this.log.scrollTop = this.log.scrollHeight;
    return block;
  }
  confirm(change, signal) {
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
      renderPreview(preview, change.preview);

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
      const approve = button(
        row,
        "批准",
        () => end(true),
        "mod-cta vm-btn-approve",
      );
      setButtonVisual(approve, "check", "批准");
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
    this.resizeInput();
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
    const status = this.line(
      local ? "正在检查…" : "等待模型…",
      "vm-status is-live",
    );
    const setStatus = (msg) => {
      if (status._textEl) status._textEl.textContent = msg;
      else status.textContent = msg;
    };
    const runner = createRunner({
      app: this.app,
      current,
      mode: this.mode.value,
      style: p.style,
      signal,
      undoStack: p.stack,
      report: (s) => this.line(s, "vm-step"),
      confirm: async (change) => {
        setStatus("等待你的批准");
        await this.confirm(change, signal);
        setStatus("正在执行…");
      },
    });
    try {
      if (local) {
        for (const action of local) {
          const result = await runner.step(action);
          if (action.tool === "inspect_settings") this.reply(result);
          if (action.tool === "view_style")
            this.reply(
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
            setStatus("等待模型…");
            return askConnected(this.app, config, messages, s);
          },
          report: (s) => this.line(s, "vm-step"),
        });
        this.messages.push(
          { role: "user", content: text },
          { role: "assistant", content: answer.text },
        );
        this.messages = this.messages.slice(-6);
        this.reply(answer.text, answer.page);
      }
    } catch (e) {
      this.line(e.message, "vm-error");
    } finally {
      status.remove();
      this.line(
        runner.count
          ? "本次已完成 " + runner.count + " 步改动 · 可用顶部箭头撤销"
          : "本次没有执行写入",
        "vm-status vm-summary",
      );
      this.controller = null;
      p.busy = false;
      p.refresh();
    }
  }
}

module.exports = class VaultMind extends Plugin {
  onload() {
    this.register(()=>this.connectionModal?.close());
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
